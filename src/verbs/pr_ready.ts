import { readAiReviewers, trustedBotReviewers, aiReviewersNotices, type AiReviewersReading } from "../gates/ai_reviewers.js";
// src/verbs/pr_ready.ts -- `nen pr ready <ref>`: the CON-32 readiness verdict,
// for a human, for a skill, and for CI (zheref/nen#2, Akatsuki migration P1).
//
// WHY THIS VERB IS THE ONE THAT MATTERS. §2 counts eleven call sites for the
// readiness verdict and calls it "the one readiness-claim path"; §3 makes it
// SHARED -- the plugin layer invokes it, so there is exactly one readiness
// authority for human, plugin and CI. The rule it serves is
// claude/skills/pr-state/SKILL.md § 5, unchanged by the migration:
//
//   A readiness claim is the deterministic gate's verdict, quoted, or it is not
//   made.
//
// The gate itself is ../gates/ready.ts (adopted from the source system's port);
// the transport is ../github/pr_state.ts. THIS file does three things and no
// more: it resolves what was asked about, it decides where the reviewer
// IDENTITIES come from, and it renders. No predicate lives here.
//
// AUTHORITY. This verb is the one producer of the CON-32 readiness verdict
// (Hatsu SDD plan N5, finding D16): a caller that claims a pull request is ready
// quotes this verb's line, and no other gate decides it. The shell gate it was
// ported from is retired; the shadow window (docs/evidence/shadow-window-p1.md)
// is the dated record of the port's comparison against it, not a second
// authority. Producing the verdict is all it does: nothing here writes to
// GitHub -- this verb cannot label, merge, comment, re-request or re-run, and
// adding any of those is a different issue with a different review.
//
// ── WHERE THE IDENTITIES COME FROM, AND WHY THERE IS NO DEFAULT SET ─────────
//
// §3: "No binary may hard-code a persona, label, check name, or colour; they are
// read from the target repo's schemas." A readiness gate is the worst possible
// place to break that rule -- a built-in reviewer table would make `nen` judge a
// repository against ANOTHER repository's reviewers while reporting success --
// so there are exactly three sources and NO fallback:
//
//   1. `--gates <path>`      an explicit gates file. It exists because the
//                            schema is NEW: no repository ships
//                            `nen/gates.json` yet, and the shadow window has
//                            to be able to state the identities the shell gate
//                            decides with in order to compare verdicts at all.
//                            A RELATIVE path is resolved against the `--repo`
//                            ROOT, not the current directory -- see
//                            `resolveIdentities` for the rule and why it is that
//                            way round (zheref/nen#8 item 4).
//   2. `nen/gates.json`  under the target repo root (`--repo`, else cwd).
//                            The steady state. Since zheref/nen#372 the file
//                            that DECIDES is this one AT THE PULL REQUEST'S
//                            BASE, read once GitHub names the base commit;
//                            the checkout's copy is resolved first (a
//                            malformed one is still exit 2 before any read)
//                            and applies only when the base could not be
//                            READ, warned; a base that declares none or one
//                            this build refuses never falls back to it --
//                            see ../gates/base_identities.ts.
//   3. `--reviewers a,b,c`   the shell gate's own flag, mirrored. The named
//                            reviewers get the ORIGINAL's `default:` reading and
//                            nothing else: each matches its own login,
//                            case-insensitively; none has a review check, a
//                            round check, a bounded-policy exemption or a
//                            delivery carve-out. That is the conservative
//                            direction in every limb -- an unknown reviewer OWES
//                            a round rather than being excused -- and it is
//                            stated in the output, because a gate running on a
//                            reduced identity set must say so.
//
// With none of the three, the verb REFUSES. It does not guess, and it does not
// evaluate a conjunction whose reviewer set nobody stated.
//
// ── THE REF GRAMMAR, DELIBERATELY SMALL ─────────────────────────────────────
//
// `<CODE>#<N>` resolved through the target repo's `nen/repos.json`
// `product_codes` (case-insensitive, the `#` optional), or a bare `<N>` with an
// explicit `--gh-repo owner/name`. A BARE NUMBER WITH NO REPO IS AN ERROR rather
// than an assumption that it means the current directory's repository -- the
// skill's own rule, and the class of shortcut it exists to prevent. The full
// object-notation engine is zheref/nen#3's; this resolution is deliberately
// internal and simple so that it can be REPLACED by that engine rather than
// competed with.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  declarationNotice,
  evaluateReady,
  unknownTable,
  CAVEATS,
  type Conjunct,
  type ConjunctId,
  type ReadyEvaluation,
  type Settlement,
} from "../gates/ready.js";
import {
  resolveDeclaredExclusions,
  type DeclaredExclusionOutcome,
  type RoundPolicy,
} from "../gates/predicates.js";
import { createClient, tokenFromEnv } from "../github/client.js";
import { fetchPrState, type PrRef, type PrStateSource } from "../github/pr_state.js";
import { renderRoundCounts, type RoundCounts } from "../gates/round_counts.js";
import { assertRepoRoot } from "../repo/root.js";
import { SchemaError } from "../schema/errors.js";
import { GIT, spawnRunner } from "../seam/exec.js";
import { exactLoginPattern } from "../schema/pattern.js";
import {
  parseGateIdentities,
  type GateIdentities,
  type ReviewerIdentity,
} from "../schema/gates.js";
import { loadRepoRegistry } from "../schema/repos.js";
import { GATES_FILE, readSchemaFile, REPOS_FILE, resolveSchemaFile } from "../schema/source.js";
import { PROGRAM, VERSION } from "../version.js";
import { plainLine } from "../cli/plain.js";
import {
  BASE_GATES_PATH,
  exclusionsAtBoth,
  type BaseExclusions,
  type BaseGatesRead,
} from "../gates/base_exclusions.js";
import { identitiesAtBase } from "../gates/base_identities.js";
import { parseGatesText, untilText, type DeclaredCheckExclusion } from "../schema/gates.js";
import { ExcludeCheckError, parseExcludeCheckNames } from "../pr/excludecheck.js";
import {
  diagnoseWaitingChecks,
  renderRunnerAvailability,
  type WaitingCheckDiagnosis,
} from "../pr/runner_stall.js";
import {
  collectPolicyCopies,
  readLocalGatesCopy,
  readVersionCollision,
  renderVersionCollisionDetail,
  resolveCollisionPolicy,
  type VersionCollisionResult,
} from "../pr/version_collision.js";

/**
 * The flags this verb adds to the CLI's declared surface.
 *
 * Exported as ONE object so ../index.ts spreads it rather than restating the
 * names -- two sibling sessions are adding verbs to the same dispatch and a flag
 * list every verb edits by hand is a merge conflict per verb.
 */
export const PR_READY_FLAGS = {
  values: [
    "gh-repo",
    "reviewers",
    "approvers",
    "round-policy",
    "exclude-run",
    "gates",
    "token-env",
    "require-head",
  ],
  // `--exclude-check` REPEATS (zheref/nen#243): one occurrence per name is the
  // one spelling that can carry a check name the comma-joined form cannot --
  // see ../pr/excludecheck.ts for the whole grammar.
  // `--reviewer-login <name>=<login>` REPEATS too (zheref/nen#264): one exact
  // login per occurrence, read only on the --reviewers identity path.
  lists: ["exclude-check", "reviewer-login"],
  // `--require-base-gates` (zheref/nen#372 round 2): no verdict unless the
  // gate inputs were the base's -- the flag a caller acting on the exit code passes.
  booleans: ["explain", "require-base-gates"],
} as const;

// `PR_READY_USAGE` USED TO LIVE HERE, and it is deliberately gone (zheref/nen#8,
// review minor 4). This verb's help text moved into ../pr/command.ts's `USAGE`
// when `pr ready` was converged into the one "pr" family -- see that file's
// header for why there is exactly one "pr" entry point -- and the constant here
// was left behind, exported and referenced by nothing. It went on being edited
// anyway: this branch added seven lines of `--gates` documentation to it before
// anybody noticed that no caller renders it. A second copy of the help that
// nothing prints is worse than no copy, because it is the one a maintainer
// updates and then wonders why `nen pr ready --help` did not change. The live
// text is in ../pr/command.ts, and it carries the `--gates` resolution rule.

// A token is never read ambiently the way `gh` reads one; the caller names the
// variable, and this is only the DEFAULT NAME, not a fallback chain.
export const DEFAULT_TOKEN_ENV = "GH_TOKEN";

// `${COPILOT_STALL_MINUTES:-30}` and `${MAX_THREAD_PAGES:-50}` -- the shell's
// two numeric knobs, at the shell's values. Operator settings, not PR data.
//
// A STATED DIVERGENCE, NOT AN OVERSIGHT (zheref/nen#8 item 1). The shell oracle
// reads TWO ENVIRONMENT OVERRIDES -- one for the stall bound above, one for the
// round policy `prReady` defaults to `bounded` below -- and nen reads NEITHER,
// deliberately and permanently. Both are named after a persona, and §3's
// names-are-data rule makes a persona-named environment variable data this
// binary must not know: teaching it those two names would put a reviewer's name
// into shipped code through the one door a value-level sweep waves through.
//
// The COST IS REAL and is stated here rather than discovered later: an operator
// with the shell oracle's policy override exported gets that policy from the
// shell and `bounded` from nen on the same invocation, and `bounded` is the more
// permissive of the two for a bounded-exempt reviewer. So the two
// implementations are only guaranteed comparable under a DEFAULT environment,
// which is the environment the shadow window ran both sides in
// (docs/evidence/shadow-window-p1.md). `--round-policy` and this fixed stall
// bound are the only knobs nen has, and a caller that needs the other policy
// passes `--round-policy strict` explicitly.
const STALL_MINUTES = 30;
const MAX_THREAD_PAGES = 50;
// The check-rollup pagination cap (../github/pr_state.ts's `fullCheckRollup`,
// zheref/nen#14's fact-check on zheref/bankai-core#927). NO shell counterpart
// to mirror: `gh pr view --json statusCheckRollup` paginates this connection
// inside gh's own client with no configurable cap the script exposes. Set to
// MAX_THREAD_PAGES's own default for the same reasoning -- large enough that
// no real rollup should ever hit it, small enough to backstop a server that
// never reports `hasNextPage:false`.
const MAX_ROLLUP_PAGES = 50;
// The reviewRequests pagination cap (../github/pr_state.ts's
// `fullReviewRequests`, zheref/nen#14's SECOND fact-check, 2026-09-01). Same
// reasoning as MAX_ROLLUP_PAGES: no shell counterpart, no operator-facing
// knob to mirror, set to the same default backstop value.
const MAX_REVIEW_REQUEST_PAGES = 50;

export interface Io {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface PrReadyInput {
  readonly positionals: readonly string[];
  readonly values: Readonly<Record<string, string>>;
  readonly booleans: ReadonlySet<string>;
  /**
   * The repeatable flags (`PR_READY_FLAGS.lists`), every occurrence in argv
   * order. OPTIONAL because this is an in-process contract too --
   * ../pr/mergeunit.ts, ../shadow/run.ts and ../report/objects.ts all build a
   * `PrReadyInput` directly -- and none of the three excludes a check.
   */
  readonly lists?: Readonly<Record<string, readonly string[]>>;
  readonly repoFlag: string | null;
}

export interface PrReadyDeps {
  /** `date -u +%Y-%m-%dT%H:%M:%SZ`, injected so a report is reproducible. */
  readonly now: () => string;
  /**
   * The path of the executable that is deciding this verdict. Injected for the
   * same reason `now` is: a report a test asserts on must not carry a value
   * that changes with the machine. See "provenance" below for what it answers.
   */
  readonly executable: () => string;
  /** Opens the transport. Returns a message instead of throwing on a bad token. */
  readonly openSource: (
    tokenEnvVar: string,
  ) => { readonly ok: true; readonly source: PrStateSource } | { readonly ok: false; readonly message: string };
  /**
   * What the checkout at the `--repo` root (default cwd) has checked out, or
   * `null` when it is not a git checkout, is detached, or git could not be
   * read (zheref/nen#245). Injected for the same reason `now` is: a test must
   * not depend on whichever branch the suite happens to run from. It only ever
   * produces a WARNING -- never a verdict, never an exit code.
   */
  readonly localCheckout: (repoRoot: string) => LocalCheckout | null;
  /**
   * The environment, read for `GITHUB_ACTIONS` alone: inside Actions the
   * runner diagnosis names no grant (zheref/nen#224, Feitan F5). OPTIONAL so
   * every in-process caller keeps compiling; absent, `process.env` is read.
   */
  readonly env?: () => Readonly<Record<string, string | undefined>>;
}

/** The local branch tip the head-mismatch warning compares against. */
export interface LocalCheckout {
  readonly branch: string;
  readonly sha: string;
  /** Every configured remote's URL, verbatim from `git config`. */
  readonly remoteUrls: readonly string[];
}

/**
 * Read the checkout's branch, tip and remote URLs through three read-only git
 * calls. Any failure -- not a checkout, no git on PATH, a detached HEAD -- is
 * `null`: the warning this feeds is a courtesy about the caller's OWN checkout,
 * and failing to read that checkout must never turn into a verdict.
 */
export function readLocalCheckout(repoRoot: string): LocalCheckout | null {
  const branch = spawnRunner(GIT, ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoRoot });
  if (branch.spawnFailed || branch.code !== 0) return null;
  const name = branch.stdout.trim();
  // `HEAD` is what `--abbrev-ref` answers on a detached checkout: that is not a
  // checkout OF a branch, so there is no branch tip to compare.
  if (name === "" || name === "HEAD") return null;
  const tip = spawnRunner(GIT, ["rev-parse", "HEAD"], { cwd: repoRoot });
  if (tip.spawnFailed || tip.code !== 0) return null;
  const remotes = spawnRunner(GIT, ["config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: repoRoot });
  const remoteUrls =
    remotes.spawnFailed || remotes.code !== 0
      ? []
      : remotes.stdout
          .split("\n")
          .map((line): string => line.trim().split(/\s+/)[1] ?? "")
          .filter((url): boolean => url !== "");
  return { branch: name, sha: tip.stdout.trim(), remoteUrls };
}

// The hosts a remote may name for it to be THIS pull request's repository.
// `pr ready` reads github.com and nothing else (its client is opened with no
// `baseUrl`), so a remote on any other host names some other repository, and
// `ssh.github.com` is GitHub's own SSH-over-443 endpoint.
const GITHUB_HOSTS: ReadonlySet<string> = new Set(["github.com", "ssh.github.com"]);

/**
 * Whether a remote URL names `owner/repo` ON GITHUB. The URL is PARSED and its
 * host validated -- never matched on its trailing slug alone, which would accept
 * `https://github.com.evil/o/r` or a local path ending in `o/r` (Copilot's
 * review of zheref/nen#255). Accepted forms: `https://`/`http://`/`ssh://`/
 * `git://` URLs (credentials and a port allowed), and scp-style
 * `[user@]github.com:o/r`. `.git` and trailing slashes are optional; the
 * comparison is case-insensitive, as GitHub's own slugs are. A checkout with no
 * remote naming the pull request's repository is not "a checkout of the PR's
 * head branch", however its branch is named -- `main` exists in every
 * repository.
 */
export function remoteNamesRepo(url: string, owner: string, repo: string): boolean {
  const trimmed = url.trim();
  let host: string;
  let path: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(trimmed);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return false;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) return false;
    host = parsed.hostname;
    path = parsed.pathname;
  } else if (scp !== null) {
    host = scp[1] ?? "";
    path = scp[2] ?? "";
  } else {
    return false;
  }
  if (!GITHUB_HOSTS.has(host.toLowerCase())) return false;
  const slug = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  return slug === `${owner}/${repo}`.toLowerCase();
}

