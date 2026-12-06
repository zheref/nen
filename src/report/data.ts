// src/report/data.ts -- the one document `nen report data` assembles: what an
// effort's branch contains, as facts, with nothing decided about them.
//
// IT READS AND NEVER WRITES. Not "writes only with a flag" -- there is no write
// path in this module at all, which is what lets a caller poll it (izanami
// classifies it read-only) and what makes it safe to run in the middle of a
// build. Every path it opens is one the caller named or one the repository's own
// declaration named; it creates no directory and touches no ref.
//
// EVERY ABSENCE IS `null`, AND `null` IS NEVER A FAILURE. Four of this
// document's fields describe things that legitimately are not there yet -- a
// repository with no coverage report, no build proof, no recorded stop, no tier
// table -- and a report verb that refused on any of them would be a report you
// could only run at the end. So an absent artifact is `null` and an absent tier
// is `null`, in a document whose shape does not otherwise change. What is NOT
// folded into a null is a git command that FAILS: an unresolvable `--base` is a
// refusal naming the ref (../wc/classify.ts's own rule -- "not checked" must
// never render as "clean"), because a commit list computed from a ref that does
// not exist is a confident wrong answer rather than an empty one.
//
// THE COVERAGE READ IS A READ OF A REPORT ALREADY ON DISK, and that is the whole
// difference between this and `nen shu coverage`, which RUNS the lane's coverage
// verb and then parses what the run produced. Both end in ../shu/coverage/parse
// .ts -- one parser, five formats, no second opinion about what an lcov file
// says -- and this one spawns nothing: it asks the declaration which file the
// coverage verb writes, and reads it if it is there. A stale report is possible
// and is the caller's to know about (`generatedAt` is this document's instant,
// not the report's); `nen shu coverage` is the verb that guarantees freshness by
// producing it.
//
// `repo` IS THE PROJECT'S `owner/name`, FROM `origin`, AND NEVER A PATH
// (zheref/nen#258). It used to be the checkout's directory name -- which in a
// git worktree is the worktree's (`quirky-chatterjee-88d5f6`), not the
// project's, so every caller overrode it by hand with `nen repo resolve
// --from`. It is now the hosted origin remote read as `owner/name`, spelled as
// the registry records it when listed (`repo resolve --from` refuses an
// unlisted origin; this field does not). No readable origin is `null` with the reason -- never the directory name
// back again, which is the wrong answer this field used to give. And never a
// path: this document is pasted into pull requests, and an absolute path
// carries the developer's account name and directory layout out of the machine
// that ran it (the leak ../shu/coverage.ts's `relativiseName` closes).

import { LEGACY_STATE_IDS } from "../schema/legacy-state-ids.js";
import { join } from "node:path";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { VerbUsageError } from "../cli/command.js";
import { containedPath } from "../repo/contain.js";
import { PROOF_CONTRACT, proofRelativePath } from "../shu/proof.js";
import { parseMarker } from "../stop/marker.js";
import { idleWait, PHASE_CONTRACT } from "../phase/ledger.js";
import { commonDirOrNull, EFFORT_COMMON_SEGMENTS, type EffortFamily } from "../ledger/home.js";
import { EFFORT_WORKTREE_LEGACY } from "../ledger/roots.js";
import { SESSION_CONTRACT, isSessionEntry, readSessionLedgerText, type SessionEntry } from "../session/ledger.js";
import { USAGE_CONTRACT } from "../usage/ledger.js";
import { openDeclaration } from "../shu/declaration.js";
import { formatNamedBy, readReport } from "../shu/coverage/parse.js";
import type { CoverageMeasure, CoverageTarget } from "../shu/coverage/shape.js";
import { GIT, normalizeEol, outputLines, type Seams } from "../seam/exec.js";
import { rawLines } from "../seam/lines.js";
import { exactPathProblem, matchesPattern } from "./patterns.js";
import { plainLine } from "../cli/plain.js";
import { ownerNameFromRemote, resolveToken } from "../repo/resolve.js";
import { loadRepoRegistry } from "../schema/repos.js";

export const DATA_CONTRACT = "nen.report.data/v1";

export interface ReportCommit {
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  /** Author date, ISO 8601 with offset, exactly as git prints `%aI`. */
  readonly date: string;
}

export interface ReportFile {
  /**
   * The path as of HEAD. For a rename or a copy this is the DESTINATION -- the
   * file that exists now -- and the source survives in `status` only as git's
   * similarity score, because this document's `path` is the thing a reader goes
   * and opens.
   */
  readonly path: string;
  /** git's own status token: `M`, `A`, `D`, `R100`, `C085`, … */
  readonly status: string;
  /** The caller's `--tiers` table, or null when it named no tier for this path. */
  readonly tier: string | null;
}

/**
 * ONE EVIDENCE ROW -- the shape this field will carry, declared now and produced
 * by nobody yet. See `evidenceRows()`.
 */
export interface ReportEvidence {
  readonly suite: string;
  readonly scene: string;
  readonly path: string;
  readonly status: string;
}

