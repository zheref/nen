// src/pr/ledger.ts -- an effort's ledger slice as ONE pull request comment
// (zheref/nen#510, with #512 folded in): the shape, the comment it renders to,
// the parse that reads it back, and the gh calls that find, post and edit it.
//
// WHY. Every record of how an effort was delivered -- its phases, its spend,
// its review findings, its evidence -- lived only on the machine that ran it.
// A morning reviewer, a second machine or a fresh clone resuming a parked
// effort had nothing durable to read. The slice puts that record on the PR,
// where the PR's own access rules hold it.
//
// THE SHAPE, `nen.pr.ledger/v1`. { contract, effort, repo, pr, head, phases[]
// (the phase ledger's entries, verbatim), usage { entries, totals[] } (the
// usage ledger's totals per surface and model), findings { schema { id,
// sha256 }, document } | null (the caller's findings file, validated against
// the caller's schema before anything is posted), proof[] { path, sha256,
// bytes } }. No posting instant: two posts of the same facts are the same
// bytes, so the second is `unchanged` (AC-3).
//
// THE COMMENT. Line 1 is the marker `<!-- nen:ledger effort=<encoded id>
// sha256=<digest> -->`; the digest is of the fenced JSON text, so a comment
// edited by hand after it was posted reads as `could-not-read` (edited), by
// name. A one-line summary follows, then the document in a ```json fence
// inside a collapsed <details> block (zheref/hatsu PR-review readability): the
// reader keys on the fence, never the wrapper, so a slice posted before the
// wrapper still reads, and a pre-wrapper nen reads this one.
//
// WHOSE COMMENT IS READ (SEC-15). Only one the AUTHENTICATED login wrote AND
// that nobody else edited (GitHub's `editor`): a marked comment by anyone
// else, or edited by anyone else, is counted (`foreign`) and never parsed as
// the record (AC-7). The digest is unkeyed, so it catches an accidental edit;
// the editor check is what refuses a deliberate one. Read-back text is data -- it is parsed as JSON and checked
// against the contract, never executed or rendered.

import { LEGACY_STATE_IDS } from "../schema/legacy-state-ids.js";
import { createHash } from "node:crypto";
import { GH, outputLines, type Seams } from "../seam/exec.js";
import type { Target } from "../github/target.js";
import { encodeEffortId } from "../ledger/effort.js";
import type { PhaseEntry } from "../phase/ledger.js";
import type { UsageTotal } from "../usage/command.js";

export const PR_LEDGER_CONTRACT = "nen.pr.ledger/v1";
/** GitHub's limit on an issue or pull request comment body, in characters. */
export const GITHUB_COMMENT_LIMIT = 65_536;
const SHA256 = /^[0-9a-f]{64}$/;
const HEAD = /^[0-9a-f]{40}$/i;

export interface ProofEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** KEY ORDER IS THE CONTRACT. */
export interface LedgerSlice {
  readonly contract: typeof PR_LEDGER_CONTRACT;
  readonly effort: string;
  readonly repo: string;
  readonly pr: number;
  readonly head: string;
  readonly phases: readonly PhaseEntry[];
  readonly usage: { readonly entries: number; readonly totals: readonly UsageTotal[] };
  readonly findings: { readonly schema: { readonly id: string | null; readonly sha256: string }; readonly document: unknown } | null;
  readonly proof: readonly ProofEntry[];
}

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The marker's prefix for one effort; the digest follows it. */
export function markerPrefix(effort: string): string {
  return `<!-- nen:ledger effort=${encodeEffortId(effort)} `;
}

/** Any nen ledger marker, of any effort. */
const ANY_MARKER = /^<!-- nen:ledger effort=(\S+) sha256=([0-9a-f]{64}) -->$/;

/**
 * The caller schema's `$id` as text the one-line summary can carry inertly: the summary sits
 * outside the fence and the digest, so a newline, a control character or a backtick there could
 * open a fence, close the <details> block or render the caller's text as the poster's prose
 * (hanten F1 on the collapse, SEC-7). Each such character becomes a space.
 */
