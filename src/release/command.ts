// src/release/command.ts -- the `nen release` family (preflight, resolve-target,
// self-check, unit-check and state).
//
// Gathers getsuga SKILL.md §2's six preconditions -- one `gh`/`git` call each,
// plus caller-supplied facts for the two that need per-repository judgement
// (which issues are critical, which chores exist) -- and hands them to
// ../release/preflight.ts's pure table, which reports every one, never
// stopping at the first failure.

import { COMPARE_GIT_FLOOR, compareTrees, type CompareReport } from "./compare.js";
import { plainLine } from "../cli/plain.js";
import { releaseState } from "./state.js";
import { readdirSync } from "node:fs";
import {
  emit,
  refuseExtraPositionals,
  requireRepoFlag,
  requireSubcommand,
  requireValue,
  splitIntegerList,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { optionalDirectoryFlag, readJsonFile, readTextFile, splitList } from "../cli/inputs.js";
import { DEFAULT_FRAGMENT_DIR } from "../changelog/completeness.js";
import { reconcileChangelog, refuseOptionShapedRange } from "../changelog/reconcile.js";
import { assertRepoRoot, RepoRootError } from "../repo/root.js";
import { GH, GIT, must, outputLines, ToolError, type CommandResult } from "../seam/exec.js";
import { loadWorkflow } from "../schema/workflow.js";
import { runPreflight, type HoldState, type LiveChoreCandidate } from "./preflight.js";
import { resolveReleaseTarget, ResolveTargetError } from "./target.js";
import { checkSelfEnumeration, SelfCheckError } from "./selfcheck.js";
import {
  assembleUnitCheck,
  fetchChangedFiles,
  fetchJsonAtRef,
  githubTextReader,
  fetchMergeBaseSha,
  fetchPrRefs,
  MergeBaseError,
  renderUnitCheck,
  resolvePrRef,
  resolveUnitCheckTarget,
  UnitCheckRefError,
  UnitCheckTruncatedError,
  type JValue,
  type KeyScopedContext,
} from "./unitcheck.js";

const LIVE_CHORE_FIELDS = ["name", "issueOpen", "integrationBranchExists", "openPrTargetsIntegrationOrMain"] as const;

/** Validate caller-gathered facts before any tool runs (zheref/nen#461). */
function readLiveChores(path: string, root: string): LiveChoreCandidate[] {
  const input = readJsonFile<unknown>(path, root);
  const shape = "expected an array of objects with name (string), issueOpen (boolean), integrationBranchExists (boolean), and openPrTargetsIntegrationOrMain (boolean), with no other keys";
  const refuse = (pointer: string, detail: string): never => {
    throw new VerbUsageError(`--live-chores-from '${path}' at ${pointer}: ${detail}; ${shape}.`);
  };
  if (!Array.isArray(input)) return refuse("$", "not an array");
  return input.map((entry: unknown, index: number): LiveChoreCandidate => {
    const pointer = `$[${index}] (entry ${index + 1})`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      return refuse(pointer, "expected an object");
    }
    const object = entry as Record<string, unknown>;
    for (const key of Object.keys(object)) {
      if (!LIVE_CHORE_FIELDS.some((field): boolean => field === key)) {
        refuse(pointer, `unknown field ${JSON.stringify(key)}`);
      }
    }
    const name = object["name"];
    if (typeof name !== "string") return refuse(`${pointer}.name`, "expected a string");
    const booleanField = (field: Exclude<(typeof LIVE_CHORE_FIELDS)[number], "name">): boolean => {
      const value = object[field];
      if (typeof value !== "boolean") return refuse(`${pointer}.${field}`, "expected a boolean");
      return value;
    };
    return {
      name,
      issueOpen: booleanField("issueOpen"),
      integrationBranchExists: booleanField("integrationBranchExists"),
      openPrTargetsIntegrationOrMain: booleanField("openPrTargetsIntegrationOrMain"),
    };
  });
}