export interface ReportCoverage {
  readonly lane: string;
  /** The parser that read it (`lcov`, `istanbul-summary`, …). */
  readonly format: string;
  /** Repo-relative, as the declaration wrote it. */
  readonly path: string;
  readonly total: CoverageMeasure;
  readonly targets: readonly CoverageTarget[];
}

/** KEY ORDER IS THE CONTRACT; ./data.test.ts pins it. */
export interface ReportPhase {
  readonly effort: string;
  readonly phase: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly durationMs: number | null;
  readonly exitCode: number | null;
  readonly surface: string | null;
  readonly model: string | null;
  /** The entry's free-text line. Was dropped from this row until v0.13 (zheref/nen#227). */
  readonly note: string | null;
  /** The `nen shu` steps that ran inside the phase, verbatim from the ledger; `[]` when none. */
  readonly steps: readonly ReportPhaseStep[];
  readonly dial: string | null;
  /**
   * What spend counts of this phase: `durationMs`, less an idle wait when
   * there is one; null while the phase is open (zheref/nen#639). Derived at
   * read time by ../phase/ledger.ts's `idleWait`, never stored in the ledger.
   */
  readonly countedMs: number | null;
  /**
   * The untimed wait left out of `countedMs` -- above zero only for a wait
   * phase (`readiness`) whose untimed time sums to over 60 minutes; null while
   * the phase is open.
   */
  readonly idleWaitMs: number | null;
}

export interface ReportPhaseStep {
  readonly verb: string;
  readonly argv: string;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly stalled: boolean;
}

export interface ReportData {
  readonly contract: string;
  /** `owner/name` from the origin remote, or null (the reason is on stderr). */
  readonly repo: string | null;
  /** null means a detached HEAD -- this checkout is not on a branch. */
  readonly branch: string | null;
  readonly base: string;
  readonly generatedAt: string;
  readonly commits: readonly ReportCommit[];
  readonly files: readonly ReportFile[];
  readonly evidence: readonly ReportEvidence[];
  readonly coverage: ReportCoverage | null;
  /** `.nen/proof/<lane>.json`, verbatim, or null. */
  readonly proof: unknown;
  /**
   * Every phase ENTRY from every `.nen/phases/<effort>.json` ledger `nen
   * phase` wrote, flattened with its `effort`, in filename then entry order
   * (zheref/nen#216). Empty when the directory is absent. A file that does not
   * carry the ledger contract is skipped with a warning, never rendered as a
   * timing it did not read.
   */
  readonly phases: readonly ReportPhase[];
  /** `.nen/last-stop.json`, verbatim, or null. */
  readonly lastStop: unknown;
  /**
   * Every usage ENTRY from every `.nen/usage/<effort>.json` ledger `nen usage
   * record` wrote, flattened with its `effort`, in filename then entry order
   * (zheref/nen#227). APPENDED AT THE END of the v0.12 key order, after
   * `lastStop` -- ../report/command.ts appends `objects` after it -- so a
   * consumer reading the earlier keys reads the same document it always did.
   * Empty when the directory is absent; a file that does not carry the ledger
   * contract is skipped with a warning, never rendered as a spend it did not
   * read.
   */
  readonly usage: readonly ReportUsage[];
  /** Caller-reported session identities, filename then entry order. */
  readonly sessions: readonly ReportSession[];
}

export interface ReportSession extends SessionEntry {
  readonly effort: string;
}

/** KEY ORDER IS THE CONTRACT; ./data.test.ts pins it. */
export interface ReportUsage {
  readonly effort: string;
  readonly recordedAt: string;
  readonly surface: string;
  readonly model: string | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly minutes: number | null;
  readonly source: string | null;
  readonly note: string | null;
  readonly notReported: boolean;
  readonly dial: string | null;
}

export interface DataOptions {
  readonly base: string;
  /** `--tiers <file>`'s parsed table, or null when the flag was not given. */
  readonly tiers: TierTable | null;
  /** `--lane`, or the declaration's `defaultLane`, or null. */
  readonly lane: string | null;
  /** `--effort <id>`...: keep only these efforts' ledger rows; null (or absent) keeps every effort's. */
  readonly efforts?: readonly string[] | null;
}

/** `{ "<tier>": ["<prefix or glob>", …] }`, in the file's own key order. */
export type TierTable = ReadonlyMap<string, readonly string[]>;

// ── git ─────────────────────────────────────────────────────────────────────

/**
 * A UNIT SEPARATOR, NOT A TAB OR A PIPE. `git log --format` puts whatever the
 * commit says into `%s` and `%an`, and both can legitimately contain a tab, a
 * pipe or any other printable character somebody picked as a delimiter -- so a
 * subject with a tab in it would silently move the author into the date column.
 * `%x1f` is the ASCII field separator; git emits it literally and a commit
 * message cannot contain one, because git strips control characters from the
 * subject line it stores.
 */