export const defaultDeps: PrReadyDeps = {
  now: (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  // `process.execPath`, NOT `import.meta.url`: a compiled bun binary's
  // `import.meta.url` is `/$bunfs/...`, a path on no filesystem, which is the
  // whole reason ../taxonomy-purity.test.ts forbids that constant outright.
  executable: (): string => process.execPath,
  openSource: (
    tokenEnvVar,
  ): { readonly ok: true; readonly source: PrStateSource } | { readonly ok: false; readonly message: string } => {
    const token = tokenFromEnv(tokenEnvVar);
    if (!token.ok) return { ok: false, message: token.message };
    return { ok: true, source: createClient(token.token) };
  },
  localCheckout: readLocalCheckout,
};

// ── the frozen machine contract ─────────────────────────────────────────────
//
// FROZEN AT v0.1 FROM THE FIRST RELEASE. §1 makes `--json` "a stable contract
// for Hatsu and Ninjutsu ... stable from the first release", and §10 states the
// consumption shape every ported skill follows: run `nen pr ready <ref> --json`,
// quote the verdict verbatim, render the conjunct table FROM THE JSON, and add
// only the judgment layer. Two independent consumers read this shape, so the
// rules below are part of the deliverable and not documentation of it:
//
//   * `contract` is the FIRST thing a consumer reads and the thing it refuses
//     on. A consumer that does not recognise the string must stop, not
//     best-effort the fields it happens to know -- that is the same failure
//     ../schema/gates.ts's `version` exists to prevent, one layer up.
//   * ADDING a field is compatible and does NOT bump the version. REMOVING one,
//     RENAMING one, or changing what a value MEANS bumps it, and both consumers
//     are updated in the same change.
//   * `verdict` is a CLOSED set of three: `ready`, `not-ready`, `unevaluated`.
//     A consumer that treats anything it does not recognise as `ready` has
//     inverted the whole point; the safe reading of an unknown verdict is
//     `unevaluated` (SKILL.md § 4: absence is never a pass).
//   * `gateLine` is the string to QUOTE. It is the gate's own sentence, and on
//     a not-ready it is the FIRST failing conjunct's reason -- never a summary,
//     never a list. A skill that paraphrases it has re-derived the verdict.
//   * `conjuncts` is ALWAYS all six rows, ALWAYS in evaluation order, and
//     `status` is `ready` | `failed` | `unevaluated`. EVERY row is evaluated
//     (zheref/nen#248); `unevaluated` now means "could not be computed" and the
//     row's `missing` names the fact that was missing. It MUST NOT be rendered
//     as passing. `failing` lists every failed row; `firstFailing` is kept.
//   * `judgedHead` is the head commit the verdict was decided against --
//     GitHub's head at the moment of the read, which is not necessarily the
//     caller's local tip (zheref/nen#245). `localHead` says, when the verb ran
//     inside a checkout of the pull request's head branch, what that tip is.
//   * `caveats` is the fixed "what the gate does not decide" set. It travels
//     with the verdict so every consumer states the same three things rather
//     than each keeping its own copy to drift.
//   * `meta` is context, never evidence. Nothing in it is a conjunct and
//     nothing in it may be read as one.
//
// ── provenance: what it is here, and what it is NOT (zheref/nen#16) ─────────
//
// bankai-core's `cli/src/ports/pr_ready_gate.ts` -- the file this readiness
// core is adopted from -- gained a self-reported provenance line in BC-PR-#934,
// answering "which copy of me decided this" on every invocation. The question
// was real there: the shell script could be sourced from a real checkout or
// from a plugin-cache MIRROR of one, so which bytes ran was genuinely ambiguous
// and only the tree and commit could settle it.
//
// NEN'S ANSWER TO THE SAME QUESTION IS DIFFERENT, because nen's ambiguity is:
//
//   * NOT a checkout SHA. A compiled binary has no checkout at evaluation time
//     and no `.git` to read -- `import.meta.url` inside one is `/$bunfs/...`,
//     which is why ../taxonomy-purity.test.ts forbids that constant outright.
//     Asking a released binary which commit built it would mean baking an
//     answer in at build time that a locally-built one would state just as
//     confidently and just as unverifiably.
//   * NOT a checkout-vs-cache CLASS either, which is bankai-core#938's
//     shell-only half and stays N/A here (D16/AK-11: Akatsuki has no host for a
//     bash-tree self-identification guard).
//   * IT IS THE VERSION AND THE PATH. `nen --version` says which nen a caller
//     BELIEVES it has; `meta.generator.executable` says which file actually
//     produced this verdict -- a checksum-verified binary under the bootstrap
//     cache (`~/.cache/nen/<source>/<ref>/...`), a locally built one, or `bun
//     src/index.ts` out of a working tree. Those three can carry the same
//     `version` string and different behaviour, and that is the whole of what
//     is ambiguous about a nen verdict. The version is verifiable against the
//     published SHA256SUMS for a ref; the path is what says WHICH of them ran.
//
// WHERE IT SURFACES: in `--json`'s `meta.generator` (already carried `program`
// and `version`; `executable` is ADDITIVE and therefore does not bump v0.1, by
// this contract's own rule above), and in `--explain`, which is the rendering a
// human reads at a gate and which named the binary nowhere at all.
//
// WHERE IT DELIBERATELY DOES NOT: on stderr, unconditionally, the way the shell
// printed it. The shell had no structured output to put it in, so stderr was
// the only place left; nen has one, and every verb in this binary shares one
// stderr that callers already treat as diagnostics. `pr ready` is not
// privileged among thirty-odd verbs, and a provenance line on every invocation
// of one of them is a line the other thirty would each have to justify not
// printing. The report carries it; a caller that wants it reads the report.
export const CONTRACT = "nen.pr.ready/v1";

export type Verdict = "ready" | "not-ready" | "unevaluated" | "merged" | "closed";

export interface ReadyReport {
  readonly terminal?: { readonly state: "merged" | "closed"; readonly mergeCommit: string | null };
  /** #532: caller-supplied inputs without a base gate produce a judgement. */
  readonly authority?: "caller-supplied";
  readonly contract: string;
  readonly verdict: Verdict;
  /** The line to quote verbatim. */
  readonly gateLine: string;
  readonly firstFailing: string | null;
  /**
   * EVERY failed row's id, in evaluation order (zheref/nen#248). Empty on a
   * ready or an unevaluated report. Additive to v0.1; `firstFailing` is kept
   * and is always `failing[0] ?? null`.
   */
  readonly failing: readonly ConjunctId[];
  /**
   * The head commit this verdict was decided against -- GitHub's head for the
   * pull request at the moment it was read, `null` when it could not be read
   * (zheref/nen#245). The same value as `meta.headSha`, promoted to the top
   * level because it is what a caller compares against its own tip. Additive.
   */
  readonly judgedHead: string | null;
  /**
   * The caller's own checkout, when the verb ran inside a checkout of this pull
   * request's head branch (the branch name matches AND a remote names the
   * repository); `null` otherwise. `matches: false` is the in-flight-push case
   * zheref/nen#245 is about, and it also puts a warning naming both SHAs in
   * `meta.warnings`. Never a verdict and never an exit code. Additive.
   */
  readonly localHead: {
    readonly branch: string;
    readonly sha: string;
    readonly matches: boolean;
  } | null;
  readonly conjuncts: readonly Conjunct[];
  readonly caveats: typeof CAVEATS;
  /** What would fix an `unevaluated`; `null` for a decided verdict. */
  readonly remedy: string | null;
  readonly meta: ReadyMeta;
}

/** One `checks.excluded` entry in `meta.declaredExclusions`. */
export type DeclaredExclusionReport = Omit<DeclaredExclusionOutcome, "matched"> & {
  readonly matched: readonly string[] | null;
};

export interface ReadyMeta {
  readonly aiReviewers?: AiReviewersReading;
  /** The ref exactly as the caller typed it. */
  readonly ref: string;
  readonly repo: string;
  readonly pr: number;
  readonly headSha: string | null;
  readonly reviewers: readonly string[];
  readonly approvers: readonly string[];
  readonly approvalPolicy: "required" | "review-round-only" | "merge-is-approval";
  readonly roundPolicy: RoundPolicy;
  readonly excludeRun: string | null;
  /**
   * `--require-head <sha>` as given (zheref/nen#245) AND VERIFIED against
   * GitHub's head, or `null`. Non-null means it MATCHED: a mismatch prints no
   * verdict report, and an unevaluated report -- GitHub never read, so nothing
   * compared -- carries `null` even when the flag was given.
   */
  readonly requiredHead: string | null;
  /**
   * `--exclude-check <name>` (name-based exclusion, zheref/nen#216), the names actually applied --
   * always the ARRAY, empty when the flag was not given, never `null`: unlike
   * `excludeRun` (one carve-out or none), this is a set, and an empty set and
   * "unspecified" already coincide in the CON-32(a) reading, so there is no
   * second state worth a second sentinel for.
   */
  readonly excludedChecks: readonly string[];
  /**
   * `nen/gates.json`'s `checks.excluded` (zheref/nen#249), every declared
   * exclusion with its reason, ruling date, `until`, its `status` and the
   * rollup labels it named. `status` is one of five:
   *   `honoured`      applied: every label in `matched` was dropped;
   *   `expired`       its date `until` has passed: not applied;
   *   `not-yet-ruled` its `ruled` date is after today (UTC): not applied;
   *   `unknown-date`  the evaluation time could not be read: not applied;
   *   `in-force`      ONLY on an unevaluated report: in force by its dates,
   *                   but nothing was applied (see `declaredExclusionsSource`).
   * `matched` is `null` on an unevaluated report -- the rollup was never read,
   * so nothing was matched and "matched nothing" would be a claim about it.
   * Always the array, empty when the file declares none or identities came
   * from `--reviewers`. Additive to v0.1. `excludedChecks` above stays the
   * FLAG's names only; the two sources are reported apart because one is a
   * per-invocation choice and the other a standing ruling.
   */
  readonly declaredExclusions: readonly DeclaredExclusionReport[];
  /**
   * WHERE `declaredExclusions` came from: `<repo>@<base> and <repo>@<default>
   * (intersection)` on a decided report (#403), both immutable snapshot OIDs.
   * Unevaluated entries retain their unverified/local or base-only source:
   * nothing was applied. `null` on the flags-only identity path.
   */
  readonly declaredExclusionsSource: string | null;
  /**
   * Quiet facts that changed nothing a reader could see (hanten round 2, N3):
   * an unread trusted source when no declaration is visible locally or on
   * the other valid side. Rendered by `--explain`,
   * never by the default output. Always the array. Additive.
   */
  readonly notes: readonly string[];
  /**
   * Each configured reviewer's review rounds against `nen/gates.json`'s
   * `round_policy.minRounds`/`.maxRounds` (zheref/nen#240): requested (from
   * the timeline; `null` when it could not be read), posted, the rounds
   * counted, and a `min`/`max` status. ABSENT when the file states neither key
   * or the rounds-owed row was not judged through the ordinary owed-round
   * path, so such a report is byte-identical to before. Context, never a
   * conjunct. Additive to v0.1.
   */
  readonly roundCounts?: RoundCounts;
  /**
   * For each check CON-32(a) is still WAITING on at the judged head -- queued,
   * not started, after every exclusion -- whether any ONLINE runner carries
   * its `runs-on` labels (zheref/nen#224): `determination` is `online`,
   * `offline-only`, `no-runner`, `github-hosted`, `started` or `undetermined`,
   * `infrastructureStall` is `true` only for the two stall readings, and an
   * undetermined one says why and names any `missingPermission`. ABSENT when
   * nothing is waiting, on an unevaluated report, and on the default output
   * (only `--explain` and `--json` read it). A DIAGNOSIS: it never changes the
   * verdict, a row or the exit code. Additive to v0.1.
   */
  readonly runnerAvailability?: readonly WaitingCheckDiagnosis[];
  /**
   * The live plugin-version collision limb's whole result (zheref/nen#663):
   * status, line, the policy source (always the default-branch tip's
   * `nen/gates.json`), the proposed version, every collision, every missing
   * piece of evidence and the read counts. Without the opt-in it is ABSENT,
   * nothing more is read and the report is byte-identical -- including when
   * the default tip's file cannot be read, parsed or validated and no copy
   * shows the opt-in. Only an opted-in repository (the default tip declares
   * it, or, when the default tip cannot decide, its raw JSON or a copy
   * does) gets an `unknown` limb for an unreadable default tip. The verdict
   * reads it only through the `checks-green` row. Additive to v0.1.
   */
  readonly versionCollision?: VersionCollisionResult;
  readonly deliveryPr: boolean | null;
  /**
   * Whether CON-30's `dependabot_carve_out` fired for this pull request
   * (zheref/nen#18). `null` when the gate never ran far enough to ask -- an
   * unevaluated report -- and never `true` on the `--reviewers` identity path,
   * which names no file and therefore declares no carve-out.
   */
  readonly dependabotCarveOut: boolean | null;
  /**
   * Where the identities the verdict applied came from. `path` is the file they
   * were parsed from -- since zheref/nen#372, `<owner>/<repo>@<sha>:nen/gates.json`
   * when they were read at the pull request's base -- and `null` when
   * `--reviewers` supplied them. `read` (additive, zheref/nen#372) says which
   * route:
   *   `base`             `nen/gates.json` at the pull request's base commit;
   *   `local-fallback`   the checkout's own file, because the base could not
   *                      be READ, or a `--gates` file inside the checkout --
   *                      `meta.warnings` says why; `pr merge` and `watch
   *                      until --until ready` refuse a verdict on it;
   *   `gates-flag`       a `--gates` file outside the checkout, the caller's word;
   *   `local-unverified` ONLY on an unevaluated report: the checkout's own
   *                      file, NOT applied -- GitHub was never read, or the
   *                      base declares no file or one this build refuses;
   *   `flags-unverified` `--reviewers` supplied them with no gates file in the
   *                      checkout, and the base could not be READ, so whether
   *                      it declares a gate is unknown (round 2); refused like
   *                      `local-fallback`;
   *   `null`             `--reviewers` supplied them, and the base was read
   *                      and declares no file. With a gates file in the
   *                      checkout OR at the base, `--reviewers` only narrows
   *                      the configured reviewer set.
   * `trustedIdentitiesRead` is the allow-list `--require-base-gates`, `pr
   * merge` and `watch until --until ready` apply.
   */
  readonly identities: {
    readonly source: "schema" | "flags";
    readonly path: string | null;
    readonly read: IdentitiesRead | null;
  };
  readonly warnings: readonly string[];
  readonly evaluatedAt: string;
  /**
   * WHICH BINARY DECIDED THIS. See the provenance note above the contract.
   * `executable` is additive at v0.1 and carries the resolved path of the
   * process that produced the report, never a checkout SHA -- nen has no
   * checkout at evaluation time.
   */
  readonly generator: {
    readonly program: string;
    readonly version: string;
    readonly executable: string;
  };
}

// ── ref resolution ──────────────────────────────────────────────────────────

export class RefError extends Error {}

export interface ResolvedRef extends PrRef {
  readonly number: number;
  readonly typed: string;
}

// ── the coded-ref split, and why there are TWO regexes ──────────────────────
//
// `<CODE>#<N>` is the UNAMBIGUOUS spelling: the '#' says exactly where the
// code ends, so the code group can stay greedy and no split is ever guessed.
const HASH_REF = /^([A-Za-z][A-Za-z0-9]*)#([0-9]+)$/;
// The no-# shorthand has no delimiter, so the split is a stated RULE, never a
// guess: the number is the LONGEST trailing run of digits, and the code is
// whatever precedes it. The lazy `*?` implements exactly that -- the digit
// group, anchored at `$`, swallows the whole trailing run instead of the one
// digit backtracking would concede it.
//
// zheref/nen#26: these were one regex, /^([A-Za-z][A-Za-z0-9]*)#?([0-9]+)$/,
// whose GREEDY first group plus optional '#' meant backtracking handed the
// digit group exactly ONE trailing digit -- 'BC925' read as code 'BC92' +
// number '5' -- so the shorthand only ever worked for single-digit numbers.
//
// PRECEDENCE, for a code that itself ends in a digit (codes are registry
// data and may carry digits after the first letter -- this binary has no
// opinion): the shorthand ALWAYS takes the longest trailing digit run, so
// 'A2925' splits as code 'A' + number 2925 even when the registry lists an
// 'A2'. A repository whose code ends in a digit can only be addressed with
// the '#' present -- the shorthand never consults the registry to out-guess
// its own rule, because a split that changed meaning when a registry gained
// a code would make the same typed ref name two different pull requests.
const SHORTHAND_REF = /^([A-Za-z][A-Za-z0-9]*?)([0-9]+)$/;
const BARE_REF = /^([0-9]+)$/;
const OWNER_SLUG = /^([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;

function splitSlug(slug: string): PrRef | null {
  const match = OWNER_SLUG.exec(slug);
  if (match === null) return null;
  return { owner: match[1] ?? "", repo: match[2] ?? "" };
}

/**
 * `<CODE>#<N>`, `<CODE><N>` or a bare `<N>` with `--gh-repo`.
 *
 * The `#` is optional and the code is CASE-INSENSITIVE, both carried from the
 * pr-state skill's own grammar. The no-# shorthand splits at the LONGEST
 * trailing run of digits (see SHORTHAND_REF above for the rule and its
 * precedence over digit-ending codes). An unknown code is an ERROR THAT NAMES
 * THE VALID ONES rather than a guess -- and when the token came through the
 * shorthand split, the error also states the split it applied and points at
 * the '#'-present form, because "'BC92' is not a product code" alone reads as
 * a registry problem when the actual problem is a missing '#'. A bare number
 * with no `--gh-repo` is an error rather than an assumption about the current
 * directory -- this verb is invoked across repositories, and guessing which
 * one is exactly the shortcut the skill exists to prevent.
 */
export function resolveRef(
  typed: string,
  ghRepoFlag: string | undefined,
  registry: () => ProductCodeRegistry,
): ResolvedRef {
  const explicit = ghRepoFlag === undefined ? null : splitSlug(ghRepoFlag);
  if (ghRepoFlag !== undefined && explicit === null) {
    throw new RefError(`--gh-repo takes an 'owner/name' slug, got '${ghRepoFlag}'.`);
  }

  const bare = BARE_REF.exec(typed);
  if (bare !== null) {
    if (explicit === null) {
      throw new RefError(
        `'${typed}' is a bare pull-request number and names no repository. Either write it as <CODE>#${typed} -- the code is resolved through the target repository's ${REPOS_FILE} -- or pass --gh-repo owner/name. Guessing the repository from the current directory is the one shortcut this verb refuses.`,
      );
    }
    return { ...explicit, number: Number.parseInt(typed, 10), typed };
  }

  const hash = HASH_REF.exec(typed);
  // The shorthand is tried only when the '#' form did not match, so a typed
  // '#' always decides the split and the rule below never competes with it.
  const shorthand = hash === null ? SHORTHAND_REF.exec(typed) : null;
  const coded = hash ?? shorthand;
  if (coded === null) {
    throw new RefError(
      `'${typed}' is not a pull-request reference. Write <CODE>#<N> (the '#' is optional) or a bare <N> together with --gh-repo owner/name.`,
    );
  }
  const code = coded[1] ?? "";
  const number = Number.parseInt(coded[2] ?? "", 10);
  // An explicit --gh-repo WINS over the code, and does not have to agree with
  // it: a caller naming both has said which repository it means, and refusing
  // the combination would make the flag useless for a repository the registry
  // does not list at all.
  if (explicit !== null) return { ...explicit, number, typed };

  // A no-# token that fails code resolution must say HOW it was split, or the
  // refusal misdirects (zheref/nen#26): 'BC92' failing lookup reads as a
  // registry problem, when the caller's actual problem may be the split itself.
  const shorthandHint =
    shorthand === null
      ? ""
      : ` The ref '${typed}' carries no '#', so it was split by the shorthand's rule -- the number is the longest trailing digit run -- as code '${code}' + number ${number}. If that is not the split you meant, put a '#' between code and number: <CODE>#<N> is the unambiguous form.`;
  const slug = resolveProductCode(code, registry(), {
    explicitForm: (name): string => `--gh-repo owner/${name}`,
    unknownHint: shorthandHint,
  });
  return { ...slug, number, typed };
}

/** The registry view a product-code lookup reads: `loadRepoRegistry`'s own shape, narrowed to the two fields it consults. */
export interface ProductCodeRegistry {
  readonly productCodes: Readonly<Record<string, string>>;
  readonly consumers: readonly { readonly repo: string; readonly code: string | null }[];
}

/** What a caller of `resolveProductCode` adds to its refusals -- the parts that differ per verb. */
export interface ProductCodeLookup {
  /**
   * How THIS verb lets a caller name the repository explicitly, given the bare
   * repository name -- `pr ready`'s `--gh-repo owner/<name>`, `pr merge`'s
   * `owner/<name>#<n>` -- for the refusal when the registry cannot state an
   * owner. A remedy naming a flag the verb does not take is no remedy.
   */
  readonly explicitForm: (name: string) => string;
  /** Appended to the unknown-code refusal (`resolveRef`'s shorthand-split hint). */
  readonly unknownHint?: string;
}

/**
 * ASCII-ONLY case folding: `A`-`Z` become `a`-`z`, and every other character
 * is left exactly as it is (Feitan, E3 review of zheref/nen#269).
 *
 * NOT `toLowerCase()`, which folds by Unicode's rules: U+212A KELVIN SIGN
 * lowercases to an ASCII `k`, so a registry key spelled with it matched a
 * typed `K#5` -- a code nobody can see is different from `K` resolving a ref
 * to whatever repository that key names. Every code a caller can TYPE is ASCII
 * (`resolveRef`'s HASH_REF/SHORTHAND_REF, ../release/unitcheck.ts's
 * PRODUCT_CODE), so folding ASCII only loses no legitimate match, and a
 * non-ASCII key can now match nothing a caller typed.
 */
function foldAsciiCase(value: string): string {
  return value.replace(/[A-Z]/g, (letter): string => letter.toLowerCase());
}

/**
 * A registry key as a refusal prints it: every character outside printable
 * ASCII written as its `\u{...}` code point, so a KELVIN SIGN key reads
 * `\u{212a}` rather than a `K` indistinguishable from the one that did not
 * match it.
 */
function displayCode(value: string): string {
  return value.replace(/[^\x20-\x7e]/gu, (char): string => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`);
}

/**
 * A product code, resolved to the repository it names through the target
 * repository's registry: `consumers[].code` first (a full slug), then
 * `product_codes` (a bare name, owner taken from the consumers only when they
 * agree on one). Case-insensitive over ASCII letters only (`foldAsciiCase`).
 * An unknown code is a `RefError` naming the known ones -- never a guess.
 *
 * A CODE THAT MATCHES TWO DIFFERENTLY-SPELLED KEYS IS REFUSED, NEVER PICKED
 * (Feitan, E3 review). ../schema/repos.ts refuses a duplicate code by EXACT
 * comparison, so consumers coded `NE` and `ne` both load -- and a
 * case-insensitive lookup that took the first match resolved `nE#5` to
 * whichever one the file happened to list first. `release unit-check` allows a
 * code naming another repository, so that was a read of the wrong
 * repository's pull request with nothing on screen to say so. The refusal
 * names every matching key, where it sits, and the repository it names. "Two
 * keys" means two SPELLINGS: the same code declared in both `consumers[]` and
 * `product_codes` (`KP` and `KP`) is the ordinary registry shape, one key in
 * two places, and keeps its consumers-first precedence.
 *
 * EXPORTED SO THERE IS ONE LOOKUP (zheref/nen#269). `pr merge` and `release
 * unit-check` accept `<CODE>#<n>` too, and "resolves the same way `pr ready`
 * does" is only true by construction if they call THIS rather than a second
 * copy that could drift -- zheref/nen#20 is what two sibling resolvers
 * drifting apart looks like.
 */
export function resolveProductCode(code: string, loaded: ProductCodeRegistry, lookup: ProductCodeLookup): PrRef {
  const wanted = foldAsciiCase(code);
  const consumerMatches = loaded.consumers.filter(
    (consumer): boolean => consumer.code !== null && foldAsciiCase(consumer.code) === wanted,
  );
  const productCodeMatches = Object.entries(loaded.productCodes).filter(
    ([key]): boolean => foldAsciiCase(key) === wanted,
  );
  const spellings = new Set([
    ...consumerMatches.map((consumer): string => consumer.code ?? ""),
    ...productCodeMatches.map(([key]): string => key),
  ]);
  if (spellings.size > 1) {
    const matched = [
      ...consumerMatches.map((consumer): string => `consumers[].code '${displayCode(consumer.code ?? "")}' -> '${consumer.repo}'`),
      ...productCodeMatches.map(([key, name]): string => `product_codes '${displayCode(key)}' -> '${name}'`),
    ];
    throw new RefError(
      `'${code}' matches ${spellings.size} differently-spelled product codes in the target repository's registry once letter case is ignored: ${matched.join(", ")}. nen will not pick one -- a guess here resolves the ref to a repository nobody named. Make the codes differ by more than letter case in the registry.`,
    );
  }
  for (const consumer of consumerMatches) {
    const slug = splitSlug(consumer.repo);
    if (slug !== null) return slug;
  }
  for (const [, name] of productCodeMatches) {
    const slug = splitSlug(name);
    if (slug !== null) return slug;
    // The registry's `product_codes` map a code to a bare repository NAME,
    // while `consumers[].repo` carries a full slug. When only the bare name is
    // available the owner is taken from the registry's own consumers -- and
    // ONLY when they agree on one, because picking one of several owners would
    // resolve a reference to a repository nobody named.
    const owners = new Set(
      loaded.consumers
        .map((consumer): string => splitSlug(consumer.repo)?.owner ?? "")
        .filter((owner): boolean => owner !== ""),
    );
    if (owners.size === 1) {
      const owner = [...owners][0] ?? "";
      return { owner, repo: name };
    }
    throw new RefError(
      `'${code}' resolves to the repository name '${name}', but the registry does not state its owner and its consumers name ${owners.size} different owners. Pass ${lookup.explicitForm(name)}.`,
    );
  }
  const known = [
    ...new Set([
      ...Object.keys(loaded.productCodes),
      ...loaded.consumers.map((consumer): string => consumer.code ?? "").filter((c): boolean => c !== ""),
    ]),
  ].sort();
  throw new RefError(
    `'${code}' is not a product code in the target repository's registry. Known codes: ${known.map(displayCode).join(", ") || "(none)"}. Codes are resolved from the file at run time, never from memory -- they change.${lookup.unknownHint ?? ""}`,
  );
}

// ── identity resolution ─────────────────────────────────────────────────────

export interface ResolvedIdentities {
  readonly identities: GateIdentities;
  readonly source: "schema" | "flags";
  readonly path: string | null;
}

export class IdentityError extends Error {}

/**
 * The base supplied no gate this verdict may apply (zheref/nen#372): it
 * declares no `nen/gates.json` and no `--reviewers` was given, or it carries
 * one this build refuses. Thrown from the fetch's identity hook and turned
 * into an `unevaluated` report -- never a verdict, never `ready`.
 */
export class GateUnavailableError extends Error {
  readonly remedy: string;
  constructor(message: string, remedy: string) {
    super(message);
    this.name = "GateUnavailableError";
    this.remedy = remedy;
  }
}

/** Which route the identities a report applied took (zheref/nen#372); see `ReadyMeta.identities`. */
export type IdentitiesRead = "base" | "local-fallback" | "gates-flag" | "local-unverified" | "flags-unverified";

/**
 * The routes a verdict may rest on when the caller asks for the base's gate
 * (`--require-base-gates`, `pr merge`, `watch until --until ready`;
 * zheref/nen#372 round 2): the base's file, a `--gates` file outside the
 * checkout, or `--reviewers` on a base that was read and declares no file
 * (`null` -- since round 2 the base is read on every `--reviewers` route, so
 * an evaluated `null` always means exactly that). An ALLOW-list: an absent
 * `meta.identities`, or a route a later build adds, is not trusted.
 */
export function trustedIdentitiesRead(read: IdentitiesRead | null | undefined): boolean {
  return read === "base" || read === "gates-flag" || read === null;
}

/** The identities a report APPLIED: the resolved ones, or the base's in their place. */
interface AppliedIdentities extends ResolvedIdentities {
  readonly read: IdentitiesRead | null;
  /** Loud: the fallback's warning, when the base could not supply the file. */
  readonly warnings: readonly string[];
  /** `<owner>/<repo>@<sha>` when `read` is `base`: where its declarations live. */
  readonly origin?: string;
}

/**
 * Reviewer identities from a NAME LIST alone -- the original's `default:` arm,
 * made explicit.
 *
 * Every reviewer matches its own login case-insensitively and has nothing else:
 * no review check (so no delivery-PR abstain can satisfy its round), no round
 * check (so no silent check stands in for a review), no bounded exemption (so a
 * head it was never asked about is still waited on), no delivery carve-out. Each
 * of those is the CONSERVATIVE reading, which is why a reduced identity set can
 * only ever hold the gate SHUT longer than the full one -- never open it.
 *
 * The delivery author pattern is one that matches NOTHING, so the CON-40
 * carve-out is unreachable without a file. A carve-out WIDENS the gate; a
 * carve-out configured by nobody must therefore not fire.
 *
 * `approvers` IS TAKEN LITERALLY -- this function does not itself distinguish
 * an omitted `--approvers` from an explicitly empty one, and it must not: that
 * is a CALLER decision (`resolveIdentities`/`prReady`, below), because only the
 * caller knows whether the array it is holding came from a flag the operator
 * typed or from this function's own absence. Passing `[]` here always means
 * "the approve limb is vacuous", the reading ../gates/predicates.ts documents.
 * zheref/nen#2's review record: collapsing "the flag was never given" into that
 * same `[]` one layer up (rather than here) made `--reviewers a,b` with no
 * `--approvers` silently return `ready` on an unapproved pull request -- CON-32(b)'s
 * approve limb going vacuously true through the one identity source every
 * repository without a `nen/gates.json` actually uses. Fixed at the call
 * site: an omitted `--approvers` now defaults to the REVIEWER set (the
 * conservative reading -- every named reviewer must approve, never nobody).
 */
export function identitiesFromFlags(
  reviewers: readonly string[],
  approvers: readonly string[],
  logins: ReadonlyMap<string, readonly string[]> = new Map(),
): GateIdentities {
  const list: ReviewerIdentity[] = reviewers.map((name): ReviewerIdentity => ({
    name,
    // The WHOLE login, never a substring (Feitan F1 on zheref/nen#264): the
    // name itself, or -- when --reviewer-login states them -- exactly those
    // logins and nothing else. Nothing is built in.
    loginPattern: exactLoginPattern(logins.get(name) ?? name),
    reviewCheckPattern: null,
    roundCheckPattern: null,
    enrolmentCheckPattern: null,
    boundedPolicyExempt: false,
    deliveryHolisticPass: false,
    approvesWhenPostedAtHead: false,
  }));
  const byName = new Map(list.map((entry): [string, ReviewerIdentity] => [entry.name, entry]));
  return {
    path: "(flags)",
    version: 1,
    reviewers: list,
    // An EXPLICITLY empty approver set is a caller that said what it means, and
    // makes the approve limb vacuous -- the reading ../gates/predicates.ts
    // documents. The FILE is refused for being silent about it; a flag is not
    // silent PROVIDED the caller above never hands this an empty array to mean
    // "unspecified" -- see the doc comment above.
    defaultApprovers: approvers,
    approvalPolicy: "required",
    baseReviewers: reviewers,
    // NO STALL OVERRIDE ON THE FLAGS PATH: `--reviewers a,b` names no file, so
    // there is nothing that could declare `round_policy.stallMinutes`. The
    // caller's own STALL_MINUTES default applies, same as it always has.
    stallMinutes: null,
    delivery: { authorPattern: /(?!)/, headRefPrefixes: [], labels: [] },
    // NO CARVE-OUT ON THE FLAGS PATH, and that is the conservative reading
    // rather than an omission (zheref/nen#18). CON-30's carve-out clears review
    // rounds for an author nobody reviews, on the strength of check contexts a
    // FILE names; `--reviewers a,b` names no file, so there is nothing that
    // could say which contexts stand in for a round. Inventing a default here
    // would be inventing the one rule whose whole purpose is to be declared.
    dependabotCarveOut: null,
    reviewer: (name): ReviewerIdentity | undefined => byName.get(name),
  };
}

// `safePattern` -- "an unparseable or catastrophic reviewer name matches
// NOTHING" -- now lives in ../schema/pattern.js and is IMPORTED rather than
// spelled here (zheref/nen#8, review MAJOR 1). It had a second, byte-identical
// body in ../gates/predicates.ts, and only this one was ever given the shape
// guard -- which left the UNGUARDED copy on the path production actually takes,
// since `identitiesFromFlags` above is never called once the target repository
// ships a `nen/gates.json`. One implementation, one guard, two importers;
// the contract and the reasoning are in that file's header.

/**
 * Where the reviewer identities come from, and -- for `--gates` -- WHICH FILE.
 *
 * A RELATIVE `--gates` IS RESOLVED AGAINST THE `--repo` ROOT (zheref/nen#8 item
 * 4). That is a decision, so here is the reasoning rather than the rule alone:
 *
 *   * Every other path this verb reads is anchored to the target repository --
 *     `nen/repos.json` for the ref, `nen/gates.json` two branches below,
 *     both through `schemaPath(repoRoot, ...)`. `--gates` was the one exception,
 *     and it was an exception nobody chose: `readFileSync(gatesFlag)` simply
 *     inherits `process.cwd()`.
 *   * The failure that exception produces is SILENT and WRONG, which is the
 *     worst pair available to a gate. `--repo ../other --gates nen/gates.json`
 *     from a checkout that also has a `nen/gates.json` read the CURRENT
 *     directory's reviewers, judged the OTHER repository's pull request against
 *     them, and reported a verdict -- with `meta.identities.path` printing the
 *     bare relative string, so nothing on screen said which file had been read.
 *   * An ABSOLUTE path is used as-is. `--gates` exists so the shadow window can
 *     point at a gates file that lives in neither repository, and taking that
 *     away would be a different defect.
 *
 * The path reported in `--explain` and `--json` is the RESOLVED, absolute one,
 * so a reader can always see which file the verdict was computed from.
 *
 * A `--gates` that does not resolve to a readable file is refused HERE, by this
 * codebase's own path-bearing SchemaError, rather than being left to surface as
 * a raw Node `ENOENT` string relayed through a catch. Both callers map it to
 * their own refusal code: `prReady`'s catch below returns 2 for everything this
 * function throws (a missing identity source is "you asked the wrong question",
 * never a verdict), and `nen pr next-blocker` -- which shares this resolver
 * rather than re-spelling it, so the rule above is the same rule there -- maps it
 * through ../index.ts's family contract like every other schema-read failure of
 * that verb.
 */
/**
 * ONE refusal for every way the filesystem can decline to hand over a `--gates`
 * file that exists and is not a directory: an EACCES on the file or a parent, a
 * symlink cycle, a file that vanished between the guard and the read.
 *
 * Shared by the `statSync` and the `readFileSync` below rather than written
 * twice, so the two cannot drift into two different messages for the same
 * errno -- and so the property the guards exist for ("no raw Node errno string
 * ever leaves this branch") is one function to check rather than two call sites
 * to keep in step.
 */
function gatesReadFailure(gatesPath: string, gatesFlag: string, error: unknown): SchemaError {
  const code = (error as NodeJS.ErrnoException).code;
  return new SchemaError(
    gatesPath,
    null,
    `could not be read (${code ?? String(error)}). --gates was given '${gatesFlag}'; check the file's permissions, or point the flag at one this process can read.`,
  );
}

export function resolveIdentities(
  repoRoot: string,
  gatesFlag: string | undefined,
  reviewers: readonly string[],
  approvers: readonly string[],
  logins: ReadonlyMap<string, readonly string[]> = new Map(),
): ResolvedIdentities {
  if (gatesFlag !== undefined) {
    // `--gates ""` FIRST, before any resolution. An empty string resolves to
    // the repository root, so without this the operator got "expected a file,
    // found a directory" naming a directory they never typed -- a true sentence
    // about a path this function invented, and one that says nothing about the
    // flag that actually went wrong. The empty flag is a thing the operator can
    // see in their own command line, so it is named there.
    if (gatesFlag.trim() === "") {
      throw new IdentityError(
        `--gates was given an empty path. It names the gates file to read reviewer identities from, so there is nothing to resolve; pass a path, or omit --gates to use the target repository's '${GATES_FILE}'.`,
      );
    }
    // `resolve` is what makes this work on Windows too: an absolute path is
    // normalized and kept, a relative one is joined to the repo root, and
    // neither branch assumes a POSIX separator.
    const gatesPath = isAbsolute(gatesFlag) ? resolve(gatesFlag) : resolve(repoRoot, gatesFlag);
    // The RESOLUTION guard: ONE `statSync(gatesPath, { throwIfNoEntry: false
    // })` answers "does it exist", "is it a directory", and "can it even be
    // read", where this used to be an `existsSync` gate deciding "no such
    // file" ahead of a second, separate `statSync`. `existsSync` is the wrong
    // probe for that question: it returns `false` for ANY access failure, not
    // just ENOENT -- so an EACCES on a parent directory or an ELOOP symlink
    // cycle was misreported as absence here, before this branch ever got a
    // chance to say "could not be read" and name the errno. `throwIfNoEntry:
    // false` turns a genuine ENOENT into `undefined` without throwing, so
    // `undefined` is the ONLY outcome treated as "no such file" below; every
    // error this statSync instead THROWS (EACCES, ELOOP, ...) routes through
    // gatesReadFailure and names its errno, the same refusal the read failure
    // below uses.
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(gatesPath, { throwIfNoEntry: false });
    } catch (error) {
      throw gatesReadFailure(gatesPath, gatesFlag, error);
    }
    // The MISSING-FILE refusal, with the resolution it applied SPELLED OUT: a
    // caller who typed a relative path and got a refusal naming a directory
    // they were not standing in has to be told why, or the message reads as a
    // bug.
    if (stats === undefined) {
      throw new SchemaError(
        gatesPath,
        null,
        `no such file. --gates was given '${gatesFlag}'${
          isAbsolute(gatesFlag)
            ? ""
            : `, which is RELATIVE, so it was resolved against the target repository root '${repoRoot}' -- not the current directory. Every other path this verb reads is anchored to that root, and resolving this one anywhere else would judge that repository against another one's reviewers`
        }. Either pass an absolute path, or pass a path relative to the repository root.`,
      );
    }
    // The DIRECTORY guard.
    if (stats.isDirectory()) {
      throw new SchemaError(gatesPath, null, "expected a file, found a directory");
    }
    // The BACKSTOP the two guards above cannot cover: a file that exists and is
    // not a directory can still fail to open on the READ below -- a vanished
    // file between this statSync and the read, a permission change in that
    // same window, a dangling symlink `open()` resolves differently than
    // `stat()` did. Left unwrapped, that would be the same raw Node errno
    // string relayed through prReady's catch that this whole function exists
    // to stop -- so every way this read can fail leaves through ONE
    // path-bearing error, the shape ../schema/source.ts's readSchemaFile
    // already uses for the in-repo files.
    let text: string;
    try {
      text = readFileSync(gatesPath, "utf8");
    } catch (error) {
      throw gatesReadFailure(gatesPath, gatesFlag, error);
    }
    // Duplicate keys refused by pointer before the parse (Feitan F3).
    const value = parseGatesText(gatesPath, text);
    return { identities: parseGateIdentities(gatesPath, value), source: "schema", path: gatesPath };
  }
  // THE IN-REPO PATH IS THE RESOLVER'S, NOT THIS FILE'S. This verb bypasses
  // `openTaxonomy` on purpose -- `--gates <path>` may point outside the
  // repository -- but "where does gates.json live" is still one question with
  // one answer, and answering it here with a second join is how a repository
  // that has migrated to `nen/` gets told it has no gates file while
  // `nen schema check` reads one.
  //
  // ONLY THE CANONICAL CANDIDATE ADMITS THIS FILE. A `schemas/gates.json`
  // with no `nen/gates.json` beside it is, from here down, a repository that
  // carries no gates file at all -- ../schema/source.ts's own read refuses it
  // the same way, and this verb must fall through to `--reviewers` exactly as
  // it would for a repository with neither, rather than trying a read that can
  // now only throw.
  const inRepo = resolveSchemaFile(repoRoot, GATES_FILE);
  if (inRepo.canonical.present) {
    // Same shaping as the `--gates <path>` branch above: a malformed
    // gates.json must fail as a path-bearing SchemaError, not as a bare
    // SyntaxError with no file/pointer context. readSchemaFile + parseGatesText is the shared
    // reader every other in-repo taxonomy load already goes through (see
    // ../schema/gates.ts's own loadGateIdentities, ../schema/repos.ts's
    // loadRepoRegistry) -- reusing it here instead of hand-rolling a second
    // JSON.parse keeps this the ONE failure channel schema/errors.ts documents.
    const { path, text } = readSchemaFile(repoRoot, GATES_FILE);
    return { identities: parseGateIdentities(path, parseGatesText(path, text)), source: "schema", path };
  }
  if (reviewers.length > 0) {
    return { identities: identitiesFromFlags(reviewers, approvers, logins), source: "flags", path: null };
  }
  throw new IdentityError(
    `no reviewer identities. This gate never falls back to a built-in reviewer set: a binary that guessed the reviewers would judge this repository against another one's and report success. Give it one of: --gates <path>, a '${GATES_FILE}' in the target repository (looked for at '${inRepo.canonical.path}'${
      inRepo.legacy !== null && inRepo.legacy.present
        ? ` -- a legacy '${inRepo.legacy.relative}' is present but is never read; run 'nen scaffold init --accept-detected' (or copy it) to migrate, since the schemas/ fallback was removed in v0.5.0`
        : ""
    }), or --reviewers a,b,c.`,
  );
}

/** Where a `--gates` path sits relative to the `--repo` checkout (zheref/nen#372). */
export type GatesPathClass =
  /** The checkout's own `nen/gates.json`, under any spelling: read at the base. */
  | "own"
  /** Some other file inside the checkout -- head content, applied with a warning. */
  | "inside"
  /** A file outside the checkout: the caller's word. */
  | "outside";

/**
 * `dev`+`ino` of a path, or `null` when it cannot be stat'ed. Read as
 * BigInt: NTFS file ids are 64-bit, and a JS number keeps only 53 bits, so on
 * Windows two different files could share a numeric `ino` and a head file
 * would be taken for the checkout's own `nen/gates.json`.
 */
function fileIdentity(path: string): string | null {
  try {
    const stats = statSync(path, { bigint: true });
    return `${String(stats.dev)}:${String(stats.ino)}`;
  } catch {
    return null;
  }
}

/**
 * Classify a `--gates` path (zheref/nen#372; hanten round 1, Feitan 4).
 *
 * `--gates nen/gates.json` -- the spelling USAGE's own `watch until` example
 * used -- resolves against the `--repo` root to exactly the file the base read
 * exists to replace: in a worktree, the pull request's head. Taking that as
 * "the caller's word" would hand the head its own gate back through a flag
 * whose purpose is to name a DIFFERENT file, so a `--gates` naming the
 * checkout's own file is `own` and is read at the base exactly as the default
 * is. The comparison is the FILE, not its spelling: `dev`+`ino`, so a
 * symlink, a `./` spelling, a case-folded spelling on a case-insensitive
 * volume and a hard link are all the same file. Any OTHER path inside the
 * checkout -- decided by walking the path's real directories up to the root
 * and comparing each one's `dev`+`ino` with the root's -- is still head
 * content: `inside`, applied as given but never as the caller's word.
 */
export function classifyGatesPath(repoRoot: string, path: string): GatesPathClass {
  const own = fileIdentity(resolveSchemaFile(repoRoot, GATES_FILE).canonical.path);
  if (own !== null && fileIdentity(path) === own) return "own";
  const root = fileIdentity(repoRoot);
  if (root === null) return "outside";
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    real = resolve(path);
  }
  for (let dir = dirname(real); ; dir = dirname(dir)) {
    if (fileIdentity(dir) === root) return "inside";
    if (dirname(dir) === dir) return "outside";
  }
}

/** Whether `path` IS the target repository's own `nen/gates.json`; see `classifyGatesPath`. */
export function isOwnGatesFile(repoRoot: string, path: string | null): boolean {
  return path !== null && classifyGatesPath(repoRoot, path) === "own";
}

// ── rendering ───────────────────────────────────────────────────────────────

/** Which route the identities took, on `--explain`'s identities line (zheref/nen#372). */
function identitiesReadSuffix(read: IdentitiesRead | null | undefined): string {
  switch (read) {
    case "base":
      return " (the pull request's base)";
    case "local-fallback":
      return " (LOCAL fallback -- the base could not supply it; see the warning)";
    case "gates-flag":
      return " (--gates, the caller's file)";
    case "local-unverified":
      return " (local, not verified at base)";
    default:
      return "";
  }
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

// `unevaluated` is RENDERED as `unknown` (zheref/nen#248): the JSON value is
// kept so the v0.1 contract's closed set does not move, but the word a human
// reads says what it now means -- this row could not be computed -- with the
// missing fact on the line beneath it.
const STATUS_LABEL: Readonly<Record<string, string>> = {
  ready: "ready",
  failed: "FAILED",
  unevaluated: "unknown",
};

/**
 * The judged-head line, printed UNCONDITIONALLY in the plain and `--explain`
 * renderings (zheref/nen#245): a verdict is about one commit, and a reader who
 * cannot see which one cannot tell a verdict on their push from a verdict on
 * its parent.
 */
export function judgedHeadLine(report: ReadyReport): string {
  return report.judgedHead === null
    ? "  judged head: (unread) -- GitHub's head for this pull request could not be read, so no commit was judged"
    : `  judged head: ${report.judgedHead} (GitHub's head for this pull request when it was read; the verdict is about this commit)`;
}

/** The local-tip warning, or `null` when there is nothing to warn about. */
export function localHeadWarning(report: ReadyReport): string | null {
  if (report.localHead === null || report.localHead.matches || report.judgedHead === null) {
    return null;
  }
  return (
    `head mismatch: GitHub's head for ${report.meta.repo}#${report.meta.pr} is ${report.judgedHead}, ` +
    `but this checkout's '${report.localHead.branch}' is at ${report.localHead.sha}. The verdict is ` +
    "about GitHub's head, not your local commit -- a push may still be in flight. Pass " +
    "--require-head <sha> to refuse any other head."
  );
}

/**
 * `checks.excluded` as `--explain` names it (zheref/nen#249): one line per
 * declared exclusion, its reason verbatim, whether it was honoured, and which
 * checks it removed -- so a verdict a declaration widened says so on the page.
 */
export function renderDeclaredExclusions(report: ReadyReport): string[] {
  return report.meta.declaredExclusions.map((exclusion): string => {
    const named = exclusion.match === "glob" ? `glob '${exclusion.name}'` : `'${exclusion.name}'`;
    const applied = exclusion.status === "honoured";
    const matched =
      exclusion.matched === null
        ? "local, not verified at base; rollup not read, nothing applied"
        : exclusion.matched.length === 0
          ? "names no check at this head"
          : applied
            ? `removed from CON-32(a): ${exclusion.matched.join(", ")}`
            : `labels matched but not removed by this declaration: ${exclusion.matched.join(", ")}`;
    const state = ((): string => {
      switch (exclusion.status) {
        case "honoured":
          return "declared exclusion";
        case "in-force":
          return "declared exclusion (in force by its dates; not applied)";
        case "expired":
          return "declared exclusion EXPIRED, not honoured";
        case "not-yet-ruled":
          return "declared exclusion NOT YET RULED (ruled is after today), not honoured";
        case "unknown-date":
          return "declared exclusion NOT honoured (evaluation date unreadable)";
      }
    })();
    return `  ${state}: ${named} — ${exclusion.reason} (ruled ${exclusion.ruled}, until ${untilText(exclusion.until)}) · ${matched}`;
  });
}

/**
 * The `excluded by declaration: …` lines (Feitan F2): one per HONOURED entry
 * that removed at least one check. Printed by the DEFAULT output after the
 * judged-head line, because a verdict a declaration widened must say so on the
 * one line a caller reads, not only under `--explain`.
 */
export function declarationNotices(report: ReadyReport): string[] {
  return [
    ...report.meta.declaredExclusions
      .filter((exclusion): boolean => exclusion.status === "honoured" && exclusion.matched !== null && exclusion.matched.length > 0)
      .map((exclusion): string => declarationNotice({ ...exclusion, matched: exclusion.matched ?? [] })),
    ...aiReviewersNotices(report.meta.aiReviewers, report.conjuncts),
  ];
}

/** A `meta.warnings` entry that is one of `declarationNotices`, already printed above it. */
function isDeclarationNotice(warning: string): boolean {
  return warning.startsWith("excluded by declaration: ");
}

export function renderExplain(report: ReadyReport, requestHistorySkipped = false): string[] {
  const lines: string[] = [];
  lines.push(`${report.meta.repo}#${report.meta.pr}: ${report.gateLine}`);
  lines.push(judgedHeadLine(report));
  lines.push(...declarationNotices(report));
  lines.push("");
  const delivery =
    report.meta.deliveryPr === null ? "unknown" : report.meta.deliveryPr ? "yes" : "no";
  lines.push(
    `  head ${report.meta.headSha ?? "(unread)"} · reviewers ${
      report.meta.reviewers.join(",") || "(none)"
    } · approvers ${report.meta.approvers.join(",") || "(none — the approve row is vacuous)"}`,
  );
  if (report.meta.requiredHead !== null) {
    lines.push(`  --require-head ${report.meta.requiredHead} matched GitHub's head`);
  }
  lines.push(
    `  policy ${report.meta.roundPolicy} · delivery PR ${delivery} · identities ${
      report.meta.identities.path ?? "from --reviewers (reduced: no review checks, no carve-outs)"
    }${identitiesReadSuffix(report.meta.identities.read)}`,
  );
  // WHICH BINARY DECIDED THIS, on the rendering a human reads at a gate
  // (zheref/nen#16). `--json` has carried `program`/`version` since v0.1 and
  // this line has carried neither, so the one output a maintainer actually
  // looks at was the one that could not say whether the verdict came from the
  // bootstrap-cached binary or from a working tree.
  lines.push(
    `  decided by ${report.meta.generator.program} ${report.meta.generator.version} (${report.meta.generator.executable}) at ${report.meta.evaluatedAt}`,
  );
  if (report.meta.excludeRun !== null) {
    lines.push(`  excluding the checks of Actions run ${report.meta.excludeRun} (CON-36 clause 3)`);
  }
  if (report.meta.excludedChecks.length > 0) {
    lines.push(`  excluding checks named: ${report.meta.excludedChecks.join(", ")} (name-based exclusion, zheref/nen#216)`);
  }
  for (const line of renderDeclaredExclusions(report)) lines.push(line);
  // The `excluded by declaration` notices also ride in `meta.warnings` (so
  // `--json` and every consumer of it carry them); the lines just above say the
  // same thing with the status beside it, so they are not printed twice.
  for (const warning of report.meta.warnings) {
    if (!isDeclarationNotice(warning)) lines.push(`  warning: ${warning}`);
  }
  for (const note of report.meta.notes) lines.push(`  note: ${note}`);
  if (report.meta.roundCounts !== undefined) {
    for (const line of renderRoundCounts(report.meta.roundCounts)) lines.push(line);
  }
  if (requestHistorySkipped) {
    lines.push("  pr ready skipped request history because neither round_policy.minRounds nor maxRounds is declared and no request is pending.");
  }
  for (const check of report.conjuncts.find((row) => row.id === "checks-green")?.checks ?? []) {
    lines.push(`  ${check.excluded ? "EXCLUDED" : "CHECK"} ${check.name}: ${check.conclusion}`);
  }
  for (const line of renderRunnerAvailability(report.meta.runnerAvailability)) lines.push(line);
  lines.push("");
  lines.push("  The gate is a CONJUNCTION. Every row is evaluated; the verdict is ready only");
  lines.push("  when every row is ready, and the line above is the first failing row's reason.");
  lines.push("  An 'unknown' row could not be computed, names the missing fact, and is never a pass.");
  lines.push("");
  if (report.failing.length > 0) {
    const byId = new Map(report.conjuncts.map((c): [string, Conjunct] => [c.id, c]));
    lines.push(
      `  failing rows (${report.failing.length}): ${report.failing
        .map((id): string => {
          const row = byId.get(id);
          return row === undefined ? id : `${row.order} ${row.clause} (${id})`;
        })
        .join(", ")}`,
    );
    lines.push("");
  }
  for (const conjunct of report.conjuncts) {
    lines.push(
      `  ${conjunct.order}  ${pad(STATUS_LABEL[conjunct.status] ?? conjunct.status, 12)}${pad(
        conjunct.clause,
        18,
      )}${conjunct.title}`,
    );
    if (conjunct.reason !== null) lines.push(`        └ ${conjunct.reason}`);
    if (conjunct.missing !== null) lines.push(`        └ unknown: ${conjunct.missing}`);
    if (conjunct.id === "rounds-owed" && conjunct.status === "failed") {
      lines.push("        └ Without a pending listing or a recorded event, GitHub's evidence cannot distinguish a delayed listing from an unrecorded request.");
    }
    // zheref/nen#663: the limb, its policy source and its read counts.
    if (conjunct.versionCollision !== undefined) {
      lines.push(`        └ version collision: ${conjunct.versionCollision.line}`);
      if (report.meta.versionCollision !== undefined) {
        for (const line of renderVersionCollisionDetail(report.meta.versionCollision)) lines.push(`        └ ${line}`);
      }
    }
    // CON-30's "never a silent exemption" (zheref/nen#18). A CON-32(b) row that
    // passed because a review shim covered it, on a pull request nobody
    // reviewed, must say so on the row itself -- a reader who sees `ready`
    // against "No configured reviewer's round owed" and is not told why has
    // been told the wrong thing.
    if (conjunct.note !== null) lines.push(`        └ ${conjunct.note}`);
  }
  lines.push("");
  lines.push("  What the gate does NOT decide:");
  for (const caveat of report.caveats) {
    lines.push(`  - ${caveat.clause}: ${caveat.text}`);
  }
  if (report.remedy !== null) {
    lines.push("");
    lines.push(`  What would fix this: ${report.remedy}`);
  }
  // THE HUMAN-RENDERING BOUNDARY (Copilot on zheref/nen#359): check labels,
  // declared names, reasons and conditions are strings this verb did not
  // write, and ESC/CR/LF in one would rewrite the terminal or break the row.
  // Every line is made plain here; `--json` keeps the original bytes.
  return lines.map(plainLine);
}

// ── the verb ────────────────────────────────────────────────────────────────

/**
 * `--require-head <sha>` named a commit GitHub does not hold as this pull
 * request's head (zheref/nen#245). NO VERDICT is printed for the head GitHub
 * does hold: the caller asked about one commit, and an answer about another is
 * the silent wrong result that issue records (a `ready` decided eight seconds
 * before the push registered). EIGHT because it collides with nothing this CLI
 * or its bootstrap already returns: 1/2 are the family's, 3/4/5 are `shu`'s and
 * `wc`'s and `pr threads`', 3-7 are the bootstrap script's. It is not 1 because
 * "not ready" is a verdict and this is the absence of one about the commit
 * asked for; it is not 2 because the invocation was correct.
 */
export const EXIT_HEAD_MISMATCH = 8;

/** The contract of the one document a head mismatch prints under `--json`. */
export const HEAD_MISMATCH_CONTRACT = "nen.pr.ready.head-mismatch/v1";

// `--require-head` takes a full or abbreviated commit SHA. Seven hex digits is
// git's own default abbreviation and the shortest a caller would paste; forty is
// a full SHA-1. Anything else is a typo, refused at exit 2 before GitHub is read.
export const SHA_PREFIX = /^[0-9a-f]{7,40}$/i;

/** Normalize only the public ready (and version-collision, zheref/nen#663) invocation; readReady's in-process callers
 * (watch, merge, reports) retain their existing targeting contracts. */
export function readyInvocation(input: PrReadyInput, verb = "ready"): { typedRef: string; input: PrReadyInput } {
  const typedRef = input.positionals[2] ?? input.values["pr"];
  if (typedRef === undefined) throw new RefError(`'pr ${verb}' requires a pull-request reference. Try 'pr ${verb} <CODE>#<N>', 'pr ${verb} <N> --gh-repo owner/name', or 'pr ${verb} --target owner/name --pr <N>'.`);
  const target = input.values["target"];
  const number = input.values["pr"];
  // The historical --gh-repo override of a coded ref is deliberate. Preserve
  // it when no new target alias was declared; new aliases must agree.
  if (target === undefined && number === undefined) return { typedRef, input };
  if (input.positionals.length > 3) throw new RefError(`'pr ${verb}' accepts only one positional reference; --pr must agree with it.`);
  if (number !== undefined && (!/^[0-9]+$/.test(number) || !Number.isSafeInteger(Number(number)) || Number(number) <= 0)) throw new RefError("--pr takes a positive whole pull-request number.");
  if (target !== undefined && splitSlug(target) === null) throw new RefError(`--target takes an 'owner/name' slug, got '${target}'.`);
  const legacyRepo = input.values["gh-repo"];
  if (target !== undefined && legacyRepo !== undefined && target.toLowerCase() !== legacyRepo.toLowerCase()) throw new RefError("--target and --gh-repo name conflicting repositories; nothing was read from GitHub.");
  const repository = legacyRepo ?? target;
  const registry = (): ProductCodeRegistry => loadRepoRegistry(assertRepoRoot({ repoFlag: input.repoFlag }));
  if (repository === undefined && BARE_REF.test(typedRef)) throw new RefError("A bare positional number or --pr needs --target owner/name or --gh-repo owner/name; no repository is inferred from the checkout.");
  const resolved = resolveRef(typedRef, repository, registry);
  if (!Number.isSafeInteger(resolved.number) || resolved.number <= 0) throw new RefError(`'pr ${verb}' aliases require a positive whole pull-request number.`);
  if (number !== undefined && resolved.number !== Number(number)) throw new RefError("--pr and the positional reference name conflicting pull-request numbers; nothing was read from GitHub.");
  if (target !== undefined && !BARE_REF.test(typedRef)) {
    const coded = resolveRef(typedRef, undefined, registry);
    if (`${coded.owner}/${coded.repo}`.toLowerCase() !== target.toLowerCase()) throw new RefError("--target and the positional code name conflicting repositories; nothing was read from GitHub.");
  }
  return { typedRef, input: repository === undefined ? input : { ...input, values: { ...input.values, "gh-repo": repository } } };
}

/**
 * Exit codes, and why `unevaluated` is not `ready`.
 *
 * 0 is READY and nothing else. `not-ready` and `unevaluated` both exit 1,
 * because the one property a caller must be able to rely on is that a non-zero
 * status never means the pull request cleared -- SKILL.md § 4's "absence is
 * never a pass", expressed as an exit code. The two are told apart by `verdict`
 * in `--json` and by the first line in every other mode; they are NOT told apart
 * by the status, so a caller cannot accidentally treat one as the other.
 *
 * 8 is `head-mismatch` (EXIT_HEAD_MISMATCH above): `--require-head` named a
 * commit that is not GitHub's head for the pull request, and no verdict was
 * decided. 2 is a usage error, as everywhere in this CLI -- and a refused
 * gates file (unreadable, malformed, or carrying a key this build does not
 * read, zheref/nen#310) is one: no verdict is printed for it.
 */
export async function prReady(
  input: PrReadyInput,
  io: Io,
  deps: PrReadyDeps = defaultDeps,
): Promise<number> {
  const [, subcommand] = input.positionals;
  if (subcommand !== "ready") {
    io.err(`${PROGRAM}: unknown 'pr' subcommand '${subcommand ?? "(none)"}'. Try 'pr ready <ref>'.`);
    return 2;
  }
  let invocation: ReturnType<typeof readyInvocation>;
  try {
    invocation = readyInvocation(input);
  } catch (error) {
    io.err(`${PROGRAM}: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  const json = input.booleans.has("json");
  const explain = input.booleans.has("explain");
  // The runner-availability diagnosis (zheref/nen#224) costs reads, and only
  // `--explain` and `--json` print it -- so the default output, and every
  // `readReady` caller that does not ask (`nen watch until`), makes none.
  const read = await readReady(invocation.typedRef, invocation.input, deps, { diagnoseRunners: json || explain });
  switch (read.kind) {
    case "usage":
      io.err(`${PROGRAM}: ${read.message}`);
      return 2;
    case "head-mismatch":
      return emitHeadMismatch(io, json, read.report);
    case "verdict":
      return emit(io, json, explain, read.report, read.requestHistorySkipped);
  }
}

/**
 * What one `pr ready` read decided, before anything is printed.
 *
 * `usage` is exit 2 (the message carries no program prefix); `head-mismatch`
 * is `--require-head`'s no-verdict document; `verdict` is the report, decided
 * or unevaluated, plus -- on a decided one only -- the evaluation's
 * `settlement` facts (../gates/ready.ts). Split out of `prReady` for
 * `nen watch until --pr` (zheref/nen#264), which polls THIS function so a
 * watch and a `pr ready` asked of the same snapshot can never disagree.
 */
export type ReadyRead =
  | { readonly kind: "usage"; readonly message: string }
  | { readonly kind: "head-mismatch"; readonly report: HeadMismatchReport }
  | {
      readonly kind: "verdict";
      readonly report: ReadyReport;
      readonly settlement: Settlement | null;
      readonly identities?: GateIdentities;
      readonly requestHistorySkipped?: boolean;
    };

export async function readReady(
  typedRef: string,
  input: PrReadyInput,
  deps: PrReadyDeps = defaultDeps,
  options: { readonly diagnoseRunners?: boolean } = {},
): Promise<ReadyRead> {
  const policyText = input.values["round-policy"] ?? "bounded";
  if (policyText !== "strict" && policyText !== "bounded") {
    return { kind: "usage", message: `--round-policy must be strict or bounded (got '${policyText}').` };
  }
  const policy: RoundPolicy = policyText;
  const excludeRun = input.values["exclude-run"] ?? "";
  if (excludeRun !== "" && !/^[0-9]+$/.test(excludeRun)) {
    return { kind: "usage", message: `--exclude-run must be a numeric Actions run id (got '${excludeRun}').` };
  }
  // `--exclude-check <name>` (name-based exclusion, zheref/nen#216), REPEATABLE
  // and bracket-aware since zheref/nen#243: each occurrence is split on the
  // commas OUTSIDE every `()`/`[]`/`{}` group, so a GitHub Actions matrix
  // name -- `check (Windows, ["self-hosted","Windows","X64"])` -- is one name,
  // and a comma-joined `a,b` is still two. The grammar, what it still cannot
  // name, and the one value shape it refuses (exit 2) are
  // ../pr/excludecheck.ts's header; it replaced the plain `splitCsv` that made
  // any comma-bearing name unnamable.
  //
  // A `values["exclude-check"]` entry is read as ONE MORE OCCURRENCE, after
  // the list's. The CLI never puts it there any more (the flag is declared as
  // a list), but `PrReadyInput` is also an in-process contract, and a caller
  // written against its earlier single-value shape keeps meaning what it
  // meant rather than being silently ignored.
  const excludeCheckOccurrences = [
    ...(input.lists?.["exclude-check"] ?? []),
    ...(input.values["exclude-check"] === undefined ? [] : [input.values["exclude-check"]]),
  ];
  let excludeCheckNames: readonly string[];
  try {
    excludeCheckNames = parseExcludeCheckNames(excludeCheckOccurrences);
  } catch (error) {
    if (error instanceof ExcludeCheckError) {
      return { kind: "usage", message: error.message };
    }
    throw error;
  }
  const reviewersCsv = input.values["reviewers"] ?? "";
  const reviewerNames = splitCsv(reviewersCsv);
  // `--approvers` OMITTED is not the same value as `--approvers ""`, and the
  // difference has to survive to here: CON-32(b)'s approve limb reads an EMPTY
  // approver set as vacuously satisfied (../gates/predicates.ts), so collapsing
  // "the caller never said" into that same `[]` -- as `?? ""` did before this
  // was fixed -- silently emptied the approve limb on the `--reviewers` identity
  // path, which is the ordinary way this verb runs today (no repository ships
  // `nen/gates.json` yet). An omitted `--approvers` therefore defaults to
  // the REVIEWER set: the conservative reading, "every named reviewer must
  // approve", never "nobody has to". An explicit `--approvers ""` is still
  // honoured as the caller's own vacuous statement (identitiesFromFlags's own
  // contract, unchanged).
  const approversFlag = input.values["approvers"];
  const approverNames = approversFlag === undefined ? reviewerNames : splitCsv(approversFlag);
  // `--reviewer-login <name>=<login>` (zheref/nen#264): the EXACT login a
  // `--reviewers` name posts under, since a typed name is now the whole login
  // and nothing about which login a bot uses is built in (§3).
  let reviewerLogins: ReadonlyMap<string, readonly string[]>;
  try {
    reviewerLogins = parseReviewerLogins(input.lists?.["reviewer-login"] ?? []);
  } catch (error) {
    if (error instanceof ReviewerLoginError) return { kind: "usage", message: error.message };
    throw error;
  }
  const requiredHead = input.values["require-head"];
  if (requiredHead !== undefined && !SHA_PREFIX.test(requiredHead)) {
    return { kind: "usage", message: `--require-head takes a commit SHA of 7 to 40 hex digits (got '${requiredHead}').` };
  }

  let ref: ResolvedRef;
  let identities: ResolvedIdentities;
  let repoRoot: string;
  try {
    repoRoot = assertRepoRoot({ repoFlag: input.repoFlag });
    ref = resolveRef(typedRef, input.values["gh-repo"], () => loadRepoRegistry(repoRoot));
    identities = resolveIdentities(
      repoRoot,
      input.values["gates"],
      reviewerNames,
      approverNames,
      reviewerLogins,
    );
  } catch (error) {
    // A malformed ref, a missing registry, a missing identity source: all are
    // "you asked the wrong question", not "the answer is not-ready". Reporting
    // them as a verdict would put a readiness claim on a PR nobody looked at.
    return { kind: "usage", message: `${error instanceof Error ? error.message : String(error)}` };
  }

  // `round_policy.stallMinutes` (zheref/nen#214 item 2): a repository-declared
  // override of STALL_MINUTES, read off the RESOLVED identities so both the
  // schema and the flags path apply the same rule (the flags path always
  // yields `null`, i.e. no override).
  const stallMinutes = identities.identities.stallMinutes ?? STALL_MINUTES;

  // `--approvers` is READ only on the flags identity branch (`identitiesFromFlags`,
  // above) -- when a gates file resolved instead, the file's own
  // `default_approvers` decides and the flag is silently unreachable code with
  // no diagnostic. Loud rather than silent: a caller who typed `--approvers` and
  // sees it ignored needs to know the identity source won, not guess.
  // Built from the identities APPLIED, not the ones resolved locally
  // (zheref/nen#372): the base read can replace the file, or -- on a base
  // that declares none -- hand the gate to --reviewers after all.
  const flagWarnings = (from: AppliedIdentities): string[] => [
    ...(from.source === "schema" && approversFlag !== undefined
      ? [
          `--approvers is read only when reviewer identities come from --reviewers; they came from a gates file ('${from.path ?? "?"}', see meta.identities) instead, so --approvers was ignored.`,
        ]
      : []),
    // The same loudness for --reviewer-login: a file's `login_pattern` decides.
    ...(from.source === "schema" && reviewerLogins.size > 0
      ? [
          `--reviewer-login is read only when reviewer identities come from --reviewers; they came from a gates file ('${from.path ?? "?"}', see meta.identities) instead, so --reviewer-login was ignored (declare login_pattern there).`,
        ]
      : []),
  ];
  // On the flags path a login for a name --reviewers never named is a typo,
  // and silently ignoring it would leave that reviewer matching only its name.
  if (identities.source === "flags") {
    const unknown = [...reviewerLogins.keys()].filter((name): boolean => !reviewerNames.includes(name));
    if (unknown.length > 0) {
      return {
        kind: "usage",
        message: `--reviewer-login names ${unknown.map((name): string => `'${name}'`).join(", ")}, which --reviewers does not (got --reviewers '${reviewersCsv}').`,
      };
    }
  }

  // ── WHICH FILE THE GATE APPLIES (zheref/nen#372) ──────────────────────────
  //
  // The target repository's own `nen/gates.json` is read at the pull request's
  // BASE, for every input it supplies -- under `--repo`, a worktree holds the
  // pull request's own head, which could loosen its own reviewers, rounds or
  // quorum. The base commit is known only once GitHub is read, so the swap
  // happens inside the fetch (`identitiesAtBase`); until then -- and on every
  // report that never reached GitHub -- the local file is what was resolved,
  // marked `local-unverified`. What the base read can answer, and what each
  // answer applies, is ../gates/base_identities.ts's header: a base that
  // could not be READ falls back to the local file, warned; a base that
  // declares NO file or one this build REFUSES never does -- the caller's
  // `--reviewers` applies to the first, and otherwise no verdict is given.
  //
  // An explicit `--gates <path>` naming a file OUTSIDE the checkout is the
  // CALLER'S word: it names a file the caller vouches for (a trusted checkout
  // of the base in CI, a reference file in neither repository), so it is used
  // as given and the base is not consulted for it. Naming the checkout's own
  // `nen/gates.json` (under any spelling) is the head's file and is read at
  // the base like the default; naming any OTHER file inside the checkout is
  // head content too, applied as given but marked `local-fallback`, so the
  // autonomous callers refuse it (`classifyGatesPath`). `checks.excluded` is
  // the one exception on every path: it is honoured from the base or not at
  // all (zheref/nen#249), whichever file supplied the rest. `--reviewers`
  // with no gates file anywhere reads none.
  const gatesClass =
    identities.source === "schema" && input.values["gates"] !== undefined && identities.path !== null
      ? classifyGatesPath(repoRoot, identities.path)
      : null;
  //
  // `--reviewers` with NO gates file in the checkout reads the base too
  // (round 2, Feitan 1): a head that DELETES its `nen/gates.json` must not
  // turn `--reviewers` from a narrowing into a replacement of the gate the
  // base declares. `resolveIdentities` returns `flags` only with no `--gates`.
  const readsBase =
    identities.source === "flags" ||
    (identities.source === "schema" && (input.values["gates"] === undefined || gatesClass === "own"));
  const resolved = identities;
  let applied: AppliedIdentities = {
    ...resolved,
    read:
      resolved.source === "flags"
        ? "flags-unverified"
        : readsBase
          ? "local-unverified"
          : gatesClass === "inside"
            ? "local-fallback"
            : "gates-flag",
    warnings:
      gatesClass === "inside"
        ? [
            `--gates '${resolved.path ?? "?"}' names a file inside the --repo checkout (${repoRoot}), which in a worktree may be the pull request's own head: it is applied as given, but as possible head content rather than the caller's word, and 'pr merge' and 'watch until --until ready' refuse a verdict that rests on it.`,
          ]
        : [],
  };
  // The one base read, shared by the identities and the exclusions so the two
  // can never come from different commits. A holder rather than a bare `let`:
  // it is filled inside the fetch's hook.
  const seen: { base?: BaseGatesAt } = {};

  const opened = deps.openSource(input.values["token-env"] ?? DEFAULT_TOKEN_ENV);
  if (!opened.ok) {
    return verdictOf(
      unevaluatedReport(
        ref,
        deps.now(),
        deps.executable(),
        applied,
        policy,
        stallMinutes,
        excludeRun,
        excludeCheckNames,
        [...flagWarnings(applied), ...applied.warnings],
        "no usable token, so GitHub could not be read",
        `${opened.message}. Set GH_TOKEN explicitly, or use --token-env <VAR> to name the environment variable holding the token; never use an ambient credential.`,
      ),
    );
  }

  let fetched;
  try {
    const source = opened.source;
    fetched = await fetchPrState(source, ref, ref.number, {
      identities: resolved.identities,
      ...(readsBase
        ? {
            identitiesAtBase: async (baseSha: string): Promise<GateIdentities> => {
              const base = await readBaseGates(source, ref, baseSha);
              seen.base = base;
              // `--reviewers`, the checkout carrying no gates file (round 2,
              // Feitan 1). A base that could not be READ leaves the caller's
              // set standing, but unverified: `flags-unverified`, which the
              // autonomous callers and `--require-base-gates` refuse. Every
              // other answer goes the file-present route below.
              if (resolved.source === "flags" && base.read.kind === "failed") {
                applied = {
                  ...resolved,
                  read: "flags-unverified",
                  warnings: [
                    `the pull request's base (${base.where}) could not be read (${base.read.message}), so it is unknown whether it declares a gate --reviewers would only narrow: the identities are --reviewers' own, unverified; 'pr merge', 'watch until --until ready' and --require-base-gates refuse a verdict that rests on them.`,
                  ],
                };
                return resolved.identities;
              }
              const atBase = identitiesAtBase(base.read, base.where, resolved.identities);
              if (atBase.kind === "applied") {
                applied = {
                  identities: atBase.identities,
                  source: "schema",
                  path: atBase.path,
                  read: atBase.origin,
                  warnings: [
                    ...atBase.warnings,
                    // The head carries no gates file but the base does: the
                    // base's gate applies, --reviewers narrowing its set.
                    ...(resolved.source === "flags"
                      ? [
                          `the checkout carries no nen/gates.json, but the pull request's base does (${base.where}): the base's gate applies, and --reviewers only narrows its configured reviewer set, as it does beside a file. A pull request that removes its gates file does not remove the base's gate.`,
                        ]
                      : []),
                  ],
                  ...(atBase.origin === "base" ? { origin: base.origin } : {}),
                };
                return atBase.identities;
              }
              // A base that declares NO file, with the caller's own reviewer
              // set on the command line: that set is the gate (Feitan 1). The
              // head's file is never what decides who reviews.
              if (atBase.kind === "absent" && reviewerNames.length > 0) {
                const flags = identitiesFromFlags(reviewerNames, approverNames, reviewerLogins);
                applied = {
                  identities: flags,
                  source: "flags",
                  path: null,
                  read: null,
                  // Nothing was ignored when the checkout carries no file either.
                  warnings:
                    resolved.source === "flags"
                      ? []
                      : [
                          `${atBase.reason}. The identities are --reviewers' own (each name the whole login); the checkout's ${resolved.path ?? "nen/gates.json"} was ignored.`,
                        ],
                };
                return flags;
              }
              // Otherwise there is no gate anybody merged: no verdict (Feitan 1, 2).
              applied = { ...resolved, read: "local-unverified", warnings: [] };
              throw new GateUnavailableError(
                atBase.reason,
                atBase.kind === "absent"
                  ? "Merge a nen/gates.json into the base first, or pass --reviewers a,b,c (the caller's own reviewer set), or --gates <path> naming a file you vouch for outside this checkout. Never read this as ready."
                  : "Upgrade nen to a build that reads the base's gates file (nen bootstrap --ref <newer tag>), or fix the base's file. Never read this as ready.",
              );
            },
          }
        : {}),
      reviewersCsv,
      policy,
      excludeRun,
      maxThreadPages: MAX_THREAD_PAGES,
      maxRollupPages: MAX_ROLLUP_PAGES,
      maxReviewRequestPages: MAX_REVIEW_REQUEST_PAGES,
    });
  } catch (error) {
    // The base supplied no gate this verdict may apply (zheref/nen#372).
    if (error instanceof GateUnavailableError) {
      return verdictOf(
        unevaluatedReport(
          ref,
          deps.now(),
          deps.executable(),
          applied,
          policy,
          stallMinutes,
          excludeRun,
          excludeCheckNames,
          [...flagWarnings(applied), ...applied.warnings],
          `no gate to apply: ${error.message}`,
          error.remedy,
          `the gate could not be established (${error.message})`,
        ),
      );
    }
    // A network failure, a 403 from a token without checks:read, an
    // unauthenticated read: SKILL.md § 4's list, and its classification.
    return verdictOf(
      unevaluatedReport(
        ref,
        deps.now(),
        deps.executable(),
        applied,
        policy,
        stallMinutes,
        excludeRun,
        excludeCheckNames,
        [...flagWarnings(applied), ...applied.warnings],
        `GitHub could not be read (${error instanceof Error ? error.message : String(error)})`,
        "Check the token's grants (pull-requests:read AND checks:read AND actions:read), that it is not expired, and that the network reached github.com. Never read this as ready.",
      ),
    );
  }

  if (!fetched.ok) {
    return verdictOf(
      unevaluatedReport(
        ref,
        deps.now(),
        deps.executable(),
        applied,
        policy,
        stallMinutes,
        excludeRun,
        excludeCheckNames,
        [...flagWarnings(applied), ...applied.warnings],
        fetched.reason,
        fetched.remedy,
      ),
    );
  }

  // ── --require-head: the head the caller asked about, or no verdict ─────────
  //
  // zheref/nen#245. Compared BEFORE the gate runs, against the head the SAME
  // read produced -- never a second read, which would reopen the very window
  // the flag closes. A prefix match on the lower-cased SHA, because a caller
  // pastes `git rev-parse --short HEAD` as often as the full form. An EMPTY
  // head (GitHub answered none) matches nothing: "could not confirm" is not
  // "confirmed".
  const githubHead = typeof fetched.state["head_sha"] === "string" ? fetched.state["head_sha"] : "";
  if (
    requiredHead !== undefined &&
    (githubHead === "" || !githubHead.toLowerCase().startsWith(requiredHead.toLowerCase()))
  ) {
    return { kind: "head-mismatch", report: {
      contract: HEAD_MISMATCH_CONTRACT,
      status: "head-mismatch",
      ref: ref.typed,
      repo: `${ref.owner}/${ref.repo}`,
      pr: ref.number,
      requiredHead,
      githubHead: githubHead === "" ? null : githubHead,
      message:
        `--require-head ${requiredHead} does not match GitHub's head for ${ref.owner}/${ref.repo}#${ref.number}, ` +
        `which is ${githubHead === "" ? "(unread)" : githubHead}. No verdict was decided: the question was about ` +
        "a commit GitHub does not hold as this pull request's head. If a push is in flight, ask again once it registers.",
      evaluatedAt: deps.now(),
      generator: { program: PROGRAM, version: VERSION, executable: deps.executable() },
    } };
  }

  const observedState = fetched.state["pr_state"];
  if (observedState === "MERGED" || observedState === "CLOSED") {
    const state = observedState === "MERGED" ? "merged" : "closed";
    const mergeCommit = typeof fetched.state["merge_commit"] === "string" ? fetched.state["merge_commit"] : null;
    const report = unevaluatedReport(ref, deps.now(), deps.executable(), applied, policy, stallMinutes, excludeRun, excludeCheckNames, [...flagWarnings(applied), ...applied.warnings], `PR is ${state}`, "No readiness decision is needed for a terminal pull request.");
    const human = applied.identities.approvalPolicy === "merge-is-approval"
      ? applied.identities.reviewer(applied.identities.defaultApprovers[0] ?? "") : undefined;
    const merger = fetched.state["merged_by"];
    const humanApproved = state === "merged" && fetched.state["approval_policy_read"] === true &&
      (applied.read === "base" || applied.read === "gates-flag") && human?.kind === "human" &&
      fetched.state["merged_by_type"] === "User" && typeof merger === "string" && human.loginPattern.test(merger);
    const declaration = applied.read === "base"
      ? `the recorded PR base declaration at ${String(fetched.state["base_sha"])}`
      : `the caller-supplied gates declaration ${applied.path ?? "(unknown path)"}`;
    const approval = human === undefined ? "" : humanApproved
      ? `; GitHub recorded ${human.name} (${merger}) as the merger; the merge counts as the human approval decision under ${declaration}; merge-time policy was not verified; no review was created`
      : "; human approval decision not confirmed: no merge by the declared human was verified";
    return verdictOf({ ...report, judgedHead: githubHead === "" ? null : githubHead, meta: { ...report.meta, requiredHead: requiredHead ?? null, warnings: [...report.meta.warnings, ...fetched.warnings] }, conjuncts: [], verdict: state, gateLine: `${state}: merge commit ${mergeCommit ?? "(none recorded)"}${approval}`, terminal: { state, mergeCommit } });
  }

  // ── the local tip, for the warning only ──────────────────────────────────
  //
  // zheref/nen#245's second half: without the flag, a caller standing in a
  // checkout of the pull request's head branch whose tip is not GitHub's head
  // is about to read a verdict on a commit it did not mean. The checkout counts
  // only when its branch IS the pull request's head branch AND one of its
  // remotes names the repository -- a branch name alone (`main`, `develop`)
  // exists in every repository. A warning, never a verdict or an exit code.
  const headRef = typeof fetched.state["head_ref"] === "string" ? fetched.state["head_ref"] : "";
  const local = headRef === "" || githubHead === "" ? null : deps.localCheckout(repoRoot);
  const localHead =
    local !== null &&
    local.branch === headRef &&
    local.remoteUrls.some((url): boolean => remoteNamesRepo(url, ref.owner, ref.repo))
      ? {
          branch: local.branch,
          sha: local.sha,
          matches: local.sha.toLowerCase() === githubHead.toLowerCase(),
        }
      : null;

  // ── checks.excluded, BASE/DEFAULT INTERSECTION (zheref/nen#403) ──────────
  //
  // Never the local file's: under `--repo` a worktree holds the pull request's
  // own head, which could exempt its own red check. Read only when identities
  // came from a gates file -- the `--reviewers` path declares no exclusion, as
  // it declares no carve-out. See ../gates/base_exclusions.ts.
  //
  // The LOCAL list is the resolved file's (the checkout's, or `--gates`'s),
  // compared so an entry the base lacks is named; what is APPLIED is the
  // intersection at both pinned commits, even if identities fell back locally.
  const baseRead = seen.base ?? (identities.source === "schema"
    ? await readBaseGates(opened.source, ref, stateBaseSha(fetched.state)) : undefined);
  const defaultSha = typeof fetched.state["default_branch_sha"] === "string" ? fetched.state["default_branch_sha"] : "";
  const defaultRead = baseRead === undefined ? undefined :
    defaultSha !== "" && defaultSha === stateBaseSha(fetched.state) ? baseRead :
    await readBaseGates(opened.source, ref, defaultSha, "default-branch tip");
  const base = baseRead !== undefined && defaultRead !== undefined
    ? baseExclusionsOf(baseRead, defaultRead, resolved.identities.excludedChecks ?? [])
    : { exclusions: [], warnings: [], notes: [], source: undefined, origin: null };
  const aiReviewers = await readAiReviewers(opened.source, ref, stateBaseSha(fetched.state), defaultSha);
  const trustedBots = trustedBotReviewers(baseRead?.read, defaultRead?.read, applied.identities);
  // ── the live version-collision limb (zheref/nen#663) ─────────────────────
  //
  // The policy is the DEFAULT-BRANCH TIP's own nen/gates.json -- the copy
  // already read above for the exclusions intersection. Readable and valid,
  // it decides alone; with the opt-in, the base's, the checkout's and a
  // --gates copy warn when they differ. A default tip that cannot decide (unread, unparseable,
  // invalid for this build) is UNKNOWN only on positive evidence of the
  // opt-in -- its own raw JSON, or a copy, declaring version_collision --
  // and otherwise NOT opted in. Not opted in, nothing more is read and the
  // report is byte-identical to the one before the limb existed. Read FRESH
  // on every call, so `watch until`, `pr merge` and `loop slots --from-run`
  // get it unchanged.
  const collision = await versionCollisionOf(opened.source, ref, fetched.state, defaultRead, baseRead, resolved, input.values["gates"] !== undefined);
  const evaluation: ReadyEvaluation = evaluateReady(
    { ...applied.identities, excludedChecks: base.exclusions },
    fetched.state,
    {
      aiReviewers: aiReviewers.effective,
      trustedBotReviewers: trustedBots,
      roundPolicyDefault: policy,
      // The APPLIED file's stall bound: the base's, when it was read there.
      stallMinutes: applied.identities.stallMinutes ?? STALL_MINUTES,
      now: deps.now(),
      excludeCheckNames,
      ...(base.source === undefined ? {} : { declaredExclusionsSource: base.source }),
      ...(collision.optedIn ? { versionCollision: collision.result } : {}),
    },
  );

  const callerJudgement = baseRead?.read.kind === "absent" &&
    (applied.source === "flags" || input.values["gates"] !== undefined);
  let report: ReadyReport = {
    ...(callerJudgement ? { authority: "caller-supplied" as const } : {}),
    contract: CONTRACT,
    verdict: evaluation.ready ? "ready" : "not-ready",
    gateLine: callerJudgement
      ? `caller-supplied judgement (not an authoritative verdict): ${evaluation.line}`
      : evaluation.line,
    firstFailing: evaluation.firstFailing,
    failing: evaluation.failing,
    judgedHead: evaluation.context.headSha === "" ? null : evaluation.context.headSha,
    localHead,
    conjuncts: evaluation.conjuncts,
    caveats: CAVEATS,
    remedy: null,
    meta: {
      ref: ref.typed,
      repo: `${ref.owner}/${ref.repo}`,
      pr: ref.number,
      headSha: evaluation.context.headSha === "" ? null : evaluation.context.headSha,
      reviewers: evaluation.context.reviewers,
      approvers: evaluation.context.approvers,
      approvalPolicy: evaluation.context.approvalPolicy,
      roundPolicy: evaluation.context.policy,
      aiReviewers,
      excludeRun: excludeRun === "" ? null : excludeRun,
      requiredHead: requiredHead ?? null,
      excludedChecks: excludeCheckNames,
      declaredExclusions: evaluation.context.declaredExclusions,
      declaredExclusionsSource: base.origin,
      notes: collision.optedIn ? [...base.notes, ...collision.result.notes] : base.notes,
      ...(evaluation.context.roundCounts === undefined ? {} : { roundCounts: evaluation.context.roundCounts }),
      ...(collision.optedIn ? { versionCollision: collision.result } : {}),
      deliveryPr: evaluation.context.deliveryPr,
      identities: { source: applied.source, path: applied.path, read: applied.read },
      dependabotCarveOut: evaluation.context.dependabotCarveOut,
      warnings: [
        ...flagWarnings(applied),
        ...applied.warnings,
        ...fetched.warnings,
        ...base.warnings,
        ...evaluation.context.warnings,
        ...(collision.optedIn ? collision.result.warnings : []),
      ],
      evaluatedAt: deps.now(),
      generator: { program: PROGRAM, version: VERSION, executable: deps.executable() },
    },
  };
  // ── --require-base-gates: the base's gate, or no verdict (round 2, Feitan 2) ──
  //
  // A `ready` on the checkout's own file exits 0 exactly like a base-judged
  // one, so a script reading the exit code alone cannot tell them apart. A
  // caller that acts on the exit code passes this flag, and every route
  // `trustedIdentitiesRead` does not allow becomes `unevaluated`, exit 1,
  // naming the route -- never a quieter `not-ready`, which would read as a
  // fact about the pull request.
  if (input.booleans.has("require-base-gates") && !trustedIdentitiesRead(report.meta.identities.read)) {
    const route = String(report.meta.identities.read);
    return verdictOf(
      unevaluatedReport(
        ref,
        deps.now(),
        deps.executable(),
        applied,
        policy,
        stallMinutes,
        excludeRun,
        excludeCheckNames,
        report.meta.warnings,
        `--require-base-gates: the gate inputs were not the pull request's base's (meta.identities.read: ${route})`,
        "Give the token contents:read so the base can be read, or pass --gates <a file outside the checkout>. Without --require-base-gates the verdict is printed with its warning. Never read this as ready.",
        `the gate inputs were not the pull request's base's (meta.identities.read: ${route}), and --require-base-gates was given`,
      ),
    );
  }

  // ── runner availability for the checks still waiting (zheref/nen#224) ────
  //
  // Read AFTER the verdict is decided and from nothing it decided on: the
  // diagnosis is attached to the report, never fed back into a row, so the
  // verdict and the exit are byte-for-byte what they were without it.
  const waiting = evaluation.context.waitingChecks ?? [];
  const runnerAvailability =
    options.diagnoseRunners === true && waiting.length > 0
      ? await diagnoseWaitingChecks(opened.source, ref, waiting, {
          prNumber: ref.number,
          headSha: evaluation.context.headSha,
          now: deps.now(),
          inActions: (deps.env ?? ((): NodeJS.ProcessEnv => process.env))()["GITHUB_ACTIONS"] === "true",
        })
      : undefined;
  if (runnerAvailability !== undefined) {
    report = { ...report, meta: { ...report.meta, runnerAvailability } };
  }

  // The mismatch warning rides in `meta.warnings` so it reaches EVERY output
  // mode -- `--json` included -- through the one channel each already renders.
  const mismatch = localHeadWarning(report);
  return {
    kind: "verdict",
    report:
      mismatch === null ? report : { ...report, meta: { ...report.meta, warnings: [...report.meta.warnings, mismatch] } },
    settlement: evaluation.context.settlement,
    identities: applied.identities,
    requestHistorySkipped:
      fetched.state["review_requested_logins"] === undefined && fetched.state["review_request_events"] === undefined,
  };
}