/**
 * RELEASE_HOLD has THREE states, not two (review finding): `gh` failing to
 * spawn, exiting non-zero for a reason other than "the variable was never
 * created", must never read the same as a repository that genuinely has no
 * hold set -- a `gh` that is not installed, unauthenticated, or scoped
 * without variable-read access must fail the check, not fail it open.
 *
 * `gh variable get <name>`'s own message for a variable that was never
 * created is exactly `variable <name> was not found` (confirmed against a
 * live `gh` -- both a missing variable AND a missing/inaccessible repository
 * produce this identical text, since GitHub's API 404s both cases the same
 * way; there is no way to tell them apart from stderr text alone, so this
 * treats the shape gh actually documents as "unset" and everything else,
 * including a 403/permission error or a generic "HTTP 404: Not Found", as
 * unreadable). A second review finding: matching any stderr that merely
 * CONTAINS "not found" as a substring also matches unrelated errors like an
 * `HTTP 404: Not Found` from a different failure mode -- that reintroduces
 * the exact fail-open hole this function exists to close, so the match must
 * be anchored to gh's whole message shape, not a substring sniff.
 */
function isVariableNotFoundMessage(stderr: string, holdVar: string): boolean {
  const escapedVar = holdVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^variable ${escapedVar} (?:was )?not found$`, "i");
  return pattern.test(stderr.trim());
}

/**
 * The hold value is PARSED for truthiness, never merely length-checked
 * (zheref/nen#23). The shell `hold_active()` this row replaced read only
 * case-insensitive `true`/`1`/`yes` as an active hold and EVERYTHING else --
 * unset or `"false"` alike -- as inactive; the port's `value === ""` check
 * inverted that for the falsy half of the vocabulary, so a variable someone
 * set to `"false"` (instead of deleting) read as permanently HELD, and
 * setting it to `"false"` again did nothing. Only these two vocabularies are
 * recognized; matching is against the trimmed, lowercased value.
 */
const HOLD_TRUTHY = new Set(["true", "1", "yes"]);
const HOLD_FALSY = new Set(["false", "0", "no"]);

function resolveHoldState(result: CommandResult, holdVar: string): HoldState {
  if (result.spawnFailed) {
    return { kind: "unreadable", detail: result.stderr.trim() || "gh could not be started" };
  }
  if (result.code !== 0) {
    const stderr = result.stderr.trim();
    if (isVariableNotFoundMessage(stderr, holdVar)) {
      return { kind: "unset" };
    }
    return { kind: "unreadable", detail: stderr || `gh exited ${result.code}` };
  }
  const value = result.stdout.trim();
  if (value === "") return { kind: "unset" };
  const lowered = value.toLowerCase();
  // An explicit falsy value releases the hold -- but as `clear`, not `unset`,
  // so the row can still tell the operator the variable is lingering and that
  // deleting it outright is the tidier repository state.
  if (HOLD_FALSY.has(lowered)) return { kind: "clear", value };
  // A DELIBERATE deviation from the pure shell convention (zheref/nen#23):
  // `hold_active()` read any value outside `true`/`1`/`yes` as inactive,
  // which means a hold set to the message that explains it -- `gh variable
  // set RELEASE_HOLD -b 'freeze until Monday'` -- would silently release
  // itself. An operator who typed a hold message intended a hold, and the
  // one row whose whole job is to stop a release must not fail open on a
  // spelling. So only the explicit falsy vocabulary above releases; every
  // other non-empty value stays HELD, with `recognizedTruthy` recording
  // whether it was the shared boolean vocabulary or a fail-closed arbitrary
  // string so the report can print WHY (../release/preflight.ts renders the
  // difference).
  return { kind: "held", value, recognizedTruthy: HOLD_TRUTHY.has(lowered) };
}