const FIELD = "\u001f";
const LOG_FORMAT = `%H${FIELD}%s${FIELD}%an${FIELD}%aI`;

function git(seams: Seams, root: string, args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const result = seams.run(GIT, [...args], { cwd: root });
  return {
    code: result.spawnFailed ? -1 : result.code,
    stdout: result.stdout,
    stderr: result.spawnFailed ? result.stderr : outputLines(result.stderr).join(" ") || `exit ${result.code}`,
  };
}

/**
 * The branch this checkout is on, or null for a detached HEAD.
 *
 * A FAILURE HERE IS NOT A REFUSAL, and this is the one place in the module where
 * that is true: `git symbolic-ref` fails for exactly one ordinary reason -- HEAD
 * is detached -- and a report that refused to describe a detached checkout would
 * be refusing to describe the state a bisect, a tag build and a CI checkout are
 * all in. The refusals that matter (this is not a repository at all; `--base`
 * does not resolve) are raised by the two reads below, both of which run against
 * the same directory moments later.
 */
export function readBranch(seams: Seams, root: string): string | null {
  const result = git(seams, root, ["symbolic-ref", "--short", "HEAD"]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/**
 * `owner/name` from a hosted origin remote, spelled as the registry records
 * it when listed, or null with the reason.
 *
 * NOT A REFUSAL: a checkout with no origin (a fresh `git init`, a scratch
 * clone) is still a branch with commits on it, and the rest of the document is
 * true of it. The registry only SPELLS the answer -- the casing
 * `nen/repos.json` records -- and is never required: a repository it does not
 * list still has an owner and a name.
 */
export function readRepoSlug(seams: Seams, root: string, warn: (line: string) => void): string | null {
  const result = git(seams, root, ["remote", "get-url", "origin"]);
  if (result.code !== 0) {
    warn(`repo: this checkout has no readable 'origin' remote (${result.stderr}), so its owner/name is not known; reported as null, never as the directory's name.`);
    return null;
  }
  const url = outputLines(result.stdout)[0] ?? "";
  if (!isHostedRemote(url)) {
    warn("repo: this checkout's 'origin' is not a hosted remote (a 'user@host:' or 'scheme://host/' URL) -- a local path or file:// clone names a directory, not a project; reported as null.");
    return null;
  }
  const slug = ownerNameFromRemote(url);
  if (slug === null) {
    warn("repo: this checkout's 'origin' does not read as an owner/name repository; reported as null.");
    return null;
  }
  try {
    const recorded = resolveToken(loadRepoRegistry(root), slug);
    const only = recorded.length === 1 ? recorded[0] : undefined;
    if (only !== undefined && only.repo.toLowerCase() === slug.toLowerCase()) return only.repo;
  } catch {
    // No registry, a malformed one, or one that does not list this repository:
    // the origin's own spelling is the answer.
  }
  return slug;
}

/**
 * WHETHER AN ORIGIN NAMES A HOSTED PROJECT AT ALL (Nobunaga N4).
 * `ownerNameFromRemote` reads the last two path segments of anything, so a
 * clone of `/Users/me/src/nen` would have been reported as `src/nen` -- a
 * project nobody has. Only two shapes name a host: scp-style `user@host:path`
 * and `scheme://host/path` with a non-empty host, `file://` excepted (its host
 * is this machine's file system). Credentials in the URL are never printed.
 */
export function isHostedRemote(url: string): boolean {
  const trimmed = url.trim();
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)\//.exec(trimmed);
  if (scheme !== null) {
    const host = (scheme[2] ?? "").replace(/^[^@]*@/, "");
    return (scheme[1] ?? "").toLowerCase() !== "file" && host !== "";
  }
  return /^[^@\s/:]+@[^:\s/]+:[^\s]/.test(trimmed);
}

/**
 * `--base` resolved to a commit, or a refusal naming it.
 *
 * EXIT 2, NOT 1. A ref that does not resolve is a mistyped flag: no retry fixes
 * it, and the two reads that follow would each fail with git's own wording about
 * an "unknown revision" that never names the flag it came from.
 */
export function assertBase(seams: Seams, root: string, base: string): void {
  const result = git(seams, root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  if (result.code === 0) return;
  throw new VerbUsageError(
    `--base '${base}' does not resolve to a commit in this repository. It names the ref this branch is measured AGAINST -- the trunk, or the point the effort was cut from -- so 'origin/main' usually needs a 'git fetch' first. Nothing was read: a commit list computed from a ref that is not there would be an empty answer that looks like a checked one.`,
  );
}

/**
 * `git log <base>..HEAD`, newest first, as git orders it.
 *
 * NOT A `VerbUsageError`. `--base` is already known to resolve (`assertBase`
 * runs first) -- a failure here is git itself refusing ('not a git
 * repository', a corrupt object), never a mistyped flag, so it is a plain
 * `Error` and falls to `runFamily`'s "anything else is exit 1", matching this
 * family's own documented contract (`command.ts`'s `USAGE`, docs/USAGE.md).
 */
export function readCommits(seams: Seams, root: string, base: string): readonly ReportCommit[] {
  const result = git(seams, root, ["log", `${base}..HEAD`, `--format=${LOG_FORMAT}`]);
  if (result.code !== 0) {
    throw new Error(
      `could not read the commits on this branch ('git log ${base}..HEAD' failed: ${result.stderr}). Refusing to report an empty commit list, which would read as a branch with nothing on it.`,
    );
  }
  return rawLines(result.stdout).map((line): ReportCommit => {
    const [sha = "", subject = "", author = "", date = ""] = line.split(FIELD);
    return { sha, subject, author, date };
  });
}

/**
 * `git diff --name-status <base>...HEAD` -- THREE DOTS.
 *
 * The three-dot form diffs against the MERGE BASE, so a trunk that has moved on
 * since the branch was cut does not show up as this effort's changes. That is
 * the same set a pull request shows, which is the set a report about a pull
 * request is describing.
 *
 * NOT A `VerbUsageError`, for the same reason as `readCommits` above: `--base`
 * is already known to resolve, so a failure here is git itself refusing, not a
 * mistyped flag, and falls to `runFamily`'s "anything else is exit 1".
 */
export function readFiles(
  seams: Seams,
  root: string,
  base: string,
  tiers: TierTable | null,
): readonly ReportFile[] {
  const result = git(seams, root, ["diff", "--name-status", `${base}...HEAD`]);
  if (result.code !== 0) {
    throw new Error(
      `could not read the changed files ('git diff --name-status ${base}...HEAD' failed: ${result.stderr}). Refusing to report an empty file list, which would read as a branch that changed nothing.`,
    );
  }
  return rawLines(result.stdout).map((line): ReportFile => {
    // A rename/copy row is `R100\t<old>\t<new>`; every other row is
    // `<status>\t<path>`. The LAST field is the path as of HEAD either way,
    // which is what makes one expression right for both.
    const fields = line.split("\t");
    const status = (fields[0] ?? "").trim();
    const path = (fields.at(-1) ?? "").trim();
    return { path, status, tier: tierOf(path, tiers) };
  });
}

// ── tiers ───────────────────────────────────────────────────────────────────

/**
 * `--tiers <file>`, validated at the read seam.
 *
 * THE FILE'S KEY ORDER IS THE PRECEDENCE, and the first tier whose patterns
 * match a path wins. That is a decision the CALLER makes by writing the file in
 * an order, rather than one nen makes by sorting or by "most specific first" --
 * "most specific" is a judgement about somebody else's layout, and a report verb
 * does not make judgements.
 */
export function parseTiers(document: unknown, display: string): TierTable {
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    throw new VerbUsageError(
      `'${display}' is not a tier table. It is a JSON object mapping a tier name to its paths: { "<tier>": ["<path prefix or glob>", …] }.`,
    );
  }
  const table = new Map<string, readonly string[]>();
  for (const [tier, patterns] of Object.entries(document)) {
    if (!Array.isArray(patterns) || patterns.some((entry): boolean => typeof entry !== "string")) {
      throw new VerbUsageError(
        `'${display}': tier '${tier}' is not a list of path patterns. Each tier names an array of strings -- a path prefix ('src/report'), or a glob ('src/**/*.test.ts').`,
      );
    }
    const paths = patterns as readonly string[];
    paths.forEach((pattern, index): void => {
      const problem = exactPathProblem(pattern);
      if (problem !== null) throw new VerbUsageError(`'${display}': tiers[${JSON.stringify(tier)}][${index}] ${problem}`);
    });
    table.set(tier, paths);
  }
  return table;
}

/** The first tier whose patterns claim this path, in the table's own order. */
export function tierOf(path: string, tiers: TierTable | null): string | null {
  if (tiers === null) return null;
  for (const [tier, patterns] of tiers) {
    if (patterns.some((pattern): boolean => matchesPattern(path, pattern))) return tier;
  }
  return null;
}

/**
 * THE PATH GRAMMAR LIVES IN ./patterns.ts NOW, AND IS RE-EXPORTED HERE.
 *
 * It was this module's own until `nen review scopes` grew a second table in the
 * same language (`review.scopes`' path lists, ../review/scopes.ts); a second
 * implementation would be a second grammar the day either widened, and a caller
 * who writes `hooks/**` once expects it to claim the same paths in both files.
 * Re-exported rather than merely moved, so every caller that already spells it
 * `from "./data.js"` goes on reading the one matcher.
 */
export { matchesPattern } from "./patterns.js";

// ── the artifacts under .nen/ and the declaration ───────────────────────────

/**
 * A JSON artifact this verb reports VERBATIM, or null.
 *
 * VERBATIM, AND THEREFORE UNVALIDATED. `.nen/proof/<lane>.json` and
 * `.nen/last-stop.json` are written by the harness around nen (the brief's
 * `rasengan` and `jutaisho`), not by this binary, and this release has no schema
 * for either -- so nen carries what is there rather than inventing a shape to
 * hold it to and refusing a file a later version writes one field differently.
 * A file that is not JSON at all is `null` with the reason on stderr: a report
 * is not the place to fail a run over a marker file.
 */
export function readJsonArtifact(absolute: string, display: string, warn: (line: string) => void, readText: (path: string) => string = (path): string => readFileSync(path, "utf8")): unknown {
  if (!existsSync(absolute)) return null;
  try {
    return JSON.parse(normalizeEol(readText(absolute))) as unknown;
  } catch (error) {
    warn(`${display} is present and is not valid JSON (${error instanceof Error ? error.message : String(error)}); reported as null.`);
    return null;
  }
}

/**
 * A path under `.nen/` for this lane, refused when the lane name escapes it.
 *
 * `--lane ../../etc/passwd` would otherwise address a file outside the tree
 * through a flag whose whole meaning is "a key in this repository's own
 * declaration". Exit 2, naming it.
 */
export function proofPath(root: string, lane: string): string {
  // WHERE A PROOF LIVES IS ../shu/proof.ts's FACT, not this file's. That module
  // writes the file (`nen shu build`) and `nen commit check` reads it; a second
  // spelling of the path here would be a second answer the day it moves. Only
  // the refusal is this verb's own, because it names THIS verb's flag.
  const absolute = containedPath(root, proofRelativePath(lane));
  if (absolute === null) {
    throw new VerbUsageError(
      `--lane '${lane}' resolves outside the repository (the build proof would be read from '${proofRelativePath(lane)}'). A lane is a key in this repository's own declaration, not a path.`,
    );
  }
  return absolute;
}

/**
 * The lane's coverage report, parsed, or null.
 *
 * EVERY REASON THERE IS NOTHING TO REPORT ENDS IN THE SAME `null`, with the
 * reason on stderr: no declaration, no lane, no `coverage` verb, no artifact nen
 * recognises, the file not written yet, or a file that does not parse. They are
 * six different sentences and one answer, because the caller of a REPORT verb
 * asked "what is the coverage" and the honest answer to all six is "there is
 * none to show" -- `nen shu coverage` is the verb that turns each of them into a
 * refusal with a repair, and it is named in every one of these lines.
 */
export function readCoverage(
  root: string,
  lane: string | null,
  warn: (line: string) => void,
): ReportCoverage | null {
  if (lane === null) return null;
  let artifacts: readonly string[];
  try {
    artifacts = declaredArtifacts(root, lane);
  } catch (error) {
    warn(`coverage: ${error instanceof Error ? error.message : String(error)} Reported as null.`);
    return null;
  }
  const declared = artifacts.find((entry): boolean => formatNamedBy(entry) !== null);
  if (declared === undefined) {
    warn(
      `coverage: lane '${lane}' declares no artifact nen recognises as a coverage report, so there is none to read. 'nen shu coverage --repo <path> --lane ${lane}' names the repair.`,
    );
    return null;
  }
  const absolute = containedPath(root, declared);
  if (absolute === null || !existsSync(absolute)) {
    warn(
      `coverage: lane '${lane}' declares '${declared}', which is not there. Run 'nen shu coverage --repo <path> --lane ${lane}' to produce it; reported as null.`,
    );
    return null;
  }
  try {
    const parsed = readReport(absolute, declared);
    return {
      lane,
      format: parsed.format.id,
      path: declared,
      total: parsed.coverage.total,
      targets: parsed.coverage.targets,
    };
  } catch (error) {
    warn(`coverage: ${error instanceof Error ? error.message : String(error)} Reported as null.`);
    return null;
  }
}

/**
 * `project.verbs.<lane>.coverage.artifacts`, read off the declaration's
 * preserved `raw` block.
 *
 * OFF `raw` RATHER THAN OFF A TYPED FIELD, because the schema has no typed
 * field for it: ../schema/contract.ts's `Invocation` closes over what nen
 * EXECUTES (`exe`/`argv`, `steps`, `unsupported`) and preserves everything else
 * verbatim, and ../shu/render.ts reads `artifacts` out of that same `raw` for
 * the executor. Two readers of one key, both narrow, neither guessing: a value
 * that is not an array of strings is not an artifact list, and this one answers
 * "no artifacts" rather than refusing, because ../shu/render.ts is the reader
 * whose job is to refuse it.
 */
export function declaredArtifacts(root: string, lane: string): readonly string[] {
  const project = openDeclaration(root).project;
  const invocation = project.verbs[lane]?.["coverage"];
  if (invocation === undefined) {
    throw new VerbUsageError(`lane '${lane}' declares no 'coverage' verb, so there is no report to read.`);
  }
  const declared = invocation.raw["artifacts"];
  if (!Array.isArray(declared)) return [];
  return declared.filter((entry): entry is string => typeof entry === "string");
}

/**
 * `evidence` IS EMPTY IN THIS RELEASE, AND THE EMPTY LIST IS THE SEAM.
 *
 * The rows belong to `nen shu evidence --base <ref>`, which reads
 * `project.evidence` (globs, mechanism, a `{suite}-{scene}` template) and groups
 * the changed artifacts it finds -- and that verb does not exist yet. Two things
 * follow, and both are deliberate. The FIELD ships now, so a template written
 * against this contract does not change shape when the verb lands: `{{#each
 * evidence}}` renders nothing today and renders rows tomorrow. And the GLOBBING
 * is not implemented here, even though ./data.ts already has a matcher a few
 * screens up: that matcher answers "which tier is this path in" over paths git
 * already listed, while evidence means walking a tree for files git may not have
 * changed -- a different question, whose answers must come from the ONE verb
 * that owns `project.evidence`, or the two will disagree about what an evidence
 * row is the first time the scene template changes.
 */
export function evidenceRows(): readonly ReportEvidence[] {
  return [];
}

// ── the document ────────────────────────────────────────────────────────────

/** Everything above, in the contract's key order. */
export function assembleData(
  seams: Seams,
  root: string,
  options: DataOptions,
  warn: (line: string) => void,
): ReportData {
  assertBase(seams, root, options.base);
  // ONE question to git for all three families (zheref/nen#509), asked when the
  // first ledger is read; null outside a repository.
  let asked: { readonly common: string | null } | null = null;
  const common = (): string | null => (asked ??= { common: commonDirOrNull(root, seams, "report's ledgers") }).common;
  const wanted = options.efforts ?? null;
  const keep = <T extends { readonly effort: string }>(rows: readonly T[]): readonly T[] =>
    wanted === null ? rows : rows.filter((row): boolean => wanted.includes(row.effort));
  const stopPath = containedPath(root, ".nen/last-stop.json");
  const lastStop = stopPath === null ? null : readJsonArtifact(stopPath, ".nen/last-stop.json", warn);
  const stop = parseMarker(lastStop);
  const proof = options.lane === null
    ? null
    : readJsonArtifact(proofPath(root, options.lane), proofRelativePath(options.lane), warn);
  const proofRecord = proof as Record<string, unknown> | null;
  const branch = readBranch(seams, root);
  return {
    contract: DATA_CONTRACT,
    repo: readRepoSlug(seams, root, warn),
    branch,
    base: options.base,
    generatedAt: seams.now().toISOString(),
    commits: readCommits(seams, root, options.base),
    files: readFiles(seams, root, options.base, options.tiers),
    evidence: evidenceRows(),
    coverage: readCoverage(root, options.lane, warn),
    // Legacy artifacts are read in place. The new report carries the current ids.
    proof: proofRecord?.["contract"] === LEGACY_STATE_IDS.proof ? { ...proofRecord, contract: PROOF_CONTRACT } : proof,
    phases: keep(readPhaseLedgers(ledgerDirs(common(), root, "phases"), warn)),
    lastStop: stop.ok ? stop.marker : lastStop,
    usage: keep(readUsageLedgers(ledgerDirs(common(), root, "usage"), warn)),
    sessions: keep(readSessionLedgers(ledgerDirs(common(), root, "sessions"), warn)),
  };
}

/**
 * Where a per-effort family's ledgers are read from (zheref/nen#509): the
 * repository's `<git-common-dir>/.nen/<family>/`, then the worktree-local
 * `<root>/.nen/<family>/` an older build wrote (read beside it through the 0.28
 * line), or `<root>/.nen/<family>/` alone outside git. Display names say which.
 */
export function ledgerDirs(common: string | null, root: string, family: EffortFamily): readonly LedgerDir[] {
  const local = join(root, ...EFFORT_WORKTREE_LEGACY[family]);
  const prefix = EFFORT_WORKTREE_LEGACY[family].join("/");
  if (common === null) return [{ dir: local, display: prefix }];
  const segments = EFFORT_COMMON_SEGMENTS[family];
  return [{ dir: join(common, ...segments), display: `<git-common-dir>/${segments.join("/")}` }, { dir: local, display: `${prefix} (older build, worktree-local)` }];
}

/** One directory a reader lists, and the name its rows' warnings use. */
export interface LedgerDir {
  readonly dir: string;
  readonly display: string;
}

/** A row-shaped ledger reader's input: a repository root (worktree-local only, the pre-#509 form) or the directories. */
type LedgerSource = string | readonly LedgerDir[];

function sourceDirs(source: LedgerSource, family: EffortFamily): readonly LedgerDir[] {
  if (typeof source !== "string") return source;
  return [{ dir: join(source, ...EFFORT_WORKTREE_LEGACY[family]), display: EFFORT_WORKTREE_LEGACY[family].join("/") }];
}

/**
 * Ledger names present in more than one of `dirs` (the common dir AND a
 * checkout's older copy): warned once and read from NEITHER (Nobunaga on #516),
 * the same refusal `phase`/`usage` make at exit 1 -- doubled rows would
 * otherwise read as one effort that ran every phase twice.
 */
function duplicateNames(dirs: readonly LedgerDir[], warn: (line: string) => void): ReadonlySet<string> {
  const seen = new Map<string, string[]>();
  for (const { dir, display } of dirs) for (const name of ledgerNames(dir)) seen.set(name, [...(seen.get(name) ?? []), `${display}/${name}`]);
  const dupes = new Set<string>();
  for (const [name, where] of seen) {
    if (where.length < 2) continue;
    dupes.add(name);
    warn(`${where.join(" and ")}: one effort's ledger in two homes -- skipped; keep one (the common-dir copy) and move the other aside`);
  }
  return dupes;
}

/** Every `.json` name in `dir`, sorted; an absent directory is none. */
function ledgerNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name): boolean => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
}