/** An unevaluated report: GitHub was never read, so there is no settlement to carry. */
function verdictOf(report: ReadyReport): ReadyRead {
  return { kind: "verdict", report, settlement: null };
}

/** `nen/gates.json` as read at one base commit, named for every message about it. */
export interface BaseGatesAt {
  readonly read: BaseGatesRead;
  /** `<owner>/<repo>@<sha>:nen/gates.json`. */
  readonly where: string;
  /** `<owner>/<repo>@<sha>`, or `@(unknown base)` when GitHub answered none. */
  readonly origin: string;
}

/** The base commit a fetched state names, or "" when GitHub answered none. */
function stateBaseSha(state: Record<string, unknown>): string {
  return typeof state["base_sha"] === "string" ? state["base_sha"] : "";
}

/**
 * Read `nen/gates.json` at the pull request's base commit (zheref/nen#249,
 * Feitan F1; every input, zheref/nen#372). Every failure -- no base commit, a
 * source that cannot read files, a read that threw -- is a `failed` read the
 * callers resolve: no exclusion honoured (../gates/base_exclusions.ts), the
 * local identities with a warning (../gates/base_identities.ts). Never throws.
 */
export async function readBaseGates(source: PrStateSource, ref: PrRef, baseSha: string, label = "base"): Promise<BaseGatesAt> {
  const origin = `${ref.owner}/${ref.repo}@${baseSha === "" ? `(unknown ${label})` : baseSha}`;
  const where = `${origin}:${BASE_GATES_PATH}`;
  let read: BaseGatesRead;
  if (baseSha === "") {
    read = { kind: "failed", message: `GitHub answered no ${label} commit for the pull request` };
  } else if (source.fileAtRef === undefined) {
    read = { kind: "failed", message: "this transport cannot read files at a commit" };
  } else {
    try {
      const text = await source.fileAtRef({ owner: ref.owner, repo: ref.repo }, BASE_GATES_PATH, baseSha);
      read = text === null ? { kind: "absent" } : { kind: "read", text };
    } catch (error) {
      read = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
    }
  }
  return { read, where, origin };
}