const USAGE = `nen release state --kind github --repo-slug <owner/name> --tag <tag> [--json]
nen release preflight --repo-slug <owner/name> --tag <vX.Y.Z> --range <vPrev>..<cut-point> --changelog <path> --owner-repo <owner/name> [--hold-var <name>] [--critical-issues <n,n>] [--live-chores-from <path>] [--fragment-dir <dir>] [--expect-tag-at <commit-sha>] [--repo <path>] [--json]
nen release resolve-target --repo <path> --token <main|last-commit|checkout|hash|branch> [--trunk main]
nen release self-check --repo <path> --pr-merge-sha <sha> --previous-tag <ref> --cut-point <ref>
nen release compare --repo <path> --left <full-sha> --right <full-sha> [--json]
  Read-only whole-tree comparison: equal exit0, different exit1, unreadable exit3.
  Resolves both commits/trees and verifies object closure and content
  (rev-list --verify-objects); never chooses a cut point.
  Needs git ${COMPARE_GIT_FLOOR} or later (every call passes --no-lazy-fetch, so a partial
  clone never fetches a missing object; an older git reports unreadable).
nen release unit-check --pr <n|owner/name#n|CODE#n> --repo <path> [--json]

state:
  Read one GitHub Release by exact tag, including drafts and all asset pages.
  Read-only authenticated GraphQL query; positive releases need read access.
  Absence requires repository write access to prove draft visibility. Unknown
  permission fails closed for absence. The whole read has a 30-second deadline.
  Exit 0: absent, draft or published. Exit 1: could not look (state and assets
  are null), including credential, transport, timeout or malformed evidence.
  Exit 2: bad flags or unsupported destination kind, named before any read.
  No release or tag is created, edited, retried, downloaded or published.

preflight:
  Every precondition of the release preflight table, checked and reported
  whole -- never the first failure (getsuga SKILL.md §2). Every usage
  problem is reported whole too: each missing or invalid flag, an
  unresolvable --repo, and each caller-named file that cannot be read (files
  are checked once --repo resolves) is named in ONE refusal at exit 2,
  before any tool runs (zheref/nen#309).

  --expect-tag-at <commit-sha>
                            Post-cut reading: require the tag on origin at this
                            full 40-character commit SHA (the caller's cut
                            commit). It must be a locally readable commit,
                            checked without replacements or lazy fetching
                            (requires Git with --no-lazy-fetch, Git 2.45+).
                            Annotated tags use the peeled object.
                            Absent, mismatched or unreadable tag evidence fails.
                            Every other row is unchanged. Omit for the original
                            pre-cut requirement that the tag does not exist.
                            Read-only: never cuts or changes a tag or release.

  REQUIRED -- refused at exit 2 when absent or empty:
  --repo-slug <owner/name>  The repository whose hold variable 'gh variable
                            get' reads. The tag is not checked here.
  --tag <vX.Y.Z>            Checked against 'git ls-remote --tags origin',
                            run in --repo's checkout.
  --range <vPrev>..<cut-point>
                            Same contract as 'nen changelog completeness'; a
                            revision beginning with '-' is refused.
  --changelog <path>        The CHANGELOG.md at the cut point; same contract
                            as 'nen changelog completeness'.
  --owner-repo <owner/name> Scopes changelog link matching to this
                            repository; same contract as 'nen changelog
                            completeness'.

  OPTIONAL TO PARSE, REQUIRED FOR THEIR ROW TO PASS -- omitting either is not
  a usage error; the row reports "not supplied -- not checked" and FAILS:
  --critical-issues <n,n>   Open critical-severity issue numbers, gathered by
                            the caller (this repository's own severity label
                            is not this binary's to know). Pass
                            --critical-issues '' to assert there are none.
  --live-chores-from <path> A JSON array of { name, issueOpen,
                            integrationBranchExists,
                            openPrTargetsIntegrationOrMain } -- the CON-36
                            three-part test's inputs, per chore, gathered by
                            the caller. Point it at a file containing '[]'
                            to assert none are live.

  OPTIONAL -- defaulted when omitted:
  --hold-var <name>         'gh variable get <name>' at --repo-slug. Defaults
                            to RELEASE_HOLD. Case-insensitive true/1/yes
                            reads as a recognized active hold; false/0/no (or
                            an unset variable) reads as not held; any OTHER
                            non-empty value (an arbitrary hold message) is
                            not recognized and fails closed as an active
                            hold. A gh that cannot be reached (missing,
                            unauthenticated, no variable-read scope) fails
                            this check rather than reading as "not set".
  --fragment-dir <dir>      Defaults to changelog.d, the same default 'nen
                            changelog completeness' uses. Omit the flag to
                            use it; an EMPTY value is refused (it would
                            resolve to the repository root), and so is a path
                            that is not a directory. A directory that is not
                            there contributes no fragments.
  --repo <path>             The checkout whose origin the tag is checked
                            against and whose history is reconciled; it
                            resolves the relative --changelog,
                            --live-chores-from and --fragment-dir, which are
                            checked once --repo resolves (an empty
                            --fragment-dir is refused either way). Defaults
                            to the current directory.

resolve-target:
  getsuga §1: resolves the token to a SHA (re-fetching origin/--trunk
  first) and tests 'git merge-base --is-ancestor <sha> origin/<trunk>' --
  the load-bearing check that a tag is only ever cut on the trunk. A dirty
  'checkout' is refused outright: uncommitted work is not in any commit.
  Exits 1 when the resolved commit is not yet an ancestor.

self-check:
  getsuga §3: whether a release PR should list itself -- true iff its own
  merge commit is reachable from --cut-point and not already reachable
  from --previous-tag. A git-mechanical fact, never a judgement.

unit-check:
  Reads the pull request's changed files (gh) and compares them to
  --repo's declared release-unit path set (nen/workflow.json's
  'release.unitPaths' -- '=path' for one exact file, a prefix/glob string,
  {path, keys} for JSON leaves, {path, lines} for text line patterns,
  or {path, deleteOnly:true} for removals under a literal path prefix,
  ../report/patterns.ts's grammar, the same one 'nen review scopes' reads).
  A DETERMINISTIC replacement for a human re-reading the diff: this was one
  of the three things "judged by reading rather than by a nen command"
  (maintainer's ruling, 2026-09-26).
  --pr <n|owner/name#n|CODE#n>
                            A bare number resolves against --repo's own
                            'origin' remote; 'owner/name#n' names the
                            repository explicitly; 'CODE#n' (zheref/nen#269)
                            resolves a product code through --repo's
                            nen/repos.json by the SAME lookup 'pr ready
                            <CODE>#<N>' uses -- an unknown code, a code
                            matching two keys that differ only by letter
                            case, or a registry that cannot be read, is
                            exit 2. Like
                            'owner/name#n', a code may name a repository
                            other than --repo's origin: this verb only
                            reads ('pr merge', which shares this grammar,
                            refuses that). The '#' is required: the no-'#'
                            shorthand 'pr ready' also takes (AB123) is not
                            accepted here.
  A line bound checks BOTH removed and added lines against case-sensitive,
  whole-line regular expressions, using complete merge-base/head content.
  Missing/unreadable text or an incomplete diff fails closed.
  Exit 0: every path and content change is inside its bound. Exit 1: lists
  outside paths, JSON keys, or removed/added lines. Exit 2: usage, OR
  --repo declares no 'release.unitPaths' --
  the message names the exact key to add, because "everything is outside
  the unit" and "everything is inside it" are both a guess this verb
  refuses to make about a boundary the repository never drew.
  --json: '{ contract: "nen.release.unit-check/v0.1", target, pr,
  unitPaths, keyedPaths, changedFiles, outsideUnit, keyScopedViolations, ok,
  linedPaths, lineScopedViolations, deletionOnlyPaths }'.`;