/** Every usage entry under each `.nen/usage/` directory, flattened, directory then filename then entry order. */
export function readUsageLedgers(source: LedgerSource, warn: (line: string) => void): readonly ReportUsage[] {
  const rows: ReportUsage[] = [];
  const string = (value: unknown): string | null => (typeof value === "string" ? value : null);
  const number = (value: unknown): number | null => (typeof value === "number" ? value : null);
  const usageDirs = sourceDirs(source, "usage");
  const usageDupes = duplicateNames(usageDirs, warn);
  for (const { dir, display: where } of usageDirs) for (const name of ledgerNames(dir).filter((n): boolean => !usageDupes.has(n))) {
    const display = `${where}/${name}`;
    const doc = readJsonArtifact(join(dir, name), display, warn) as { contract?: unknown; effort?: unknown; entries?: unknown } | null;
    if (doc === null) continue;
    // Keep earlier usage ledgers readable when assembling a fresh report.
    if ((doc.contract !== USAGE_CONTRACT && doc.contract !== LEGACY_STATE_IDS.usage) || typeof doc.effort !== "string" || !Array.isArray(doc.entries)) {
      warn(`${display}: not a '${USAGE_CONTRACT}' ledger -- skipped`);
      continue;
    }
    for (const entry of doc.entries as Record<string, unknown>[]) {
      rows.push({
        effort: doc.effort,
        recordedAt: String(entry["recordedAt"] ?? ""),
        surface: String(entry["surface"] ?? ""),
        model: string(entry["model"]),
        input: number(entry["input"]),
        output: number(entry["output"]),
        cacheRead: number(entry["cacheRead"]),
        cacheWrite: number(entry["cacheWrite"]),
        minutes: number(entry["minutes"]),
        source: string(entry["source"]),
        note: string(entry["note"]),
        notReported: entry["notReported"] === true,
        dial: string(entry["dial"]),
      });
    }
  }
  return rows;
}