export function inertSummaryText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029`]/gu, " ");
}

/** The whole comment body for `slice`. */
export function renderComment(slice: LedgerSlice): string {
  const json = JSON.stringify(slice, null, 2);
  const findings = slice.findings === null ? "no findings recorded" : `findings validated against ${slice.findings.schema.id === null ? "the caller's schema" : `\`${inertSummaryText(slice.findings.schema.id)}\``}`;
  return [
    `${markerPrefix(slice.effort)}sha256=${sha256Hex(json)} -->`,
    `**nen ledger** · effort \`${slice.effort}\` · head \`${slice.head.slice(0, 12)}\` · ${slice.phases.length} phase entr${slice.phases.length === 1 ? "y" : "ies"} · ${findings} · ${slice.proof.length} proof file(s)`,
    "",
    "<details><summary>Ledger slice — machine-read by <code>nen pr ledger read</code>; do not edit</summary>",
    "",
    "```json",
    json,
    "```",
    "",
    "</details>",
    "",
  ].join("\n");
}

export type ParsedComment = { readonly ok: true; readonly slice: LedgerSlice } | { readonly ok: false; readonly reason: string };

/** True when `body` carries a ledger marker for `effort` on its first line. */
export function isMarkedFor(body: string, effort: string): boolean {
  return (body.split("\n", 1)[0] ?? "").startsWith(markerPrefix(effort));
}

/** Parse a marked comment back into its slice, or name why it is not one. */
export function parseComment(body: string, effort: string, repo: string, pr: number): ParsedComment {
  const text = body.replace(/\r\n/g, "\n");
  const first = text.split("\n", 1)[0] ?? "";
  const marker = ANY_MARKER.exec(first);
  if (marker === null) return { ok: false, reason: "the marker line is malformed" };
  if (marker[1] !== encodeEffortId(effort)) return { ok: false, reason: `the marker names effort '${marker[1]}'` };
  // The fence is looked for only after the marker and summary lines, so nothing in the
  // summary can move where the document is read from (hanten F1 on the collapse).
  const summaryEnd = text.indexOf("\n", first.length + 1);
  const open = summaryEnd === -1 ? -1 : text.indexOf("\n```json\n", summaryEnd);
  const close = text.lastIndexOf("\n```");
  if (open === -1 || close <= open) return { ok: false, reason: "no ```json fence holds the document" };
  const json = text.slice(open + "\n```json\n".length, close);
  if (sha256Hex(json) !== marker[2]) return { ok: false, reason: "edited: the document's sha256 is not the one the marker recorded" };
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    return { ok: false, reason: `the document is not JSON (${error instanceof Error ? error.message : String(error)})` };
  }
  const problem = sliceProblem(value, effort, repo, pr);
  return problem === null
    ? { ok: true, slice: { ...(value as LedgerSlice), contract: PR_LEDGER_CONTRACT } }
    : { ok: false, reason: problem };
}

/** Why `value` is not this effort's `nen.pr.ledger/v1` slice on this PR, or null. */
export function sliceProblem(value: unknown, effort: string, repo: string, pr: number): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "the document is not a JSON object";
  const doc = value as Record<string, unknown>;
  // Already-posted recovery snapshots stay readable. Their original bytes were
  // checked against the comment digest before the restored slice is normalised.
  if (doc["contract"] !== PR_LEDGER_CONTRACT && doc["contract"] !== LEGACY_STATE_IDS.prLedger) return `contract is ${JSON.stringify(doc["contract"])}, not ${PR_LEDGER_CONTRACT}`;
  if (doc["effort"] !== effort) return `effort is ${JSON.stringify(doc["effort"])}, not '${effort}'`;
  if (typeof doc["repo"] !== "string" || doc["repo"].toLowerCase() !== repo.toLowerCase()) return `repo is ${JSON.stringify(doc["repo"])}, not ${repo}`;
  if (doc["pr"] !== pr) return `pr is ${JSON.stringify(doc["pr"])}, not ${pr}`;
  if (typeof doc["head"] !== "string" || !HEAD.test(doc["head"])) return "head is not a 40-hex commit";
  const phases = doc["phases"];
  if (!Array.isArray(phases)) return "phases is not an array";
  for (const [index, entry] of phases.entries()) {
    const row = entry as Record<string, unknown> | null;
    if (typeof row !== "object" || row === null) return `phases[${index}] is not an object`;
    if (typeof row["phase"] !== "string" || row["phase"] === "") return `phases[${index}].phase is not a phase name`;
    if (typeof row["startedAt"] !== "string" || Number.isNaN(Date.parse(row["startedAt"]))) return `phases[${index}].startedAt is not an instant`;
    if (row["endedAt"] !== null && (typeof row["endedAt"] !== "string" || Number.isNaN(Date.parse(row["endedAt"])))) return `phases[${index}].endedAt is neither an instant nor null`;
  }
  const usage = doc["usage"] as Record<string, unknown> | null;
  if (typeof usage !== "object" || usage === null || typeof usage["entries"] !== "number" || !Array.isArray(usage["totals"])) return "usage is not { entries, totals[] }";
  const findings = doc["findings"] as Record<string, unknown> | null;
  if (findings !== null) {
    const schema = (typeof findings === "object" ? findings["schema"] : undefined) as Record<string, unknown> | undefined;
    if (typeof findings !== "object" || typeof schema !== "object" || schema === null || typeof schema["sha256"] !== "string" || !SHA256.test(schema["sha256"]) || !Object.hasOwn(findings, "document")) {
      return "findings is neither null nor { schema { id, sha256 }, document }";
    }
  }
  const proof = doc["proof"];
  if (!Array.isArray(proof)) return "proof is not an array";
  for (const [index, entry] of proof.entries()) {
    const row = entry as Record<string, unknown> | null;
    if (typeof row !== "object" || row === null || typeof row["path"] !== "string" || typeof row["sha256"] !== "string" || !SHA256.test(row["sha256"]) || typeof row["bytes"] !== "number") {
      return `proof[${index}] is not { path, sha256, bytes }`;
    }
  }
  return null;
}