const DEFAULT_HOLD_VAR = "RELEASE_HOLD";
// DEFAULT_FRAGMENT_DIR now lives in ../changelog/completeness.ts, shared with
// `nen changelog completeness` -- the two verbs reconcile the same range
// against the same evidence and must not disagree about where fragments live.

/** Plain-text lines for `release compare`: the outcome, both resolved sides, then the reason. */
function compareText(report: CompareReport, left: string, right: string): string[] {
  const side = (name: string, read: CompareReport["left"], input: string): string => `${name}: ${read?.sha ?? input} tree ${read?.tree ?? "(unreadable)"}`;
  const reason = report.reason === null ? [] : [report.reason];
  return [`${report.outcome}: whole Git tree`, side("left", report.left, left), side("right", report.right, right), ...reason].map(plainLine);
}

/** `release compare`: equal exit 0, different exit 1, unreadable exit 3. */
function compare(context: CommandContext): number {
  refuseExtraPositionals(context.args, 2);
  for (const key of Object.keys(context.args.values)) {
    if (!["left", "right", "repo"].includes(key)) throw new VerbUsageError(`--${key} is not read by release compare`);
  }
  for (const key of context.args.booleans) {
    if (key !== "json") throw new VerbUsageError(`--${key} is not read by release compare`);
  }
  if (context.args.passthrough.length > 0) throw new VerbUsageError("release compare takes nothing after '--'");
  const root = assertRepoRoot({ repoFlag: requireRepoFlag(context, "The repository holding both immutable Git objects") });
  const left = requireValue(context.args, "left", "full immutable commit SHA");
  const right = requireValue(context.args, "right", "full immutable commit SHA");
  const report = compareTrees(context.seams, root, left, right);
  emit(context.io, context.json, report, compareText(report, left, right));
  if (report.outcome === "equal") return 0;
  return report.outcome === "different" ? 1 : 3;
}