/** Every phase entry under each `.nen/phases/` directory, flattened, directory then filename then entry order. */
export function readPhaseLedgers(source: LedgerSource, warn: (line: string) => void): readonly ReportPhase[] {
  const rows: ReportPhase[] = [];
  const phaseDirs = sourceDirs(source, "phases");
  const phaseDupes = duplicateNames(phaseDirs, warn);
  for (const { dir, display: where } of phaseDirs) for (const name of ledgerNames(dir).filter((n): boolean => !phaseDupes.has(n))) {
    const display = `${where}/${name}`;
    const doc = readJsonArtifact(join(dir, name), display, warn) as { contract?: unknown; effort?: unknown; phases?: unknown } | null;
    if (doc === null) continue;
    // Keep earlier phase ledgers readable when assembling a fresh report.
    if ((doc.contract !== PHASE_CONTRACT && doc.contract !== LEGACY_STATE_IDS.phase) || typeof doc.effort !== "string" || !Array.isArray(doc.phases)) {
      warn(`${display}: not a '${PHASE_CONTRACT}' ledger -- skipped`);
      continue;
    }
    for (const entry of doc.phases as Record<string, unknown>[]) {
      const phase = String(entry["phase"] ?? "");
      const durationMs = typeof entry["durationMs"] === "number" ? entry["durationMs"] : null;
      const steps = Array.isArray(entry["steps"])
        ? (entry["steps"] as Record<string, unknown>[]).map((step): ReportPhaseStep => ({
            verb: String(step["verb"] ?? ""),
            argv: String(step["argv"] ?? ""),
            exitCode: typeof step["exitCode"] === "number" ? step["exitCode"] : null,
            durationMs: typeof step["durationMs"] === "number" ? step["durationMs"] : null,
            stalled: step["stalled"] === true,
          }))
        : [];
      // APPENDED AFTER `dial`, the last key before them, so a reader of the
      // keys it always read reads the same row (zheref/nen#639).
      const { countedMs, idleWaitMs } = idleWait({ phase, durationMs, steps });
      rows.push({
        effort: doc.effort,
        phase,
        startedAt: String(entry["startedAt"] ?? ""),
        endedAt: typeof entry["endedAt"] === "string" ? entry["endedAt"] : null,
        durationMs,
        exitCode: typeof entry["exitCode"] === "number" ? entry["exitCode"] : null,
        surface: typeof entry["surface"] === "string" ? entry["surface"] : null,
        model: typeof entry["model"] === "string" ? entry["model"] : null,
        note: typeof entry["note"] === "string" ? entry["note"] : null,
        steps,
        dial: typeof entry["dial"] === "string" ? entry["dial"] : null,
        countedMs,
        idleWaitMs,
      });
    }
  }
  return rows;
}