/**
 * The version-collision limb for one fetched state (zheref/nen#663): the
 * policy from the DEFAULT-BRANCH TIP's read, every other copy as diagnostic
 * evidence, both through ../pr/version_collision.ts's ONE rule
 * (`resolveCollisionPolicy`), then its one reader and evaluator. Not opted in
 * -- including a default tip that could not decide with no copy showing the
 * opt-in -- reads NOTHING more from GitHub and adds no limb, note or
 * warning.
 */
async function versionCollisionOf(
  source: PrStateSource,
  ref: ResolvedRef,
  state: Record<string, unknown>,
  defaultRead: BaseGatesAt | undefined,
  baseRead: BaseGatesAt | undefined,
  resolved: ResolvedIdentities,
  gatesFlag: boolean,
): Promise<{ readonly optedIn: true; readonly result: VersionCollisionResult } | { readonly optedIn: false }> {
  const text = (key: string): string => (typeof state[key] === "string" ? state[key] : "");
  // No default-tip read (identities came from --reviewers): the default tip
  // cannot decide, and only a copy's positive evidence could opt in.
  const defaultTip = defaultRead ?? {
    where: `${ref.owner}/${ref.repo}@(unread default-branch tip):${BASE_GATES_PATH}`,
    read: { kind: "failed" as const, message: "it was not read" },
  };
  // The diagnostic copies, built by the ONE function the verb also calls.
  const copies = collectPolicyCopies(
    defaultTip,
    baseRead,
    resolved.source === "schema" && resolved.path !== null
      ? readLocalGatesCopy(gatesFlag ? `--gates ${resolved.path}` : `the checkout's ${resolved.path}`, resolved.path)
      : null,
  );
  const resolution = resolveCollisionPolicy({ where: defaultTip.where, read: defaultTip.read }, copies);
  // Not opted in: exactly the report this verb gave before the limb existed
  // -- no limb, note or warning. A copy that declares a block the default tip
  // does not, and `undecided`, are `pr version-collision`'s warnings only.
  if (resolution.kind === "undeclared") return { optedIn: false };
  const outcome = await readVersionCollision(
    source,
    ref,
    { number: ref.number, headSha: text("head_sha"), baseRef: text("base_ref"), defaultBranch: text("default_branch") },
    resolution,
  );
  return { optedIn: true, result: outcome.result };
}