export const releaseCommand: Command = {
  name: "release",
  subcommands: ["compare", "preflight", "resolve-target", "self-check", "unit-check", "state"],
  summary: "Preflight table, target resolution, a release PR's self-enumeration check, release-unit membership, one tag's GitHub Release state, and immutable whole-tree comparison.",
  usage: USAGE,
  exits: [
    { verb: "release compare", code: 3, meaning: "unreadable: the input or Git object evidence could not be verified" },
  ],
  flags: {
    values: [
      "kind",
      "left",
      "right",
      "expect-tag-at",
      "repo-slug",
      "tag",
      "range",
      "changelog",
      "owner-repo",
      "hold-var",
      "critical-issues",
      "live-chores-from",
      "fragment-dir",
      "token",
      "trunk",
      "pr-merge-sha",
      "previous-tag",
      "cut-point",
      "pr",
    ],
  },
  run(context: CommandContext): number {
    const subcommand = requireSubcommand("release", context.args, ["compare", "preflight", "resolve-target", "self-check", "unit-check", "state"]);
    if (subcommand === "state") return releaseState(context);
    if (context.args.values["kind"] !== undefined) throw new VerbUsageError("--kind is read only by release state");
    const comparesSides = context.args.values["left"] !== undefined || context.args.values["right"] !== undefined;
    if (subcommand !== "compare" && comparesSides) throw new VerbUsageError("--left and --right are only read by release compare");
    if (subcommand !== "preflight" && context.args.values["expect-tag-at"] !== undefined) {
      throw new VerbUsageError("--expect-tag-at is read only by release preflight");
    }
    if (subcommand === "compare") return compare(context);
    if (subcommand === "resolve-target") return resolveTarget(context);
    if (subcommand === "self-check") return selfCheck(context);
    if (subcommand === "unit-check") return unitCheck(context);

    // EVERY USAGE PROBLEM, IN ONE REFUSAL (zheref/nen#309). Each required
    // flag used to be refused on its own, so an invocation missing five of
    // them took five round trips to discover -- the same serial discovery
    // the table below exists to avoid for the preconditions. Every flag and
    // every caller-named input is now validated before anything runs, each
    // usage error (and a bad --repo) is collected rather than thrown, and the
    // run is refused once, at exit 2, naming them all. A single problem is
    // rethrown as it was raised, so its message stays byte for byte.
    const problems: Error[] = [];
    const gather = <T>(check: () => T): T | undefined => {
      try {
        return check();
      } catch (error) {
        // RepoRootError is exit 2 at runFamily too: a bad --repo is one more
        // usage problem, not a reason to hide the others.
        if (error instanceof VerbUsageError || error instanceof RepoRootError) {
          problems.push(error);
          return undefined;
        }
        throw error;
      }
    };

    const repoSlug = gather(() => requireValue(context.args, "repo-slug", "The owner/name whose hold variable 'gh variable get' reads; the tag is checked with 'git ls-remote --tags origin' in --repo's checkout."));
    const tag = gather(() => requireValue(context.args, "tag", "The tag being proposed for this cut."));
    const expectedRaw = context.args.values["expect-tag-at"];
    const expectedCommit = expectedRaw === undefined ? null : gather(() => {
      if (!/^[0-9a-fA-F]{40}$/.test(expectedRaw)) throw new VerbUsageError("--expect-tag-at must be a full 40-character commit SHA");
      return expectedRaw.toLowerCase();
    });
    if (expectedRaw !== undefined && tag !== undefined) gather(() => {
      if (tag.includes("^")) throw new VerbUsageError("--tag must name a literal tag, not a peeled-ref selector, with --expect-tag-at");
    });
    const range = gather(() => requireValue(context.args, "range", "The <vPrev>..<cut-point> range CON-33(c) reconciles."));
    // Refused HERE, with the other usage checks, as well as inside the shared
    // reconciliation: a --range git would read as an option is a usage error,
    // and this verb reaches GitHub (`gh variable get`) before it reconciles --
    // no tool should run for an invocation that is refused.
    if (range !== undefined) gather(() => refuseOptionShapedRange(range));
    const changelogPath = gather(() => requireValue(context.args, "changelog", "The CHANGELOG.md at the cut point."));
    const ownerRepo = gather(() => requireValue(context.args, "owner-repo", "Scopes changelog link matching to this repository."));
    const holdVar = context.args.values["hold-var"] ?? DEFAULT_HOLD_VAR;
    // `undefined` (the flag was never given) and `""` (the caller explicitly
    // asserted "none") are DIFFERENT inputs (review finding): omitting
    // --critical-issues must not read the same as passing --critical-issues
    // '' to say there are none.
    const criticalIssuesRaw = context.args.values["critical-issues"];
    const criticalIssues =
      criticalIssuesRaw === undefined
        ? null
        : gather(() => splitIntegerList(splitList(criticalIssuesRaw), "critical-issues"));

    // The caller-named files below resolve against --repo, so they are only
    // checked once it resolved; an unresolvable --repo is itself refused.
    // ASSERTED, not merely resolved (Copilot, NN-PR-#353): resolveRepoRoot
    // accepts a path that does not exist or names a regular file, and with
    // absolute file flags the run then reached 'gh variable get' before git
    // failed on the bad cwd -- a tool run for a refused invocation, blaming
    // the wrong cause. assertRepoRoot refuses both by name, here, with the rest.
    const root = gather(() => assertRepoRoot({ repoFlag: context.repoFlag }));

    const liveChoresPath = context.args.values["live-chores-from"];
    const liveChores: LiveChoreCandidate[] | null | undefined =
      liveChoresPath === undefined
        ? null
        : root === undefined
          ? undefined
          : gather(() => readLiveChores(liveChoresPath, root));

    // THE SAME SEAM ../changelog/command.ts USES for the same flag, so the two
    // verbs cannot drift again: absent directory -> no fragments, `''` and a
    // non-directory path -> exit 2 naming the flag. See ../cli/inputs.ts.
    // The EMPTY-value refusal needs no root, so it is reported whether or
    // not --repo resolved; only the stat of a real path waits for one.
    const fragmentDirRaw = context.args.values["fragment-dir"];
    const fragmentDirFull =
      root !== undefined
        ? gather(() => optionalDirectoryFlag(context.args, "fragment-dir", DEFAULT_FRAGMENT_DIR, root))
        : fragmentDirRaw !== undefined && fragmentDirRaw.trim() === ""
          ? gather(() => optionalDirectoryFlag(context.args, "fragment-dir", DEFAULT_FRAGMENT_DIR, ""))
          : undefined;

    const changelog =
      changelogPath === undefined || root === undefined ? undefined : gather(() => readTextFile(changelogPath, root));

    const [onlyProblem] = problems;
    if (problems.length === 1 && onlyProblem !== undefined) throw onlyProblem;
    if (problems.length > 1) {
      throw new VerbUsageError(
        `release preflight refused for ${problems.length} reasons -- nothing was run:\n  - ${problems.map((problem): string => problem.message).join("\n  - ")}`,
      );
    }
    // Every one of these is undefined only when it pushed a problem, refused
    // just above; this narrows the types and is unreachable.
    /* c8 ignore start */
    if (
      expectedCommit === undefined ||
      repoSlug === undefined ||
      tag === undefined ||
      range === undefined ||
      changelogPath === undefined ||
      ownerRepo === undefined ||
      criticalIssues === undefined ||
      liveChores === undefined ||
      fragmentDirFull === undefined ||
      changelog === undefined ||
      root === undefined
    ) {
      throw new Error("release preflight: an input was left unresolved without a refusal");
    }
    /* c8 ignore stop */

    const holdResult = context.seams.run(GH, ["variable", "get", holdVar, "--repo", repoSlug]);
    const hold = resolveHoldState(holdResult, holdVar);

    const fragmentFiles =
      fragmentDirFull === null
        ? []
        : readdirSync(fragmentDirFull).filter((name): boolean => name.endsWith(".md"));

    // THE SAME RECONCILIATION `nen changelog completeness` RUNS
    // (../changelog/reconcile.ts), release-PR allowance included
    // (zheref/nen#229). This used to be a second hand-spelling of the merge
    // log read and the set difference; an allowance that lived in only one of
    // the two would have let the verbs disagree about the same range.
    const reconciliation = reconcileChangelog(context.seams, root, {
      range,
      changelogPath,
      changelogText: changelog,
      ownerRepo,
      fragmentNames: fragmentFiles,
    });

    const expectedType = expectedCommit === null ? null : context.seams.run(GIT, ["--no-lazy-fetch", "cat-file", "-t", expectedCommit], {
      cwd: root, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    });
    const expectedIsCommit = expectedType !== null && !expectedType.spawnFailed && expectedType.code === 0 && expectedType.stdout.trim() === "commit";
    const tagsResult = must(context.seams, GIT, ["ls-remote", "--tags", "origin"], { cwd: root });
    const tagAlreadyExists = outputLines(tagsResult.stdout).some((line): boolean => line.endsWith(`refs/tags/${tag}`));

    const report = runPreflight({
      hold,
      // The table names the variable this run actually queried (review
      // finding): a --hold-var run must never render its row as RELEASE_HOLD.
      holdVarName: holdVar,
      openCriticalIssueNumbers: criticalIssues,
      liveChores,
      fragmentFilesAtCutPoint: fragmentFiles,
      missingChangelogPrs: reconciliation.missing,
      releasePrAllowance: reconciliation.releasePrAllowance,
      tagAlreadyExists,
      ...(expectedCommit === null ? {} : { postCutTag: { expectedCommit, listing: tagsResult.stdout, expectedIsCommit } }),
      tag,
    });

    const lines = report.checks.map((check): string => `${check.ok ? "ok  " : "FAIL"}  ${check.name} -- ${check.detail}`);
    emit(context.io, context.json, report, lines);
    return report.ok ? 0 : 1;
  },
};