/** Every session entry, flattened with its effort, in filename then entry order. */
export function readSessionLedgers(source: LedgerSource, warn: (line: string) => void): readonly ReportSession[] {
  const rows: ReportSession[] = [];
  const sessionDirs = sourceDirs(source, "sessions");
  const sessionDupes = duplicateNames(sessionDirs, warn);
  for (const { dir, display: where } of sessionDirs) rows.push(...readSessionDir(dir, where, warn, sessionDupes));
  return rows;
}

function readSessionDir(dir: string, where: string, warn: (line: string) => void, skip: ReadonlySet<string>): readonly ReportSession[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name): boolean => name.endsWith(".json")).sort();
  } catch (error) {
    // Only a missing directory entry is absence. ENOENT from following an
    // existing dangling directory symlink is an unreadable ledger source.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        lstatSync(dir);
      } catch (probeError) {
        if ((probeError as NodeJS.ErrnoException).code === "ENOENT") return [];
        warn(`${where}: could not inspect directory (${probeError instanceof Error ? probeError.message : String(probeError)}) -- sessions not read`);
        return [];
      }
    }
    warn(`${where}: could not read directory (${error instanceof Error ? error.message : String(error)}) -- sessions not read`);
    return [];
  }
  const rows: ReportSession[] = [];
  for (const name of names.filter((n): boolean => !skip.has(n))) {
    const display = `${where}/${name}`;
    const doc = readJsonArtifact(join(dir, name), display, warn, readSessionLedgerText) as { contract?: unknown; effort?: unknown; entries?: unknown } | null;
    if (doc === null) continue;
    // Keep earlier session ledgers readable when assembling a fresh report.
    if ((doc.contract !== SESSION_CONTRACT && doc.contract !== LEGACY_STATE_IDS.session) || typeof doc.effort !== "string" || !Array.isArray(doc.entries)) {
      warn(`${display}: not a '${SESSION_CONTRACT}' ledger -- skipped`);
      continue;
    }
    for (const entry of doc.entries as SessionEntry[]) {
      if (!isSessionEntry(entry)) {
        warn(`${display}: invalid session entry -- skipped`);
        continue;
      }
      rows.push({ effort: doc.effort, recordedAt: entry.recordedAt, surface: entry.surface, model: entry.model, dial: entry.dial, title: entry.title, id: entry.id, source: entry.source });
    }
  }
  return rows;
}