/** Both trusted reads' complete-declaration intersection, with combined provenance. */
function baseExclusionsOf(
  base: BaseGatesAt,
  defaultTip: BaseGatesAt,
  local: readonly DeclaredCheckExclusion[],
): BaseExclusions & { readonly source: string; readonly origin: string } {
  return {
    ...exclusionsAtBoth({ read: base.read, source: base.where }, { read: defaultTip.read, source: defaultTip.where }, local),
    source: `${base.where} and ${defaultTip.where} checks.excluded (intersection)`,
    origin: `${base.origin} and ${defaultTip.origin} (intersection)`,
  };
}

/** The document `--require-head` prints on a mismatch, in place of a verdict. */
export interface HeadMismatchReport {
  readonly contract: typeof HEAD_MISMATCH_CONTRACT;
  readonly status: "head-mismatch";
  readonly ref: string;
  readonly repo: string;
  readonly pr: number;
  readonly requiredHead: string;
  /** GitHub's head when it was read; `null` when GitHub answered none. */
  readonly githubHead: string | null;
  readonly message: string;
  readonly evaluatedAt: string;
  readonly generator: ReadyMeta["generator"];
}

/**
 * Print a head mismatch and return EXIT_HEAD_MISMATCH. Under `--json` it is its
 * OWN document with its OWN contract string -- deliberately NOT a
 * `nen.pr.ready/v1` report with an invented verdict, because that contract's
 * `verdict` is a closed set of three and a consumer that meets anything else
 * must stop. A consumer that does not know this contract stops too, which is
 * the right reaction to "no verdict". In the other modes it is one line on
 * stdout naming both SHAs, and nothing that could be quoted as a verdict.
 */