function resolveTarget(context: CommandContext): number {
  const token = context.args.values["token"];
  if (token === undefined) throw new VerbUsageError("--token <main|last-commit|checkout|hash|branch> is required.");
  // Usage lists --repo unbracketed: omitting it is refused by name at exit 2
  // -- resolving a release target inside whatever repository the process
  // happens to be standing in answers getsuga's load-bearing ancestor check
  // against the wrong trunk (zheref/nen#28).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the repository whose origin/--trunk the token resolves against."),
  });
  let result;
  try {
    result = resolveReleaseTarget(context.seams, root, token, context.args.values["trunk"] ?? "main");
  } catch (error) {
    if (error instanceof ResolveTargetError) {
      context.io.err(`nen: ${error.message}`);
      return 1;
    }
    throw error;
  }
  if (context.json) {
    context.io.out(JSON.stringify(result, null, 2));
    return result.isAncestorOfTrunk ? 0 : 1;
  }
  context.io.out(`${result.token} -> ${result.sha}`);
  context.io.out(
    result.isAncestorOfTrunk
      ? "an ancestor of the trunk -- safe to cut"
      : "NOT an ancestor of the trunk -- it has to reach the trunk first before it can be tagged",
  );
  return result.isAncestorOfTrunk ? 0 : 1;
}

