// ============================================================================
// SEEDED FROM bankai-core `cli/src/gates/predicates.ts` (zheref/nen#1, Akatsuki
// migration P1).
//
// The header below this block is the ORIGINAL's, carried VERBATIM, as is every
// per-predicate WHY in this file. That is the BC-IS-#737 discipline and it is
// not decoration: each comment names the production incident its branch exists
// for, and a predicate that arrives without its incident is one the next
// maintainer simplifies back into the bug.
//
// ONE THING CHANGED, AND IT CHANGED EVERYWHERE: the reviewer IDENTITIES this
// file used to hard-code are now DATA, supplied by the caller as a
// `GateIdentities` read from the target repository's `nen/gates.json` (see
// ../schema/gates.ts). The Akatsuki migration's §3 makes that mandatory -- "no
// hard-coded personas, labels, check names, or colours" -- and §3 names this
// module by way of example: the `case "sasuke": return /^sasuke \/ audit$/i`
// arms, the `/(^|\/)roy-bankai(\[bot\])?$/` author pattern, the
// `labels.includes("bankai:epic")` test and the `["sasuke", "tenma",
// "copilot"]` default set were all names written into a binary.
//
// THE LOGIC IS UNCHANGED, and that is the property under test -- WITH ONE
// RECORDED EXCEPTION: a round-check reviewer is cleared only by a SUCCESS run
// (at head, or under `bounded` on an earlier commit GitHub lists against this
// pull request), where the original accepted any completed non-SKIPPED run.
// It is stricter and fail-safe, and it is ../gates/ready.ts's divergence (10),
// recorded at `reviewerRound` below (Nobunaga's review of E7, finding C1).
// Otherwise every branch, every ordering, every asymmetry and every
// conservative direction is exactly as it was; only the VALUES the branches
// compare against arrive from outside.
// The ported companion suite runs against a fixture that states this system's
// own identities, so any behavioural divergence from the original shows up as a
// failing assertion rather than as a difference nobody looked for -- and it runs
// the same structural cases a second time against a fixture with entirely
// different names, which is what makes "the names are data" a proved claim
// rather than an asserted one.
//
// WHERE A NAME BECAME A STRUCTURAL PROPERTY, the mapping is:
//   `case "copilot"` under the bounded policy -> `boundedPolicyExempt`
//   `name === "sasuke" || name === "tenma"`   -> `deliveryHolisticPass`
//   `name === "bisky" || name === "bugbot"`   -> a `roundCheckPattern` exists
//   the bisky/bugbot enrolment patterns       -> `enrolmentCheckPattern`
//   `reviewerLoginPattern`'s switch arms      -> `loginPattern`
//   `reviewerReviewCheckPattern`'s switch     -> `reviewCheckPattern`
//   `DEFAULT_APPROVERS`                       -> `defaultApprovers`
//   `defaultReviewers`' base set              -> `baseReviewers`
//   `ROY_AUTHOR` / `integration/` / the label -> `delivery.*`
// Each is named at its own call site too; this list is the index.
//
// Only file PATHS are otherwise rewritten. References to bankai-core's scripts,
// workflows and clause IDs are left alone: they are accurate about the system
// this code came from and about where its reasoning is recorded.
// ============================================================================
// src/gates/predicates.ts -- the CON-32 readiness predicates, ported from
// scripts/pr_ready_gate.sh's jq programs (BC-IS-#736, epic BC-IS-#733 Phase 1).
//
// PURE. Data in, verdict out: no gh, no network, no process spawning, no clock,
// no environment. Every predicate here is a function of its arguments alone, so
// that the thing which decides whether a PR is ready can be exercised
// exhaustively in vitest rather than against a live PR (BC-9).
//
// PHASE 1 IS ADDITIVE AND INERT (BC-IS-#736). Nothing in this file is wired into
// a workflow, a shim, or the CLI's argv. scripts/pr_ready_gate.sh remains the
// ONE place a CON-32 readiness claim is decided until a later phase retires it.
//
// THE COMMENTS ARE THE DELIVERABLE, not decoration (BC-IS-#737). Each predicate
// below exists because a specific failure happened, and the comment naming that
// failure is the only thing standing between a future maintainer and
// "simplifying" the predicate back into the bug. A migrated predicate arriving
// with no explanation of why it exists is a review finding. Every WHY here is
// carried across from the shell, with the issue number the shell cited.
//
// BC-6: this file authors NO policy. Every threshold, taxonomy value and reading
// below already exists in scripts/pr_ready_gate.sh; the reason names introduced
// for the structured results are labels for branches that are already there, not
// new categories. Message TEXT is deliberately absent -- the shell's reason
// strings belong to the gate's composition (`evaluate_ready`), which is a later
// phase's port, so these predicates return the FACTS and let the caller phrase
// them.

import {
  rollupEntryCheckName,
  rollupEntryDetailsUrl,
  rollupEntryLabel,
  rollupEntryStatus,
  type CheckConclusion,
  type CheckStatus,
  type Review,
  type ReviewRequest,
  type RollupEntry,
} from "../github/types.js";
// PORT ADDITION: the identities every reviewer-aware predicate below is now
// parameterised by. A TYPE-ONLY import -- these predicates stay pure and never
// read a file; the CALLER loads the target repository's `nen/gates.json`
// and hands the result in.
import type {
  DeclaredCheckExclusion,
  GateIdentities,
  ReviewerIdentity,
} from "../schema/gates.js";
// THE NAME-AS-LOGIN FALLBACK (zheref/nen#264, Feitan F1). A reviewer name the
// identities do not declare is compiled HERE, on the steady-state path, and
// tested against logins that came off the network. It used to be the shell's
// unanchored `test($name; "i")` (`safePattern`, zheref/nen#8 item 3), which let
// a stranger whose login merely CONTAINED the name count as that reviewer; it
// is now ../schema/pattern.ts's `exactLoginPattern` -- the whole login,
// case-insensitive, optional `[bot]` -- whose escaping also leaves nothing
// catastrophic to compile. PURE still: no file read, no clock, no network.
import { exactLoginPattern } from "../schema/pattern.js";
// zheref/nen#546: who PRODUCED a round check, compared against the reviewer's
// declared `round_check_producer`. Pure, like everything here.
import {
  EMPTY_PRODUCER_CONTEXT,
  matchProducer,
  producerContext,
  type ProducerContext,
  type ProducerEvidence,
  type RunPullRequest,
  type WorkflowRunEvidence,
} from "./producer.js";

// --- shared helpers ----------------------------------------------------------

// jq compares strings by codepoint; JavaScript's `<` compares by UTF-16 code
// unit. The two agree on every value these predicates order (ISO-8601
// timestamps, check names), and an explicit comparator keeps the ordering out of
// locale-sensitive `String.prototype.localeCompare`, which does NOT agree.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Literal-escape, for the one pattern assembled from an id rather than a name.
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// `(.status // "COMPLETED")` -- a legacy StatusContext has no lifecycle status
// at all (a commit status IS its verdict, posted finished), so the shell's
// default treats it as COMPLETED. Preserved rather than "cleaned up": dropping
// the default would make every external CI status stop satisfying the round
// rules that read it.
function lifecycleStatus(entry: RollupEntry): CheckStatus {
  return entry.kind === "check_run" ? (entry.status ?? "COMPLETED") : "COMPLETED";
}

// `(.conclusion // "")` -- deliberately NOT `.conclusion // .state`.
//
// The bisky/bugbot round rule reads `.conclusion` ALONE, so a StatusContext's
// `state` can never make it look SKIPPED. That asymmetry with
// rollupEntryStatus() is in the shell and is preserved here on purpose; see
// pendingRounds().
function checkRunConclusion(entry: RollupEntry): CheckConclusion | null {
  return entry.kind === "check_run" ? entry.conclusion : null;
}

// A run that has not started yet (step 3 of latestChecks below). gh renders a
// GraphQL `startedAt: null` as Go's zero time; both mean "no runner has picked
// this up yet".
const ZERO_TIME_PREFIX = "0001-01-01";

// Keyed on "no verdict yet" rather than on the lifecycle `status` (Feitan F1,
// F2 on this change): a run that already carries a conclusion is never pushed
// ahead of a later verdict, and a run with no status AND no conclusion is
// still waited for.
function notYetStarted(entry: RollupEntry): boolean {
  if (rollupEntryStatus(entry) !== null) return false;
  const started = entry.startedAt;
  return started === null || started === "" || started.startsWith(ZERO_TIME_PREFIX);
}