function emitHeadMismatch(io: Io, json: boolean, report: HeadMismatchReport): number {
  if (json) {
    io.out(JSON.stringify(report, null, 2));
  } else {
    // GitHub's head is GitHub's string: plain at the human seam (zheref/nen#264, F2).
    io.out(plainLine(`${report.repo}#${report.pr}: head-mismatch: required ${report.requiredHead}, GitHub's head is ${report.githubHead ?? "(unread)"}`));
    io.err(plainLine(`${PROGRAM}: ${report.message}`));
  }
  return EXIT_HEAD_MISMATCH;
}

/** A malformed `--reviewer-login` occurrence (exit 2). */
export class ReviewerLoginError extends Error {}

/**
 * `--reviewer-login <name>=<login>`, every occurrence, into name -> logins.
 * Split at the FIRST `=` (a login never contains one); both halves trimmed and
 * required. Repeating a name adds an alternative login for it.
 */
export function parseReviewerLogins(occurrences: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const logins = new Map<string, string[]>();
  for (const occurrence of occurrences) {
    const at = occurrence.indexOf("=");
    const name = at < 0 ? "" : occurrence.slice(0, at).trim();
    const login = at < 0 ? "" : occurrence.slice(at + 1).trim();
    if (name === "" || login === "") {
      throw new ReviewerLoginError(
        `--reviewer-login takes <name>=<login>, both non-empty (got '${occurrence}'), e.g. --reviewer-login reviewer=reviewer-app[bot].`,
      );
    }
    const known = logins.get(name);
    if (known === undefined) logins.set(name, [login]);
    else if (!known.includes(login)) known.push(login);
  }
  return logins;
}