function selfCheck(context: CommandContext): number {
  const prMergeSha = context.args.values["pr-merge-sha"];
  const previousTag = context.args.values["previous-tag"];
  const cutPoint = context.args.values["cut-point"];
  if (prMergeSha === undefined || previousTag === undefined || cutPoint === undefined) {
    throw new VerbUsageError("release self-check takes --pr-merge-sha, --previous-tag and --cut-point.");
  }
  // Same requiredness as resolve-target above: this subcommand's usage line
  // also lists --repo unbracketed (zheref/nen#28).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the repository whose history answers the reachability question."),
  });
  let result;
  try {
    result = checkSelfEnumeration(context.seams, root, prMergeSha, previousTag, cutPoint);
  } catch (error) {
    if (error instanceof SelfCheckError) {
      context.io.err(`nen: ${error.message}`);
      return 1;
    }
    throw error;
  }
  if (context.json) {
    context.io.out(JSON.stringify(result, null, 2));
    return 0;
  }
  context.io.out(
    result.shouldListItself
      ? `#${result.prMergeSha} should list ITSELF -- it falls inside <${result.previousTag}>..<${result.cutPoint}>`
      : `#${result.prMergeSha} should NOT list itself -- it is outside <${result.previousTag}>..<${result.cutPoint}>`,
  );
  return 0;
}