// ── GitHub ──────────────────────────────────────────────────────────────────

export class LedgerReadError extends Error {}

function ghJson(seams: Seams, args: readonly string[], what: string): unknown {
  const result = seams.run(GH, [...args]);
  if (result.spawnFailed) throw new LedgerReadError(`gh could not be started to read ${what}.`);
  if (result.code !== 0) throw new LedgerReadError(`could not read ${what}: ${outputLines(result.stderr).join(" ") || `gh exit ${result.code}`}.`);
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch {
    throw new LedgerReadError(`could not read ${what}: gh answered with text that is not JSON.`);
  }
}

/**
 * The authenticated login -- the only author whose marked comment is the
 * record. An Actions installation token cannot read `user`; the caller there
 * names its own login with --login (Nobunaga on #518).
 */
export function readLogin(seams: Seams): string {
  let user: { login?: unknown } | null;
  try {
    user = ghJson(seams, ["api", "user"], "the authenticated login") as { login?: unknown } | null;
  } catch (error) {
    throw new LedgerReadError(`${error instanceof Error ? error.message : String(error)} A token that cannot read 'user' (an Actions installation token) names its own login with --login <name>.`);
  }
  if (typeof user?.login !== "string" || user.login === "") throw new LedgerReadError("could not read the authenticated login: gh's answer names none.");
  return user.login;
}

/** The PR's current head commit; a number that is not a pull request is a read error. */
export function readPrHead(seams: Seams, target: Target, pr: number): string {
  const raw = ghJson(seams, ["api", `repos/${target.slug}/pulls/${pr}`], `${target.slug}#${pr}`) as { number?: unknown; head?: { sha?: unknown } } | null;
  if (raw?.number !== pr || typeof raw.head?.sha !== "string" || !HEAD.test(raw.head.sha)) throw new LedgerReadError(`could not read ${target.slug}#${pr}: the answer is not that pull request's head.`);
  return raw.head.sha;
}

export interface PrComment {
  readonly id: number;
  /** The comment's author. */
  readonly login: string;
  /** Who last edited it, or null when nobody has (GitHub's `editor`). */
  readonly editor: string | null;
  readonly body: string;
  readonly url: string;
}

/**
 * The GraphQL read of a PR's conversation comments: the REST list names the
 * AUTHOR only, and anyone with write access may edit another user's comment
 * (Feitan on #518, SEC-7), so the EDITOR is read too.
 */
export const COMMENTS_QUERY = "query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){comments(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{databaseId url body author{login} editor{login}}}}}}";

/**
 * One page's argv; `after` is the previous page's end cursor. owner and name go
 * as raw strings (`-f`): gh's typed `-F` would send an all-digit owner or
 * repository name -- legal on GitHub -- as an Int (Nobunaga delta on #518).
 */
export function commentsArgv(target: Target, pr: number, after: string | null): readonly string[] {
  return ["api", "graphql", "-f", `query=${COMMENTS_QUERY}`, "-f", `owner=${target.owner}`, "-f", `name=${target.repo}`, "-F", `number=${pr}`, ...(after === null ? [] : ["-f", `after=${after}`])];
}