function splitCsv(csv: string): string[] {
  return csv
    .split(",")
    .map((name): string => name.trim())
    .filter((name): boolean => name !== "");
}

function unevaluatedReport(
  ref: ResolvedRef,
  now: string,
  executable: string,
  identities: AppliedIdentities,
  policy: RoundPolicy,
  stallMinutes: number,
  excludeRun: string,
  excludeCheckNames: readonly string[],
  warnings: readonly string[],
  reason: string,
  remedy: string,
  rowsWhy: string = `GitHub could not be read (${reason})`,
): ReadyReport {
  return {
    contract: CONTRACT,
    verdict: "unevaluated",
    // The whole line, so a consumer that only quotes `gateLine` still says
    // `unevaluated` rather than something that could be mistaken for a verdict.
    gateLine: `unevaluated: ${reason}`,
    firstFailing: null,
    failing: [],
    judgedHead: null,
    localHead: null,
    // NOT ONE ROW IS `ready`. The gate did not run; nothing about this pull
    // request was established, and a table with green rows in it would be a
    // claim about evidence nobody read. Every row names WHY (zheref/nen#248):
    // the one missing fact is the whole state.
    conjuncts: unknownTable(rowsWhy),
    caveats: CAVEATS,
    remedy,
    meta: {
      ref: ref.typed,
      repo: `${ref.owner}/${ref.repo}`,
      pr: ref.number,
      headSha: null,
      // Read off the RESOLVED identities, never off the raw flags: on the
      // schema path the flags are not what the gate would apply at all (the
      // file's own base_reviewers/default_approvers are), and reporting the
      // raw flags there would make `meta.reviewers`/`meta.approvers` mean a
      // different thing depending on which branch produced the report --
      // exactly what the decided path avoids by reading `evaluation.context`.
      reviewers: identities.identities.baseReviewers,
      approvers: identities.identities.defaultApprovers,
      approvalPolicy: identities.identities.approvalPolicy,
      roundPolicy: policy,
      excludeRun: excludeRun === "" ? null : excludeRun,
      // ALWAYS null here, whatever `--require-head` said (Copilot's review of
      // zheref/nen#255): GitHub was never read, so the head was never compared,
      // and a non-null value would read as "verified" when it was only
      // requested. `requiredHead` means "given AND matched", on every report.
      requiredHead: null,
      excludedChecks: excludeCheckNames,
      // The LOCAL file's declarations, dated against `now` so an expired one
      // is still named -- GitHub was never read, so neither was the base the
      // decided path takes them from. Never matched, never `honoured`: the
      // rollup was not read and nothing was applied, so an entry in force by
      // its dates is `in-force` (zheref/nen#249, N7).
      declaredExclusions:
        identities.source === "schema"
          ? resolveDeclaredExclusions(identities.identities.excludedChecks ?? [], [], now).outcomes.map(
              (outcome): DeclaredExclusionReport => ({
                ...outcome,
                status: outcome.status === "honoured" ? "in-force" : outcome.status,
                matched: null,
              }),
            )
          : [],
      // The base's own commit when the identities were read there before the
      // read failed (zheref/nen#372) -- still not applied, hence `in-force`.
      declaredExclusionsSource:
        identities.source !== "schema" ? null : (identities.origin ?? "local-unverified"),
      notes: [],
      deliveryPr: null,
      identities: { source: identities.source, path: identities.path, read: identities.read },
      // The gate never ran, so it never asked -- `false` here would read as
      // "asked and no", which is a claim about evidence nobody looked at.
      dependabotCarveOut: null,
      warnings,
      evaluatedAt: now,
      generator: { program: PROGRAM, version: VERSION, executable },
    },
  };
}