function unitCheck(context: CommandContext): number {
  const prRaw = requireValue(
    context.args,
    "pr",
    "The pull request whose changed files are checked against this checkout's declared release unit.",
  );
  // Usage lists --repo unbracketed: this verb reads --repo's own
  // nen/workflow.json AND (absent an explicit owner/name in --pr) its own
  // origin remote -- or, for a <CODE>#<n> ref (zheref/nen#269), its own
  // nen/repos.json -- so a silent cwd default would check the wrong
  // checkout's policy against the wrong repository's pull request
  // (zheref/nen#28).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the checkout whose nen/workflow.json declares release.unitPaths."),
  });

  let ref;
  try {
    ref = resolvePrRef(prRaw);
  } catch (error) {
    if (error instanceof UnitCheckRefError) {
      context.io.err(`nen: ${error.message}`);
      return 2;
    }
    throw error;
  }

  const loaded = loadWorkflow(root);
  const unitPaths = loaded.workflow.release.unitPaths;
  if (unitPaths === null) {
    context.io.err(
      `nen: '${loaded.path}' declares no 'release.unitPaths'. This verb never guesses a boundary the repository never drew -- add the key, e.g. {"release": {"unitPaths": ["src/my-unit/**"]}}.`,
    );
    return 2;
  }

  let target;
  try {
    target = resolveUnitCheckTarget(context.seams, root, ref);
  } catch (error) {
    if (error instanceof UnitCheckRefError) {
      context.io.err(`nen: ${error.message}`);
      return 2;
    }
    throw error;
  }

  let changedFiles;
  try {
    changedFiles = fetchChangedFiles(context.seams, target, ref.number);
  } catch (error) {
    if (error instanceof UnitCheckTruncatedError) {
      context.io.err(`nen: ${error.message}`);
      return 1;
    }
    throw error;
  }
  // A CONTENT-SCOPED ENTRY NEEDS THE PULL REQUEST'S OWN BASE/HEAD COMMITS
  // (not this checkout's working tree) TO READ THE FILE'S CONTENT AT EACH
  // -- fetched only when the declared unit actually names one, so a
  // repository with no content entries pays no extra API call at all. N6: the
  // content is compared against the MERGE BASE of base/head, not
  // `baseRefOid` directly -- see ../release/unitcheck.ts's `fetchMergeBaseSha`.
  const hasContentEntry = unitPaths.some((entry): boolean => typeof entry !== "string" && !("deleteOnly" in entry));
  let keyScoped: KeyScopedContext | undefined;
  if (hasContentEntry) {
    const refs = fetchPrRefs(context.seams, target, ref.number);
    let mergeBaseSha: string;
    try {
      mergeBaseSha = fetchMergeBaseSha(context.seams, target, refs.baseRefOid, refs.headRefOid);
    } catch (error) {
      if (error instanceof ToolError || error instanceof MergeBaseError) {
        context.io.err(`nen: could not resolve the merge base for the content-scoped check (${error.message})`);
        return 1;
      }
      throw error;
    }
    keyScoped = {
      baseRef: mergeBaseSha,
      headRef: refs.headRefOid,
      readJson: (filePath: string, ref_: string): JValue | null => fetchJsonAtRef(context.seams, target, filePath, ref_),
      readText: githubTextReader(context.seams, target),
    };
  }
  const report = assembleUnitCheck(target, ref.number, unitPaths, changedFiles, keyScoped);
  emit(context.io, context.json, report, renderUnitCheck(report));
  return report.ok ? 0 : 1;
}
