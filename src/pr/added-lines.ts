// Complete immutable blobs, not GitHub's potentially truncated patch field.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { GH, type Seams } from "../seam/exec.js";
import type { Target } from "../github/target.js";
import { changedLines, type ChangedLine } from "../release/linediff.js";
import type { ReleaseLineMatcher } from "../schema/releasepattern.js";
export const ADDED_LINES_CONTRACT = "nen.pr.added-lines/v0.1";
export const NEXT_ID_CONTRACT = "nen.pr.next-id/v0.1";
const MAX_BLOB = 8 * 1024 * 1024;
const MAX_ROWS = 100_000;
const SHA = /^[a-f0-9]{40}$/i;
function object(raw: unknown, what: string): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${what}: expected a JSON object`);
  return raw as Record<string, unknown>;
}
export function readJson(seams: Seams, endpoint: string): unknown {
  const result = seams.run(GH, ["api", "--method", "GET", endpoint]);
  if (result.code !== 0) throw new Error(`${endpoint}: ${result.stderr.trim() || `gh exited ${result.code}`}`);
  try { return JSON.parse(result.stdout); } catch { throw new Error(`${endpoint}: unreadable JSON`); }
}
function isUnsafeSegment(part: string): boolean {
  return part === "" || part === "." || part === "..";
}
export function validateReadPath(path: string): void {
  const absolute = path === "" || path.startsWith("/");
  const unsafeSegment = path.split("/").some(isUnsafeSegment);
  const controlBytes = /[\0\r\n]/.test(path);
  if (absolute || unsafeSegment || controlBytes) throw new Error("--path must name one repository-relative file");
}
/** A tree entry whose kind, object id and mode agree (blob, subtree or submodule). */
function isWellFormedTreeEntry(row: Record<string, unknown>): boolean {
  const kind = row["type"];
  const mode = String(row["mode"]);
  const id = row["sha"];
  if (typeof id !== "string" || !SHA.test(id)) return false;
  if (kind === "blob") return ["100644", "100755", "120000"].includes(mode);
  if (kind === "tree") return mode === "040000";
  if (kind === "commit") return mode === "160000";
  return false;
}
interface Pull { readonly number: number; readonly headRef: string; readonly head: string; readonly base: string }
export class ImmutableFiles {
  private bytesRead = 0;
  private treeEntries = 0;
  private readonly trees = new Map<string, readonly Record<string, unknown>[]>();
  private readonly blobs = new Map<string, string>();
  constructor(private readonly seams: Seams, private readonly target: Target) {}
  read(path: string, sha: string): string | null {
    if (!SHA.test(sha)) throw new Error(`invalid immutable commit '${sha}'`);
    let entries = this.trees.get(sha);
    if (entries === undefined) {
      const commit = object(readJson(this.seams, `repos/${this.target.slug}/git/commits/${sha}`), `commit ${sha}`);
      if (commit["sha"] !== sha) throw new Error(`commit ${sha}: identity mismatch`);
      const tree = object(commit["tree"], "commit tree")["sha"];
      if (typeof tree !== "string" || !SHA.test(tree)) throw new Error(`commit ${sha}: no tree identity`);
      const response = object(readJson(this.seams, `repos/${this.target.slug}/git/trees/${tree}?recursive=1`), "tree");
      if (response["sha"] !== tree || response["truncated"] !== false || !Array.isArray(response["tree"])) throw new Error(`commit ${sha}: incomplete tree read`);
      if (response["tree"].length + this.treeEntries > 200_000) throw new Error("tree-entry read budget exceeded");
      this.treeEntries += response["tree"].length;
      const paths = new Set<string>();
      entries = response["tree"].map((entry) => {
        const row = object(entry, "tree entry");
        const path = row["path"];
        const fresh = typeof path === "string" && path !== "" && !paths.has(path);
        if (!fresh || !isWellFormedTreeEntry(row)) throw new Error(`commit ${sha}: malformed or duplicate tree entry`);
        paths.add(path);
        return row;
      });
      this.trees.set(sha, entries);
    }
    const matches = entries.filter((entry) => entry["path"] === path);
    if (matches.length === 0) return null;
    if (matches.length !== 1) throw new Error(`ambiguous tree path '${path}'`);
    const entry = matches[0] as Record<string, unknown>;
    const blobSha = entry["sha"];
    if (entry["type"] !== "blob" || !["100644", "100755"].includes(String(entry["mode"])) || typeof blobSha !== "string" || !SHA.test(blobSha)) throw new Error(`'${path}' is not a regular text blob`);
    const cached = this.blobs.get(blobSha); if (cached !== undefined) return cached;
    const blob = object(readJson(this.seams, `repos/${this.target.slug}/git/blobs/${blobSha}`), "blob");
    if (blob["sha"] !== blobSha || blob["encoding"] !== "base64" || typeof blob["content"] !== "string" || typeof blob["size"] !== "number") throw new Error(`blob ${blobSha}: incomplete content/identity`);
    if (!Number.isSafeInteger(blob["size"]) || blob["size"] < 0 || blob["size"] > MAX_BLOB || blob["content"].length > MAX_BLOB * 2) throw new Error(`blob ${blobSha}: read-size budget exceeded`);
    const encoded = blob["content"].replace(/\s/g, "");
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error(`blob ${blobSha}: malformed base64`);
    const bytes = Buffer.from(encoded, "base64");
    const digest = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (bytes.length !== blob["size"] || digest !== blobSha.toLowerCase() || !isUtf8(bytes) || bytes.includes(0)) throw new Error(`blob ${blobSha}: size, digest or UTF-8 verification failed`);
    if (this.bytesRead + bytes.length > 32 * 1024 * 1024) throw new Error("cumulative blob read budget exceeded");
    this.bytesRead += bytes.length;
    const text = bytes.toString("utf8"); this.blobs.set(blobSha, text); return text;
  }
}
function isImmutableSha(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}
/** Read the head and base of a numbered PR in the open list. */
function pullIdentity(row: Record<string, unknown>, number: number): Pull {
  const head = object(row["head"], "PR head");
  const base = object(row["base"], "PR base");
  const ref = head["ref"];
  if (typeof ref !== "string" || ref === "" || !isImmutableSha(head["sha"]) || !isImmutableSha(base["sha"])) {
    throw new Error("open PR list has incomplete head or base identity");
  }
  return { number, headRef: ref, head: head["sha"], base: base["sha"] };
}
function openPulls(seams: Seams, target: Target): (Pull | PullRead)[] {
  const pulls: (Pull | PullRead)[] = []; const seen = new Set<number>();
  for (let page = 1; page <= 100; page += 1) {
    const raw = readJson(seams, `repos/${target.slug}/pulls?state=open&per_page=100&page=${page}`);
    if (!Array.isArray(raw)) throw new Error("open PR list is not an array");
    for (const entry of raw) {
      const row = object(entry, "open PR");
      const number = row["number"];
      if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) {
        throw new Error("open PR list row has no valid PR number");
      }
      if (seen.has(number)) throw new Error(`open PR list has duplicate identity for PR #${number}`);
      seen.add(number);
      try {
        pulls.push(pullIdentity(row, number));
      } catch (error) {
        pulls.push({ pr: number, headRef: "", error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (pulls.length > 256) throw new Error("open PR read budget exceeded (256 PRs); refusing a partial result");
    if (raw.length < 100) return pulls;
  }
  throw new Error("open PR list exceeds 100 pages; refusing a partial read");
}
export interface AddedLine { readonly pr: number; readonly headRef: string; readonly headSha: string; readonly baseSha: string; readonly line: number; readonly text: string }
export interface PullRead { readonly pr: number; readonly headRef: string; readonly error: string | null }
export interface AddedLinesReport {
  readonly contract: string;
  readonly complete: boolean;
  readonly path: string;
  readonly lines: readonly AddedLine[];
  readonly pulls: readonly PullRead[];
}
const PATTERN_WORK_LIMIT = 8_000_000;
/** One --pattern test per added line, all of them drawing on one shared work budget. */
function boundedFilter(pattern: ReleaseLineMatcher | null): (text: string) => boolean {
  if (pattern === null) return () => true;
  let spent = 0;
  return (text) => {
    const result = pattern.match(text, PATTERN_WORK_LIMIT - spent);
    spent += result.work;
    if (result.kind === "exhausted") throw new Error(`pattern work limit: ${result.reason}`);
    return result.kind === "match";
  };
}
/** True when GitHub still reports the PR open at the head and base this read used. */
function pullUnmoved(current: Record<string, unknown>, pull: Pull): boolean {
  const head = object(current["head"], "PR head")["sha"];
  const base = object(current["base"], "PR base")["sha"];
  return head === pull.head && base === pull.base && current["state"] === "open";
}
export function addedLines(seams: Seams, target: Target, path: string, pattern: ReleaseLineMatcher | null = null): AddedLinesReport {
  return readAddedLines(seams, target, path, pattern);
}
function readAddedLines(seams: Seams, target: Target, path: string, pattern: ReleaseLineMatcher | null, introducedPrefix: string | null = null): AddedLinesReport {
  validateReadPath(path);
  const pulls = openPulls(seams, target);
  const keep = boundedFilter(pattern);
  const files = new ImmutableFiles(seams, target);
  const lines: AddedLine[] = [];
  const results: PullRead[] = [];
  let selectedCount = 0;
  for (const pull of pulls) {
    if ("error" in pull) {
      results.push(pull);
      continue;
    }
    try {
      const comparison = object(readJson(seams, `repos/${target.slug}/compare/${pull.base}...${pull.head}`), `PR #${pull.number} merge base`);
      const base = object(comparison["merge_base_commit"], "merge base")["sha"];
      if (typeof base !== "string" || !SHA.test(base)) throw new Error("no immutable merge-base SHA");
      const before = files.read(path, base) ?? ""; const after = files.read(path, pull.head) ?? "";
      const changes = changedLines(before, after);
      if (changes === null) throw new Error("complete line diff exceeds bounded work limits");
      const selected = changes.filter((change) => change.side === "added" && keep(change.text));
      const current = object(readJson(seams, `repos/${target.slug}/pulls/${pull.number}`), "PR reread");
      if (!pullUnmoved(current, pull)) throw new Error("PR head/base/state moved during the read; refetch before reserving an id");
      if (selectedCount + selected.length > MAX_ROWS) throw new Error("added-line row budget exceeded");
      const reported = introducedPrefix === null ? selected : introducedIdRows(changes, introducedPrefix);
      lines.push(...reported.map((change) => ({ pr: pull.number, headRef: pull.headRef, headSha: pull.head, baseSha: base, line: change.line, text: change.text })));
      selectedCount += selected.length;
      results.push({ pr: pull.number, headRef: pull.headRef, error: null });
    } catch (error) { results.push({ pr: pull.number, headRef: pull.headRef, error: error instanceof Error ? error.message : String(error) }); }
  }
  return { contract: ADDED_LINES_CONTRACT, complete: results.every((pull) => pull.error === null), path, lines, pulls: results };
}
export interface IdSighting { readonly id: number; readonly source: string; readonly line: number }
export interface NextIdReport {
  readonly contract: string;
  readonly complete: boolean;
  readonly baseSha: string;
  readonly nextId: number | null;
  readonly ids: readonly IdSighting[];
  readonly collisions: readonly number[];
  readonly errors: readonly string[];
}
/** The digit run of a `| <PREFIX>-<n>` row, or null for any other line. */
function idDigits(text: string, prefix: string): string | null {
  const match = new RegExp(`^\\| ${prefix}-([0-9]+)(?![0-9])`).exec(text);
  return match === null ? null : (match[1] as string);
}
/** Ids compared by exact value, so a leading zero or an unsafe magnitude cannot alias another id. */
function idKey(digits: string): string {
  return BigInt(digits).toString();
}
/** Split edits at unchanged lines, using one cursor for each side of the diff. */
function* editBlocks(changes: readonly ChangedLine[]): Iterable<readonly ChangedLine[]> {
  let baseLine = 1;
  let headLine = 1;
  let block: ChangedLine[] = [];
  for (const change of changes) {
    const gap = change.line - (change.side === "removed" ? baseLine : headLine);
    if (gap > 0 && block.length > 0) {
      yield block;
      block = [];
    }
    baseLine += gap;
    headLine += gap;
    if (change.side === "removed") baseLine++;
    else headLine++;
    block.push(change);
  }
  if (block.length > 0) yield block;
}

/**
 * Match replacements by id within each edit block before pairing unmatched
 * removals and additions across blocks. The latter covers rows moved within
 * the file. Only the remaining additions increase the merge base's counts.
 */
function introducedIdRows(changes: readonly ChangedLine[], prefix: string): ChangedLine[] {
  const unmatchedRemovals = new Map<string, number>();
  const additions: { change: ChangedLine; key: string }[] = [];
  for (const block of editBlocks(changes)) {
    const removals = new Map<string, number>();
    for (const change of block) {
      if (change.side !== "removed") continue;
      const digits = idDigits(change.text, prefix);
      if (digits === null) continue;
      const key = idKey(digits);
      removals.set(key, (removals.get(key) ?? 0) + 1);
    }
    for (const change of block) {
      if (change.side !== "added") continue;
      const digits = idDigits(change.text, prefix);
      if (digits === null) continue;
      const key = idKey(digits);
      const count = removals.get(key) ?? 0;
      if (count > 0) removals.set(key, count - 1);
      else additions.push({ change, key });
    }
    for (const [key, count] of removals) unmatchedRemovals.set(key, (unmatchedRemovals.get(key) ?? 0) + count);
  }
  const introduced: ChangedLine[] = [];
  for (const { change, key } of additions) {
    const count = unmatchedRemovals.get(key) ?? 0;
    if (count > 0) unmatchedRemovals.set(key, count - 1);
    else introduced.push(change);
  }
  return introduced;
}
export function nextId(seams: Seams, target: Target, path: string, prefix: string, baseRef: string | null): NextIdReport {
  validateReadPath(path);
  if (!/^[A-Z][A-Z0-9]{0,15}$/.test(prefix)) throw new Error("--prefix must be an uppercase stable-id prefix");
  const ref = baseRef ?? object(readJson(seams, `repos/${target.slug}`), "repository")["default_branch"];
  if (typeof ref !== "string" || ref === "") throw new Error("no default branch/ref was read");
  const baseEndpoint = `repos/${target.slug}/commits/${encodeURIComponent(ref)}`;
  const commit = object(readJson(seams, baseEndpoint), "base ref")["sha"];
  if (typeof commit !== "string" || !SHA.test(commit)) throw new Error("base ref did not resolve to an immutable commit");
  const text = new ImmutableFiles(seams, target).read(path, commit);
  if (text === null) throw new Error(`'${path}' is absent at base ${commit}; no id space was read`);
  const baseRows = text.split("\n");
  if (baseRows.at(-1) === "") baseRows.pop();
  if (baseRows.length > MAX_ROWS) throw new Error("base row budget exceeded");
  const added = readAddedLines(seams, target, path, null, prefix);
  const finalBase = object(readJson(seams, baseEndpoint), "base ref reread")["sha"];
  if (finalBase !== commit) throw new Error("base ref moved during the read; refetch before reserving an id");
  const ids: IdSighting[] = [];
  const unsafe: string[] = [];
  const record = (digits: string, source: string, line: number): void => {
    const id = Number(digits);
    if (Number.isSafeInteger(id)) ids.push({ id, source, line });
    else unsafe.push(`unsafe-id: ${prefix}-${digits} at ${source}:${line} is beyond the safe integer range; refusing to allocate`);
  };
  baseRows.forEach((line, index) => {
    const digits = idDigits(line, prefix);
    if (digits !== null) record(digits, `base ${commit}`, index + 1);
  });
  for (const line of added.lines) {
    const digits = idDigits(line.text, prefix);
    if (digits !== null) record(digits, `PR #${line.pr} (${line.headRef}@${line.headSha})`, line.line);
  }
  const counts = new Map<number, number>();
  let maximum = 0;
  for (const entry of ids) {
    counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
    maximum = Math.max(maximum, entry.id);
  }
  const collisions = [...counts].filter(([, count]) => count > 1).map(([id]) => id).sort((a, b) => a - b);
  if (unsafe.length === 0 && !Number.isSafeInteger(maximum + 1)) unsafe.push(`unsafe-id: the ${prefix} id after ${maximum} is beyond the safe integer range; refusing to allocate`);
  const readErrors = added.pulls.flatMap((pull) => pull.error === null ? [] : [`PR #${pull.pr}: ${pull.error}`]);
  const allocatable = added.complete && collisions.length === 0 && unsafe.length === 0;
  return { contract: NEXT_ID_CONTRACT, complete: allocatable, baseSha: commit, nextId: allocatable ? maximum + 1 : null, ids, collisions, errors: [...readErrors, ...unsafe] };
}