function emit(io: Io, json: boolean, explain: boolean, report: ReadyReport, requestHistorySkipped?: boolean): number {
  if (report.terminal !== undefined) {
    if (json) io.out(JSON.stringify(report, null, 2));
    else {
      io.out(plainLine(`${report.meta.repo}#${report.meta.pr}: ${report.gateLine}`));
      io.out(plainLine(judgedHeadLine(report)));
    }
    return 10;
  }

  if (json) {
    // `--json` WINS over `--explain`: the JSON already carries the table and the
    // caveats `--explain` renders, so printing both would put a human report on
    // the stdout a program is parsing.
    io.out(JSON.stringify(report, null, 2));
  } else if (explain) {
    for (const line of renderExplain(report, requestHistorySkipped)) io.out(line);
  } else {
    // The default is the SHELL GATE'S OWN LINE, prefixed with the repository the
    // ref resolved to. Quotable as-is, which is what SKILL.md § 3 asks a caller
    // to do with it -- and still the FIRST line, unchanged, so a caller that
    // reads one line reads exactly what it read before. Beneath it: the judged
    // head, unconditionally (zheref/nen#245); every OTHER failing row, so a
    // first failure cannot hide the rest (zheref/nen#248); and every warning,
    // the head-mismatch one included.
    // Plain at the boundary, as `renderExplain` is (Copilot on zheref/nen#359).
    io.out(plainLine(`${report.meta.repo}#${report.meta.pr}: ${report.gateLine}`));
    io.out(plainLine(judgedHeadLine(report)));
    // What a DECLARATION removed from CON-32(a), on the default output itself
    // (zheref/nen#249, Feitan F2): no widened verdict without its ruling.
    for (const notice of declarationNotices(report)) io.out(plainLine(`  ${notice}`));
    for (const check of report.conjuncts.find((row) => row.id === "checks-green")?.checks ?? []) io.out(plainLine(`  ${check.excluded ? "EXCLUDED" : "CHECK"} ${check.name}: ${check.conclusion}`));
    for (const id of report.failing.slice(1)) {
      const row = report.conjuncts.find((conjunct): boolean => conjunct.id === id);
      if (row !== undefined) io.out(plainLine(`  also FAILED ${row.clause}: ${row.reason ?? row.title}`));
    }
    for (const row of report.conjuncts) {
      if (row.status === "unevaluated") io.out(plainLine(`  unknown ${row.clause}: ${row.missing ?? row.title}`));
    }
    for (const warning of report.meta.warnings) {
      if (!isDeclarationNotice(warning)) io.out(plainLine(`  warning: ${warning}`));
    }
  }
  if (report.verdict === "unevaluated" && !json) {
    io.err(
      `${PROGRAM}: this pull request could NOT be evaluated, which is a finding and never a pass. ${report.remedy ?? ""}`,
    );
  }
  return report.verdict === "merged" || report.verdict === "closed" ? 10 : report.verdict === "ready" ? 0 : 1;
}