/** The compact human summary. `--json` carries the document itself. */
export function renderData(data: ReportData): readonly string[] {
  const lines: string[] = [
    `repo: ${data.repo === null ? "(no owner/name)" : plainLine(data.repo)}${data.branch === null ? " (detached HEAD)" : ` on '${data.branch}'`}, base '${data.base}'`,
    `generated: ${data.generatedAt}`,
    `commits: ${data.commits.length}`,
  ];
  for (const commit of data.commits) lines.push(`  ${commit.sha.slice(0, 8)} ${commit.subject}`);
  const tiered = data.files.filter((file): boolean => file.tier !== null).length;
  lines.push(`files: ${data.files.length}${tiered === 0 ? "" : ` (${tiered} tiered)`}`);
  for (const file of data.files) {
    lines.push(`  ${file.status.padEnd(4)} ${file.path}${file.tier === null ? "" : `  [${file.tier}]`}`);
  }
  lines.push(
    `evidence: ${data.evidence.length} row(s) -- 'nen shu evidence' fills this; this verb never globs a tree`,
  );
  lines.push(`coverage: ${renderCoverageLine(data.coverage)}`);
  lines.push(`proof: ${data.proof === null ? "none" : "present"}`);
  lines.push(`phases: ${data.phases.length === 0 ? "none recorded" : `${data.phases.length} entr${data.phases.length === 1 ? "y" : "ies"}`}`);
  lines.push(`last stop: ${data.lastStop === null ? "none" : "present"}`);
  const notReported = data.usage.filter((entry): boolean => entry.notReported).length;
  lines.push(`usage: ${data.usage.length} entr${data.usage.length === 1 ? "y" : "ies"}, ${notReported} not reported`);
  lines.push(`sessions: ${data.sessions.length} entr${data.sessions.length === 1 ? "y" : "ies"}`);
  return lines;
}

function renderCoverageLine(coverage: ReportCoverage | null): string {
  if (coverage === null) return "none read";
  const percent = coverage.total.lines.percent;
  return `${percent === null ? "no lines measured" : `${percent}% lines`} on '${coverage.lane}' (${coverage.format}, ${coverage.path})`;
}