/** Every conversation comment on the PR, with author and editor, page by page to the end. A failed page is a read error. */
export function listComments(seams: Seams, target: Target, pr: number, maxPages = 100): readonly PrComment[] {
  const comments: PrComment[] = [];
  let after: string | null = null;
  for (let page = 1; page <= maxPages; page += 1) {
    const raw = ghJson(seams, commentsArgv(target, pr, after), `${target.slug}#${pr}'s comments (page ${page})`) as {
      data?: { repository?: { pullRequest?: { comments?: { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown }; nodes?: unknown } } | null } | null };
    } | null;
    const connection = raw?.data?.repository?.pullRequest?.comments;
    if (connection === undefined || !Array.isArray(connection.nodes)) throw new LedgerReadError(`could not read ${target.slug}#${pr}'s comments: page ${page} is not a comment list (is it a pull request?).`);
    for (const node of connection.nodes as Record<string, unknown>[]) {
      const login = (node["author"] as { login?: unknown } | null)?.login;
      const editor = (node["editor"] as { login?: unknown } | null)?.login;
      if (typeof node["databaseId"] !== "number" || typeof node["body"] !== "string" || typeof login !== "string") continue;
      comments.push({ id: node["databaseId"], login, editor: typeof editor === "string" ? editor : null, body: node["body"], url: typeof node["url"] === "string" ? node["url"] : "" });
    }
    if (connection.pageInfo?.hasNextPage !== true) return comments;
    if (typeof connection.pageInfo.endCursor !== "string") throw new LedgerReadError(`could not read ${target.slug}#${pr}'s comments: page ${page} names no cursor for the next.`);
    after = connection.pageInfo.endCursor;
  }
  throw new LedgerReadError(`${target.slug}#${pr} has more than ${maxPages * 100} comments; nen stopped rather than read a partial list as the whole.`);
}

/** True when `login` authored the comment AND nobody else edited it -- the only comment that is the record. */
export function isOwn(comment: PrComment, login: string): boolean {
  return comment.login === login && (comment.editor === null || comment.editor === login);
}

/** The argv of a post (new comment) or an edit (the existing one); the body travels on stdin as `{ "body": ... }`. */
export function writeArgv(target: Target, pr: number, existing: number | null): readonly string[] {
  return existing === null
    ? ["api", "-X", "POST", `repos/${target.slug}/issues/${pr}/comments`, "--input", "-"]
    : ["api", "-X", "PATCH", `repos/${target.slug}/issues/comments/${existing}`, "--input", "-"];
}

/** Post or edit; the comment's URL. A refused write is a LedgerReadError carrying gh's words. */
export function writeComment(seams: Seams, target: Target, pr: number, existing: number | null, body: string): string {
  const result = seams.run(GH, [...writeArgv(target, pr, existing)], { stdin: JSON.stringify({ body }) });
  if (result.spawnFailed) throw new LedgerReadError("gh could not be started to write the ledger comment; nothing was written.");
  if (result.code !== 0) throw new LedgerReadError(`gh refused the ledger comment: ${outputLines(result.stderr).join(" ") || `exit ${result.code}`}.`);
  try {
    const url = (JSON.parse(result.stdout) as { html_url?: unknown }).html_url;
    return typeof url === "string" ? url : "";
  } catch {
    return "";
  }
}

/** Delete one comment this login owns; a refused delete is a LedgerReadError carrying gh's words. */
export function deleteComment(seams: Seams, target: Target, id: number): void {
  const result = seams.run(GH, ["api", "-X", "DELETE", `repos/${target.slug}/issues/comments/${id}`]);
  if (result.spawnFailed) throw new LedgerReadError(`gh could not be started to delete comment ${id}.`);
  if (result.code !== 0) throw new LedgerReadError(`gh refused to delete comment ${id}: ${outputLines(result.stderr).join(" ") || `exit ${result.code}`}.`);
}

// ── Multipart transport ─────────────────────────────────────────────────────
//
// LINE ENDINGS ARE NORMALISED BEFORE ANY MARKER IS MATCHED (Copilot on #614):
// GitHub may hand a comment back CRLF-converted, and the single-comment parse
// above already tolerates that. The index and every part are matched on LF, and
// the decoded content is untouched by it -- it is base64, which carries no
// newline of its own.

/** The first line of a multipart index for `effort`, newline included. */
function multipartMarker(effort: string): string {
  return `${markerPrefix(effort)}multipart -->\n`;
}