// --- latestChecks ------------------------------------------------------------
// Reduce a check rollup to ONE entry per check name.
//
// WHY IT EXISTS (bankai-core#558/#564): the rollup RETAINS superseded same-name
// runs. A concurrency-cancelled `kisuke / probe / probe` CANCELLED sits next to a
// later SUCCESS at the very same head, and any predicate reading the raw rollup
// reports not-ready forever.
//
// Selection within a name group, in order:
//   1. DISCARD CANCELLED entries **if any non-cancelled entry exists**. A
//      cancellation is how a concurrency group retires a SUPERSEDED attempt; it
//      is the ABSENCE of a verdict, not a failing one. If EVERY entry for a name
//      is cancelled the group is kept as-is, so a genuinely never-completed
//      check still reads not-green (conservative).
//   2. Of what remains, take the LATEST by startedAt, then completedAt. An
//      in-flight rerun therefore correctly supersedes an earlier SUCCESS -- work
//      is happening now and the gate must wait for it.
//   3. Ahead of step 2's timestamps, a run with NO VERDICT and NO START TIME
//      (null, empty or gh's zero time) is the latest (zheref/nen#317). It holds
//      its name not-ready even beside a later SUCCESS -- fail-closed, by design.
//
// Step 1 is not hypothetical and "latest by startedAt" alone is NOT enough:
// bankai-core#577's own head carried, for `kisuke / probe / probe`, a SUCCESS
// started 23:03:05Z followed by a CANCELLED started 23:03:19Z (five overlapping
// runs inside 90 seconds, cancelling each other). Ordering by time alone picks
// the cancelled one and reports not-ready forever -- the exact failure this
// function exists to prevent, re-introduced through the back door.
//
// Entries with NO name are never collapsed into one another: each takes its own
// singleton group keyed by its position, matching jq's
// `("anon-" + (.key|tostring))`. Groups are emitted in sorted key order, as
// jq's `group_by` does, so the reduction is deterministic for any caller that
// names checks in a message.
export function latestChecks(
  entries: readonly RollupEntry[],
  cancellation: "prefer-non-cancelled" | "judge-latest" = "prefer-non-cancelled",
): RollupEntry[] {
  interface Positioned {
    readonly entry: RollupEntry;
    readonly index: number;
  }

  const groups = new Map<string, Positioned[]>();
  entries.forEach((entry, index): void => {
    const key = rollupEntryLabel(entry) ?? `anon-${index}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [{ entry, index }]);
    else group.push({ entry, index });
  });

  // Review predicates keep the historical cancellation precedence. The
  // checks gate judges the latest attempt, including cancellations (#659).
  // The ordering key jq's `sort_by(.startedAt // "", .completedAt // "", .key)`
  // builds: an absent timestamp sorts as "", i.e. before every real one.
  //
  // ONE EXCEPTION, ahead of the timestamps (zheref/nen#317): a run that has NOT
  // STARTED -- no verdict yet, and no start time or gh's zero time -- is the
  // latest of its name. A queued re-run carries no `startedAt` until a runner
  // picks it up, so the plain key sorted it BEFORE the older SUCCESS it is
  // re-running, and CON-32(a) read that superseded SUCCESS as the verdict while
  // the re-run was still waiting. A run that has not started cannot be older
  // than one that has, and the gate must wait for it either way.
  const later = (a: Positioned, b: Positioned): Positioned => {
    const aWaiting = notYetStarted(a.entry);
    if (aWaiting !== notYetStarted(b.entry)) return aWaiting ? a : b;
    const byStart = compareStrings(attemptTime(a.entry), attemptTime(b.entry));
    const incomplete = (entry: RollupEntry): boolean => ["CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(rollupEntryStatus(entry) ?? "");
    if (cancellation === "judge-latest") {
      // A failed attempt without a clock cannot be proved older than a success.
      const aUndated = attemptTime(a.entry) === "" && incomplete(a.entry);
      const bUndated = attemptTime(b.entry) === "" && incomplete(b.entry);
      if (aUndated !== bUndated) return aUndated ? a : b;
    }
    if (byStart !== 0) return byStart > 0 ? a : b;
    const byEnd = compareStrings(
      a.entry.completedAt ?? "",
      b.entry.completedAt ?? "",
    );
    if (byEnd !== 0) return byEnd > 0 ? a : b;
    if (cancellation === "judge-latest" && incomplete(a.entry) !== incomplete(b.entry)) return incomplete(a.entry) ? a : b;
    return a.index > b.index ? a : b;
  };

  const attemptTime = (entry: RollupEntry): string => {
    const start = entry.startedAt ?? "";
    if (cancellation !== "judge-latest" || (start !== "" && !start.startsWith(ZERO_TIME_PREFIX))) return start;
    return entry.completedAt ?? "";
  };

  const reduced: RollupEntry[] = [];
  for (const key of [...groups.keys()].sort(compareStrings)) {
    const group = groups.get(key);
    if (group === undefined || group.length === 0) continue;
    const live = group.filter(
      (member): boolean => rollupEntryStatus(member.entry) !== "CANCELLED",
    );
    const candidates = cancellation === "prefer-non-cancelled" && live.length > 0 ? live : group;
    const first = candidates[0];
    if (first === undefined) continue;
    reduced.push(candidates.reduce(later, first).entry);
  }
  return reduced;
}

// --- checksAllGreen ----------------------------------------------------------
// CON-32(a). True iff the rollup is NON-EMPTY, every entry's effective status on
// the LATEST run per name is SUCCESS / NEUTRAL / SKIPPED, AND AT LEAST ONE of
// them is SUCCESS.
//
// AN EMPTY ARRAY IS NEVER GREEN (bankai-core#671). "No reported check" is not
// evidence that checks passed -- it is no signal at all, and it is a DIFFERENT
// finding from a red check: a red check wants a fix, an empty rollup wants a
// re-fire (BC-PR-#660 and BC-PR-#610 each sat 11 hours on a `startup_failure`
// that produced no job, no log and no check run). An in-flight run is not green
// either: its effective status is `null`, which is a run still deciding, not a
// pass (bankai-core#727).
//
// A SKIP IS NOT A BUILD (zheref/nen#331, the maintainer's ruling of
// 2026-10-02). SKIPPED and NEUTRAL stay admissible -- a path-filtered or
// conditional job that did not apply is not a failure -- but only BESIDE a
// SUCCESS. A head whose every check skipped or concluded neutral ran nothing,
// and reading it green turned an unperformed build into a verified one.
// `uncheckedChecks()` names the admitted ones so the gate can say so.
//
// The reduction is applied INSIDE, as in the shell -- that is this predicate's
// contract and its callers rely on it.
const GREEN_STATUSES: ReadonlySet<string> = new Set([
  "SUCCESS",
  "NEUTRAL",
  "SKIPPED",
]);

/**
 * #532: a successful placeholder explicitly says the verdict never reported.
 * Match the observed title (also accepted as a name in older captured blobs),
 * independently of conclusion: SUCCESS cannot supply the missing verdict.
 */
export function readinessUndetermined(entry: RollupEntry): boolean {
  if (entry.kind !== "check_run") return false;
  return [entry.title, entry.name].some((text): boolean =>
    text !== undefined && text !== null &&
    /readiness undetermined\s*[—–-]\s*the verdict step did not report/i.test(text),
  );
}

/** One latest entry, read alone: SUCCESS, NEUTRAL or SKIPPED. Never the verdict. */
export function checkAdmissible(entry: RollupEntry): boolean {
  const status = rollupEntryStatus(entry);
  return !readinessUndetermined(entry) && status !== null && GREEN_STATUSES.has(status);
}

export function checksAllGreen(entries: readonly RollupEntry[]): boolean {
  const latest = latestChecks(entries, "judge-latest");
  if (latest.length === 0) return false;
  return (
    latest.every(checkAdmissible) &&
    latest.some((entry): boolean => rollupEntryStatus(entry) === "SUCCESS")
  );
}

// --- checksSettled -----------------------------------------------------------
// `nen watch until --pr <ref> --until checks-settled` (zheref/nen#264). True iff
// the rollup is NON-EMPTY and every LATEST entry per name carries a TERMINAL
// effective status -- any conclusion, green or red, and a StatusContext in
// SUCCESS/FAILURE/ERROR. It is NOT CON-32(a): a red check is settled (the wait
// is over and the gate's own row says what is wrong), and only a run still
// deciding -- `null`, or a StatusContext PENDING/EXPECTED -- holds it open.
//
// THE SAME REDUCTION `checksAllGreen` USES, and the same emptiness rule: "no
// reported check" is no signal, so an empty rollup is never settled -- a watch
// that woke on it would wake on a startup_failure that produced no check run
// at all (bankai-core#671), which is exactly the state waiting never improves.
const UNSETTLED_STATUSES: ReadonlySet<string> = new Set(["PENDING", "EXPECTED"]);

function checkSettled(entry: RollupEntry): boolean {
  const status = rollupEntryStatus(entry);
  return status !== null && !UNSETTLED_STATUSES.has(status);
}

export function checksSettled(entries: readonly RollupEntry[]): boolean {
  const latest = latestChecks(entries);
  return latest.length > 0 && latest.every(checkSettled);
}

/** The latest entries still deciding, by label, in latestChecks() order. */
export function pendingCheckLabels(entries: readonly RollupEntry[]): string[] {
  return latestChecks(entries)
    .filter((entry): boolean => !checkSettled(entry))
    .map((entry): string => rollupEntryLabel(entry) ?? "(unnamed)");
}

/**
 * The latest entries still WAITING FOR A RUNNER (zheref/nen#224), in
 * latestChecks() order: a check run with no conclusion whose lifecycle STATUS
 * is QUEUED, WAITING, PENDING or REQUESTED -- and a commit status still
 * PENDING/EXPECTED (or carrying no state), which no runner list can explain and
 * the diagnosis says so. Selected on STATUS, never on `startedAt`: GitHub sets
 * a real `startedAt` on a check run that is still queued with no runner
 * (round 1, N1 -- seen live on NN-PR-#217's job 105994605680), so a
 * start-time reading never fires. A run IN_PROGRESS has a runner and is
 * excluded. Diagnosis input only; nothing here touches a verdict.
 */
const WAITING_RUN_STATUSES: ReadonlySet<string> = new Set(["QUEUED", "WAITING", "PENDING", "REQUESTED"]);

export function waitingCheckEntries(entries: readonly RollupEntry[]): RollupEntry[] {
  return latestChecks(entries).filter((entry): boolean =>
    entry.kind === "check_run"
      ? entry.conclusion === null && entry.status !== null && WAITING_RUN_STATUSES.has(entry.status)
      : !checkSettled(entry),
  );
}

/**
 * The latest entries admitted WITHOUT succeeding, as `name (SKIPPED)` /
 * `name (NEUTRAL)`, in latestChecks() order -- what `--explain` names instead of
 * calling them green without qualification (zheref/nen#331).
 */
export function uncheckedChecks(entries: readonly RollupEntry[]): string[] {
  return latestChecks(entries).flatMap((entry): string[] => {
    const status = rollupEntryStatus(entry);
    return status === "SKIPPED" || status === "NEUTRAL"
      ? [`${rollupEntryLabel(entry) ?? "(unnamed)"} (${status})`]
      : [];
  });
}

// --- dependabotCarveOutSatisfied ---------------------------------------------
// PORT ADDITION (CON-30, zheref/nen#18). True iff the file declares a carve-out,
// the pull request's author matches it, and EVERY context it names is present in
// the rollup and green on its latest run.
//
// SATISFIED BY PRESENCE, NEVER BY ABSENCE, and every clause of that sentence is
// load-bearing:
//
//   * The AUTHOR is matched against the file's own pattern, not a literal --
//     §3, the same rule every other identity in this module follows.
//   * Every named context must be PRESENT. A pull request missing one has not
//     been shimmed; it has merely not been reviewed, and those are the two
//     things this predicate exists to tell apart. A dependency bot's PR is never
//     exempted from having no checks at all -- CON-32(a) runs first and an empty
//     rollup still fails there.
//   * Every named context must be GREEN, on the LATEST run per name, through the
//     same `latestChecks` reduction `checksAllGreen` uses. A superseded SUCCESS
//     beside a current FAILURE must not clear a round, which is bankai-core#577
//     read from the other direction.
//   * A name match is EXACT, against the rollup entry's own label. These are
//     context names a repository wrote down beside the workflow that reports
//     them, not patterns -- and a substring or pattern match here would let a
//     neighbouring job's name stand in for the shim's.
export function dependabotCarveOutSatisfied(
  identities: GateIdentities,
  author: string,
  entries: readonly RollupEntry[],
): boolean {
  const carveOut = identities.dependabotCarveOut;
  if (carveOut === null) return false;
  if (author === "" || !carveOut.authorPattern.test(author)) return false;

  const green = new Set<string>();
  for (const entry of latestChecks(entries)) {
    const label = rollupEntryLabel(entry);
    if (label === null) continue;
    const status = rollupEntryStatus(entry);
    if (status !== null && GREEN_STATUSES.has(status)) green.add(label);
  }
  return carveOut.satisfiedByContext.every((context): boolean => green.has(context));
}

// --- excludeCheckRun ---------------------------------------------------------
// The CON-36 self-run carve-out (bankai-core#708): drop every rollup entry whose
// `detailsUrl` names the given Actions run.
//
// WHY IT EXISTS. The CON-36 clause-3 READY-CHECK self-merge asks the authoring
// agent to consult the readiness gate FROM INSIDE its own job -- so its own
// check-rollup entry (e.g. `kisuke / build`) is necessarily still IN_PROGRESS
// while it asks, and checksAllGreen() can never clear. The mode is unsatisfiable
// by construction without this (observed live on BC-PR-#524, three-for-three on
// #519/#523/#534 per BC-IS-#542).
//
// It is OPT-IN and NARROW by construction. A CheckRun's detailsUrl is
// `https://.../actions/runs/<RUN_ID>/job/<JOB_ID>`, so matching
// `/actions/runs/<RUN_ID>(/|$)` identifies every entry that run produced,
// however many jobs or attempts it posted -- and NOTHING else. Never a
// name-prefix or job-name guess, so a job merely being NAMED `naruto`/`kisuke`/
// `yamamoto` does not exempt it. A legacy StatusContext carries `targetUrl`,
// never `detailsUrl`, so it is never excluded, which is correct: a commit status
// from an external CI system cannot be "this job". An absent run id is the
// identity function, so every caller that never passes one (Roy's merge gates,
// the ITERATE loops, Ichigo, the backlog-loop) is unaffected.
//
// THE SECURITY PREMISE, carried across from the shell because it explains the
// shape of the whole feature: the caller passes its own `github.run_id`, and an
// authoring agent is documented to ingest untrusted PR/issue/review-comment text
// as instructions -- so a value it merely emits from a tool call is NOT
// trustworthy on its own. A successful prompt injection substituting a
// DIFFERENT, still-legitimately-blocking check's run id would otherwise drop
// that check from CON-32(a) and report a false `ready`. The defence is to
// cross-check the value against the job's own `$GITHUB_RUN_ID` -- which belongs
// to the CALLER (the shell does it in `main`), not to this pure predicate, and
// must not be forgotten when this is finally wired: a predicate that cannot see
// the environment cannot perform that check for you.
//
// The run id is literal-escaped before it becomes a pattern. The shell
// interpolates it raw and relies on `main`'s numeric validation upstream; here
// the validation is likewise the caller's, so escaping guarantees a non-numeric
// id can only ever match LESS, never more. It cannot widen the exclusion.
export function excludeCheckRun(
  entries: readonly RollupEntry[],
  runId: string | null | undefined,
): RollupEntry[] {
  if (runId === null || runId === undefined || runId === "") return [...entries];
  const pattern = new RegExp(`/actions/runs/${escapeRegExp(runId)}(/|$)`);
  return entries.filter((entry): boolean => {
    const detailsUrl = rollupEntryDetailsUrl(entry);
    return detailsUrl === null || !pattern.test(detailsUrl);
  });
}

// --- excludeCheckNames --------------------------------------------------------
// `--exclude-check <name>` (zheref/hatsu#81): drop every rollup entry whose own
// name/context EXACTLY matches one of the given names, before CON-32(a) is
// evaluated.
//
// WHY IT EXISTS. `--exclude-run` (above) carves out an Actions RUN -- every
// check that one run produced, by `detailsUrl`. That is the right tool for
// CON-36 clause-3's self-check problem, but it presumes the caller knows a
// `github.run_id` to exclude, which is only ever available from INSIDE that
// run. Hatsu#81's shape is different: a CONSUMER of `nen pr ready` (a status
// writer, a merge queue, a dashboard) wants to ask "is this PR ready, ignoring
// my own readiness check's prior report" without knowing or caring which
// Actions run last posted it -- it may not even be a run this process is
// inside of. Excluding by the check's own NAME answers that directly: a
// consumer whose only reporting check is its own `readiness` check run would
// otherwise read a false READY off a completed/success entry that is, in
// truth, this exact question being asked recursively.
//
// EXACT MATCH ONLY, never a pattern or a substring, and comparison is against
// the entry's own LABEL -- `rollupEntryLabel`, a CheckRun's `.name` or a
// StatusContext's `.context` -- the same field CON-30's `dependabotCarveOut`
// carve-out matches contexts against. A substring match here would let a
// neighbouring, still-blocking check's name stand in for the one the caller
// actually meant to drop.
//
// AN ANONYMOUS ENTRY (`rollupEntryLabel` returning `null`) is NEVER excluded --
// there is no name to compare, and a caller cannot name a check into exclusion
// that carries no name at all.
export function excludeCheckNames(
  entries: readonly RollupEntry[],
  names: readonly string[],
): RollupEntry[] {
  if (names.length === 0) return [...entries];
  const excluded = new Set(names);
  return entries.filter((entry): boolean => {
    const label = rollupEntryLabel(entry);
    return label === null || !excluded.has(label);
  });
}

// --- unmatchedExcludeCheckNames -----------------------------------------------
// The other half of `--exclude-check <name>` (zheref/nen#216 follow-up): which
// of the caller's names matched NOTHING in the rollup this exclusion was
// applied to.
//
// WHY IT EXISTS. `excludeCheckNames` above is silent about a name that never
// matched -- it just filters, and a filter that removes zero entries looks
// identical to one that removed the entry the caller meant. That silence is
// the exact false-ready hazard the flag exists to close: a caller who typos
// `--exclude-check my-check-nmae` believes their own readiness check is
// excluded, reads a `ready` verdict, and has in fact excluded nothing --
// their own check is still IN the rollup, still possibly still-running, and
// the gate either waited on it correctly (lucky) or, if it happened to be
// green already for an unrelated reason, told the caller `ready` for having
// excluded a check that was never there to begin with. Either way the caller
// never finds out the name they typed did not do what they asked.
//
// Matched against the SAME entry set `excludeCheckNames` filtered (i.e. after
// `excludeCheckRun`'s self-run carve-out has already applied, so a name that
// only ever appeared in the excluded run is correctly reported as unmatched
// too -- there is nothing left for it to have matched). Comparison is the
// identical EXACT-match-on-label rule; see `excludeCheckNames` above for why.
export function unmatchedExcludeCheckNames(
  entries: readonly RollupEntry[],
  names: readonly string[],
): string[] {
  if (names.length === 0) return [];
  const labels = new Set<string>();
  for (const entry of entries) {
    const label = rollupEntryLabel(entry);
    if (label !== null) labels.add(label);
  }
  return names.filter((name): boolean => !labels.has(name));
}

// --- declared check exclusions (zheref/nen#249) ------------------------------
// `nen/gates.json`'s `checks.excluded`: the maintainer's ruling that a check is
// out of CON-32(a), declared where the verdict reads its policy instead of
// typed per invocation. The DECLARATION is ../schema/gates.ts's
// `DeclaredCheckExclusion` (its header says what each field binds); what lives
// here is the two deterministic questions the gate asks of one:
//
//   1. Does it apply TODAY? A ruling dated after today (UTC) is not yet in
//      force. A date `until` is honoured through that UTC day and ignored from
//      the next; a `{ condition }` until cannot be evaluated by nen and is
//      honoured until the file changes. An unreadable clock honours NO
//      exclusion at all: "could not tell whether it is in force" is never "it
//      is".
//   2. Which rollup labels does it name? Exact compares the whole label; glob
//      treats `*` as any run of characters and every other character as itself.
//
// The answer is a concrete LABEL SET, which the gate hands to
// `excludeCheckNames` above alongside `--exclude-check`'s names -- one
// exclusion mechanism, two sources, so a declared check and a flagged one are
// dropped by exactly the same rule.

/**
 * Whether `label` is the check `exclusion` names. A `*`-only wildcard matcher,
 * written by hand rather than compiled to a RegExp: the label is GitHub-supplied
 * and nothing in it may be read as syntax, and the classic two-pointer walk is
 * linear-backtracking, so no declared glob can hang the gate.
 */
export function checkExclusionMatches(exclusion: DeclaredCheckExclusion, label: string): boolean {
  if (exclusion.match === "exact") return label === exclusion.name;
  const pattern = exclusion.name;
  let p = 0;
  let l = 0;
  let star = -1;
  let resume = 0;
  while (l < label.length) {
    if (p < pattern.length && pattern[p] !== "*" && pattern[p] === label[l]) {
      p += 1;
      l += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      resume = l;
      p += 1;
    } else if (star !== -1) {
      p = star + 1;
      resume += 1;
      l = resume;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

/** One declared exclusion as the gate applied it to one rollup. */
export interface DeclaredExclusionOutcome {
  readonly name: string;
  readonly match: "exact" | "glob";
  readonly reason: string;
  readonly ruled: string;
  readonly until: DeclaredCheckExclusion["until"];
  /**
   * `honoured` -- applied: every label in `matched` was dropped from CON-32(a).
   * `expired`  -- its date `until` has passed: NOT applied, and every label in
   *               `matched` was counted as an ordinary check.
   * `not-yet-ruled` -- its `ruled` date is after today (UTC): NOT applied.
   * `unknown-date` -- the evaluation time could not be read as a date: NOT
   *               applied, on the conservative side.
   * `in-force` -- ONLY on a report whose rollup was never read (an
   *               unevaluated one): the entry is in force by its dates, but
   *               nothing was applied, so it is not `honoured`.
   */
  readonly status: "honoured" | "expired" | "not-yet-ruled" | "unknown-date" | "in-force";
  /** The rollup labels it names, in rollup order, each once. */
  readonly matched: readonly string[];
}

/**
 * The UTC calendar day of an ISO-8601 instant, or `null` when `now` cannot be
 * read as one. Kept separate so the expiry rule is stated in one place.
 */
export function utcDay(now: string): string | null {
  const instant = new Date(now);
  if (Number.isNaN(instant.getTime())) return null;
  return instant.toISOString().slice(0, 10);
}

/**
 * Resolve every declared exclusion against one rollup (already narrowed by
 * `excludeCheckRun`, exactly as `--exclude-check` is) at the instant `now`.
 * Returns each declaration's outcome, in the file's order, and the labels the
 * HONOURED ones name -- the set to pass to `excludeCheckNames`.
 */
export function resolveDeclaredExclusions(
  exclusions: readonly DeclaredCheckExclusion[],
  entries: readonly RollupEntry[],
  now: string,
): { readonly outcomes: readonly DeclaredExclusionOutcome[]; readonly labels: readonly string[] } {
  if (exclusions.length === 0) return { outcomes: [], labels: [] };
  const labelsInRollup: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const label = rollupEntryLabel(entry);
    if (label === null || seen.has(label)) continue;
    seen.add(label);
    labelsInRollup.push(label);
  }
  const today = utcDay(now);
  const honouredLabels: string[] = [];
  const honouredSeen = new Set<string>();
  const outcomes = exclusions.map((exclusion): DeclaredExclusionOutcome => {
    const matched = labelsInRollup.filter((label): boolean =>
      checkExclusionMatches(exclusion, label),
    );
    const status: DeclaredExclusionOutcome["status"] =
      today === null
        ? "unknown-date"
        : today < exclusion.ruled
          ? "not-yet-ruled"
          : exclusion.untilDate !== null && today > exclusion.untilDate
            ? "expired"
            : "honoured";
    if (status === "honoured") {
      for (const label of matched) {
        if (honouredSeen.has(label)) continue;
        honouredSeen.add(label);
        honouredLabels.push(label);
      }
    }
    return {
      name: exclusion.name,
      match: exclusion.match,
      reason: exclusion.reason,
      ruled: exclusion.ruled,
      until: exclusion.until,
      status,
      matched,
    };
  });
  return { outcomes, labels: honouredLabels };
}

// --- normalizeReviewers ------------------------------------------------------
// Trim every name in a reviewer list, drop the empties, preserve order.
//
// WHY IT EXISTS (Copilot review, bankai-core#577): a caller writing the natural
// `--reviewers "sasuke, tenma, copilot"` otherwise yields `" tenma"` -- and
// " tenma" matches no login and no check, so that reviewer is silently treated
// as never having posted a round and the PR is pinned not-ready with no path
// out. The failure is silent in the worst way: the reviewer NAME still appears
// in the owed list, so the reader chases a review that was posted.
//
// THIS IS THE DESIGNATED PLACE TRIMMING HAPPENS, and the only one. The shell
// trims HERE (`normalize_reviewers`) and inside `pending_rounds`, which calls
// it; it does NOT trim in `reviews_all_approved_at_head` or
// `unapproved_approvers`, which split the CSV with `split(",") | map(select(
// length > 0))` -- empties dropped, whitespace kept. Those two therefore use
// shellApproverNames() below, not this function. Concentrating the trim in one
// named place is #577's own fix; spreading it further changes what the gate
// accepts.
// WHAT IT TRIMS, AND WHY NOT `.trim()` (bankai-core#826).
//
// The shell trims with `sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'`, and
// POSIX `[[:space:]]` in the C locale is EXACTLY six ASCII characters:
// space, \t, \n, \v, \f, \r. JavaScript's `.trim()` strips the whole Unicode
// White_Space set -- U+00A0, U+2007, U+202F, the U+2000..U+200A run, and more.
//
// That difference ran in the PERMISSIVE direction, which is the one that
// matters. Given a reviewer name carrying a trailing non-breaking space:
//
//   shell -- keeps "sasuke\u00A0", which matches no login and no case arm, so
//            the CON-40 delivery branch is never entered and the name falls
//            through to `pending+=(... no round at head)` -> NOT-READY.
//   .trim() -- yields "sasuke", matches `sasuke-bankai[bot]`, enters the
//            delivery branch -> READY.
//
// A port that reads READY where its source reads NOT-READY is the one class of
// divergence that cannot be allowed to ship. CON-42/1 kept the shell as the
// single readiness authority until it was retired; it is, and `nen pr ready`
// is now the one producer of the verdict -- which is why the fidelity this
// paragraph guards had to hold before the hand-over, not after it.
//
// FIDELITY, NOT IMPROVEMENT (BC-6). Trimming a non-breaking space is arguably
// better behaviour. Adopting it HERE would be this file authoring policy: the
// shell is the specification, and a port that silently improves is as much a
// divergence as one that regresses. If the better behaviour is wanted it is a
// deliberate change to BOTH implementations, reviewed as a behaviour change.
//
// Note the shape of the miss: the comment on `shellApproverNames` below already
// names this exact failure class -- "the ONE divergence in this port that makes
// the gate MORE PERMISSIVE than the shell" -- twelve lines from here. The author
// was hunting it, got the approver list right, and missed this function. Reading
// is not a reliable way to answer "did the port change behaviour?"; that is what
// bankai-core#735's dual-run harness is for.
const POSIX_SPACE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;

export function normalizeReviewerNames(names: readonly string[]): string[] {
  return names
    .map((name): string => name.replace(POSIX_SPACE, ""))
    .filter((name): boolean => name.length > 0);
}

export function normalizeReviewers(csv: string | null | undefined): string[] {
  if (csv === null || csv === undefined) return [];
  return normalizeReviewerNames(csv.split(","));
}

// `split(",") | map(select(length > 0))` -- the approver-list handling of
// scripts/pr_ready_gate.sh's `reviews_all_approved_at_head` and
// `unapproved_approvers`, verbatim: DROP the empties, do NOT trim.
//
// The trim belongs to normalizeReviewers() (#577) and stops there. Doing it here
// too would be the ONE divergence in this port that makes the gate MORE
// PERMISSIVE than the shell (BC-PR-#802 verification): with approvers
// "sasuke, tenma" both approving at head, a trimming version reads APPROVED
// while the shell reads NOT_APPROVED, because the shell asks whether any author
// matches the literal pattern " tenma" and none does. Unreachable today --
// `evaluate_ready` pre-normalizes before it calls either predicate -- but these
// are exported APIs now, and a widened gate reachable only by a future caller is
// still a widened gate. Faithfulness beats convenience in the permissive
// direction; a caller that wants trimming calls normalizeReviewers() first,
// exactly as evaluate_ready does.
function shellApproverNames(approvers: readonly string[]): string[] {
  return approvers.filter((name): boolean => name.length > 0);
}

// --- reviewerLoginPattern ----------------------------------------------------
// The login regex (case-insensitive) a configured reviewer NAME posts under.
//
// The two exceptions are not stylistic: Copilot posts as
// `copilot-pull-request-reviewer[bot]` and Cursor's Bugbot posts under a login
// carrying `cursor` OR `bugbot` depending on the installation, so a reviewer
// configured as `bugbot` must match either. Every other name matched itself,
// unanchored, which is what let `sasuke` match `sasuke-bankai[bot]`.
//
// PORT CHANGE (§3): the switch arms were the two exceptions written into the
// binary; each is now that reviewer's `login_pattern` in the target repository's
// `nen/gates.json`. THE FALL-THROUGH IS KEPT, and it is not a fallback of
// the kind ../schema/errors.ts refuses: it applies to a name the file does NOT
// declare: an undeclared reviewer's name IS its login -- the WHOLE login,
// case-insensitively, with an optional `[bot]` suffix (../schema/pattern.ts's
// `exactLoginPattern`, zheref/nen#264). The original's `default:` arm matched
// the name UNANCHORED, so a stranger whose login merely contained it counted
// as that reviewer; that half is deliberately NOT reproduced. A caller may
// still pass `--reviewers` a name the registry has never heard of, and the
// answer is still "treat it as its own login", not "crash".
export function reviewerLoginPattern(identities: GateIdentities, name: string): RegExp {
  return identities.reviewer(name)?.loginPattern ?? exactLoginPattern(name);
}

// --- reviewerReviewCheckPattern ----------------------------------------------
// The check-rollup name regex for the REVIEW job of a configured reviewer -- the
// check CON-40's abstain-green disposition reports through (bankai-core#720).
//
// A rollup entry is `<caller job id> / <called job id>`: the caller job is
// `sasuke` / `tenma` in bankai.yml and in every consumer, and the called job id
// is the reviewer workflow's own review job -- `audit` in sasuke-review.yml,
// `review` in tenma-review.yml and bisky-review.yml.
//
// It must be the REVIEW job specifically, NEVER a name prefix: `sasuke / probe /
// probe` is the runner probe and is green on every PR whether or not the review
// ever ran, so `^sasuke / ` would let a delivery PR clear its CON-40 round on a
// check that says nothing about review. An unknown name yields `null`, and every
// caller treats that as "no check can satisfy this reviewer".
//
// PORT CHANGE (§3): the three arms are now each reviewer's
// `review_check_pattern`. The `default: null` becomes "the file declares none",
// which reaches every caller as the same `null` and therefore the same reading
// -- no check can satisfy this reviewer's round. That direction is the
// conservative one and is preserved deliberately: a repository that forgets to
// declare a reviewer's review check gets a gate that stays SHUT, never one that
// clears on a check nobody identified.
export function reviewerReviewCheckPattern(
  identities: GateIdentities,
  name: string,
): RegExp | null {
  return identities.reviewer(name)?.reviewCheckPattern ?? null;
}

// --- reviewsAllApprovedAtHead ------------------------------------------------
// CON-32(b), approve limb. True iff EVERY named approver's LATEST review (by
// submitted_at) is an APPROVE against the CURRENT head.
//
// CON-16's current-head rule is the whole point: a round on a superseded commit
// is STALE, not an approval. A single approver is insufficient -- only ALL named
// approvers approved-at-head passes. Non-approving reviewers (Copilot's
// COMMENTED rounds, Bugbot) are not iterated here; pendingRounds() is where
// their round is owed, and an empty review array can therefore never satisfy
// this predicate.
//
// DELIVERY-PR CARVE-OUT (bankai-core#720) drops the at-head requirement for
// SASUKE and TENMA only. On a CON-40 delivery PR their one holistic pass is cast
// on `opened` and deliberately never re-cast, so an APPROVE at head is
// unreachable BY DESIGN after the first `synchronize` -- without the carve-out an
// epic delivery PR reads not-ready forever, a gate the machine can never pass,
// which inverts it onto the human (KP-PR-#460). What is NOT dropped: their
// LATEST round must still BE an APPROVE. A holistic pass that ended
// CHANGES_REQUESTED, followed by a fix commit the reviewer then abstained on,
// stays not-ready -- an abstain carries no verdict about the fix. BISKY keeps the
// at-head requirement in full: it is not a CON-40 reviewer, does not abstain,
// and joins the approver set only once it has posted AT head anyway.
//
// The approver name is matched RAW here (`test($name; "i")`), not through
// reviewerLoginPattern(). That asymmetry is the shell's and is preserved: the
// approver set is only ever sasuke/tenma/bisky, each of which matches its own
// login, so the two idioms coincide in practice -- and "fixing" the asymmetry
// would silently change which logins can approve.
//
// The approver names are likewise NOT TRIMMED here, for the same reason and in
// the same direction: the shell's `split(",") | map(select(length > 0))` drops
// empties and keeps whitespace, so `" tenma"` is asked for literally and matches
// nobody. Trimming would turn a shell NOT_APPROVED into an APPROVED -- the one
// way this port could read MORE permissively than the thing it replaces
// (BC-PR-#802 verification). normalizeReviewers() is where trimming lives
// (#577); see shellApproverNames().

// The shell's `${2:-sasuke,tenma}`: CON-32(b)'s approval set, with `bisky`
// joining it where configured. Carried across verbatim, not chosen here.
//
// PORT CHANGE (§3): the two names were a constant in the binary and are now
// `default_approvers` in the target repository's `nen/gates.json`. The
// accessor takes the identities rather than exporting an array, because an
// exported array would have to be SOMETHING when no repository has been read --
// and whatever it was would be a hard-coded approver set with a different name.
export function defaultApprovers(identities: GateIdentities): readonly string[] {
  return identities.defaultApprovers;
}

// `group_by(.author) | map(sort_by(.submitted_at) | last)` -- the LATEST review
// per author. An absent submitted_at sorts first, as jq's null does, so a review
// with no timestamp can never displace a timestamped one.
function latestReviewPerAuthor(reviews: readonly Review[]): Review[] {
  const byAuthor = new Map<string, Review[]>();
  for (const review of reviews) {
    const group = byAuthor.get(review.author);
    if (group === undefined) byAuthor.set(review.author, [review]);
    else group.push(review);
  }
  const latest: Review[] = [];
  for (const author of [...byAuthor.keys()].sort(compareStrings)) {
    const group = byAuthor.get(author);
    if (group === undefined || group.length === 0) continue;
    const first = group[0];
    if (first === undefined) continue;
    latest.push(
      group.reduce((a, b): Review => {
        // `>= 0` so the LAST of equal timestamps wins, matching `sort | last`
        // over jq's stable sort.
        return compareStrings(b.submittedAt ?? "", a.submittedAt ?? "") >= 0 ? b : a;
      }, first),
    );
  }
  return latest;
}

// Which reading of CON-32(b) was applied to a given approver. Both readings
// already exist in the shell; naming them is how a caller can report WHICH one a
// reviewer failed under without this module authoring the sentence.
export type ApprovalReading = "current-head" | "con40-holistic-pass";

export interface UnapprovedApprover {
  readonly reviewer: string;
  readonly reading: ApprovalReading;
}

function approvalReading(
  identities: GateIdentities,
  name: string,
  deliveryPr: boolean,
): ApprovalReading {
  // CON-40 names exactly two reviewers. The comparison is on the exact
  // configured name, never a pattern: a reviewer configured as something that
  // merely MATCHES `sasuke` must not inherit the carve-out.
  //
  // PORT CHANGE (§3): "exactly two reviewers" becomes "the reviewers the file
  // marks `delivery_holistic_pass`". The EXACT-NAME lookup is preserved
  // literally -- `identities.reviewer(name)` is a Map get, never a pattern
  // match -- because that was the original's stated defence and it is the one
  // that keeps a look-alike name out of a gate-widening carve-out.
  return deliveryPr && identities.reviewer(name)?.deliveryHolisticPass === true
    ? "con40-holistic-pass"
    : "current-head";
}

// PORT CORRECTION (§3), and a merge-blocking one rather than a tidy-up.
//
// The original matches the approver RAW (`test($name; "i")`) and its own comment
// defends that: "the approver set is only ever sasuke/tenma/bisky, each of which
// matches its own login, so the two idioms coincide in practice". That defence
// is a statement about ONE repository's names, and it stops being true the
// moment the names are data. A repository whose approver is declared with a
// `login_pattern` that does not equal its name -- exactly what the fixtures'
// `sentry` (`sentry|watchtower`) and `scribe` (`scribe-reviewer`) look like --
// gets the two halves of CON-32(b) reading different evidence:
//
//   pendingRounds()          clears the round via the DECLARED pattern
//   reviewsAllApprovedAtHead() cannot see the approval, because it looks for a
//                            login literally spelled like the reviewer's name
//
// which is an UNSATISFIABLE gate: no round is owed, and the approval limb can
// never pass. `unapprovedApprovers()` then names that reviewer as the problem,
// which is the BC-PR-#773 failure class exactly -- a verdict that is wrong and a
// reason that sends the reader to re-run the wrong thing.
//
// So the approver is matched through the same `login_pattern` every other limb
// uses, with the SAME fall-through the original's `default:` arm has for a name
// the file does not declare. For a repository whose reviewer names equal their
// login patterns the two readings coincide, which is why the 118 seeded cases
// are unaffected -- and that coincidence is now a property of the DATA rather
// than an assumption in the code.
function approverApproved(
  identities: GateIdentities,
  latest: readonly Review[],
  name: string,
  headSha: string,
  reading: ApprovalReading,
): boolean {
  const pattern = identities.reviewer(name)?.loginPattern ?? exactLoginPattern(name);
  return latest.some(
    (review): boolean =>
      pattern.test(review.author) &&
      review.state === "APPROVED" &&
      (reading === "con40-holistic-pass" || review.commitId === headSha),
  );
}

export function reviewsAllApprovedAtHead(
  identities: GateIdentities,
  reviews: readonly Review[],
  headSha: string,
  // PORT CHANGE (§3): the default is the FILE's approver set, referenced off
  // the earlier parameter. The distinction the original's own comment turns on
  // -- "omitted" and "empty" are different values in TypeScript -- is preserved
  // exactly: an explicitly empty array still makes this vacuously true.
  approvers: readonly string[] = identities.defaultApprovers,
  deliveryPr = false,
): boolean {
  // An EMPTY approver list makes this predicate VACUOUSLY true, exactly as jq's
  // `all` over an empty list is: a caller that configured a reviewer set with no
  // approving reviewer in it has no approval to require, and owed rounds are
  // still enforced by pendingRounds() (Cursor Bugbot + Sasuke,
  // bankai-core#577).
  //
  // THIS IS THE ONE PLACE THE PORT DELIBERATELY DIFFERS FROM THE SHELL, and it
  // differs by removing a footgun rather than by changing a verdict. In shell,
  // `reviews_all_approved_at_head "$head" ""` does NOT mean "no approvers": the
  // parameter default `${2:-sasuke,tenma}` substitutes on an EMPTY argument as
  // well as an absent one, so an empty set silently demands the approvals the
  // caller deliberately excluded. `evaluate_ready` therefore has to guard the
  // call with `[ -n "$approvers" ]` and skip the predicate entirely -- which is
  // behaviourally identical to the vacuous `true` returned here. In TypeScript
  // "omitted" and "empty" are different values, so the default applies only when
  // the argument is genuinely absent and no caller-side guard is needed.
  const latest = latestReviewPerAuthor(reviews);
  // NOT normalizeReviewerNames(): the shell does not trim here, and trimming
  // would widen the gate. See shellApproverNames().
  return shellApproverNames(approvers).every((name): boolean =>
    approverApproved(identities, latest, name, headSha, approvalReading(identities, name, deliveryPr)),
  );
}

// --- unapprovedApprovers -----------------------------------------------------
// The SAME per-approver test as reviewsAllApprovedAtHead, reported as the subset
// that FAILS it, each with the reading applied to it. It decides nothing; the
// verdict stays reviewsAllApprovedAtHead's.
//
// WHY IT EXISTS (Cursor Bugbot, BC-PR-#773): on a delivery PR the failure
// message asserted that sasuke/tenma's holistic pass was the problem -- but
// `bisky` can also be in the approver set (it joins once it has posted at head)
// and can be the one failing while sasuke and tenma are perfectly fine. The
// verdict was right and the reason pointed at the wrong reviewer, which is the
// class of "plausible, wrong" output bankai-core#639 and #698 were both about: a
// reader sent to re-run the wrong thing.
export function unapprovedApprovers(
  identities: GateIdentities,
  reviews: readonly Review[],
  headSha: string,
  approvers: readonly string[] = identities.defaultApprovers,
  deliveryPr = false,
): UnapprovedApprover[] {
  const latest = latestReviewPerAuthor(reviews);
  const unapproved: UnapprovedApprover[] = [];
  // The SAME list handling as reviewsAllApprovedAtHead, necessarily: this
  // function must name exactly the approvers that predicate failed, so the two
  // cannot disagree about which names are in the set.
  for (const name of shellApproverNames(approvers)) {
    const reading = approvalReading(identities, name, deliveryPr);
    if (!approverApproved(identities, latest, name, headSha, reading)) {
      unapproved.push({ reviewer: name, reading });
    }
  }
  return unapproved;
}

// --- pendingRounds -----------------------------------------------------------
// CON-32(b), owed limb: which configured reviewers still OWE a round at the
// current head. An empty result means no round is owed.
//
// WHY IT EXISTS (bankai-core#564): Copilot is NOT a check run, so before it
// posts, its only footprint is a PENDING `reviewRequests` entry. The old
// (a)/(b)/(d) gate read `ready` in the 69 seconds between Sasuke's APPROVE and
// Copilot's eight threads. This is the predicate that was missing.
//
// A reviewer's round is owed when:
//   (i)  a review request naming it is PENDING -- `reviewRequests` drains when
//        the reviewer posts, so a pending entry is the only pre-post footprint a
//        non-check reviewer has; or
//   (ii) it has no satisfying round: under `strict`, a review with
//        `commit_id == HEAD` in ANY state; under `bounded` (the default, since
//        zheref/nen#214), a review at ANY head of this pull request in ANY
//        state -- see the ANY-HEAD comment at the call site below for why. For
//        BISKY and BUGBOT a review (at head under `strict`, at any head under
//        `bounded`) OR a COMPLETED check at head (`bisky / review`,
//        `Cursor Bugbot` -- the rollup is at head by construction) satisfies
//        it either way -- in this port, a definitive-SUCCESS one only, and
//        under `bounded` one on an earlier commit of this PR too; see
//        reviewerRound()'s C1 and option-B notes.) Both post a review only when they have
//        findings and otherwise conclude their check silently, so for them the
//        CHECK IS THE ROUND.
//
// Sasuke and Tenma are NEVER satisfied by their check alone on the ordinary
// path: their verdict review is the evidence, the check is only a proxy
// (agents/_conventions.md "proxy vs evidence"), and KroApple#329 shows a green
// `sasuke / audit` at head with no review posted at all.
//
// COPILOT POLICY. Under `bounded`, limb (ii) is SKIPPED for copilot -- only a
// pending request owes a round, so a head Copilot was never asked to review is
// not waited on. Under `strict`, copilot is a configured reviewer like any
// other. The replay behind that distinction: across 8 merged PRs sampled from
// bankai-core and KroApple, Copilot posted a round on ALL 8 and had it at the
// final head on NONE -- nothing re-requests Copilot after the final push, so
// `strict` holds every one of them not-ready indefinitely, and a gate nobody can
// satisfy is a gate everybody routes around (bankai-core#570 item 8). WHICH
// DEFAULT CANON WANTS IS THE MAINTAINER'S CON-7 CALL, so this predicate takes
// the policy as a REQUIRED argument and defaults nothing: the shell carries two
// different defaults at two different layers (`strict` inside pending_rounds,
// `bounded` in evaluate_ready), and a pure predicate picking one of them would
// be authoring the policy (BC-6).
//
// Requests for logins OUTSIDE the configured set (the human maintainer) are
// ignored: the human is the gate, never a round the gate waits on.
//
// DELIVERY_PR applies CON-40's carve-out to sasuke and tenma ONLY, and only
// after (ii) has already failed -- a round AT head still satisfies them by the
// ordinary path. Their round is then satisfied by the pair CON-40 actually
// specifies: the one holistic pass POSTED on this PR (a review at ANY commit)
// PLUS a definitive SUCCESS on their own review check at head. Missing either is
// still owed, and the two misses carry DIFFERENT reasons because they have
// different remedies -- "the one pass never posted" wants the review re-run,
// "no green abstain check at head" wants the check re-fired -- the same
// distinction bankai-core#698/#671 drew for CON-32(a). SUCCESS specifically,
// never NEUTRAL/SKIPPED: CON-40 requires the abstain to "report a definitive
// pass (never a skip, so branch protection is never left waiting)", and a
// skipped reviewer check is the workflow declining to run at all, which is not
// an abstain.

// PORT CHANGE (§3): the original names this `CopilotPolicy`, after the one
// reviewer it applied to. The rename is not cosmetic and it is not tidying: the
// VALUES were already structural (`bounded` / `strict`) and the reviewer it
// applies to is now whichever ones the target repository marks
// `bounded_policy_exempt`, so a type called after a persona would be a persona
// name shipped in a binary's public API -- exactly what §3 forbids, surviving in
// the one place a value-level sweep does not look. Found by exactly such a
// sweep; the rename is what made it true rather than nearly true.
//
// `bounded`: a reviewer marked exempt owes a round only when a request for it
// is PENDING. `strict`: it is a configured reviewer like any other. The reading
// behind the distinction, and why the choice is the maintainer's rather than
// this module's, is in the block above -- unchanged.
export type RoundPolicy = "bounded" | "strict";

export interface RoundInputs {
  readonly reviewRequests: readonly ReviewRequest[];
  readonly checks: readonly RollupEntry[];
  readonly reviews: readonly Review[];
  /**
   * Completed round-check runs found on EARLIER commits of this pull request
   * (maintainer ruling 2026-09-29, option B) -- read by ../github/pr_state.ts
   * only under `bounded`, only for a round-check reviewer the head does not
   * already settle, and never on a read it could not complete. OPTIONAL and
   * empty by default: a caller that reads no history (`nen pr next-blocker`,
   * every replayed blob) gets exactly the head-only reading it always had.
   */
  readonly earlierChecks?: readonly EarlierHeadCheck[];
  /**
   * The GitHub Actions workflow runs behind the check suites of round checks
   * whose reviewer declares a `workflow` producer (zheref/nen#546) -- read by
   * ../github/pr_state.ts only when such a reviewer exists. OPTIONAL and empty
   * by default: a check whose suite has no entry here is UNVERIFIED for a
   * workflow producer, which keeps its round owed, never counts it.
   */
  readonly workflowRuns?: readonly WorkflowRunEvidence[];
  /**
   * The pull request being judged -- its number and base branch -- which a
   * `workflow` producer's run must name (hanten round 1 on #546, Feitan F2).
   * OPTIONAL: unknown leaves every workflow-producer round unverified.
   */
  readonly pullRequest?: RunPullRequest | null;
}

/**
 * One check run on an EARLIER commit of the pull request -- the evidence
 * `reviewerRound`'s bounded earlier-head limb reads. `status`/`conclusion` are
 * GraphQL-spelled (upper case); the transport normalises REST's lower case.
 */
export interface EarlierHeadCheck {
  /** The earlier commit the run is attached to -- never the current head. */
  readonly sha: string;
  readonly name: string;
  readonly status: string | null;
  readonly conclusion: string | null;
  /**
   * Producer evidence off the REST run (zheref/nen#546): `app.slug`,
   * `app.id`, `check_suite.id`. OPTIONAL: an entry without them is
   * UNVERIFIED for a reviewer that declares a producer, and counts as
   * before for one that does not.
   */
  readonly appSlug?: string | null;
  readonly appId?: number | null;
  readonly checkSuiteId?: number | null;
  /** The REST check run's own `id` -- a job id for a workflow run (F1). */
  readonly checkRunId?: number | null;
}

// The four reasons are the four branches that already exist in
// scripts/pr_ready_gate.sh's `pending_rounds`. Naming them is not a new taxonomy
// (BC-6); it is the shell's own `pending+=(...)` sites, typed.
export type OwedRoundReason =
  | "review-requested-not-yet-posted"
  | "no-round-at-head"
  | "delivery-holistic-pass-never-posted"
  | "delivery-no-definitive-success-review-check"
  // zheref/nen#546 -- not one of the shell's four: the shell never asked who
  // produced a round check. A successful check of the right NAME whose
  // producer is a DIFFERENT App or workflow (`mismatch`), or whose producer
  // evidence was not read (`unverified`), when the reviewer declares a
  // `round_check_producer`. Both stay owed; `producer` on the round says why.
  | "round-check-producer-mismatch"
  | "round-check-producer-unverified";

export type EventRoundState = "in-flight" | "no-run" | "completed-without-review" | "posted";

export interface EventRoundFacts {
  readonly state: EventRoundState;
  readonly startedAt: string | null;
}

/** Event activity and the round it permits must use the same delivery-aware reading. */
function eventRoundDecision(
  identity: ReviewerIdentity | undefined, reviews: readonly Review[],
  checks: readonly RollupEntry[], headSha: string, policy: RoundPolicy, deliveryPr: boolean,
): { event: EventRoundFacts; outcome: RoundOutcome } | null {
  if ((identity?.wake ?? "request") !== "event" || identity === undefined) return null;
  const matching = latestChecks(checks).filter((entry): boolean => {
    const name = rollupEntryCheckName(entry);
    return name !== null && identity.reviewCheckPattern !== null && identity.reviewCheckPattern.test(name);
  });
  // Any live matching job binds, even if a sibling job has completed.
  const active = matching.find((entry): boolean => lifecycleStatus(entry) !== "COMPLETED");
  const posted = reviews.some((review): boolean => isPostedReviewBy(review, identity.loginPattern) && review.commitId === headSha);
  if (active !== undefined) return { event: { state: "in-flight", startedAt: active.startedAt ?? null }, outcome: { had: false, reason: "no-round-at-head" } };
  if (posted) return { event: { state: "posted", startedAt: null }, outcome: { had: true, via: "review" } };
  const unposted: EventRoundFacts = { state: matching.length > 0 ? "completed-without-review" : "no-run", startedAt: null };
  const anyPosted = reviews.some((review): boolean => isPostedReviewBy(review, identity.loginPattern));
  if (deliveryPr && identity.deliveryHolisticPass) {
    // CON-40 is not ordinary bounded any-head leniency. The prior formal
    // holistic pass needs a definitive current-head abstain-green SUCCESS.
    if (identity.reviewCheckPattern === null || !hasDefinitiveSuccessCheck(matching, identity.reviewCheckPattern)) {
      return { event: unposted, outcome: { had: false, reason: "delivery-no-definitive-success-review-check" } };
    }
    return anyPosted
      ? { event: { state: "posted", startedAt: null }, outcome: { had: true, via: "delivery-holistic-pass" } }
      : { event: unposted, outcome: { had: false, reason: "delivery-holistic-pass-never-posted" } };
  }
  if (matching.length === 0 && policy === "bounded" && anyPosted) {
    return { event: { state: "posted", startedAt: null }, outcome: { had: true, via: "review" } };
  }
  return { event: unposted, outcome: { had: false, reason: "no-round-at-head" } };
}

/** Event checks prove activity; even CON-40's abstain-green requires a posted formal review. */
export function eventRoundFacts(
  identity: ReviewerIdentity | undefined, reviews: readonly Review[],
  checks: readonly RollupEntry[], headSha: string, policy: RoundPolicy, deliveryPr: boolean,
): EventRoundFacts | null {
  return eventRoundDecision(identity, reviews, checks, headSha, policy, deliveryPr)?.event ?? null;
}

export interface OwedRound {
  readonly reviewer: string;
  readonly reason: OwedRoundReason;
  readonly state?: EventRoundState;
  /** The producer explanation, for the two `round-check-producer-*` reasons. */
  readonly producer?: string;
}

// `tostring | test($p; "i")` over the request list. gh hands back `{login}` for
// a user or bot and `{name}` for a team, and the gate's own state blob flattens
// both to a bare login string -- all three reach this predicate as a
// ReviewRequest, so the match reads whichever of the two the request carries.
function requestMatches(request: ReviewRequest, pattern: RegExp): boolean {
  return pattern.test(request.login ?? request.name ?? "");
}

function hasDefinitiveSuccessCheck(
  checks: readonly RollupEntry[],
  pattern: RegExp,
): boolean {
  return checks.some((entry): boolean => {
    const name = rollupEntryCheckName(entry);
    return (
      name !== null &&
      pattern.test(name) &&
      lifecycleStatus(entry) === "COMPLETED" &&
      rollupEntryStatus(entry) === "SUCCESS"
    );
  });
}

export function pendingRounds(
  identities: GateIdentities,
  inputs: RoundInputs,
  headSha: string,
  reviewers: readonly string[],
  policy: RoundPolicy,
  deliveryPr = false,
): OwedRound[] {
  const names = normalizeReviewerNames([...reviewers, ...(identities.roundQuorum?.anyOf ?? []).filter((name): boolean => identities.reviewer(name)?.wake === "event")]);
  // Reduce the rollup to the LATEST run per name BEFORE asking whether a
  // check-satisfied reviewer (bisky, bugbot) has a round. Reading the RAW rollup
  // here let a SUPERSEDED non-SKIPPED run clear a reviewer whose LATEST run at
  // head says otherwise (SKIPPED, cancelled, still in flight) -- the very
  // staleness latestChecks() exists to remove, applied to checksAllGreen() but
  // NOT here, and that omission was itself the bug (Cursor Bugbot + Sasuke,
  // bankai-core#577).
  const checks = latestChecks(inputs.checks);
  const producerCtx = producerContext(inputs.workflowRuns, inputs.pullRequest);
  const owed: OwedRound[] = [];

  for (const name of names) {
    // PORT CHANGE (§3): one lookup, at the top of the loop, replaces four
    // separate name comparisons further down. `undefined` means the caller
    // named a reviewer the repository does not declare -- which is exactly the
    // original's `default:` world: it matches its own login, has no review
    // check, is not bounded-exempt, has no delivery carve-out and no check that
    // can stand in for its round. Every one of those is the conservative
    // reading, so an unknown reviewer OWES a round rather than being excused.
    const identity: ReviewerIdentity | undefined = identities.reviewer(name);
    const loginPattern = identity?.loginPattern ?? exactLoginPattern(name);

    const event = eventRoundDecision(identity, inputs.reviews, checks, headSha, policy, deliveryPr);
    if (event !== null) {
      if (!event.outcome.had) owed.push({ reviewer: name, reason: event.outcome.reason, state: event.event.state });
      continue;
    }

    if (
      inputs.reviewRequests.some((request): boolean =>
        requestMatches(request, loginPattern),
      )
    ) {
      owed.push({ reviewer: name, reason: "review-requested-not-yet-posted" });
      continue;
    }

    // PORT CHANGE (§3): `name === "copilot"` -> the file's
    // `bounded_policy_exempt` flag. The reviewer this named is the one nothing
    // re-requests after a final push, which is a STRUCTURAL property of how a
    // reviewer participates, not a fact about its name.
    if (identity?.boundedPolicyExempt === true && policy === "bounded") continue;

    // Everything past the two limbs above -- "is a request pending" and "is
    // this reviewer exempt" -- is the question "does this reviewer HAVE a
    // round", and it lives in `reviewerRound` below, UNCHANGED, so that
    // `roundQuorum` (maintainer ruling 2026-09-29) answers it by the very same
    // branches rather than by a second copy that could drift from this one.
    // Moved, not rewritten: every branch, its order and its comment went with
    // it, and the owed reasons it returns are the ones this loop used to push.
    const outcome = reviewerRound(
      identity,
      loginPattern,
      inputs.reviews,
      producerScopedChecks(identity, inputs.checks, checks, producerCtx),
      inputs.earlierChecks ?? [],
      headSha,
      policy,
      deliveryPr,
      producerCtx,
      inputs.checks,
    );
    if (!outcome.had) {
      owed.push({
        reviewer: name,
        reason: outcome.reason,
        ...(outcome.producer === undefined ? {} : { producer: outcome.producer }),
      });
    }
  }

  return owed;
}

// --- roundsAtHead ---------------------------------------------------------------
// `nen watch until --pr <ref> --until review-posted` (zheref/nen#264, the
// coordinator's ruling on it): has a CONFIGURED reviewer's round been posted
// at the CURRENT head? Only the gate's own reviewer set counts, resolved
// through the SAME identities and the SAME `reviewerRound` branches
// `pendingRounds` asks -- a review by the reviewer's login, a definitive
// round-check run, CON-40's holistic pass -- so a stray human comment-only
// review wakes nothing, and a reviewer whose CHECK is its round wakes the
// loop without ever posting a review.
//
// CURRENT HEAD ONLY: `reviewerRound` is asked under `strict` with no earlier
// runs, because a watch is waiting for a round on THIS head; `bounded`'s
// any-head leniency would read a round from before the last push as fresh.
// And a pending review request for the reviewer means its round is not
// posted yet, exactly as `pendingRounds`' first limb reads it.
export interface RoundAtHead {
  readonly reviewer: string;
  readonly via: RoundVia;
}

export function roundsAtHead(
  identities: GateIdentities,
  inputs: RoundInputs,
  headSha: string,
  reviewers: readonly string[],
  deliveryPr = false,
): RoundAtHead[] {
  const checks = latestChecks(inputs.checks);
  const producerCtx = producerContext(inputs.workflowRuns, inputs.pullRequest);
  const found: RoundAtHead[] = [];
  for (const name of normalizeReviewerNames(reviewers)) {
    const identity: ReviewerIdentity | undefined = identities.reviewer(name);
    const loginPattern = identity?.loginPattern ?? exactLoginPattern(name);
    if (inputs.reviewRequests.some((request): boolean => requestMatches(request, loginPattern))) continue;
    const outcome = reviewerRound(identity, loginPattern, inputs.reviews, producerScopedChecks(identity, inputs.checks, checks, producerCtx), [], headSha, "strict", deliveryPr, producerCtx, inputs.checks);
    if (outcome.had) found.push({ reviewer: name, via: outcome.via });
  }
  return found;
}

// --- roundCountInputs (zheref/nen#240) ---------------------------------------
// What `nen pr ready --explain` counts per reviewer against `round_policy`'s
// minRounds/maxRounds: how many reviews the reviewer posted (by its login
// pattern), whether a review request naming it is pending, and whether it HAS
// a round by the gate's own rule -- `reviewerRound`, the branches
// `pendingRounds` and `roundQuorum` already ask, never a second copy. A
// round-check reviewer (its check IS its round) can have a round with no
// review posted, which is why the two are reported apart.
export interface ReviewerRoundFacts {
  readonly reviewer: string;
  readonly posted: number;
  readonly pendingRequest: boolean;
  readonly round: RoundVia | null;
  readonly loginPattern: RegExp;
}

export function reviewerRoundFacts(
  identities: GateIdentities,
  inputs: RoundInputs,
  headSha: string,
  reviewers: readonly string[],
  policy: RoundPolicy,
  deliveryPr = false,
): ReviewerRoundFacts[] {
  const checks = latestChecks(inputs.checks);
  const producerCtx = producerContext(inputs.workflowRuns, inputs.pullRequest);
  return normalizeReviewerNames(reviewers).map((name): ReviewerRoundFacts => {
    const identity: ReviewerIdentity | undefined = identities.reviewer(name);
    const loginPattern = identity?.loginPattern ?? exactLoginPattern(name);
    const outcome = reviewerRound(
      identity,
      loginPattern,
      inputs.reviews,
      producerScopedChecks(identity, inputs.checks, checks, producerCtx),
      inputs.earlierChecks ?? [],
      headSha,
      policy,
      deliveryPr,
      producerCtx,
      inputs.checks,
    );
    return {
      reviewer: name,
      // Copilot on zheref/nen#388: the SAME posted-review test the any-head
      // round reads, so a draft (`PENDING`, or no commit) is never a round.
      posted: inputs.reviews.filter((review): boolean => isPostedReviewBy(review, loginPattern)).length,
      pendingRequest: inputs.reviewRequests.some((request): boolean => requestMatches(request, loginPattern)),
      round: outcome.had ? outcome.via : null,
      loginPattern,
    };
  });
}

/**
 * A review POSTED by the reviewer `loginPattern` names: submitted (not
 * `PENDING` -- a draft somebody started and never submitted) and on a commit.
 * The one test `reviewerRound`'s any-head limb and `reviewerRoundFacts`'
 * posted count share (Copilot review on zheref/nen#217, and on #388).
 */
export function isPostedReviewBy(review: Review, loginPattern: RegExp): boolean {
  return loginPattern.test(review.author) && review.state !== "PENDING" && review.commitId !== null;
}

/** Which branch of `reviewerRound` found a reviewer's round. */
export type RoundVia =
  | "review"
  | "round-check"
  | "round-check-earlier-head"
  | "delivery-holistic-pass";

type RoundOutcome =
  | {
      readonly had: true;
      readonly via: RoundVia;
      /** The earlier-head run, when `via` is `round-check-earlier-head`. */
      readonly earlier?: EarlierHeadCheck;
    }
  | {
      readonly had: false;
      readonly reason: Exclude<OwedRoundReason, "review-requested-not-yet-posted">;
      /** Why a name-matching SUCCESS did not count (zheref/nen#546). */
      readonly producer?: string;
    };

// --- reviewerRound -------------------------------------------------------------
// Does ONE reviewer HAVE a round -- the part of `pendingRounds` after its two
// leading limbs (a pending request; the bounded exemption), extracted verbatim
// so `roundQuorum` can ask the same question of a reviewer that is NOT in the
// configured set, or IS exempt, without a second implementation of the rules.
//
// `checks` MUST already be reduced by latestChecks(), exactly as
// `pendingRounds` reduces it before its loop (the bankai-core#577 note there).
function reviewerRound(
  identity: ReviewerIdentity | undefined,
  loginPattern: RegExp,
  reviews: readonly Review[],
  checks: readonly RollupEntry[],
  earlierChecks: readonly EarlierHeadCheck[],
  headSha: string,
  policy: RoundPolicy,
  deliveryPr: boolean,
  producerCtx: ProducerContext,
  /**
   * The UN-reduced rollup, read only to EXPLAIN a round check whose producer
   * is another one: `checks` is producer-scoped (N2), so such a run is no
   * longer in it, and AC-1 still owes the reader the mismatch.
   */
  rawChecks: readonly RollupEntry[] = [],
): RoundOutcome {
  const event = eventRoundDecision(identity, reviews, checks, headSha, policy, deliveryPr);
  if (event !== null) return event.outcome;
  // BOUNDED ROUND POLICY, ANY-HEAD LIMB (zheref/nen#214). `strict` keeps the
  // ORIGINAL rule exactly: a round only counts at the CURRENT head, so a
  // remediation push re-opens the owed limb until the reviewer shows up
  // again. `bounded` (the default) instead accepts a round posted at ANY
  // earlier head of THIS pull request -- the reviewer already showed up once,
  // and #214's observed failure is that a later head which does nothing but
  // fix that round's own findings could never again satisfy a "round at THIS
  // exact SHA" test, making a third round structurally required forever
  // (Hatsu's En caps requests at two). This limb answers only "did the
  // reviewer show up for this PR at all"; it does NOT decide whether the
  // round's findings were addressed -- CON-32(d)'s unresolved-thread conjunct
  // (a later, separate row in ../gates/ready.ts, unaffected by this policy)
  // still fails the whole gate while a thread from that round stays open, and
  // limb (i) in `pendingRounds` still re-opens this one the moment a FRESH
  // review request for the same reviewer is pending. Reproduced here rather
  // than simplified into `pendingRounds`' exempt-only branch:
  // `bounded_policy_exempt` is a STRONGER, opt-in exemption ("never wait on
  // this reviewer once nothing is pending") that some reviewers may still
  // want; this is the ORDINARY reading every reviewer gets under `bounded`
  // once a round has been posted at least once.
  //
  // EXCEPT a CON-40 delivery-holistic-pass reviewer ON a delivery PR: that
  // combination has its OWN "any commit" reading two branches down --
  // "the one holistic pass POSTED on this PR (a review at ANY commit)" --
  // which is gated on the abstain-green review check ALSO being a
  // definitive SUCCESS at head, precisely because that reviewer never
  // re-reviews after `opened`. Applying this limb's bare any-head test to
  // it FIRST would let the holistic pass alone count as the round and skip
  // that check entirely -- satisfying CON-40's round with no green abstain
  // check at head, which is the exact gap CON-40 exists to close. So the
  // ordinary bounded leniency here is scoped to reviewers that limb does not
  // own.
  // THE BOUNDED RULE, STATED PRECISELY (CON-32(b)): under `bounded` (the
  // default) a reviewer's posted round at ANY earlier head satisfies
  // CON-32(b) unless a review request naming that reviewer is pending;
  // whether the new head's diff was reviewed is the CALLER's
  // responsibility -- the driving agent requests a fresh round after every
  // substantive push (which makes a request pending, so the gate holds
  // until it posts), and CON-32(d) still requires every thread resolved.
  // `strict` keeps the current-head requirement. A delivery-holistic-pass
  // reviewer keeps the current-head reading under both policies.
  const isDeliveryHolisticPass = deliveryPr && identity?.deliveryHolisticPass === true;
  // A POSTED round only: a `PENDING` record is a review somebody started
  // and never submitted, and it can carry `commitId: null` -- counting it
  // would satisfy CON-32(b) on a PR nobody has reviewed (Copilot review on
  // zheref/nen#217). `roundAtCurrentHead` already excludes it, since a
  // null commitId never equals a head SHA.
  const roundAtAnyHead = (): boolean => reviews.some((review): boolean => isPostedReviewBy(review, loginPattern));
  const roundAtCurrentHead = (): boolean =>
    reviews.some(
      (review): boolean =>
        loginPattern.test(review.author) && review.commitId === headSha,
    );
  if (
    (policy === "bounded" && !isDeliveryHolisticPass)
      ? roundAtAnyHead()
      : roundAtCurrentHead()
  ) {
    return { had: true, via: "review" };
  }

  // PORT CHANGE (§3): the two names -> `delivery_holistic_pass`.
  if (deliveryPr && identity?.deliveryHolisticPass === true) {
    // CON-40's abstain-green round (bankai-core#720). Only reached once the
    // reviewer has NO review at head -- which on a delivery PR is the DESIGNED
    // state from the first `synchronize` onwards.
    const checkPattern = identity.reviewCheckPattern;
    if (
      checkPattern === null ||
      !hasDefinitiveSuccessCheck(checks, checkPattern)
    ) {
      return { had: false, reason: "delivery-no-definitive-success-review-check" };
    }
    // An abstain-green check cannot stand in for a review that never happened
    // -- KP-PR-#460 exactly: Tenma's `opened` pass was concurrency-cancelled by
    // the synchronize that followed it, so Tenma abstained green having never
    // reviewed at all.
    if (
      reviews.some((review): boolean => loginPattern.test(review.author))
    ) {
      return { had: true, via: "delivery-holistic-pass" };
    }
    return { had: false, reason: "delivery-holistic-pass-never-posted" };
  }

  // PORT CHANGE (§3): `name === "bisky" || name === "bugbot"` -> "the file
  // declares a `round_check_pattern` for this reviewer", i.e. a reviewer whose
  // CHECK IS THE ROUND because it posts a review only when it has findings.
  // The two patterns move with it, and their asymmetry moves intact: one is
  // anchored so a sibling probe job cannot clear a review round, the other an
  // unanchored substring because that check's name varies with the
  // installation. Both are stated by the file, per pattern, including
  // case-sensitivity -- see ../schema/gates.ts.
  //
  // ONLY A DEFINITIVE SUCCESS IS A ROUND -- a DIVERGENCE from the original,
  // which accepted any COMPLETED non-SKIPPED run, and a deliberate narrowing
  // (Nobunaga's review of E7, finding C1, confirmed live). Cursor Bugbot's
  // `NEUTRAL` conclusion means EITHER "found N issues" OR "run cancelled
  // because a newer commit was pushed" -- and the second is a round nobody
  // held: zheref/nen#281 has NO reviews, yet its cancelled NEUTRAL run on
  // cc7a948 read as Bugbot's round and met the quorum. The first case needs
  // no check at all: a reviewer whose check is its round posts a REVIEW when it
  // has findings (`cursor[bot]` COMMENTED on #278 and #285), and the review
  // limb above already counts that at any head under `bounded`. So SUCCESS --
  // the same `hasDefinitiveSuccessCheck` CON-40's abstain reads -- is the only
  // conclusion that proves a clean round was held. FAILURE, NEUTRAL,
  // CANCELLED, TIMED_OUT and the rest are not. The direction is fail-safe: a
  // repository's round-check reviewer can only become owed where it used to be
  // cleared, never the reverse.
  //
  // AND ONLY FROM THE DECLARED PRODUCER, when the reviewer declares one
  // (zheref/nen#546). A name is chosen by whoever creates the check; the App
  // that created its suite, and the workflow run behind that suite, are
  // GitHub's record. With `round_check_producer` stated, a name-matching
  // SUCCESS counts only when its producer MATCHES -- a different producer is
  // a mismatch and evidence that was not read is unverified, both owed, each
  // with its explanation (AC-1, AC-3). The SAME test is applied to the head
  // run, to the in-flight run that supersedes history and to the earlier-head
  // run (AC-4), so neither limb is weakened and neither is widened. With no
  // producer declared, `matchProducer` always matches: the reading below is
  // the pre-#546 one, unchanged.
  if (identity?.roundCheckPattern != null) {
    const pattern = identity.roundCheckPattern;
    const producer = identity.roundCheckProducer ?? null;
    const atHead = producedSuccessCheck(checks, pattern, producer, producerCtx);
    if (atHead.found) {
      return { had: true, via: "round-check" };
    }
    const refusals = [...atHead.refusals, ...foreignProducerSuccesses(rawChecks, pattern, producer, producerCtx)];
    // BOUNDED, EARLIER-HEAD LIMB FOR A ROUND CHECK (maintainer ruling
    // 2026-09-29, option B). Not a new policy: it is zheref/nen#214's
    // `bounded` reading, applied to the reviewer whose CHECK IS ITS ROUND.
    // `bounded` already accepts that reviewer's REVIEW posted at any earlier
    // head of this pull request; a definitive-SUCCESS run of its round check
    // on an earlier commit that GitHub lists against THIS pull request
    // (../github/pr_state.ts keeps only runs whose `pull_requests` carry this
    // PR's number AND base repository -- stacked PRs share commits) is the
    // same fact -- the reviewer showed up for this PR. Without it a reviewer
    // that posts only when it has findings was rewarded for finding
    // something: a run with
    // findings left a review that counted at every later head, and a clean
    // run left only a check that no later head could see (Cursor Bugbot on
    // zheref/nen#279: clean on 2851d2e, then 7cee8a5 pushed, never re-run).
    //
    // `strict` is untouched: there, as for a review, only the current head
    // counts. And a run IN FLIGHT at head supersedes any earlier one, for
    // latestChecks()' own reason -- "work is happening now and the gate must
    // wait for it" -- so an enrolled reviewer whose check is still running is
    // still owed, exactly as before.
    const inFlight = hasInFlightCheck(checks, pattern, producer, producerCtx);
    if (policy === "bounded" && !inFlight) {
      const earlier = earlierRoundCheck(earlierChecks, pattern, headSha, producer, producerCtx);
      if (earlier.found !== null) return { had: true, via: "round-check-earlier-head", earlier: earlier.found };
      refusals.push(...earlier.refusals);
    }
    // The reviewer's own run still in flight is the reason it is owed: it is
    // mid-review, whatever a run of another producer concluded (N2).
    if (refusals.length > 0 && !inFlight) {
      return {
        had: false,
        reason: refusals.some((refusal): boolean => refusal.verdict === "missing")
          ? "round-check-producer-unverified"
          : "round-check-producer-mismatch",
        producer: refusals.map((refusal): string => `${refusal.where} ${refusal.detail}`).join("; "),
      };
    }
  }

  return { had: false, reason: "no-round-at-head" };
}

/** A name-matching SUCCESS that did not count, and why (zheref/nen#546). */
interface ProducerRefusal {
  readonly verdict: "mismatch" | "missing";
  readonly detail: string;
  /** Which run: `'<name>' at head` or `'<name>' at earlier head <sha7>`. */
  readonly where: string;
}

/**
 * The name-matching definitive SUCCESS runs at head whose producer is KNOWN
 * to be another one -- the runs `producerScopedChecks` drops before the
 * reduction (N2) -- as refusals, so the verdict still names them (AC-1). One
 * per distinct explanation.
 */
function foreignProducerSuccesses(
  rawChecks: readonly RollupEntry[],
  pattern: RegExp,
  producer: ReviewerIdentity["roundCheckProducer"],
  producerCtx: ProducerContext,
): ProducerRefusal[] {
  if (producer === null || producer === undefined) return [];
  const refusals: ProducerRefusal[] = [];
  for (const entry of rawChecks) {
    const name = rollupEntryCheckName(entry);
    if (name === null || !pattern.test(name)) continue;
    if (lifecycleStatus(entry) !== "COMPLETED" || rollupEntryStatus(entry) !== "SUCCESS") continue;
    const verdict = matchProducer(producer, rollupProducerEvidence(entry), producerCtx);
    if (verdict.verdict !== "mismatch") continue;
    const where = `'${name}' at head`;
    if (!refusals.some((refusal): boolean => refusal.where === where && refusal.detail === verdict.detail)) {
      refusals.push({ verdict: "mismatch", detail: verdict.detail, where });
    }
  }
  return refusals;
}

/** A rollup entry's producer evidence; a legacy status context carries none. */
function rollupProducerEvidence(entry: RollupEntry): ProducerEvidence {
  return entry.kind === "check_run"
    ? {
        appSlug: entry.appSlug ?? null,
        appId: entry.appId ?? null,
        checkSuiteId: entry.checkSuiteId ?? null,
        checkRunId: entry.databaseId ?? null,
      }
    : {};
}

/**
 * The rollup ONE reviewer's round is judged on (hanten round 1 on #546,
 * Nobunaga N2). `latestChecks` keeps one run per NAME, so asking the producer
 * only after that reduction let a later impostor of the same name REPLACE the
 * reviewer's own run -- hiding a run still in flight (and letting the
 * earlier-head limb count while the reviewer was working), or hiding the
 * reviewer's own SUCCESS. For a reviewer with a declared producer, every run
 * of its round check whose producer is KNOWN to be another one is dropped
 * BEFORE the reduction; a run whose producer is merely unread stays, since it
 * may be the reviewer's. With no producer declared this is `reduced`,
 * unchanged.
 */
export function producerScopedChecks(
  identity: ReviewerIdentity | undefined,
  rawChecks: readonly RollupEntry[],
  reduced: readonly RollupEntry[],
  producerCtx: ProducerContext,
  cancellation?: Parameters<typeof latestChecks>[1],
): readonly RollupEntry[] {
  const producer = identity?.roundCheckProducer ?? null;
  const pattern = identity?.roundCheckPattern ?? null;
  if (producer === null || pattern === null) return reduced;
  return latestChecks(
    rawChecks.filter((entry): boolean => {
      const name = rollupEntryCheckName(entry);
      return name === null || !pattern.test(name) || matchProducer(producer, rollupProducerEvidence(entry), producerCtx).verdict !== "mismatch";
    }),
    cancellation,
  );
}

// hasDefinitiveSuccessCheck() for a ROUND check, with the producer asked too.
// Every name-matching definitive SUCCESS is weighed; the first whose producer
// matches is the round, and the others are reported as refusals.
function producedSuccessCheck(
  checks: readonly RollupEntry[],
  pattern: RegExp,
  producer: ReviewerIdentity["roundCheckProducer"],
  producerCtx: ProducerContext,
): { readonly found: boolean; readonly refusals: readonly ProducerRefusal[] } {
  const refusals: ProducerRefusal[] = [];
  for (const entry of checks) {
    const name = rollupEntryCheckName(entry);
    if (name === null || !pattern.test(name)) continue;
    if (lifecycleStatus(entry) !== "COMPLETED" || rollupEntryStatus(entry) !== "SUCCESS") continue;
    const verdict = matchProducer(producer, rollupProducerEvidence(entry), producerCtx);
    if (verdict.verdict === "match") return { found: true, refusals: [] };
    refusals.push({ verdict: verdict.verdict, detail: verdict.detail, where: `'${name}' at head` });
  }
  return { found: false, refusals };
}

// A run of this pattern at head that has not COMPLETED -- queued or in
// progress. Read by NAME, as hasDefinitiveSuccessCheck() reads it, on a
// rollup already reduced by latestChecks(). With a declared producer
// (zheref/nen#546) a run whose producer is KNOWN to be another one is not the
// reviewer's work and does not hold the earlier-head limb back; a run whose
// producer is merely unread still does -- it may be the reviewer's, and the
// in-flight rule exists to wait for exactly that.
function hasInFlightCheck(
  checks: readonly RollupEntry[],
  pattern: RegExp,
  producer: ReviewerIdentity["roundCheckProducer"] = null,
  producerCtx: ProducerContext = EMPTY_PRODUCER_CONTEXT,
): boolean {
  return checks.some((entry): boolean => {
    const name = rollupEntryCheckName(entry);
    return (
      name !== null &&
      pattern.test(name) &&
      lifecycleStatus(entry) !== "COMPLETED" &&
      matchProducer(producer, rollupProducerEvidence(entry), producerCtx).verdict !== "mismatch"
    );
  });
}

// The first qualifying earlier-head run: never the head itself (that is the
// head limb's to read), COMPLETED, and concluded SUCCESS -- the head limb's own
// rule (C1 above): a NEUTRAL may be a run cancelled by the next push, and a
// missing conclusion says nothing. Attribution to THIS pull request is the
// transport's filter (`pull_requests`), since the blob carries no PR number.
// With a declared producer (zheref/nen#546) the run's own producer must match
// as well; a name-matching SUCCESS from another producer, or with its
// producer unread, is returned as a refusal so the verdict can say why.
function earlierRoundCheck(
  earlierChecks: readonly EarlierHeadCheck[],
  pattern: RegExp,
  headSha: string,
  producer: ReviewerIdentity["roundCheckProducer"] = null,
  producerCtx: ProducerContext = EMPTY_PRODUCER_CONTEXT,
): { readonly found: EarlierHeadCheck | null; readonly refusals: readonly ProducerRefusal[] } {
  const refusals: ProducerRefusal[] = [];
  for (const check of earlierChecks) {
    if (
      check.sha === "" ||
      check.sha === headSha ||
      !pattern.test(check.name) ||
      check.status !== "COMPLETED" ||
      check.conclusion !== "SUCCESS"
    ) {
      continue;
    }
    const verdict = matchProducer(
      producer,
      {
        appSlug: check.appSlug ?? null,
        appId: check.appId ?? null,
        checkSuiteId: check.checkSuiteId ?? null,
        checkRunId: check.checkRunId ?? null,
      },
      producerCtx,
    );
    if (verdict.verdict === "match") return { found: check, refusals: [] };
    refusals.push({ verdict: verdict.verdict, detail: verdict.detail, where: `'${check.name}' at earlier head ${check.sha.slice(0, 7)}` });
  }
  return { found: null, refusals };
}

// --- roundQuorum ---------------------------------------------------------------
// `round_quorum` (maintainer ruling 2026-09-29): do at least `minimum` of the
// reviewers named in `any_of` HAVE a round?
//
// WHY IT EXISTS. The ruling, in the maintainer's words: "Copilot credits are
// exhausted. Expect Cursor instead. Let's make it canon on the repo so that we
// solve at least one round of reviews from both Copilot OR Cursor (or both) as
// applicable." `pendingRounds` judges every configured reviewer on its own, so
// before this a file could only owe BOTH rounds (one exhausted reviewer holds
// every pull request shut) or owe NEITHER unless requested or enrolled (a pull
// request nobody reviewed reads ready). The quorum is the floor between them.
//
// WHAT IT COUNTS, exactly: `reviewerRound` -- the same function, not a copy --
// asked of EVERY member, whether or not the member is in the configured set and
// whether or not it is `bounded_policy_exempt`. Those two facts decide whether
// a reviewer is OWED; they do not decide whether it HAS a round, and the quorum
// is a question about the second. So an exempt reviewer's any-head review
// counts, a reviewer that was never enrolled still counts once it has posted,
// and a round-check reviewer counts once its check concluded SUCCESS (at head,
// or under `bounded` on an earlier commit that GitHub lists against this PR).
//
// A PENDING REQUEST IS REPORTED, NEVER COUNTED EITHER WAY. It is not a round
// and it does not un-have one: whether a requested reviewer is OWED is
// `pendingRounds`' limb (i), which is unchanged and still fails the row for any
// configured reviewer a request names. `requested` is carried so a reader of
// an unmet quorum sees that one of its members is already on its way.
//
// IT ONLY EVER ADDS A REQUIREMENT. This predicate reports; the caller fails the
// rounds-owed row when `met` is false, IN ADDITION to every owed round
// `pendingRounds` returns. Nothing here can remove an owed round, which is the
// property that makes a file carrying `round_quorum` safe to read by an older
// nen that ignores the key (see ../schema/gates.ts's header).
//
// `null` when the file declares no quorum -- the gate is then exactly what it
// was before the key existed.

/**
 * Where a quorum member's round check stands on the LATEST run per name.
 * `completed` is a definitive SUCCESS -- a round. `unsuccessful` completed with
 * any other conclusion (NEUTRAL, FAILURE, CANCELLED, ...) and is NOT a round
 * (finding C1: a NEUTRAL may be a run cancelled by the next push).
 */
export type RoundCheckState = "absent" | "pending" | "skipped" | "unsuccessful" | "completed";

export interface QuorumMember {
  readonly reviewer: string;
  readonly eventRun?: EventRoundFacts;
  /** How the member's round was had, or `null` when it has none. */
  readonly round: RoundVia | null;
  /**
   * The reading the member's review was judged by: `any-head` under the
   * bounded policy, `current-head` under strict and for a CON-40
   * delivery-holistic-pass reviewer on a delivery PR -- `reviewerRound`'s own
   * choice, surfaced so a reader knows which "no round" this is.
   */
  readonly reading: "any-head" | "current-head";
  /** A review request naming this member is pending. Reported, never counted. */
  readonly requested: boolean;
  /**
   * The member's `round_check_pattern` check, when it declares one; `null`
   * when it declares none. `name` is the matching check's own name, `null`
   * when no check matches (`absent`). `from` and `sha` say WHICH HEAD the
   * reported run is on: `head` (the judged head), `earlier-head` (an earlier
   * commit of this pull request, counted under `bounded` only -- option B of
   * the 2026-09-29 ruling), or `null` with `sha: null` when there is none.
   */
  readonly roundCheck: {
    readonly pattern: string;
    readonly name: string | null;
    readonly state: RoundCheckState;
    /** The run's own conclusion, when it completed; `null` otherwise. */
    readonly conclusion: string | null;
    readonly from: "head" | "earlier-head" | null;
    readonly sha: string | null;
    /**
     * Why a name-matching SUCCESS at head was NOT the round: its producer is
     * not the declared one, or was not read (zheref/nen#546). Absent otherwise.
     */
    readonly producer?: string;
  } | null;
}

/**
 * The 2026-10-04 ruling (zheref/nen#361): a MET `round_quorum` FULFILS the
 * round owed by its own `any_of` members -- "if Bugbot is unavailable because
 * it is exhausted, Copilot's round satisfies the review gate, and the other way
 * around". It covers an UNAVAILABLE member, never one MID-REVIEW (the
 * maintainer's clarification of the same ruling): a member is excused only when
 * it has no round-check run at head, or one that COMPLETED without a round
 * (NEUTRAL/Error, CANCELLED, SKIPPED, FAILURE). A member whose round-check run
 * at head is still IN FLIGHT (QUEUED, IN_PROGRESS, PENDING, WAITING -- no
 * conclusion yet, state `pending`) stays owed: its review is coming, and
 * excusing it would let a pull request read ready minutes before its findings
 * land. Splits the owed list into what still fails CON-32(b) and what the met
 * quorum excuses. A member owed under an UNMET quorum, a non-member, and every
 * owed round when no quorum is declared (`null`) stay owed exactly as before.
 * Pure: `pr ready`'s row 4 and `pr next-blocker` both call it, so they agree.
 */
export function quorumExcusedRounds(
  owed: readonly OwedRound[],
  quorum: QuorumResult | null | undefined,
): { readonly owed: readonly OwedRound[]; readonly excused: readonly OwedRound[] } {
  if (quorum === null || quorum === undefined || !quorum.met) return { owed, excused: [] };
  const inFlight = quorumMembersInFlight(quorum);
  const unavailable = new Set(
    quorum.members.map((member): string => member.reviewer).filter((name): boolean => !inFlight.has(name)),
  );
  return {
    owed: owed.filter((round): boolean => !unavailable.has(round.reviewer)),
    excused: owed.filter((round): boolean => unavailable.has(round.reviewer)),
  };
}

/**
 * The `round_quorum` members MID-REVIEW: a round-check run at head still in
 * flight (state `pending`). The one test both `quorumExcusedRounds` (above)
 * and ./round_counts.ts's `owed-in-flight` reading ask, so the row and the
 * counts cannot disagree about who a met quorum covers (zheref/nen#361, #240).
 */
export function quorumMembersInFlight(quorum: QuorumResult | null | undefined): ReadonlySet<string> {
  return new Set(
    (quorum?.members ?? [])
      .filter((member): boolean => member.roundCheck?.state === "pending" || member.eventRun?.state === "in-flight")
      .map((member): string => member.reviewer),
  );
}

export interface QuorumResult {
  /** The file's `any_of`, in its order. */
  readonly anyOf: readonly string[];
  /** The file's `minimum`. */
  readonly minimum: number;
  /** How many members HAVE a round. */
  readonly count: number;
  /** `count >= minimum`. */
  readonly met: boolean;
  /** One entry per `anyOf` name, in the same order. */
  readonly members: readonly QuorumMember[];
}

// The state of a round-check reviewer's check AT HEAD, read the way
// `hasDefinitiveSuccessCheck` reads it -- the check-run NAME only, so a legacy
// StatusContext can never be a reviewer's round -- on a rollup already reduced
// to the latest run per name. When an unanchored pattern matches more than one
// name, the most-advanced state wins: a SUCCESS is the round, an in-flight run
// the next best fact, then a run that completed without success, and a SKIPPED
// one only if nothing else is.
//
// EXPORTED for ../github/pr_state.ts, which reads it to decide whether an
// earlier-head read is needed at all: `completed` and `pending` at head settle
// the reviewer (a round, or work in progress that supersedes history), so only
// `absent`, `skipped` and `unsuccessful` ever send it looking at earlier
// commits.
//
// WITH A DECLARED PRODUCER (zheref/nen#546) the same test hasInFlightCheck()
// and the round limb apply: a SUCCESS counts as `completed` only when its
// producer matches. One that does not is `unsuccessful` -- it completed
// without a round -- and carries `producer`, the reason; an in-flight run
// KNOWN to be another producer's is not this reviewer's work and is passed
// over, while one whose producer is unread stays `pending`.
export function roundCheckState(
  checks: readonly RollupEntry[],
  pattern: RegExp,
  producer: ReviewerIdentity["roundCheckProducer"] = null,
  producerCtx: ProducerContext = EMPTY_PRODUCER_CONTEXT,
): {
  readonly name: string | null;
  readonly state: RoundCheckState;
  readonly conclusion: string | null;
  readonly producer?: string;
} {
  let pending: string | null = null;
  let unsuccessful: { name: string; conclusion: string | null; producer?: string } | null = null;
  let skipped: string | null = null;
  for (const entry of checks) {
    const name = rollupEntryCheckName(entry);
    if (name === null || !pattern.test(name)) continue;
    const verdict = matchProducer(producer, rollupProducerEvidence(entry), producerCtx);
    if (lifecycleStatus(entry) !== "COMPLETED") {
      if (verdict.verdict !== "mismatch") pending ??= name;
      continue;
    }
    const conclusion = rollupEntryStatus(entry);
    if (conclusion === "SUCCESS") {
      if (verdict.verdict === "match") return { name, state: "completed", conclusion };
      unsuccessful ??= { name, conclusion, producer: verdict.detail };
      continue;
    }
    if (checkRunConclusion(entry) === "SKIPPED") {
      skipped ??= name;
      continue;
    }
    unsuccessful ??= { name, conclusion };
  }
  if (pending !== null) return { name: pending, state: "pending", conclusion: null };
  if (unsuccessful !== null) {
    return {
      name: unsuccessful.name,
      state: "unsuccessful",
      conclusion: unsuccessful.conclusion,
      ...(unsuccessful.producer === undefined ? {} : { producer: unsuccessful.producer }),
    };
  }
  if (skipped !== null) return { name: skipped, state: "skipped", conclusion: "SKIPPED" };
  return { name: null, state: "absent", conclusion: null };
}

export function roundQuorum(
  identities: GateIdentities,
  inputs: RoundInputs,
  headSha: string,
  policy: RoundPolicy,
  deliveryPr = false,
): QuorumResult | null {
  const quorum = identities.roundQuorum ?? null;
  if (quorum === null) return null;
  // The same reduction `pendingRounds` applies before its loop, for the same
  // reason (bankai-core#577): a superseded run must not decide a round.
  const checks = latestChecks(inputs.checks);
  const producerCtx = producerContext(inputs.workflowRuns, inputs.pullRequest);

  const members = quorum.anyOf.map((name): QuorumMember => {
    // The loader refuses a member that is not a declared reviewer, so this is
    // always found for a parsed file; a hand-built identity set that names an
    // undeclared member gets `pendingRounds`' own default -- the name matches
    // itself -- and no round check, which can only count it as "no round".
    const identity = identities.reviewer(name);
    const loginPattern = identity?.loginPattern ?? exactLoginPattern(name);
    const outcome = reviewerRound(
      identity,
      loginPattern,
      inputs.reviews,
      producerScopedChecks(identity, inputs.checks, checks, producerCtx),
      inputs.earlierChecks ?? [],
      headSha,
      policy,
      deliveryPr,
      producerCtx,
      inputs.checks,
    );
    const currentHead =
      policy !== "bounded" || (deliveryPr && identity?.deliveryHolisticPass === true);
    const roundCheckPattern = identity?.roundCheckPattern ?? null;
    const earlier = outcome.had ? outcome.earlier : undefined;
    let roundCheck: QuorumMember["roundCheck"] = null;
    if (roundCheckPattern !== null) {
      if (earlier !== undefined) {
        // The round came from an earlier head: report THAT run, not the
        // head's absence or skip, so the reader sees what was counted.
        roundCheck = {
          pattern: roundCheckPattern.source,
          name: earlier.name,
          state: "completed",
          conclusion: earlier.conclusion,
          from: "earlier-head",
          sha: earlier.sha,
        };
      } else {
        const atHead = roundCheckState(
          producerScopedChecks(identity, inputs.checks, checks, producerCtx),
          roundCheckPattern,
          identity?.roundCheckProducer ?? null,
          producerCtx,
        );
        // AC-1 on the quorum's own words: a head run dropped as another
        // producer's (N2) is still named, as a SUCCESS not counted.
        const foreign =
          atHead.state === "absent"
            ? foreignProducerSuccesses(inputs.checks, roundCheckPattern, identity?.roundCheckProducer ?? null, producerCtx)[0]
            : undefined;
        const shown =
          foreign === undefined
            ? atHead
            : {
                name: foreign.where.replace(/^'(.*)' at head$/, "$1"),
                state: "unsuccessful" as const,
                conclusion: "SUCCESS",
                producer: foreign.detail,
              };
        roundCheck = {
          pattern: roundCheckPattern.source,
          ...shown,
          from: shown.name === null ? null : "head",
          sha: shown.name === null ? null : headSha,
        };
      }
    }
    return {
      reviewer: name,
      round: outcome.had ? outcome.via : null,
      reading: currentHead ? "current-head" : "any-head",
      requested: inputs.reviewRequests.some((request): boolean =>
        requestMatches(request, loginPattern),
      ),
      roundCheck,
      ...(identity?.wake === "event" ? { eventRun: eventRoundFacts(identity, inputs.reviews, checks, headSha, policy, deliveryPr)! } : {}),
    };
  });
  const count = members.filter((member): boolean => member.round !== null).length;
  return {
    anyOf: quorum.anyOf,
    minimum: quorum.minimum,
    count,
    met: count >= quorum.minimum,
    members,
  };
}

// --- cancelledLatestReport ---------------------------------------------------
// Splits the NOT-GREEN entries of an ALREADY-REDUCED rollup into two named
// buckets, so a CON-32(a) failure can say WHICH KIND of not-green each check is.
//
// WHY IT EXISTS (bankai-core#698): a check whose LATEST run is CANCELLED carries
// no verdict at all -- a concurrency group with no live attempt left to
// supersede it, almost always infrastructural (a superseded run, a reclaimed
// runner) -- and it reads IDENTICALLY to a genuine FAILURE unless separated out.
// Six PRs sat indefinitely not-ready with no way to tell "this needs a re-run"
// from "this needs a fix". CON-32(a) is UNCHANGED by this: not-green is still
// not-ready. Only the reason string is more legible. Whether a cancelled-latest
// check should keep blocking, and whether something should re-run it
// automatically, is an open G4 question (bankai-core#698) that this predicate
// does not decide.
//
// `failing` is an ALLOWLIST of genuinely-terminal non-green values, never
// "everything left over" (bankai-core#727 review). A still-running or queued
// check has NO conclusion yet -- `null`, which is neither a failure nor a
// cancellation -- so it must NOT land in `failing`, or an in-flight check is
// misreported as broken and the reader is sent to fix something that has not
// finished deciding. Such an entry is simply omitted from BOTH buckets:
// checksAllGreen() already keeps the overall verdict not-ready for it, and this
// report only names checks that need an ACTION (a re-run or a fix). "Wait for
// it" needs neither.
//
// INPUT CONTRACT: the caller passes a rollup ALREADY reduced by latestChecks().
// The shell's own comment is explicit about it, and it is not cosmetic -- run
// this over a RAW rollup and a superseded CANCELLED attempt is named next to
// the SUCCESS that replaced it.
const TERMINAL_NOT_GREEN: ReadonlySet<string> = new Set([
  // CheckRun conclusions...
  "FAILURE",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
  // ...and the legacy StatusContext states. `PENDING`/`EXPECTED` are absent on
  // purpose: they are a status not yet decided, exactly like a null conclusion.
  "ERROR",
]);

export interface NotGreenReport {
  /** Check names whose LATEST run is CANCELLED -- needs a re-run, not a fix. */
  readonly cancelled: readonly string[];
  /** Check names that reached a terminal non-green verdict -- needs a fix. */
  readonly failing: readonly string[];
}

export function cancelledLatestReport(
  entries: readonly RollupEntry[],
): NotGreenReport {
  const cancelled: string[] = [];
  const failing: string[] = [];
  for (const entry of entries) {
    // `.name // .context // "unnamed check"` -- an entry that named itself
    // nothing is still worth naming in the reason, because "one check is red"
    // with no name at all sends the reader to the rollup to guess.
    const label = rollupEntryLabel(entry) ?? "unnamed check";
    const status = rollupEntryStatus(entry);
    if (status === "CANCELLED") cancelled.push(label);
    if (status !== null && TERMINAL_NOT_GREEN.has(status)) failing.push(label);
  }
  return { cancelled, failing };
}

// --- isDeliveryPr ------------------------------------------------------------
// CON-40's delivery-PR predicate (bankai-core#720): is this a PRODUCT-EPIC
// delivery PR, and therefore one whose reviewers abstain green by design?
//
// It uses the SAME structural predicate sasuke-review.yml/tenma-review.yml's
// gate step already implements:
//
//   author is roy-bankai  AND  base is the DEFAULT branch
//   AND ( head starts with `integration/`  OR  the `bankai:epic` label is on )
//
// WHY THE CARVE-OUT EXISTS AT ALL. CON-40 gives a delivery PR exactly ONE
// holistic review pass, on `opened`, and has the reviewers abstain green on
// every later `synchronize` -- "the check MUST report a definitive pass ... and
// cast no new review". CON-31 regenerates the delivery body on every child
// merge, so a new head is routine. Without the carve-out an epic delivery PR
// reads `not-ready: ... sasuke (no round at head);tenma (no round at head)`
// FOREVER after its first synchronize: a G2/G4 gate the machine can never pass,
// which inverts the gate onto the human (KP-PR-#460, reproduced live).
//
// AUTHOR AND A DEFAULT-BRANCH BASE ARE ALWAYS REQUIRED; only the head-ref naming
// convention is relaxed by the label. That asymmetry is BC-PR-#372's SECURITY
// FIX and is reproduced deliberately: the label is self-declared (CON-34,
// applied by Roy), so accepting it on its own would let any actor attach
// `bankai:epic` to an ordinary PR and permanently exempt its reviewers from a
// round at head.
//
// The author match tolerates BOTH login formats (issue #106, the same
// `(^|/)roy-bankai(\[bot\])?$` idiom roy-build.yml's remediate guard uses):
// `gh pr view --json author` returns `app/roy-bankai`, the webhook event context
// returns `roy-bankai[bot]`. It is ANCHORED, never a substring, so
// `roy-bankai-evil` and `evilroy-bankai2` are refused.
//
// WHAT IS REQUIRED TO BE PRESENT, exactly (Copilot, BC-PR-#773). Three fields
// are required NON-EMPTY -- author, baseRef, defaultBranch -- because each is an
// independent conjunct and an empty one cannot be evidence of anything.
// `headRef` and `labels` are NOT individually required: they form the fourth
// conjunct's DISJUNCTION, so an empty head ref is fine given the label, and
// empty labels are fine given an `integration/*` head. What that disjunction
// cannot do is pass on nothing.
//
// The property that matters holds either way: a state blob from an older caller,
// or a replay fixture captured before these fields existed, carries none of them
// and is therefore NOT a delivery PR -- so the ordinary at-head rounds keep
// binding. ABSENT EVIDENCE NEVER WIDENS A GATE.
// PORT CHANGE (§3): `const ROY_AUTHOR = /(^|\/)roy-bankai(\[bot\])?$/i`, the
// `integration/` head-ref prefix and the `bankai:epic` label were three names
// written into the binary. All three now come from the target repository's
// `delivery` block. The prefix and the label become LISTS because a repository
// may legitimately have more than one delivery convention; a single-entry list
// behaves exactly as the single literal did, and ../schema/gates.ts refuses a
// delivery block that declares neither -- a carve-out nothing can trigger is
// worse than no carve-out, because it looks configured.
//
// The ANCHORING of the author pattern is the file's responsibility now, and
// that is worth saying out loud: BC-PR-#372's security fix is that the author
// match is anchored so `roy-bankai-evil` is refused. A repository that writes
// an unanchored author pattern re-opens that hole. The predicate cannot decide
// this for the file without re-hard-coding the name it is being handed.
//
// A REPOSITORY MAY DECLARE ITS OWN AGENT BRANCHES AS DELIVERY BRANCHES
// (zheref/nen#657: nen lists every `{model}` fill). The prefix conjunct then
// filters nothing, so author and base carry the identity alone, and
// `nen schema check`'s delivery.head_ref_prefixes row warns when such a list
// meets a `delivery_holistic_pass` reviewer. The identity itself is stated
// once, in docs/USAGE.md#delivery-pr-identity.

export interface DeliveryEvidence {
  /** `""` when the fetch could not establish it. Never widens the gate. */
  readonly author: string;
  readonly baseRef: string;
  readonly headRef: string;
  readonly defaultBranch: string;
  readonly labels: readonly string[];
}

export function isDeliveryPr(
  identities: GateIdentities,
  evidence: DeliveryEvidence,
): boolean {
  if (
    evidence.author === "" ||
    evidence.baseRef === "" ||
    evidence.defaultBranch === ""
  ) {
    return false;
  }
  if (!identities.delivery.authorPattern.test(evidence.author)) return false;
  if (evidence.baseRef !== evidence.defaultBranch) return false;
  return (
    identities.delivery.headRefPrefixes.some((prefix): boolean =>
      evidence.headRef.startsWith(prefix),
    ) || identities.delivery.labels.some((label): boolean => evidence.labels.includes(label))
  );
}

// --- defaultReviewers --------------------------------------------------------
// The configured reviewer set when `--reviewers` is not given: sasuke, tenma and
// copilot ALWAYS; plus bisky when a non-SKIPPED `bisky / review` check is present
// at head, plus bugbot when a non-SKIPPED check naming Bugbot is.
//
// PRESENCE AT HEAD IS THE EVIDENCE that a reviewer is configured for THIS PR --
// roy-build.yml's Bugbot rule, generalized. The registry (nen/repos.json
// `consumes`) is deliberately NOT consulted: a consumer that consumes
// bisky-review.yml still gates Bisky per PR.
//
// THE `!= SKIPPED` FILTER IS NOT OPTIONAL, and it is the whole reason this
// function has a test (Sasuke, bankai-core#577). Enrolling bugbot on a SKIPPED
// check created a gate that could NEVER be satisfied: pendingRounds() accepts
// only a COMPLETED check as bugbot's round (a definitive SUCCESS one, since
// E7's finding C1), so a SKIPPED Bugbot check enrolled a reviewer and then
// never cleared it -- no review ever posts, the check never un-skips, and the
// PR is not-ready forever with no path out.
//
// A run that COMPLETED WITHOUT SUCCESS (NEUTRAL, FAILURE, CANCELLED) still
// enrols, deliberately, and since C1 no longer clears: the reviewer IS
// configured for this PR, and its run did not show a clean round. That is not
// the #577 trap -- it has a path out, because a re-run that succeeds or a
// review the reviewer posts clears it -- so it stays on the conservative side
// rather than silently dropping a configured reviewer.
// That is the exact failure class this gate exists to eliminate, and it sat on
// the DEFAULT production path: copilot-sweeper.yml calls the gate with no
// --reviewers, so this branch always runs.
//
// The reduction to the LATEST run per name comes first, for the same reason
// pendingRounds() does it: a SUPERSEDED run must not decide who gates this PR.
//
// THE TWO PATTERNS ARE DELIBERATELY ASYMMETRIC and transcribed as the shell
// writes them: bisky's is `test("^bisky / review$")` -- ANCHORED and CASE
// SENSITIVE, because `bisky / probe / probe` is green on every PR and must not
// enrol the reviewer -- while bugbot's is `test("bugbot"; "i")`, an unanchored
// case-insensitive substring, because the Bugbot check's name varies with the
// installation (`Cursor Bugbot` today). "Fixing" either into the other's shape
// changes which reviewers a PR is gated by.
// PORT CHANGE (§3): `["sasuke", "tenma", "copilot"]` is now the file's
// `base_reviewers`, and the two enrolment patterns are each reviewer's
// `enrolment_check_pattern`. The asymmetry the original insists on -- one
// ANCHORED and CASE-SENSITIVE, the other an unanchored case-insensitive
// substring -- survives because ../schema/gates.ts makes `ignoreCase` a
// per-pattern field the file must state rather than something inferred from the
// pattern's shape. Enrolment order is the file's `reviewers` order, which is the
// analogue of the two `if`s the original ran in sequence.
export function defaultReviewers(
  identities: GateIdentities,
  checks: readonly RollupEntry[],
): string[] {
  const latest = latestChecks(checks);
  const enrolled = (pattern: RegExp): boolean =>
    latest.some((entry): boolean => {
      // `.name // ""` -- a legacy StatusContext has no `.name`, so it can never
      // enrol a reviewer however its `.context` is spelled. Same asymmetry
      // pendingRounds() relies on: an external CI system's commit status is not
      // bisky's or Bugbot's review job.
      const name = rollupEntryCheckName(entry) ?? "";
      // `.conclusion // ""` alone, NOT `.conclusion // .state` -- see
      // checkRunConclusion()'s note. A StatusContext's `state` must not be able
      // to make an entry look SKIPPED (or not-SKIPPED) here.
      return pattern.test(name) && checkRunConclusion(entry) !== "SKIPPED";
    });

  const set = [...identities.baseReviewers];
  for (const reviewer of identities.reviewers) {
    if (reviewer.enrolmentCheckPattern === null) continue;
    // A reviewer that is BOTH in the base set and enrollable would otherwise be
    // named twice, and a duplicate in this list means pendingRounds() reports
    // the same owed round twice. The original could not reach this state
    // because its two lists were disjoint literals; a file can write it, so it
    // is handled rather than assumed away.
    if (set.includes(reviewer.name)) continue;
    if (enrolled(reviewer.enrolmentCheckPattern)) set.push(reviewer.name);
  }
  return set;
}