/** The marker line of one part, newline included. */
function partMarker(effort: string, digest: string, part: number): string {
  return `<!-- nen:ledger-part effort=${encodeEffortId(effort)} sha256=${digest} part=${part} -->\n`;
}

function lf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export interface MultipartIndex {
  readonly digest: string;
  readonly urls: readonly string[];
}

/**
 * The index `body` carries for `effort`, or null when `body` is not a multipart
 * index at all. An index that IS one but does not parse -- not JSON, not an
 * object, a digest that is not a 64-hex string (an object there used to escape
 * as a TypeError, Copilot on #614), no URLs, a non-string or repeated URL -- is
 * a LedgerReadError naming it malformed, never any other throw.
 */
export function parseMultipartIndex(body: string, effort: string): MultipartIndex | null {
  const text = lf(body);
  if (!text.startsWith(multipartMarker(effort))) return null;
  const malformed = (): LedgerReadError => new LedgerReadError("multipart index is malformed");
  let index: unknown;
  try { index = JSON.parse(text.slice(text.indexOf("\n") + 1)); }
  catch { throw malformed(); }
  if (index === null || typeof index !== "object" || Array.isArray(index)) throw malformed();
  const { digest, urls } = index as { digest?: unknown; urls?: unknown };
  if (typeof digest !== "string" || !SHA256.test(digest)) throw malformed();
  if (!Array.isArray(urls) || urls.length === 0 || urls.some((url): boolean => typeof url !== "string") || new Set(urls).size !== urls.length) throw malformed();
  return { digest, urls: urls as string[] };
}

/** Content-addressed chunks: only the active index makes a part current. */
export function ledgerParts(body: string, effort: string): readonly string[] {
  const digest = sha256Hex(body);
  const chunks = body.match(/[\s\S]{1,10000}/gu) ?? [];
  return chunks.map((chunk, i) => `${partMarker(effort, digest, i + 1)}${Buffer.from(chunk, "utf8").toString("base64")}`);
}

export function ledgerIndex(body: string, effort: string, urls: readonly string[]): string {
  return `${multipartMarker(effort)}${JSON.stringify({ digest: sha256Hex(body), urls })}`;
}

export function assembleLedger(body: string, effort: string, comments: readonly PrComment[], login: string): string {
  const index = parseMultipartIndex(body, effort);
  if (index === null) return body;
  const chunks = index.urls.map((url, i) => {
    const part = comments.find((comment): boolean => comment.url === url);
    if (!part || !isOwn(part, login)) throw new LedgerReadError(`part ${i + 1} (${url}) is missing or foreign`);
    const prefix = partMarker(effort, index.digest, i + 1);
    const text = lf(part.body);
    if (!text.startsWith(prefix)) throw new LedgerReadError(`part ${i + 1} (${url}) has an edited marker`);
    const payload = text.slice(prefix.length).trim();
    const decoded = Buffer.from(payload, "base64");
    if (decoded.toString("base64") !== payload) throw new LedgerReadError(`part ${i + 1} (${url}) has malformed encoding`);
    return decoded.toString("utf8");
  });
  const joined = chunks.join("");
  if (sha256Hex(joined) !== index.digest) throw new LedgerReadError(`multipart parts ${index.urls.join(", ")} fail the recorded digest`);
  return joined;
}

/**
 * The part comments a PREVIOUS index named that this login still owns -- what a
 * new publication supersedes and may reclaim. Every re-publication adds fresh
 * parts, and `listComments` reads at most 10,000 comments, so a record left to
 * accumulate its history would one day make itself unreadable (Copilot on #614).
 * A body that is not an index, or a malformed one, names nothing: nothing there
 * is proven to be ours. Only a comment that carries this effort's part marker
 * qualifies -- a URL an index named that points at anything else is left alone.
 */
export function supersededParts(previousBody: string, effort: string, comments: readonly PrComment[], login: string): readonly PrComment[] {
  let index: MultipartIndex | null;
  try { index = parseMultipartIndex(previousBody, effort); }
  catch { return []; }
  if (index === null) return [];
  const anyPart = `<!-- nen:ledger-part effort=${encodeEffortId(effort)} `;
  return index.urls.flatMap((url): PrComment[] => {
    const part = comments.find((comment): boolean => comment.url === url);
    return part !== undefined && isOwn(part, login) && lf(part.body).startsWith(anyPart) ? [part] : [];
  });
}
