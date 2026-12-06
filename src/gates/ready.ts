// ============================================================================
// ADOPTED FROM bankai-core `cli/src/ports/pr_ready_gate.ts` (zheref/nen#2,
// Akatsuki migration P1) -- `evaluateReady` at line 491, plus the jq-equivalent
// helpers and `minutesSince` it is built out of.
//
// The header below this block is the ORIGINAL's, carried WITH THE RECORDED
// EXCEPTIONS in divergences (5) and (6) below, as is every per-branch WHY in
// this file. That is the BC-IS-#737 discipline and it is REVIEW-BLOCKING rather
// than a courtesy: each comment names the production incident its branch exists
// for, and a predicate that arrives without its incident is one the next
// maintainer simplifies back into the bug. (An earlier revision of this file
// claimed the header was carried "VERBATIM" with no exceptions stated; that
// claim was false -- two paragraphs were dropped and two were spliced in
// unrecorded. zheref/nen#2's review record caught it; (5) and (6) are the
// correction, not a courtesy either.)
//
// ── WHAT THIS ADOPTION CHANGES, AND WHAT IT MUST NOT ────────────────────────
//
// THE LOGIC IS UNCHANGED, EXCEPT WHERE A NUMBERED DIVERGENCE BELOW SAYS
// OTHERWISE -- (8) evaluates every row, (9) adds the `round_quorum` branch,
// (10) narrows which round-check run counts, which moves per-reviewer
// verdicts for every file that declares a `round_check_pattern`, and (11)
// appends a pending-request reading to the rounds-owed row. Otherwise
// every branch, every ordering, every asymmetry and every conservative
// direction is exactly as it was. The gate is NEVER PARTIALLY
// READY -- the whole conjunction -- and the reason returned is always the FIRST
// failing conjunct (every row is now EVALUATED rather than the walk stopping
// there -- divergence (8) below -- but the verdict and its line are unchanged).
// The reason strings are transcribed BYTE FOR BYTE, em dashes and backticks
// included; the one exception is stated below and is the only one.
//
// (1) IDENTITIES ARE DATA (§3). The original decides against names written into
//     the source: `${2:-sasuke,tenma}`, `grep -Ex 'sasuke|tenma'`, an
//     `approvers="$approvers,bisky"` arm, `case "copilot"`, a
//     `"sasuke,tenma,copilot"` default reviewer set, `copilot round stalled`.
//     Every one of those is now read from the target repository's
//     `nen/gates.json` through ../schema/gates.ts, exactly as
//     ./predicates.ts already reads the predicate half. WHERE A NAME BECAME A
//     STRUCTURAL PROPERTY, the mapping is:
//
//       `${2:-sasuke,tenma}` / the grep  -> `identities.defaultApprovers`
//       `approvers=",bisky"` arm         -> `approvesWhenPostedAtHead`
//       `"sasuke,tenma,copilot"` default -> `identities.baseReviewers`
//       `case "copilot"` (bounded)       -> `boundedPolicyExempt`
//       `copilot round stalled`          -> `<that reviewer's own name>`
//       the CON-40 pair                  -> `deliveryHolisticPass`
//       `roy-bankai`/`integration/`/label-> `identities.delivery.*`
//
//     The RENDERED OUTPUT is unaffected for a repository whose file states the
//     original's identities: `copilot round stalled` is produced by
//     interpolating the name of the reviewer the stall bound actually fired for,
//     which for that file IS `copilot`. That is the whole trick and it is worth
//     naming, because it is what lets "the strings are byte-identical" and "no
//     persona is written into the binary" both be true.
//
// (2) THE STATE BLOB'S TWO PERSONA-NAMED FIELDS ARE RENAMED, for the same
//     reason ./predicates.ts renamed the policy TYPE: a field name is a name
//     shipped in a binary's public API, which is the one place a value-level
//     sweep does not look (see ../taxonomy-purity.test.ts).
//
//       `copilot_policy`       -> `round_policy`
//       `copilot_requested_at` -> `stall_requested_at`
//
//     Nothing else about the blob moves. A consumer replaying the ORIGINAL's
//     recorded blobs has to map those two keys; that is a stated cost of §3 and
//     it is recorded here rather than discovered by the replay verb (nen#4).
//
// (3) ONE REASON STRING IS NOT BYTE-IDENTICAL, and it is the only one. The
//     empty-rollup message ends with a parenthetical citing the ISSUE in the
//     source system's repository, by that repository's NAME. §3 -- which the
//     ratified migration plan makes canon-superseding -- forbids the binary from
//     carrying the name of a system it serves, in a string as much as in a
//     value, and ../taxonomy-purity.test.ts fails the build on exactly that.
//     The citation is therefore carried in the COMMENT above the string, which
//     is where BC-IS-#737 wants it anyway, and dropped from the emitted text.
//     Recorded loudly -- in the ORIGINAL's own bankai-core cli/src/ports/
//     pr_ready_gate.ts, a "WHAT THIS PORT CANNOT REPRODUCE, STATED UP FRONT"
//     section makes exactly this kind of divergence explicit rather than
//     silent, and this numbered list plays the same role on this branch. That
//     section itself is NOT carried onto this file -- see divergence (6) for
//     where it went -- so it is not to be found here by name; this note
//     describes the ORIGINAL's practice, not a cross-reference to a section of
//     THIS file. Flagged as an open question for the maintainer rather than
//     settled here: the alternative is a re-worded string in the shell.
//
// (4) THE CONJUNCT TABLE IS NEW SURFACE, and it decides nothing. `evaluateReady`
//     already knew which conjunct failed -- it returns that conjunct's reason --
//     and every consumer downstream (`--explain`, `--json`, the ported pr-state
//     skill) was re-deriving the table by parsing the sentence. Recording it
//     structurally is BC-6-clean: the rows, their order, their clause IDs and
//     the short-circuit rule (retired by (8)) are the skill's own published table
//     (claude/skills/pr-state/SKILL.md § 3), not a new taxonomy. `line` and
//     `ready` remain exactly what they were, so a caller that wants only the
//     original's answer reads only those two fields.
//
// (5) THE ORIGINAL'S "PHASE 2 IS ADDITIVE" PARAGRAPH IS DROPPED, not carried.
//     It stated that scripts/pr_ready_gate.sh stays untouched and stays on
//     cli/src/guards/bc11-allowlist.txt -- both facts about bankai-core's OWN
//     repository layout (a second, shell implementation racing this ported one
//     under a guard list), neither of which exists once this logic is ported
//     into a standalone binary with no shell script beside it and no allowlist
//     to be added to. There is no nen-side "additive" claim to make in its
//     place: this file does not race an untouched original inside the SAME
//     repository, it replaces the original's role for THIS one.
//
// (6) THE ORIGINAL'S "WHAT THIS PORT CANNOT REPRODUCE, STATED UP FRONT" SECTION
//     IS DROPPED, and its three bullets did NOT travel forward uniformly:
//       * the `mktemp -d` pair (bankai-core#639/#695) and `native_path`
//         (bankai-core#748) ARE paraphrased forward, in ../github/pr_state.ts's
//         own header -- read there for why this port has no temp dir to fail to
//         create and no MSYS path to convert.
//       * the THIRD bullet -- `${REPO:?...}` emitting bash's OWN diagnostic,
//         and the reasoning for declining to record it into the corpus (a
//         Windows checkout's `C:` path makes the stderr classifier read a
//         diagnostic LABELLED `C` where a Linux runner's does not, so the same
//         bug would be green on one CI pool and red on the other for a reason
//         that has nothing to do with either implementation) -- has NO home on
//         this branch. This port's own ref-resolution errors
//         (../verbs/pr_ready.ts's `RefError`/`IdentityError`) are nen's own
//         messages, not a transcription of the shell's `${REPO:?...}` text, so
//         there is no analogous bash diagnostic here to decline recording.
//         Recorded here as an open gap, not silently dropped: if a future
//         phase ever DOES transcribe a shell diagnostic verbatim, the
//         Windows-path hazard this bullet names applies again and wants the
//         same treatment.
//     Two smaller, previously-unenumerated insertions into the carried body,
//     named here for completeness: the "ADOPTION NOTE on layer 3" paragraph
//     below (already labelled inline as an adoption note, but not previously
//     counted in this list) and the closing sentence of the SCOPE NOTE
//     ("Those are the CAVEATS `--explain` prints...") describing this file's
//     own `CAVEATS` export. Both are nen-side prose about nen-side additions,
//     not transcriptions of anything the original says.
//
// (7) is recorded inline, at the CON-30 carve-out below.
//
// (12) READINESS PLACEHOLDERS ARE UNKNOWN (zheref/nen#532). A success
//      conclusion cannot override a title saying the verdict never reported.
//      Row 2 names those placeholders and failed checks; ordinary failures
//      now name their checks too. These are deliberate reason-string changes.
//
// (8) EVERY ROW IS EVALUATED; THE WALK NO LONGER STOPS AT THE FIRST FAILURE
//     (zheref/nen#248). The original short-circuits, and this port used to
//     report every row after the first failure as `unevaluated`. On
//     zheref/nen#247 that hid two real unresolved threads behind a red check
//     the maintainer had ruled out of scope, and a PR was called ready on it.
//     Each row is now its own predicate on its own evidence, asked whether or
//     not an earlier row failed; `failing` lists every failure, and a row that
//     genuinely cannot be computed names the missing fact (`missing`). WHAT IS
//     NOT CHANGED, and is the point: no row's criterion, the verdict (still the
//     whole conjunction), the LINE (still the first failing row's reason,
//     byte for byte), `firstFailing`, and the exit code.
//
// (9) `round_quorum` IS A BRANCH THE ORIGINAL DOES NOT HAVE (maintainer ruling
//     2026-09-29: "Copilot credits are exhausted. Expect Cursor instead. Let's
//     make it canon on the repo so that we solve at least one round of
//     reviews from both Copilot OR Cursor (or both) as applicable."). When
//     the file declares one, the rounds-owed row ALSO fails while fewer than
//     `minimum` of the named reviewers HAVE a round, counted by
//     ./predicates.ts's `roundQuorum` through the very function that clears
//     one reviewer. It is on ROW 4 rather than a row of its own because
//     `conjuncts` is a closed set of six in the frozen `nen.pr.ready/v1`
//     contract -- a seventh row changes what the table MEANS, which bumps the
//     contract and every consumer with it -- and because in substance it IS
//     CON-32(b)'s owed limb: "a round is owed at the current head", asked of a
//     group. A file that declares no quorum gets from THIS branch
//     byte-for-byte the table, the line and the JSON it got before.
//     (Per-reviewer verdicts themselves DID move, for a different reason --
//     see (10).)
//     A MET QUORUM FULFILS ITS OWN MEMBERS' ROUNDS (maintainer ruling
//     2026-10-04, zheref/nen#361, superseding "the quorum only ever ADDS a
//     failure"): "a declared round_quorum must fulfil the round requirement
//     for its members. If Bugbot is unavailable because it is exhausted,
//     Copilot's round satisfies the review gate, and the other way around."
//     So once the quorum is met, an owed round of an UNAVAILABLE reviewer
//     NAMED IN `any_of` -- an unavailable member: no run at head, or one that
//     completed without a round -- no longer fails row 4; the row's note names
//     the quorum and each excused member. A member whose round-check run at
//     head is still in flight is MID-REVIEW, not unavailable, and stays owed
//     (the maintainer's clarification of the same ruling). A reviewer outside `any_of` is owed exactly as
//     before, an UNMET quorum fails exactly as before, and rows 3 (a stalled
//     request) and 6 (unresolved threads) are untouched -- an excused
//     member's posted findings must still be resolved.
//     Under `bounded`, a round-check reviewer's SUCCESS run on an EARLIER
//     commit that GitHub lists against this pull request -- the blob's
//     `earlier_round_checks`, read by ../github/pr_state.ts -- is also its
//     round (option B of the same ruling): zheref/nen#214's any-head reading,
//     applied to a check that IS the round. It is read by ./predicates.ts's
//     `reviewerRound`, so it applies to every configured reviewer as well as
//     to the quorum; a blob without the field reads exactly as before.
//
// (10) A ROUND CHECK COUNTS ONLY ON SUCCESS, AT HEAD AND EARLIER, AND AN
//     EARLIER RUN ONLY WHEN GITHUB LISTS IT AGAINST THIS PULL REQUEST
//     (Nobunaga's review of E7, findings C1 and H1, each confirmed live). The
//     original cleared a round-check reviewer on ANY completed non-SKIPPED
//     run. Cursor Bugbot's NEUTRAL means "found N issues" OR "cancelled
//     because a newer commit was pushed" -- zheref/nen#281 had no review and
//     its cancelled NEUTRAL run read as a round -- and a reviewer with
//     findings posts a review, which counts on its own. So only SUCCESS
//     counts now, and an earlier-head run must name THIS pull request (number
//     AND base repository) in its `pull_requests`, since stacked PRs share
//     commits. This is STRICTER than the shell for EVERY file that declares a
//     `round_check_pattern`, with or without a quorum -- ./ready.test.ts had
//     to change a NEUTRAL fixture to SUCCESS to keep proving its own subject --
//     and it is fail-safe: a round-check reviewer can only become owed where
//     it used to be cleared, never the reverse.
//
// (11) THE ROUNDS-OWED ROW MAY END IN A READING THE ORIGINAL NEVER PRINTS
//     (zheref/nen#240, criterion 4). When every round still owed is a pending
//     review request and no unmet quorum adds a failure, the reason gains ONE
//     suffix, opening " — ": either `pending request only: ...` (every owed
//     reviewer has a round at some head; with `; own-request: ...` when the
//     identity running the gate made each request) or `no round at any head
//     yet: <names>; ...` (some owed reviewer never had one). Detail text ONLY:
//     no row's status, no verdict and no exit code moves. It is the one case in
//     which this gate's line is no longer the shell's byte for byte, so
//     ../shadow/run.ts strips the suffix (`PENDING_ONLY_READING` /
//     `NO_ROUND_YET_READING`, below) before it compares the two.
// ============================================================================
// pr_ready_gate.ts -- the TypeScript port of scripts/pr_ready_gate.sh
// (BC-IS-#733 Phase 2, BC-IS-#737, rank 1).
//
// THIS IS THE FILE THE EPIC WAS WRITTEN ABOUT, AND IT IS NOW THE ONE PLACE A
// CON-32 READINESS CLAIM IS DECIDED: `nen pr ready` (../verbs/pr_ready.ts) is
// the one producer of the verdict, and a caller that claims a pull request is
// ready quotes its line (Hatsu SDD plan N5, finding D16). The shell gate this
// was ported from held that role before it (CON-42/1, bankai-core#568/#570); it
// is retired, exists in no repository this binary serves, and is cited below
// only as the provenance of each predicate. BC-IS-#733's complaint was that the
// maintainer could not audit a six-line `jq` expression. Every predicate below exists because
// a specific production failure happened, and the comment naming that failure is
// the only thing standing between a future maintainer and "simplifying" the
// predicate back into the bug. #737 makes carrying those comments across a
// REVIEW REQUIREMENT: a migrated predicate arriving with no explanation is a
// finding.
//
// ── WHAT THIS FILE IS RESPONSIBLE FOR ────────────────────────────────────────
//
// The shell splits into three layers and so does this port:
//
//   1. PREDICATES -- pure, data in / verdict out. They live in
//      ./predicates.ts (Phase 1, BC-IS-#736, plus the three this PR adds:
//      cancelledLatestReport, isDeliveryPr, defaultReviewers). Nothing is
//      re-implemented here; the typed core exists precisely for this file.
//   2. COMPOSITION -- `evaluateReady`, the conjunction, and the REASON STRINGS.
//      predicates.ts deliberately carries no message text ("the shell's reason
//      strings belong to the gate's composition, which is a later phase's
//      port"). That phase is this one, and the strings below are transcribed
//      BYTE FOR BYTE, em dashes and backticks included.
//   3. I/O -- `fetchPrState`, `unresolvedThreadCount`, `copilotRequestedAt` and
//      `main`'s notification path, expressed against an INJECTED `GhRunner`.
//      Nothing in this file spawns, reads a file, reads a clock or touches
//      `process.env`; the world is attached in ./host.ts, exactly as it is for
//      windows_preflight_checks.sh and classify_agent_termination.sh.
//
//   ADOPTION NOTE on layer 3: this file keeps layers 1 and 2 and NOT layer 3.
//   Nen reads GitHub through octokit (../github/client.ts), not through a `gh`
//   subprocess, so the transport half lives in ../github/pr_state.ts and its
//   bounds are stated there. What stays here is the part that DECIDES.
//
// ── THE TWO FORWARD OBLIGATIONS PHASE 1 RECORDED, AND HOW THEY ARE DISCHARGED ─
//
// (A) ../github/parse.ts: "EVERY ParseError MUST BECOME not-ready, WITH A LOUD
//     REASON ... not-ready because 'we could not read the evidence' is never
//     evidence of readiness, and loud because a not-ready whose reason is a
//     shape change wants a machinery fix, not a re-run."
//     DISCHARGED. `evaluateReady` maps every ParseError to
//     `not-ready: the PR state could not be read ...` carrying `error.path` and
//     `error.message` verbatim, and returns exit 1.
//
//     THIS IS A DELIBERATE, ONE-DIRECTIONAL DIVERGENCE FROM THE SHELL, and it
//     is stated rather than smuggled. Where the shell's `//` chain coerces a
//     foreign value into a datum and carries on, this port stops and says so.
//     The safety property that makes it acceptable: a ParseError can only ever
//     produce NOT-READY, never `ready`, so the port can never be MORE PERMISSIVE
//     than the thing it replaces through this path. The shell's own behaviour on
//     such input is worse than a different message -- for a non-array `.checks`
//     it aborts mid-pipeline under `set -euo pipefail` and emits NO VERDICT AT
//     ALL, which is the BC-PR-#745 failure class (`--verdict`'s contract is that
//     it ALWAYS prints ready or not-ready).
//
// (B) ../github/types.ts: "THE MODEL CANNOT EXPRESS is_delivery_pr ... #737
//     decides which of the two it wants: nullable `headRef` with the delivery
//     reading declining, or the current all-or-nothing parse plus a loud
//     not-ready. Both are defensible; only picking one silently is not."
//     DECIDED: NEITHER, and here is why the third answer is the right one.
//     `parsePullRequest` is not reachable from this gate at all -- it requires
//     `number`, and the state blob `fetch_pr_state` emits (the shape every bats
//     case, every replay fixture and every consumer of this gate carries) has
//     no `number` field and never has. More importantly, the delivery evidence
//     is FIVE INDEPENDENTLY-OPTIONAL FIELDS WHOSE ABSENCE IS ITSELF MEANINGFUL:
//     CON-40's carve-out WIDENS the gate, so a missing field must read as "not a
//     delivery PR" and leave the ordinary at-head rounds binding. Routing them
//     through a required-field parser would turn absent evidence into a parse
//     error and, via (A), into a not-ready whose reason is a shape complaint
//     rather than the truth ("this is an ordinary PR"). So the delivery evidence
//     gets its own narrow, tolerant reader (`deliveryEvidence` below) that
//     reproduces the shell's `// ""` exactly, and `PullRequest` is left alone.
//     Recorded here, and cross-referenced from types.ts, so the obligation is
//     visibly discharged rather than silently abandoned.
//
// ── THE GATE, IN ORDER (`evaluateReady`) ─────────────────────────────────────
//
//   mergeable        -- CON-42/1's added predicate (conflict-free);
//   CON-32(a)        -- every reported check green, on the LATEST run per check
//                       name, because the rollup RETAINS superseded same-name
//                       runs (bankai-core#558/#564);
//   CON-32(b) owed   -- no review request pending for a configured reviewer AND
//                       every configured reviewer has a round at head. This is
//                       the predicate #564 lacked: Copilot is NOT a check run,
//                       so before it posts its only footprint is a pending
//                       `reviewRequests` entry, and the old (a)/(b)/(d) gate read
//                       `ready` in the 69 seconds between Sasuke's APPROVE and
//                       Copilot's eight threads. PLUS, where the file declares
//                       one, the `round_quorum` floor -- divergence (9);
//   CON-32(b) approve-- every APPROVING reviewer's LATEST round is an APPROVE
//                       against the CURRENT head (CON-16's current-head rule);
//   CON-32(d)        -- zero unresolved review threads.
//
// Every row is evaluated (divergence (8)); the verdict is their conjunction and
// the line is the first failure's reason.
//
// SCOPE NOTE, carried across unchanged (never silent, CON-16/_conventions.md's
// "no silent caps"): this gate does NOT independently re-derive CON-32(c)
// ("addressed") or CON-32(e) (a channel-less finding dispositioned on the PR
// body) as their OWN signals -- it approximates both through the approve +
// zero-unresolved predicates. A conservative UNDER-approximation by design
// (biased to stay silent, never to notify early); the residual (e) gap is a
// known, documented limitation the human-side prose still owns. Those are the
// CAVEATS `--explain` prints, and they are published from this module (below)
// rather than retyped by every consumer.

import { requiredChecks } from "./required_checks.js";
import {
  cancelledLatestReport,
  checksAllGreen,
  checkAdmissible,
  readinessUndetermined,
  checksSettled,
  dependabotCarveOutSatisfied,
  excludeCheckNames,
  excludeCheckRun,
  isDeliveryPr,
  latestChecks,
  normalizeReviewers,
  pendingCheckLabels,
  pendingRounds,
  eventRoundFacts,
  roundsAtHead,
  quorumExcusedRounds,
  producerScopedChecks,
  resolveDeclaredExclusions,
  reviewsAllApprovedAtHead,
  reviewerReviewCheckPattern,
  reviewerRoundFacts,
  roundQuorum,
  unapprovedApprovers,
  uncheckedChecks,
  unmatchedExcludeCheckNames,
  waitingCheckEntries,
  type DeclaredExclusionOutcome,
  type EarlierHeadCheck,
  type OwedRound,
  type QuorumMember,
  type QuorumResult,
  type ReviewerRoundFacts,
  type RoundAtHead,
  type RoundInputs,
  type RoundPolicy,
  type UnapprovedApprover,
} from "./predicates.js";
import { countRounds, requestLoginMatcher, type RoundCounts } from "./round_counts.js";
import {
  parseCheckRollup,
  parseReviewRequests,
  parseReviews,
  type ParseError,
} from "../github/parse.js";
import { producerOptInWarnings, untilText, type GateIdentities } from "../schema/gates.js";
import { exactLoginPattern } from "../schema/pattern.js";
import { rollupEntryLabel, rollupEntryStatus, type RollupEntry } from "../github/types.js";
import { producerContext, type RunPullRequest, type WorkflowRunEvidence } from "./producer.js";
import type { VersionCollisionLimb, VersionCollisionResult } from "./version_collision_result.js";

// ── tiny jq equivalents ──────────────────────────────────────────────────────
//
// The shell reads every value through `jq`, and jq's coercions ARE the
// behaviour. Reproducing them in three named helpers keeps them auditable
// instead of retyped -- the same argument ../github/types.ts makes for its `//`
// accessors.

/**
 * `jq -r`: a string prints RAW, everything else prints as JSON.
 *
 * The `null` case is load-bearing and reachable: `jq -r '.mergeable'` on a state
 * blob with no `mergeable` field prints the four characters `null`, which is
 * what the shell then interpolates into
 * `not-ready: mergeable=null (expected MERGEABLE ...)`. Coercing absence to ""
 * here would silently change a real message.
 */
function jqRaw(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "null";
  return JSON.stringify(value);
}

/**
 * jq's `a // b`: `b` when `a` is absent, `null` or `false`.
 *
 * `false` is included because that is what jq does, not because any field here
 * is boolean -- transcribing the operator rather than the use sites is how a
 * future field added to the state blob gets the same reading the shell gives it.
 */
function jqAlternative<T>(value: unknown, fallback: T): unknown {
  if (value === undefined || value === null || value === false) return fallback;
  return value;
}

/**
 * jq's `tostring`: a string is itself, anything else is its JSON rendering.
 *
 * Kept because `is_delivery_pr`'s label test is `any(tostring == "...")`, which
 * stringifies each element first rather than dropping a non-string label.
 */
export function jqToString(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
}

// ── minutesSince ─────────────────────────────────────────────────────────────

/**
 * Whole minutes between two ISO-8601 timestamps, truncated toward zero.
 *
 * The shell's `minutes_since` is `$(( (b - a) / 60 ))` over two `date +%s`
 * values, and shell arithmetic truncates toward zero -- `Math.trunc`, never
 * `Math.floor`, so a NEGATIVE interval (a `NOW` earlier than the request, which
 * a caller pinning `NOW` in a test can produce) rounds the same way.
 *
 * An unparseable timestamp yields `undefined`, and the caller treats that as
 * "the stall bound did not fire". In the shell the same input makes `date` fail,
 * `$(...)` yield an empty string, and `[ "" -ge 30 ]` return non-zero with a
 * `[: : integer expression expected` line on stderr -- the falling-through half
 * is reproduced, the stray bash diagnostic is not. It is unreachable from any
 * real request timestamp, which is either a GitHub timestamp or empty.
 */
export function minutesSince(timestamp: string, now: string): number | undefined {
  const from = Date.parse(timestamp);
  const to = Date.parse(now);
  if (Number.isNaN(from) || Number.isNaN(to)) return undefined;
  const minutes = Math.trunc((to - from) / 1000 / 60);
  // Normalize `-0` to `0`. It makes no difference to the MESSAGE (JavaScript
  // renders both as "0", as bash does) but it makes the value comparable with
  // `Object.is`, and a caller quietly holding a negative zero is a puzzle
  // nobody should have to solve twice.
  return minutes === 0 ? 0 : minutes;
}

// ── the conjunct table ───────────────────────────────────────────────────────
//
// The rows, their ORDER and their clause IDs are the published pr-state table
// (claude/skills/pr-state/SKILL.md § 3), recorded structurally instead of
// re-derived from the reason sentence by every consumer. NO ROW IS NEW: each is
// a branch `evaluate_ready` already takes, in the order it already takes it.
// The short-circuit rule that table also published is RETIRED (divergence (8),
// zheref/nen#248): every row is evaluated.
//
// ROW 3 IS INSIDE ROW 4'S BRANCH in the shell -- the stall bound is only
// consulted once a round is owed -- and the table keeps it as its own row
// because that is how the skill publishes it and because the two failures want
// different actions: a stalled round wants a RE-REQUEST, an ordinary owed round
// wants the reviewer to run. When no round is owed at all, row 3 passes
// vacuously, which is exactly what the shell's control flow says. When a round
// is stalled, BOTH rows fail: the stalled round is also an owed one, and the
// line is row 3's, as it always was.

export type ConjunctId =
  | "mergeable"
  | "checks-green"
  | "round-stalled"
  | "rounds-owed"
  | "approvals-at-head"
  | "unresolved-threads";

/**
 * `unevaluated` is UNKNOWN, and it is not a pass.
 *
 * Until zheref/nen#248 this was the SHORT-CIRCUIT classification: the gate
 * stopped at the first failing conjunct and every later row was reported
 * `unevaluated`. The gate now evaluates EVERY row, so the value means one thing
 * only -- this row could not be computed because a fact it needs is missing
 * (no head SHA was read; the rollup or the reviews could not be parsed; GitHub
 * could not be read at all) -- and the row's `missing` field names that fact.
 * The value itself is KEPT rather than renamed to `unknown`, so the frozen
 * `nen.pr.ready/v1` contract's closed set does not change; `--explain` renders
 * it as `unknown`. It is still never a pass: "the gate could not tell" and "the
 * gate checked and was satisfied" are different facts and only one of them is
 * evidence.
 */
export type ConjunctStatus = "ready" | "failed" | "unevaluated";

export interface Conjunct {
  readonly checks?: readonly { readonly name: string; readonly conclusion: string; readonly excluded: boolean }[];
  readonly id: ConjunctId;
  /** 1-based position in evaluation order -- the table's own numbering. */
  readonly order: number;
  /** The canon clause this row enforces, e.g. `CON-32(a)`. */
  readonly clause: string;
  /** The row's label, as the published table words it. */
  readonly title: string;
  readonly status: ConjunctStatus;
  /**
   * The gate's own reason, VERBATIM, on the row that failed; `null` otherwise.
   * Never paraphrased and never carried on a passing row -- a reason attached to
   * something that did not fail is the "plausible, wrong" output class
   * bankai-core#639/#698 were both about.
   */
  readonly reason: string | null;
  /**
   * Why a row PASSED, on the rare row whose passing needs explaining -- today,
   * only the three CON-32(b) rows a CON-30 carve-out satisfied (zheref/nen#18).
   * `null` on every other row and in every other run.
   *
   * It is a separate field from `reason` rather than a reuse of it, because
   * `reason` means "the gate's own words for what FAILED" and a consumer that
   * renders one as the other reports a satisfied row as a problem. CON-30 asks
   * for the opposite of silence here -- a reader must see WHY a review-round row
   * passed on a pull request nobody reviewed -- and a row that says nothing is
   * exactly the silent exemption it forbids. Additive to `nen.pr.ready/v1`.
   */
  readonly note: string | null;
  /**
   * On an `unevaluated` row, the FACT that was missing, by name (zheref/nen#248)
   * -- "no head SHA was read", "the reviews could not be read", "GitHub could
   * not be read (...)". `null` on every `ready` and `failed` row. A blanket
   * "unevaluated" told a caller nothing it could act on; the missing fact is
   * what it acts on. Additive to `nen.pr.ready/v1`.
   */
  readonly missing: string | null;
  /**
   * `round_quorum`'s count, on the `rounds-owed` row ONLY, and only when the
   * file declares a quorum AND the row was judged through the ordinary
   * owed-round path (maintainer ruling 2026-09-29). ABSENT -- not `null` --
   * everywhere else: on every other row, on a repository that declares no
   * quorum, on a row the CON-30 carve-out satisfied, and on a row that could
   * not be computed. Absent rather than `null` so that a repository which
   * declares no quorum gets a `--json` report byte-identical to the one it got
   * before the key existed. Additive to `nen.pr.ready/v1`, so the contract
   * string does not move.
   */
  readonly roundQuorum?: QuorumResult;
  /** Existing obligations, including those excused by a met quorum. Absent when uncomputed. */
  readonly owedRounds?: readonly OwedRoundReport[];
  readonly aiPolicyQuorum?: AiPolicyQuorum;
  /**
   * The live plugin-version collision limb (zheref/nen#663), on the
   * `checks-green` row ONLY, present only when the repository opted in: the
   * default-branch tip declares it, or -- when that tip cannot be read,
   * parsed or validated -- its raw JSON or another copy shows the opt-in
   * (then `unknown`). ABSENT everywhere else: without the opt-in nothing more
   * is read and the report is byte-identical. Additive to v0.1.
   */
  readonly versionCollision?: VersionCollisionLimb;
}

/** Policy judgment separate from the unchanged declared quorum and actual rounds. */
export interface AiPolicyQuorum {
  readonly waivedReviewers: readonly string[];
  readonly bindingMinimum: number;
  readonly bindingCount: number;
  readonly met: boolean;
}

export interface OwedRoundReport extends OwedRound {
  readonly coveredByQuorum: boolean;
  readonly waivedByAiPolicy?: "optional" | "off";
  readonly kind?: "bot" | "human";
}

interface ConjunctSpec {
  readonly id: ConjunctId;
  readonly clause: string;
  readonly title: string;
}

// Wording carried from the published table. It names no reviewer: the skill's
// row 3 reads "No Copilot round stalled", which is that one repository's
// reviewer, and the row is really "the reviewer whose round the stall bound
// applies to" -- the file's `bounded_policy_exempt` one.
const CONJUNCTS: readonly ConjunctSpec[] = [
  { id: "mergeable", clause: "CON-42/1", title: "Mergeable" },
  {
    id: "checks-green",
    clause: "CON-32(a)",
    title: "Every reported check green, on the latest run per check name",
  },
  {
    id: "round-stalled",
    clause: "CON-32(b)",
    title: "No configured reviewer's requested round has stalled",
  },
  {
    id: "rounds-owed",
    clause: "CON-32(b)",
    title: "No configured reviewer's round owed at the current head",
  },
  {
    id: "approvals-at-head",
    clause: "CON-32(b)/CON-16",
    title: "Every approving reviewer's latest round is an APPROVE at the current head",
  },
  { id: "unresolved-threads", clause: "CON-32(d)", title: "Zero unresolved review threads" },
];

export interface Caveat {
  readonly id: string;
  readonly clause: string;
  readonly text: string;
}

/**
 * WHAT THE GATE DOES NOT DECIDE -- the fixed set, published once.
 *
 * It is FIXED and it is STATIC (the migration plan's §2 pr-state row says so in
 * as many words), and it lives beside the gate rather than in the renderer
 * because all three consumers -- the human `--explain`, the `--json` contract,
 * and the ported skill that reads that JSON -- must state the same three things.
 * A caveat set that each consumer retypes is a caveat set that drifts, and the
 * drift lands on the side where a `ready` gets over-read.
 *
 * Sourced from claude/skills/pr-state/SKILL.md § 3, with the reviewer's NAME
 * removed from the third one: the suppressed-comments block that motivates it is
 * one reviewer's rendering, and the caveat is about findings that carry no
 * thread object at all.
 */
export const CAVEATS: readonly Caveat[] = [
  {
    id: "addressed-is-approximated",
    clause: "CON-32(c)",
    text:
      "\"Addressed\" is APPROXIMATED by a current-head review round, an APPROVE when " +
      "approval_policy is 'required', and zero unresolved threads. The gate cannot read whether " +
      "a thread's substance was actually answered. Replying remains the author's obligation.",
  },
  {
    id: "which-checks-reported",
    clause: "CON-32(a)",
    text:
      "That a BUILD check exists specifically is NOT asserted -- only that at least one check " +
      "reported and that every reported check is green on its latest run. An EMPTY rollup FAILS, so " +
      "absence is a finding here and never a pass; what the gate cannot tell you is WHICH checks " +
      "reported. Confirm by eye that the one your repository requires is among them.",
  },
  {
    id: "channel-less-findings",
    clause: "CON-32(e)",
    text:
      "A reviewer finding with NO thread object -- a suppressed-comments block rendered in the " +
      "review BODY -- has nothing for the unresolved-threads row to count. Read the review bodies, " +
      "not only their threads.",
  },
];

// ── evaluateReady ────────────────────────────────────────────────────────────

/** The gate's answer: the exact line the shell prints, and whether it is ready. */
export interface ReadyVerdict {
  readonly line: string;
  readonly ready: boolean;
}

/**
 * The gate's answer PLUS the table it was already computing.
 *
 * `line` and `ready` are `ReadyVerdict`'s, unchanged and authoritative: a caller
 * that wants only the original's answer reads those two and ignores the rest.
 */
export interface ReadyEvaluation extends ReadyVerdict {
  readonly conjuncts: readonly Conjunct[];
  /**
   * The id of the FIRST failing conjunct, or `null` when no row failed. Kept,
   * unchanged in meaning, for every caller that read it before `failing` existed.
   */
  readonly firstFailing: ConjunctId | null;
  /**
   * EVERY failing conjunct, in evaluation order (zheref/nen#248). Empty on a
   * ready verdict. `failing[0]` is always `firstFailing`.
   */
  readonly failing: readonly ConjunctId[];
  /** Facts the renderers report but the verdict does not turn on. */
  readonly context: EvaluationContext;
}

export interface EvaluationContext {
  /** The reviewer set actually applied, after normalization. */
  readonly reviewers: readonly string[];
  /** The approver set actually applied, in the shell's own list handling. */
  readonly approvers: readonly string[];
  readonly approvalPolicy: "required" | "review-round-only" | "merge-is-approval";
  readonly policy: RoundPolicy;
  readonly headSha: string;
  /** CON-40's carve-out, computed ONCE and threaded into both CON-32(b) limbs. */
  readonly deliveryPr: boolean;
  /**
   * CON-30's carve-out: this pull request's author matches the file's
   * `dependabot_carve_out` and every context it names reported green, so the
   * three CON-32(b) rows are satisfied by the review shim rather than by a
   * review round. `false` on every repository that declares no carve-out, and on
   * every author that does not match one -- NEVER a silent exemption (CON-30's
   * own framing), which is why it is reported here and rendered by `--explain`.
   */
  readonly dependabotCarveOut: boolean;
  /**
   * Findings that do not change the verdict but the caller should still see
   * under `--explain`. Currently just `--exclude-check <name>`'s unmatched
   * names (zheref/nen#216 follow-up): see `unmatchedExcludeCheckNames` in
   * ./predicates.ts for why a silent no-op there is the exact false-ready
   * hazard the flag exists to close.
   */
  readonly warnings: readonly string[];
  /**
   * `nen/gates.json`'s `checks.excluded` (zheref/nen#249), each as applied to
   * this rollup at `now`: honoured, expired or undecidable, with the labels it
   * named. Empty when the identities declare none. An exclusion never widens
   * the verdict silently, so every one is reported whether or not it matched.
   */
  readonly declaredExclusions: readonly DeclaredExclusionOutcome[];
  /**
   * What `nen watch until --pr` wakes on (zheref/nen#264), read off THIS
   * evaluation's own parse of the same state -- never a second read -- so a
   * watch and a `pr ready` asked of one snapshot cannot disagree. Not a
   * conjunct and never part of the verdict.
   */
  readonly settlement: Settlement;
  /**
   * Each configured reviewer's (and each `round_quorum` member's) review
   * rounds against `round_policy.minRounds`/`.maxRounds` (zheref/nen#240) --
   * ./round_counts.ts. ABSENT when the identities state neither key, and when
   * the rounds-owed row was not judged through the ordinary owed-round path
   * (a CON-30 carve-out, an unreadable review list), so a repository that
   * declares neither gets the evaluation it got before. Never a conjunct.
   */
  readonly roundCounts?: RoundCounts;
  /**
   * The latest checks CON-32(a) still weighs (after every exclusion it
   * applies) that are WAITING FOR A RUNNER -- ./predicates.ts's
   * `waitingCheckEntries` -- for `nen pr ready`'s runner-availability
   * diagnosis (zheref/nen#224). ABSENT when none waits or the rollup could
   * not be parsed.
   * Never a conjunct and never part of the verdict.
   */
  readonly waitingChecks?: readonly RollupEntry[];
}

/**
 * The two non-verdict facts a watch composes with the verdict.
 *
 * `checksSettled` reads the rollup AFTER the exclusions CON-32(a) applies
 * (`--exclude-run`, `--exclude-check`, an honoured `checks.excluded`), so a
 * check the verdict ignores never holds a watch open. `null` -- and
 * `reviewersAtHead: null` -- means the fact could not be read, which a watch
 * must treat as an observation error, never as "not yet".
 */
export interface Settlement {
  /** Every latest check has a terminal verdict (red included); an empty rollup is never settled. */
  readonly checksSettled: boolean | null;
  /** The latest checks still deciding, by label. Empty when settled or unreadable. */
  readonly pendingChecks: readonly string[];
  /**
   * The CONFIGURED reviewers (the gate's own reviewer set) whose round is
   * posted at the current head, in set order, each with the branch that found
   * it -- ./predicates.ts's `roundsAtHead`. A review by anyone outside the set
   * is not a round. `null` when the head, the reviews, the review requests or
   * the rollup (a round check is read off it) could not be read.
   */
  readonly roundsAtHead: readonly RoundAtHead[] | null;
}

export interface EvaluateOptions {
  readonly aiReviewers?: "required" | "optional" | "off";
  readonly trustedBotReviewers?: readonly string[];
  /** `${COPILOT_POLICY:-bounded}` -- evaluate_ready's default for `.round_policy`. */
  readonly roundPolicyDefault: RoundPolicy;
  /** `${COPILOT_STALL_MINUTES:-30}`. */
  readonly stallMinutes: number;
  /** `${NOW:-$(date -u ...)}`, already resolved. */
  readonly now: string;
  /**
   * `--exclude-check <name>` (zheref/hatsu#81), repeatable/comma-joined by the
   * caller before it reaches here. Empty means no carve-out -- the ordinary
   * reading. See ./predicates.ts's `excludeCheckNames` for what "match" means.
   */
  readonly excludeCheckNames: readonly string[];
  /**
   * Where `identities.excludedChecks` came from, as the warnings name it
   * (zheref/nen#249). `nen pr ready` reads them at the pull request's BASE
   * (Feitan F1) and says so here; absent, the identities' own path is named.
   */
  readonly declaredExclusionsSource?: string;
  /**
   * The live version-collision result (zheref/nen#663), read by
   * ../pr/version_collision.ts BEFORE this pure gate runs and folded into
   * the CON-32(a) row as a limb. ABSENT when the repository has not opted
   * in -- including a default tip that cannot decide with no evidence of
   * the opt-in: the row is then exactly what it was. An opted-in repository
   * whose default tip cannot be read or parsed arrives here as `unknown`.
   */
  readonly versionCollision?: VersionCollisionResult;
}

/**
 * The line that says a declaration dropped checks (zheref/nen#249, Feitan F2):
 * `excluded by declaration: <labels> — <reason> (ruled <date>, until <until>)`.
 * One spelling, used by the CON-32(a) row's note, `meta.warnings`, `pr ready`'s
 * default output and `pr merge`'s transcript, so no reader of any of them sees
 * a widened verdict without the ruling that widened it.
 */
export function declarationNotice(outcome: DeclaredExclusionOutcome): string {
  return `excluded by declaration: ${outcome.matched.join(", ")} — ${outcome.reason} (ruled ${outcome.ruled}, until ${untilText(outcome.until)})`;
}

/**
 * The `meta.warnings` lines one declared exclusion contributes on a decided
 * evaluation. Every state but "honoured, matched nothing, dated" says
 * something, because each of the others is either a widened verdict or a
 * ruling the reader believes applies and does not.
 */
export function declarationWarnings(outcome: DeclaredExclusionOutcome, source: string, now: string): string[] {
  const until = untilText(outcome.until);
  const counted =
    outcome.matched.length === 0
      ? "it names no check at this head"
      : // Not "counted": another honoured entry, or --exclude-check, may still
        // remove the same label (Copilot on zheref/nen#359). This declaration
        // only says it did not.
        `labels matched but not removed by this declaration: ${outcome.matched.join(", ")}`;
  switch (outcome.status) {
    case "expired":
      return [
        `declared exclusion '${outcome.name}' (${source}) EXPIRED — until ${until} has passed, so it is no longer honoured; ${counted}. Renew the ruling with a new until, or delete the entry.`,
      ];
    case "not-yet-ruled":
      return [
        `declared exclusion '${outcome.name}' (${source}) NOT honoured — ruled ${outcome.ruled} is after today (UTC), so the ruling is not in force yet; ${counted}.`,
      ];
    case "unknown-date":
      return [
        `declared exclusion '${outcome.name}' (${source}) NOT honoured — the evaluation time '${now}' could not be read as a date, so whether it is in force is unknown; ${counted}.`,
      ];
    case "in-force":
    case "honoured": {
      const lines = outcome.matched.length === 0 ? [] : [declarationNotice(outcome)];
      if (typeof outcome.until !== "string") {
        lines.push(
          `declared exclusion '${outcome.name}' (${source}) is in force on a CONDITION nen cannot evaluate: "${until}". It lapses only when the file is edited; re-check the condition.`,
        );
      }
      return lines;
    }
  }
}

/**
 * A check-name pattern as the reader should see it: `$(... | tr -d '^$')`, the
 * shell's own rendering -- the anchors stripped and `\/` unescaped, so the
 * message names the CHECK rather than the regex that matched it.
 */
function checkNameOf(source: string): string {
  return source.replace(/[$^]/g, "").replace(/\\\//g, "/");
}

/** `pending_rounds`' four `pending+=(...)` sites, rendered as the shell does. */
function describeOwedRound(identities: GateIdentities, owed: OwedRound): string {
  switch (owed.reason) {
    case "review-requested-not-yet-posted":
      return `${owed.reviewer} (review requested, not yet posted)`;
    case "delivery-holistic-pass-never-posted":
      return (
        `${owed.reviewer} (delivery PR: CON-40's one holistic pass on 'opened' never posted ` +
        "— an abstain-green check at head cannot stand in for a review that never happened)"
      );
    case "delivery-no-definitive-success-review-check": {
      // `$(reviewer_review_check_pattern "$name" | tr -d '^$')` -- the anchors
      // are stripped for the message, so the reader sees the CHECK NAME rather
      // than the regex that matched it. The pattern is the FILE's, so the check
      // name in this message is the target repository's own.
      const pattern = reviewerReviewCheckPattern(identities, owed.reviewer);
      const check = pattern === null ? "" : checkNameOf(pattern.source);
      return (
        `${owed.reviewer} (delivery PR: no definitive-SUCCESS ${check} check at head ` +
        "— CON-40's abstain must report a pass, never a skip)"
      );
    }
    case "no-round-at-head":
      return `${owed.reviewer} (${owed.state === undefined ? "no round at head" : `owed, ${owed.state === "in-flight" ? "in flight" : owed.state}`})`;
    // zheref/nen#546: a check of the right NAME succeeded, but the reviewer
    // declares who may produce it and this one is not shown to be that
    // producer. Said in full, because "no round" would send the reader to
    // re-run a check that already ran.
    case "round-check-producer-mismatch":
      return `${owed.reviewer} (round check from the wrong producer: ${owed.producer ?? "producer not the declared one"} — a check's name is not its identity)`;
    case "round-check-producer-unverified":
      return `${owed.reviewer} (round check producer unverified: ${owed.producer ?? "producer evidence missing"} — owed until the declared producer is shown)`;
  }
}

/**
 * The PENDING-REQUEST and OWN-REQUEST readings of the rounds-owed row
 * (zheref/nen#240, criterion 4), appended to its reason -- detail text only:
 * the row still fails, the verdict and the exit code are unchanged.
 *
 * WHY. On zheref/KroApple#577 every later "owed at the current head" was
 * caused by the agent's own pending request, and the agent read the verdict as
 * its cue to request again. The row named the reviewer "(review requested, not
 * yet posted)" but never said that this was the ONLY thing wrong -- that no
 * reviewer lacked a round at any head. So when EVERY still-owed round is a
 * pending request (and no unmet quorum adds a failure), the row says so; and
 * when the identity RUNNING the gate made each of those requests, it says that
 * too, naming it. The requester is the latest `review_requested` event's
 * `actor` for that reviewer; the running identity is the token's own login.
 * Either unread, no own-request claim is made -- never guessed.
 *
 * Empty -- the reason byte-identical to before -- in every other case: a
 * reviewer owed for a missing round, an unmet quorum, or no pending request.
 */
function pendingRequestReading(
  identities: GateIdentities,
  owed: readonly OwedRound[],
  state: Record<string, unknown>,
  quorum: QuorumResult | undefined,
  facts: readonly ReviewerRoundFacts[],
): string {
  if (owed.length === 0) return "";
  if (!owed.every((entry): boolean => entry.reason === "review-requested-not-yet-posted")) return "";
  if (quorum !== undefined && !quorum.met) return "";
  // N1: "no owed reviewer lacks a round at any head" is a CLAIM, and it holds
  // only for a reviewer that posted at some head or whose check holds a round
  // (bounded earlier-head runs included). A reviewer that never had one gets
  // the distinct reading instead, and no own-request claim rides on it.
  const hadRound = (name: string): boolean => {
    const fact = facts.find((entry): boolean => entry.reviewer === name);
    return fact !== undefined && (fact.posted > 0 || fact.round !== null);
  };
  const never = owed.filter((entry): boolean => !hadRound(entry.reviewer)).map((entry): string => entry.reviewer);
  if (never.length > 0) {
    return ` — ${NO_ROUND_YET_READING}: ${never.join(", ")}; a review request for each is pending (zheref/nen#240)`;
  }
  const pending = ` — ${PENDING_ONLY_READING}: no owed reviewer lacks a round at any head; each is owed because a review request for it is still pending (zheref/nen#240)`;
  const running = state["gate_identity"];
  const rawEvents = state["review_request_events"];
  if (typeof running !== "string" || running === "" || !Array.isArray(rawEvents)) return pending;
  const requesters = owed.map((entry): string | null => {
    const matches = requestLoginMatcher(identities.reviewer(entry.reviewer)?.loginPattern ?? exactLoginPattern(entry.reviewer));
    let actor: string | null = null;
    for (const event of rawEvents) {
      const reviewer = typeof event === "object" && event !== null ? (event as Record<string, unknown>)["reviewer"] : null;
      const by = typeof event === "object" && event !== null ? (event as Record<string, unknown>)["actor"] : null;
      if (typeof reviewer === "string" && matches(reviewer)) actor = typeof by === "string" ? by : null;
    }
    return actor;
  });
  const own = requesters.every((actor): boolean => actor !== null && actor.toLowerCase() === running.toLowerCase());
  return own
    ? `${pending}; own-request: every pending request was made by ${running}, the identity running this gate`
    : pending;
}

/** The two readings' openings -- ../shadow/run.ts strips either suffix (divergence 11). */
export const PENDING_ONLY_READING = "pending request only";
export const NO_ROUND_YET_READING = "no round at any head yet";

/**
 * One `round_quorum` member, as the rounds-owed row names it: what it HAS, or
 * what it LACKS and what stands where (maintainer ruling 2026-09-29). A member
 * with no round says which reading judged it, whether a request for it is
 * already pending, and -- for a reviewer whose check IS its round -- where that
 * check stands on its latest run, because "no round" wants a different action
 * when the check is still running than when it never attached at all.
 */
function describeQuorumMember(member: QuorumMember): string {
  const facts: string[] = [];
  const check = member.roundCheck;
  if (member.round === "review") facts.push("round: review");
  else if (member.round === "round-check") facts.push(`round: '${check?.name ?? "?"}' check completed`);
  else if (member.round === "round-check-earlier-head") {
    facts.push(
      `round: '${check?.name ?? "?"}' check completed at earlier head ${(check?.sha ?? "?").slice(0, 7)}`,
    );
  } else if (member.round === "delivery-holistic-pass") facts.push("round: CON-40 holistic pass");
  else facts.push(member.reading === "current-head" ? "no round at head" : "no round");
  if (member.eventRun !== undefined) facts.push(`event lane: ${member.eventRun.state === "in-flight" ? "in flight" : member.eventRun.state}`);
  if (member.requested) facts.push("review requested, not yet posted");
  if (member.round === null && check !== null) {
    switch (check.state) {
      case "absent":
        facts.push(`no '${checkNameOf(check.pattern)}' check`);
        break;
      case "pending":
        facts.push(`'${check.name ?? checkNameOf(check.pattern)}' check not yet completed`);
        break;
      case "skipped":
        facts.push(`'${check.name ?? checkNameOf(check.pattern)}' check SKIPPED`);
        break;
      case "unsuccessful":
        // zheref/nen#546: a SUCCESS that is not the declared producer's.
        if (check.producer !== undefined) {
          facts.push(`'${check.name ?? checkNameOf(check.pattern)}' check SUCCESS not counted: ${check.producer}`);
          break;
        }
        // Finding C1: only a definitive SUCCESS is a round -- a NEUTRAL may be
        // a run cancelled by the next push -- so say what it concluded.
        facts.push(
          `'${check.name ?? checkNameOf(check.pattern)}' check concluded ${check.conclusion ?? "without a conclusion"}, not SUCCESS`,
        );
        break;
      case "completed":
        facts.push(`'${check.name ?? checkNameOf(check.pattern)}' check completed`);
        break;
    }
  }
  return `${member.reviewer} (${facts.join(", ")})`;
}

/**
 * The quorum's own clause -- the reason on an unmet quorum, the note on a met
 * one. EXPORTED so ../pr/blocker.ts's `owed-round` detail names an unmet quorum
 * in the very words `nen pr ready` uses (Nobunaga's review of E7, finding H2).
 */
export function describeQuorum(quorum: QuorumResult): string {
  return (
    `round quorum ${quorum.met ? "met" : "not met"} (${quorum.count} of ${quorum.anyOf.length} ` +
    `with a round, ${quorum.minimum} required, CON-32b): ` +
    quorum.members.map(describeQuorumMember).join(", ")
  );
}

interface ReviewerAction {
  readonly text: string;
  readonly detail: string;
  readonly checkEvidence: readonly { readonly name: string; readonly conclusion: string }[];
  readonly checkPatterns: readonly RegExp[];
}

/** Select a single next step from the reviewers who can still satisfy the gate. */
function reviewNextAction(
  identities: GateIdentities,
  owed: readonly OwedRound[],
  members: readonly QuorumMember[],
  quorumDeficit: number,
  inputs: RoundInputs,
  state: Record<string, unknown>,
  options: EvaluateOptions,
): ReviewerAction {
  const headAt = typeof state["head_observed_at"] === "string" ? state["head_observed_at"] : "";
  const grace = identities.enrolmentGraceMinutes ?? options.stallMinutes;
  const names = new Set([...owed.map((item) => item.reviewer), ...members.map((member) => member.reviewer)]);
  const facts: string[] = [];
  const waits: number[] = [];
  const checkEvidence: { name: string; conclusion: string }[] = [];
  const checkPatterns: RegExp[] = [];
  let expiredMandatory = false;
  let availableQuorum = 0;
  const latest = latestChecks(inputs.checks, "judge-latest");
  const producer = producerContext(inputs.workflowRuns, inputs.pullRequest);
  const requestEvents = state["review_request_events"];
  const requestedLogins = state["review_requested_logins"] ?? (Array.isArray(requestEvents)
    ? requestEvents.map((event: unknown): unknown =>
        typeof event === "object" && event !== null ? (event as Record<string, unknown>)["reviewer"] : null)
    : null);
  for (const name of names) {
    const member = members.find((item) => item.reviewer === name);
    const obligation = owed.find((item) => item.reviewer === name);
    const identity = identities.reviewer(name);
    const patterns = [identity?.enrolmentCheckPattern, identity?.roundCheckPattern, identity?.reviewCheckPattern]
      .filter((pattern): pattern is RegExp => pattern != null);
    checkPatterns.push(...patterns);
    const scoped = producerScopedChecks(identity, inputs.checks, latest, producer, "judge-latest");
    const matchingChecks = scoped.filter((entry) =>
      entry.kind === "check_run" && patterns.some((pattern) => pattern.test(entry.name ?? "")));
    for (const entry of matchingChecks) {
      const label = rollupEntryLabel(entry);
      if (label !== null) checkEvidence.push({ name: label, conclusion: rollupEntryStatus(entry) ?? "PENDING" });
    }
    const running = matchingChecks.filter((entry) =>
      entry.kind === "check_run" && entry.conclusion === null && entry.status !== "COMPLETED");
    const pending = running[0];
    const hasCheck = matchingChecks.length > 0 || (member?.roundCheck != null && member.roundCheck.state !== "absent");
    const requested = member?.requested === true || obligation?.reason === "review-requested-not-yet-posted";
    const matchesLogin = requestLoginMatcher(identity?.loginPattern ?? exactLoginPattern(name));
    const requestTimes = Array.isArray(requestEvents)
      ? requestEvents.flatMap((event: unknown): string[] => {
        if (typeof event !== "object" || event === null) return [];
        const { reviewer, createdAt } = event as Record<string, unknown>;
        return typeof reviewer === "string" && matchesLogin(reviewer) && typeof createdAt === "string" ? [createdAt] : [];
      }).sort()
      : [];
    const requestAt = requestTimes.at(-1) ?? (typeof state["stall_requested_at"] === "string" ? state["stall_requested_at"] : headAt);
    const active = pending !== undefined || member?.roundCheck?.state === "pending" || requested || member?.eventRun?.state === "in-flight" || obligation?.state === "in-flight";
    // A declared bot or the bounded-policy request lane needs a recorded
    // request to justify waiting when it has no review check of its own.
    const requestDriven = identity?.wake !== "event" && patterns.length === 0 &&
      (identity?.kind === "bot" || (identity?.kind === undefined && identity?.boundedPolicyExempt === true));
    if (requestDriven && !active && Array.isArray(requestedLogins) &&
        requestedLogins.every((login: unknown): boolean => typeof login === "string" && !matchesLogin(login))) {
      facts.push(`${name}: no request ever recorded, round owed`);
      if (obligation !== undefined && member === undefined) expiredMandatory = true;
      continue;
    }
    const laneStartedAt = member?.eventRun?.startedAt ?? pending?.startedAt;
    const anchor = laneStartedAt ?? (requested ? requestAt : headAt);
    const age = minutesSince(anchor, options.now);
    const remaining = age === undefined || age < 0 ? 0 : Math.ceil((active ? options.stallMinutes : grace) - age);
    if (active) {
      facts.push(`${name}: ${requested ? "request registered, round pending and still owed" : "check pending, round still owed"}`);
    } else if (!hasCheck &&
        member?.eventRun === undefined && (member === undefined || member.round === null)) {
      facts.push(`${name}: ${remaining > 0 ? "within enrolment grace" : age === undefined ? "enrolment time unavailable" : "never enrolled at head"}`);
    }
    const mayStillArrive = (active || !hasCheck) && remaining > 0;
    const mandatory = obligation !== undefined &&
      (member === undefined || pending !== undefined || member.roundCheck?.state === "pending" ||
        member.eventRun?.state === "in-flight");
    if (mayStillArrive) {
      waits.push(remaining);
      if (member !== undefined) availableQuorum += 1;
    } else if (mandatory) {
      expiredMandatory = true;
    }
  }
  const detail = facts.length === 0 ? "" : ` — reviewer evidence: ${facts.join(", ")}.`;
  const action = waits.length > 0 && !expiredMandatory && availableQuorum >= quorumDeficit
    ? `wait up to ${Math.min(...waits)} min for reviewer evidence, then recheck.`
    : "stop for the maintainer to restore a reviewer that can post the required round.";
  return { text: `${detail} Next action: ${action}`, detail, checkEvidence, checkPatterns };
}

/** `unapproved_approvers`' two message forms, one per CON-32(b) reading. */
function describeUnapproved(entry: UnapprovedApprover): string {
  return entry.reading === "con40-holistic-pass"
    ? `${entry.reviewer} (no APPROVE on its CON-40 holistic pass on \`opened\`)`
    : `${entry.reviewer} (no APPROVE at the current head)`;
}

/**
 * `is_delivery_pr`'s inputs, read the tolerant way the shell reads them
 * (`.author // ""`, `.labels // []`), for the reason set out in obligation (B)
 * at the top of this file: ABSENCE IS MEANINGFUL HERE and must mean "not a
 * delivery PR", never "unreadable".
 */
export function deliveryEvidence(state: Record<string, unknown>): {
  readonly author: string;
  readonly baseRef: string;
  readonly headRef: string;
  readonly defaultBranch: string;
  readonly labels: readonly string[];
} {
  const text = (key: string): string => {
    const value = state[key];
    return typeof value === "string" ? value : "";
  };
  const rawLabels = state["labels"];
  return {
    author: text("author"),
    baseRef: text("base_ref"),
    headRef: text("head_ref"),
    defaultBranch: text("default_branch"),
    // jq's `any(tostring == "...")` stringifies each element first, so a
    // non-string label is compared by its rendering rather than dropped.
    labels: Array.isArray(rawLabels) ? rawLabels.map(jqToString) : [],
  };
}

/**
 * `earlier_round_checks` -- the transport's earlier-head round-check runs
 * (option B of the 2026-09-29 ruling), read TOLERANTLY in the one direction
 * that is safe here: an entry that is not a well-formed run is DROPPED, which
 * can only ever mean "not counted". Absent, `null` or not an array reads as
 * none -- the head-only reading every older blob and replay already gets. It
 * is never a parse error: this is evidence that can only ADD a round, so its
 * absence is not a failure to read the pull request.
 */
export function earlierRoundChecks(state: Record<string, unknown>): EarlierHeadCheck[] {
  const raw = state["earlier_round_checks"];
  if (!Array.isArray(raw)) return [];
  const checks: EarlierHeadCheck[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const sha = record["sha"];
    const name = record["name"];
    const status = record["status"];
    const conclusion = record["conclusion"];
    if (typeof sha !== "string" || sha === "" || typeof name !== "string" || name === "") continue;
    // zheref/nen#546's producer evidence: read when well-formed, dropped
    // otherwise -- an absent field makes a constrained round UNVERIFIED.
    const appSlug = record["app_slug"];
    const appId = record["app_id"];
    const suiteId = record["check_suite_id"];
    const checkRunId = record["check_run_id"];
    checks.push({
      sha,
      name,
      status: typeof status === "string" ? status : null,
      conclusion: typeof conclusion === "string" ? conclusion : null,
      ...(typeof appSlug === "string" && appSlug !== "" ? { appSlug } : {}),
      ...(positiveId(appId) ? { appId } : {}),
      ...(positiveId(suiteId) ? { checkSuiteId: suiteId } : {}),
      ...(positiveId(checkRunId) ? { checkRunId } : {}),
    });
  }
  return checks;
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * `round_check_workflow_runs` -- the GitHub Actions run behind each check
 * suite a `workflow`-producer round check came from (zheref/nen#546), as
 * ../github/pr_state.ts looked it up. Read TOLERANTLY in the safe direction:
 * an entry that is not well-formed is DROPPED, and a check whose suite then
 * has no entry is UNVERIFIED -- owed, never counted. Absent reads as none.
 */
export function roundCheckWorkflowRuns(state: Record<string, unknown>): WorkflowRunEvidence[] {
  const raw = state["round_check_workflow_runs"];
  if (!Array.isArray(raw)) return [];
  const runs: WorkflowRunEvidence[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const suite = record["check_suite_id"];
    const runId = record["run_id"];
    const path = record["path"];
    const repository = record["repository"];
    const event = record["event"];
    if (!positiveId(suite) || typeof path !== "string" || path === "") continue;
    if (typeof repository !== "string" || repository === "" || typeof event !== "string" || event === "") continue;
    // Feitan F2 and F1 on #546: the pull requests the run names, and its job
    // ids. A malformed list reads as none -- unverified, never a match.
    const rawPulls = record["pull_requests"];
    const pullRequests = Array.isArray(rawPulls)
      ? rawPulls.flatMap((pull): RunPullRequest[] => {
          if (typeof pull !== "object" || pull === null) return [];
          const number = (pull as Record<string, unknown>)["number"];
          const baseRef = (pull as Record<string, unknown>)["base_ref"];
          return positiveId(number) && typeof baseRef === "string" && baseRef !== "" ? [{ number, baseRef }] : [];
        })
      : [];
    const rawJobs = record["job_ids"];
    const jobIds = Array.isArray(rawJobs) && rawJobs.every(positiveId) ? (rawJobs as number[]) : null;
    runs.push({ checkSuiteId: suite, runId: positiveId(runId) ? runId : null, path, repository, event, pullRequests, jobIds });
  }
  return runs;
}

/**
 * The pull request being judged, for a `workflow` producer's run binding
 * (Feitan F2 on #546): `pr_number` (written by ../github/pr_state.ts when a
 * workflow producer is declared) and `base_ref`. `null` when either is
 * unreadable, which leaves every workflow-producer round unverified.
 */
export function judgedPullRequest(state: Record<string, unknown>): RunPullRequest | null {
  const number = state["pr_number"];
  const baseRef = state["base_ref"];
  return positiveId(number) && typeof baseRef === "string" && baseRef !== "" ? { number, baseRef } : null;
}

/** The ONE mapping of a ParseError to a verdict -- obligation (A), discharged. */
function unreadable(error: ParseError): string {
  return (
    "not-ready: the PR state could not be read, so CON-32 cannot be judged " +
    `(${error.path}: ${error.message})`
  );
}

/**
 * One row's outcome, before it is laid into the table.
 *
 * `unevaluated` carries the MISSING FACT by name (zheref/nen#248): a row that
 * cannot be computed says what it would have needed, never a blanket "the gate
 * did not get that far" -- the gate always gets that far now.
 */
/** One row's outcome before it is laid into the table; exported for the fold's own tests. */
export type RowResult =
  | {
      readonly status: "ready";
      readonly note: string | null;
      readonly roundQuorum?: QuorumResult | undefined;
      readonly owedRounds?: readonly OwedRoundReport[];
      readonly aiPolicyQuorum?: AiPolicyQuorum;
      readonly versionCollision?: VersionCollisionLimb;
    }
  | {
      readonly status: "failed";
      readonly reason: string;
      readonly roundQuorum?: QuorumResult | undefined;
      readonly owedRounds?: readonly OwedRoundReport[];
      readonly aiPolicyQuorum?: AiPolicyQuorum;
      readonly versionCollision?: VersionCollisionLimb;
    }
  | { readonly status: "unevaluated"; readonly missing: string; readonly versionCollision?: VersionCollisionLimb };

const passed = (note: string | null = null, roundQuorum?: QuorumResult): RowResult => ({
  status: "ready",
  note,
  roundQuorum,
});
const failed = (reason: string, roundQuorum?: QuorumResult): RowResult => ({
  status: "failed",
  reason,
  roundQuorum,
});
const unknown = (missing: string): RowResult => ({ status: "unevaluated", missing });

/**
 * Lay the six row outcomes into the published table, in evaluation order.
 *
 * Only a `ready` row carries a `note`, only a `failed` row carries a `reason`,
 * and only an `unevaluated` row carries `missing` -- a reason attached to a row
 * that did not fail is the "plausible, wrong" output class bankai-core#639/#698
 * were both about, and the same holds for a note on a row that did not pass.
 */
function table(rows: Readonly<Record<ConjunctId, RowResult>>): readonly Conjunct[] {
  return CONJUNCTS.map((spec, index): Conjunct => {
    const row = rows[spec.id];
    const quorum = row.status === "unevaluated" ? undefined : row.roundQuorum;
    return {
      ...spec,
      order: index + 1,
      status: row.status,
      reason: row.status === "failed" ? row.reason : null,
      note: row.status === "ready" ? row.note : null,
      missing: row.status === "unevaluated" ? row.missing : null,
      // Spread, never `roundQuorum: undefined`: the key must be ABSENT on
      // every row that carries no quorum, so a repository that declares none
      // serialises exactly as it did before the field existed.
      ...(quorum === undefined ? {} : { roundQuorum: quorum }),
      ...(row.status === "unevaluated" || row.owedRounds === undefined ? {} : { owedRounds: row.owedRounds }),
      ...(row.status === "unevaluated" || row.aiPolicyQuorum === undefined ? {} : { aiPolicyQuorum: row.aiPolicyQuorum }),
      // zheref/nen#663: ABSENT unless the repository opted in.
      ...(row.versionCollision === undefined ? {} : { versionCollision: row.versionCollision }),
    };
  });
}

/**
 * Fold the version-collision limb into the CON-32(a) row (zheref/nen#663),
 * the way `round_quorum` folds into row 4: the contract publishes exactly six
 * rows, so the limb is part of row 2 rather than a seventh. A collision FAILS
 * the row, naming the version and every conflicting pull request; an unknown
 * makes an otherwise green row UNKNOWN, naming the missing evidence -- never
 * ready. On a row that already failed or is unknown, the limb's clause is
 * appended, so the row's own opening (the line a caller quotes) is unchanged.
 */
export function foldVersionCollision(row: RowResult, result: VersionCollisionResult | undefined): RowResult {
  if (result === undefined) return row;
  const versionCollision: VersionCollisionLimb = {
    status: result.status,
    line: result.line,
    proposedVersion: result.proposedVersion,
    collisions: result.collisions,
    missing: result.missing,
  };
  // A green row's own note (an honoured exclusion, a skip admitted beside a
  // SUCCESS) is carried into the text that replaces it, never dropped.
  const carried = row.status === "ready" && row.note !== null ? ` — the checks themselves are green: ${row.note}` : "";
  if (result.status === "collision") {
    const clause = `version collision (CON-32a, zheref/nen#663): ${result.line}`;
    if (row.status === "ready") return { status: "failed", reason: `not-ready: ${clause}${carried}`, versionCollision };
    if (row.status === "failed") return { ...row, reason: `${row.reason} — and ${clause}`, versionCollision };
    return { status: "failed", reason: `not-ready: ${clause} — and the checks could not be judged: ${row.missing}`, versionCollision };
  }
  if (result.status === "unknown") {
    const clause = `the version collision could not be judged (zheref/nen#663): ${result.missing.join("; ")}`;
    if (row.status === "ready") return { status: "unevaluated", missing: `${clause}${carried}`, versionCollision };
    if (row.status === "failed") return { ...row, reason: `${row.reason} — and ${clause}`, versionCollision };
    return { status: "unevaluated", missing: `${row.missing}; and ${clause}`, versionCollision };
  }
  return { ...row, versionCollision };
}

/**
 * The whole table with EVERY row unknown for one named reason -- the shape an
 * unevaluated report publishes when GitHub could not be read at all. Not one row
 * is `ready`: nothing about the pull request was established, and a table with
 * green rows in it would be a claim about evidence nobody read.
 */
export function unknownTable(missing: string): readonly Conjunct[] {
  const rows = Object.fromEntries(
    CONJUNCTS.map((spec): [ConjunctId, RowResult] => [spec.id, unknown(missing)]),
  ) as Record<ConjunctId, RowResult>;
  return table(rows);
}

/**
 * The whole gate. Reads the combined PR-state object, returns the exact line the
 * shell would print, whether it means ready, and the conjunct table.
 *
 * NEVER PARTIALLY READY -- the whole conjunction, same stance CON-32 itself
 * takes -- and the LINE is always the FIRST failing row's reason, so a caller
 * quoting it quotes exactly what it quoted before. What changed (zheref/nen#248)
 * is that the walk no longer stops there: EVERY row is evaluated and reported,
 * because a first failure on an ignorable check hid two real unresolved threads
 * on zheref/nen#247, and "the gate did not look" threw away facts that were
 * cheap to read and that decide what the author must do next. No row's
 * criterion moved; each is the same predicate on the same evidence, now asked
 * whether or not an earlier one failed.
 */
export function evaluateReady(
  identities: GateIdentities,
  raw: unknown,
  options: EvaluateOptions,
): ReadyEvaluation {
  const state: Record<string, unknown> =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const mergeable = jqRaw(state["mergeable"]);
  const head = jqRaw(state["head_sha"]);
  // A head is KNOWN only when the state carries one as a non-empty string. The
  // transport writes `""` when GitHub answered no `headRefOid`, and a hand-built
  // blob may omit it; either way the three CON-32(b) rows would be comparing
  // rounds against `""` or the four characters `null`, and "no round at a head
  // nobody read" is not a finding about the reviewer (zheref/nen#248).
  const headKnown = typeof state["head_sha"] === "string" && state["head_sha"] !== "";
  const unresolved = jqRaw(state["unresolved_threads"]);
  // `.exclude_run_id // empty` -- absent, null and false all yield "".
  const excludeRunValue = state["exclude_run_id"];
  const excludeRun =
    excludeRunValue === undefined || excludeRunValue === null || excludeRunValue === false
      ? ""
      : jqRaw(excludeRunValue);

  // Parsed here, ahead of `context`, so an unmatched `--exclude-check <name>`
  // (zheref/nen#216 follow-up) can ride in `context.warnings` from the start --
  // never a silent no-op. Reused verbatim by the CON-32(a) checks-green
  // conjunct further down; not reparsed there.
  const rawChecks = jqAlternative(state["checks"], []);
  const parsedChecks = parseCheckRollup(rawChecks, "$.checks");
  const checksExcludedByRun = parsedChecks.ok
    ? excludeCheckRun(parsedChecks.value, excludeRun)
    : [];
  // `checks.excluded` (zheref/nen#249): the file's declared exclusions,
  // resolved to concrete labels against the SAME post-run set `--exclude-check`
  // is matched against, and dated against `now`. The honoured labels join the
  // flag's names in ONE `excludeCheckNames` pass below; an expired one is
  // counted as an ordinary check and named, never quietly dropped or kept.
  const required = requiredChecks(state, parsedChecks.ok ? parsedChecks.value : [], head, excludeRun);
  // Give the same policy exclusions a label to match when a required context
  // has no check job in the rollup.
  const requiredLabels: RollupEntry[] = required.failures.map(({ name }) => ({
    kind: "check_run", name, status: null, conclusion: null, startedAt: null, completedAt: null, detailsUrl: null,
  }));
  const declared = resolveDeclaredExclusions(
    identities.excludedChecks ?? [],
    [...checksExcludedByRun, ...requiredLabels],
    options.now,
  );
  const excludeCheckWarnings: readonly string[] = [
    ...(parsedChecks.ok
      ? unmatchedExcludeCheckNames([...checksExcludedByRun, ...requiredLabels], options.excludeCheckNames).map(
          (name): string => `--exclude-check '${name}' matched no check in the rollup`,
        )
      : []),
    ...declared.outcomes.flatMap((outcome): string[] =>
      declarationWarnings(outcome, options.declaredExclusionsSource ?? `${identities.path} checks.excluded`, options.now),
    ),
  ];
  const excludedNames: readonly string[] = [
    ...options.excludeCheckNames,
    ...declared.labels.filter((label): boolean => !options.excludeCheckNames.includes(label)),
  ];

  const requiredFailures = required.failures.map(({ name, conclusion }) => ({
    name, conclusion, excluded: excludedNames.includes(name),
  }));

  // PORT CHANGE (§3): the shell's `// "sasuke,tenma,copilot"` default is the
  // FILE's `base_reviewers`. Reachable only for a hand-built blob -- the
  // transport always states the set -- but a default that named three personas
  // is exactly the literal §3 is about.
  const reviewers = normalizeReviewers(
    jqRaw(jqAlternative(state["reviewers"], identities.baseReviewers.join(","))),
  );
  const policyText = jqRaw(jqAlternative(state["round_policy"], options.roundPolicyDefault));
  // The shell does NOT re-validate the policy here -- `main` already did, and a
  // state blob carrying something else (a bats case, a hand-built caller) simply
  // fails every `= "bounded"` comparison and behaves as `strict`. Transcribed:
  // anything that is not exactly `bounded` is strict.
  const policy: RoundPolicy = policyText === "bounded" ? "bounded" : "strict";

  // Approvers: the file's `default_approvers` always, in the order the reviewer
  // set names them; a reviewer marked `approves_when_posted_at_head` ONLY once
  // it has POSTED a review at head (a silent completed review check is its
  // "nothing to say", and a reviewer that said nothing is not an approver).
  //
  // The shell builds this with `grep -Ex 'sasuke|tenma' ... || true`, and the
  // `|| true` is not decoration: under `pipefail` a grep that matches NOTHING
  // exits 1 and aborts the whole script under `set -e`, printing NO VERDICT at
  // all and breaking --verdict's contract. Reachable the moment the reviewer set
  // is caller-configurable -- `--reviewers copilot,bisky` names neither approver
  // (Cursor Bugbot + Sasuke, bankai-core#577). An EMPTY approver set makes the
  // approve predicate vacuous, which is correct: owed rounds are still enforced
  // by pendingRounds().
  const approverList = identities.approvalPolicy === "merge-is-approval"
    ? [...identities.defaultApprovers]
    : reviewers.filter((name): boolean => identities.defaultApprovers.includes(name));
  let approversCsv = approverList.join(",");

  // The shell reaches `.reviews` here through a tolerant `jq -e` whose failure
  // simply reads as "no conditional-approver round at head" -- reproduced
  // exactly: a reviews array this port cannot parse does not enrol the
  // reviewer here. The parse error itself is reported on the rounds-owed row
  // below, exactly where the short-circuiting gate used to report it.
  const parsedReviews = parseReviews(state["reviews"]);
  for (const name of reviewers) {
    const identity = identities.reviewer(name);
    if (identity?.approvesWhenPostedAtHead !== true) continue;
    if (approverList.includes(name)) continue;
    // PORT CORRECTION, the same one ./predicates.ts records for its approver
    // test: the shell matches the name RAW (`test($name; "i")`) and defends it
    // with "the approver set is only ever sasuke/tenma/bisky, each of which
    // matches its own login". That defence is a statement about ONE
    // repository's names and stops being true the moment the names are data, so
    // the enrolment reads the DECLARED login pattern -- which for a file whose
    // reviewer names equal their login patterns is the identical test.
    const postedAtHead =
      parsedReviews.ok &&
      parsedReviews.value.some(
        (review): boolean =>
          identity.loginPattern.test(review.author) && review.commitId === head,
      );
    if (postedAtHead) {
      approversCsv = `${approversCsv},${name}`;
      if (identities.approvalPolicy === "merge-is-approval") approverList.push(name);
    }
  }
  // `split(",") | map(select(length > 0))` -- the shell's own approver-list
  // handling, empties dropped and whitespace KEPT. Never trimmed here: trimming
  // would make the gate MORE PERMISSIVE than the shell (see shellApproverNames
  // in ./predicates.ts).
  const approvers = identities.approvalPolicy === "merge-is-approval"
    ? approverList : approversCsv.split(",").filter((name): boolean => name.length > 0);

  // CON-40 delivery-PR carve-out (bankai-core#720). Computed ONCE and threaded
  // into BOTH CON-32(b) limbs; every other predicate is untouched by it.
  const delivery = isDeliveryPr(identities, deliveryEvidence(state));

  const humanApprover = identities.approvalPolicy === "merge-is-approval"
    ? identities.reviewer(identities.defaultApprovers[0] ?? "") : undefined;
  const humanOwnPr = humanApprover?.kind === "human" &&
    typeof state["author"] === "string" && humanApprover.loginPattern.test(state["author"]) &&
    state["author_type"] === "User";
  const humanMergeNote = humanOwnPr
    ? `the merge decision remains with ${humanApprover.name} (${state["author"]}); no human approval is inferred and no merge has occurred; this does not authorize an agent merge`
    : null;
  const reviewApprovers = humanOwnPr
    ? approvers.filter((name) => name !== humanApprover.name) : approvers;

  const approvalNote =
    identities.approvalPolicy === "review-round-only" && approversCsv === ""
      ? "satisfied by approval_policy 'review-round-only': configured reviewer rounds are still required at the current head, but no separate APPROVED review is required; human merge authority remains separate"
      : null;

  // ── row 1: mergeable (CON-42/1) ─────────────────────────────────────────
  //
  // A DRAFT IS NEVER READY (zheref/nen#331, the maintainer's ruling of
  // 2026-10-02). GitHub answers MERGEABLE for a conflict-free draft, yet a draft
  // cannot be merged until it is marked ready for review, so it fails this row
  // under its own reason. `is_draft` is read as `=== true`: GitHub's GraphQL
  // always answers the field, and a hand-built state that omits it predates it.
  const mergeableRow: RowResult =
    state["is_draft"] === true
      ? failed(
          "not-ready: the PR is a DRAFT (CON-42/1) — a draft cannot be merged; mark it ready for review first",
        )
      : mergeable === "MERGEABLE"
        ? passed()
        : failed(`not-ready: mergeable=${mergeable} (expected MERGEABLE — CON-42/1's added predicate)`);

  // ── row 2: checks green (CON-32(a)) ─────────────────────────────────────
  let reviewerAction: ReviewerAction | undefined;
  const checksRow = ((): RowResult => {
    // `.checks // []`: GitHub answers `statusCheckRollup: null` on a PR with no
    // runs -- the very state bankai-core#671 is about -- and that null reaching
    // `map(select(...))` aborted the whole script and emitted NO verdict,
    // breaking --verdict's always-print contract (Copilot, BC-PR-#745).
    if (!parsedChecks.ok) return failed(unreadable(parsedChecks.error));
    const checksExcluded = excludeCheckNames(checksExcludedByRun, excludedNames);
    const requiredBlockers = requiredFailures.filter((failure) => !failure.excluded);
    if (requiredBlockers.length > 0) {
      const unlinked = required.unlinkedWorkflows ?? [];
      return failed("not-ready: required checks are not all green (CON-32a) — " +
        requiredBlockers.map(({ name, conclusion }) => `${name} (${conclusion})`).join(", ") +
        (unlinked.length === 0 || !requiredBlockers.some((check) => check.conclusion === "MISSING") ? "" :
          `; failed head workflows with unconfirmed context links: ${unlinked.map(({ name, conclusion }) => `${name} (${conclusion})`).join(", ")}`));

    }
    if (required.unread !== undefined) return unknown(required.unread);
    // A green row still names what it admitted without a build (zheref/nen#331),
    // and what a DECLARATION dropped from it, with the ruling's reason
    // (zheref/nen#249): an exclusion never widens the verdict silently.
    const latest = latestChecks(checksExcluded, "judge-latest");
    const unchecked = uncheckedChecks(latest);
    const undetermined = latest.filter(readinessUndetermined);
    if (undetermined.length > 0) {
      const names = undetermined.map((entry): string =>
        `${entry.kind === "check_run" ? entry.name ?? "unnamed check" : entry.context ?? "unnamed check"} (${entry.kind === "check_run" ? entry.title ?? entry.name ?? "verdict did not report" : "verdict did not report"})`,
      );
      const notGreen = cancelledLatestReport(latest);
      return unknown(
        `readiness undetermined: ${names.join(", ")}` +
        (notGreen.cancelled.length === 0 ? "" : `; cancelled (no verdict): ${notGreen.cancelled.join(", ")}`) +
        (notGreen.failing.length === 0 ? "" : `; failing: ${notGreen.failing.join(", ")}`),
      );
    }
    if (checksAllGreen(checksExcluded)) {
      const notes = [
        ...(unchecked.length === 0
          ? []
          : [`admitted beside a SUCCESS, not verified: ${unchecked.join(", ")}`]),
        ...declared.outcomes
          .filter((outcome): boolean => outcome.status === "honoured" && outcome.matched.length > 0)
          .map(declarationNotice),
      ];
      return passed(notes.length === 0 ? null : notes.join("; "));
    }
    // AN EMPTY ROLLUP IS NOT A RED ROLLUP (bankai-core#671). `checksAllGreen`
    // opens with a non-empty test, so "no checks at all" and "a check failed"
    // both arrive here -- and used to leave through ONE string that named both.
    // They are different findings whose remedies do not overlap: a red check
    // wants a FIX, an empty rollup wants a RE-FIRE (or an `update-branch` on a
    // stale head) and never improves by waiting. BC-PR-#660 and BC-PR-#610 each
    // sat 11 hours on a `startup_failure` -- no job, no log, no annotation, no
    // check run -- reading exactly like a PR whose CI had merely not started.
    if (checksExcluded.length === 0) {
      // ...and "nothing ever reported" is not "the only thing that reported was
      // the run we were asked to ignore". The second is an artifact of the
      // CON-36 clause-3 self-check asking the gate from INSIDE its own job, and
      // telling that agent its CI is dead when it is the one running is worse
      // than useless -- it is the exact wrong remedy.
      if (excludeRun !== "" && parsedChecks.value.length > 0) {
        return failed(
          `not-ready: NO checks remain after excluding run ${excludeRun} (CON-32a) — the rollup ` +
            "held only the excluded run, so the gate has no evidence to judge. This is an ABSENT " +
            "verdict, not a red one; ask again once a check outside that run reports.",
        );
      }
      // `--exclude-check <name>` (zheref/hatsu#81): a rollup that reported
      // SOMETHING, but only the name(s) the caller asked to ignore, is the same
      // "absent evidence" finding excludeRun's branch just above answers --
      // never `ready`, on the same reasoning: a consumer excluding its OWN
      // readiness check's prior report must not read a false READY off a
      // rollup that, once that name is dropped, has nothing left to judge.
      // A declared exclusion (zheref/nen#249) that dropped everything is the
      // same finding, and its names join the list.
      if (excludedNames.length > 0 && checksExcludedByRun.length > 0) {
        return failed(
          "not-ready: no checks reported (after excluding: " +
            `${excludedNames.join(", ")}) (CON-32a) — the rollup held only the ` +
            "excluded name(s), so the gate has no evidence to judge. This is an ABSENT verdict, " +
            "not a red one; ask again once a check outside that exclusion reports.",
        );
      }
      // ADOPTION DIVERGENCE (3) in the file header, and the ONLY reason string
      // that is not byte-identical. The shell's text ends the second sentence
      // with the citation `(bankai-core#671)` -- the incident that records why
      // an empty rollup and a red one are different findings, and the reference
      // a reader chasing this message wants. §3 forbids the binary from
      // carrying that repository's NAME in a shipped string, and the purity
      // sweep fails the build on it, so the citation lives here, in the comment
      // BC-IS-#737 wants it in, and the emitted sentence stops at the full stop.
      // Nothing else about the string moves, and the difference cannot change a
      // verdict: it is the same branch, on the same evidence, for the same
      // reason.
      return failed(
        "not-ready: NO checks reported at head (CON-32a) — an EMPTY rollup, not a red one. " +
          "Either CI has not started yet, or its run concluded startup_failure and no check will " +
          "ever attach. Tell them apart with: gh run list --branch <head-branch> " +
          "--limit 5 --json conclusion,path,headSha",
      );
    }
    // Each callee gets exactly the shape its own contract documents (Copilot,
    // BC-PR-#742): checksAllGreen reduces INTERNALLY -- that is its contract,
    // relied on by its other callers -- while cancelledLatestReport REQUIRES
    // pre-reduced input. Reducing here, inside the failure branch, also keeps
    // the common green path one pass cheaper.
    const report = cancelledLatestReport(latest);
    const cancelledList = report.cancelled.join(", ");
    const failingList = latest.filter((entry) => cancelledLatestReport([entry]).failing.length > 0).map((entry) => `${rollupEntryLabel(entry) ?? "unnamed check"} (${rollupEntryStatus(entry) ?? "PENDING"})`).join(", ");
    const pending = latest.filter((entry) => !checkAdmissible(entry) && (rollupEntryStatus(entry) === null || ["PENDING", "EXPECTED"].includes(rollupEntryStatus(entry) ?? ""))).map((entry) => `${entry.kind === "check_run" ? entry.name ?? "unnamed check" : entry.context ?? "unnamed check"} (${rollupEntryStatus(entry) ?? "PENDING"})`);
    const pendingNote = pending.length === 0 ? "" : `; pending: ${pending.join(", ")}`;
    if (cancelledList !== "") {
      return failed(
        "not-ready: required checks are not all green (CON-32a) — latest run CANCELLED, no " +
          `verdict (needs a re-run, not a fix): ${cancelledList}` +
          (failingList === "" ? "" : `; failing: ${failingList}`) + pendingNote,
      );
    }
    // EVERY CHECK SKIPPED OR NEUTRAL (zheref/nen#331): nothing failed, and
    // nothing ran either. Its own reason, because the remedy is to make a build
    // run (or wait for the one that should), never to fix a failure.
    if (unchecked.length > 0 && unchecked.length === latest.length) {
      return failed(
        "not-ready: no check SUCCEEDED at head (CON-32a) — every latest check was skipped or " +
          `neutral, so nothing was verified: ${unchecked.join(", ")}. A skip is admitted only ` +
          "beside a SUCCESS.",
      );
    }
    return failed("not-ready: required checks reported but are not all green (CON-32a)" +
      (failingList === "" ? "" : ` — failing: ${failingList}`) + pendingNote);
  })();

  // ── row 6: zero unresolved threads (CON-32(d)) ──────────────────────────
  //
  // `${unresolved:-1}` -- an empty value is 1, i.e. not-ready. "Cannot confirm
  // zero" is never "zero" at CON-32(d)'s boundary. Computed on its own, from its
  // own field: nothing it reads depends on any other row, which is exactly why
  // a red check hiding it (zheref/nen#248) was a reporting defect and not a
  // dependency.
  const threadsRow: RowResult =
    (unresolved === "" ? "1" : unresolved) !== "0"
      ? failed(`not-ready: ${unresolved} unresolved review thread(s) (CON-32d)`)
      : passed();

  // ── CON-30's dependency-author carve-out (zheref/nen#18) ─────────────────
  //
  // ADOPTION DIVERGENCE (7): a branch bankai-core's `evaluate_ready` does not
  // have. It is recorded here rather than folded in silently, because this file
  // carries the original's logic unchanged and every departure is named.
  //
  // WHY IT IS THE DECIDER'S AND NOT CONFIGURATION'S. CON-30: "CON-32's decider
  // therefore carries the carve-out itself rather than leaving it to
  // configuration." The alternative is every caller re-deriving the exemption
  // from its own copy of a rule -- which is how two callers come to disagree
  // about whether a dependency PR is ready, on the same evidence.
  //
  // WHAT IT CLEARS, and what it does not: the three CON-32(b) rows -- the stall
  // bound, the owed round, and the approve limb. Those are the rows a review
  // shim's `success` contexts are STANDING IN FOR, and they are the only ones.
  // A dependency bot's pull request is never exempted from having checks -- an
  // empty rollup still fails row 2 above, and a red one still fails it -- and
  // CON-32(d)'s unresolved-thread row is untouched: a human who did open a
  // thread on a dependency PR is owed an answer, carve-out or not. Since every
  // row is evaluated (zheref/nen#248), the carve-out is read whenever the
  // rollup is readable rather than only once row 2 passed: it is a fact about
  // the named contexts, and a red check elsewhere does not change it.
  //
  // The rollup it reads is the UN-excluded one, for the same reason
  // `pending_rounds` reads it: `--exclude-run` is a CON-32(a) carve-out for the
  // asking job's own check and was never scoped to change which reviewers owe a
  // round -- nor, therefore, what stands in for one.
  const carveOut =
    parsedChecks.ok &&
    dependabotCarveOutSatisfied(identities, deliveryEvidence(state).author, parsedChecks.value);

  // ── rows 3, 4, 5: CON-32(b) ─────────────────────────────────────────────
  let stalledRow: RowResult;
  let owedRow: RowResult;
  let roundCounts: RoundCounts | undefined;
  let approvalsRow: RowResult;

  const approvalsFrom = (reviews: Parameters<typeof reviewsAllApprovedAtHead>[1]): RowResult => {
    // An EMPTY approver set makes this predicate vacuous BY DESIGN: the caller
    // configured a reviewer set with no approving reviewer in it, so there is
    // no approval to require. Owed rounds are still enforced on row 4. The
    // shell has to guard the call explicitly because its `${2:-sasuke,tenma}`
    // default substitutes on an EMPTY argument as well as an absent one -- and
    // would therefore demand exactly the approvals the caller excluded; here
    // "omitted" and "empty" are different values and the guard is the empty
    // array itself.
    if (
      reviewApprovers.length === 0 ||
      reviewsAllApprovedAtHead(identities, reviews, head, reviewApprovers, delivery)
    ) {
      return passed(humanMergeNote ?? approvalNote);
    }
    // NAME the approver(s) actually failing, with the reading applied to each,
    // rather than asserting which one it must be. On a delivery PR the old
    // message blamed the CON-40 pair's holistic pass unconditionally, while a
    // conditional approver -- in `approvers` whenever it has posted at head,
    // and NOT carved out -- could be the real and only failure (Cursor Bugbot,
    // BC-PR-#773). The verdict was right and the reason pointed at the wrong
    // reviewer, which is the "plausible, wrong" class bankai-core#639 and #698
    // were both about.
    const unapproved = unapprovedApprovers(identities, reviews, head, reviewApprovers, delivery)
      .map(describeUnapproved)
      .join(";");
    if (unapproved !== "") {
      return failed(
        `not-ready: not every approving reviewer's latest round is an APPROVE (CON-32b): ${unapproved}`,
      );
    }
    // Unreachable in practice -- the two predicates share their per-approver
    // test -- but a disagreement must degrade to the plain message, never to an
    // empty one that names nobody.
    return failed(
      `not-ready: not every approving reviewer's latest round is an APPROVE (CON-32b: ${approversCsv})`,
    );
  };

  if (!parsedChecks.ok) {
    // The review-check half of an owed round and the carve-out are both read
    // off the rollup, so with the rollup unreadable neither can be judged. Row 2
    // already carries the parse error; these three rows name it rather than
    // guess a pass or manufacture a second failure.
    const missing =
      "the check rollup could not be read (row 2 carries the parse error), so neither a " +
      "reviewer's review check nor CON-30's carve-out can be read";
    stalledRow = unknown(missing);
    owedRow = unknown(missing);
    approvalsRow = unknown(missing);
  } else if (!headKnown) {
    // BEFORE the carve-out, not after it (Copilot's review of zheref/nen#255):
    // the carve-out needs no head of its own, so placed first it marked these
    // rows ready on a head nobody read, and a verdict could come out `ready`
    // with no judged commit at all. A readiness verdict is always ABOUT a
    // commit; with none read, these rows are unknown and the verdict cannot
    // be ready.
    const missing =
      "no head SHA was read for this pull request, so no review round can be placed at the " +
      "current head";
    stalledRow = unknown(missing);
    owedRow = unknown(missing);
    approvalsRow = unknown(missing);
  } else if (carveOut) {
    const contexts = identities.dependabotCarveOut?.satisfiedByContext.join(", ") ?? "";
    const note =
      `satisfied by dependabot_carve_out: the author matches the declared pattern and ` +
      `every named context reported green (${contexts})`;
    stalledRow = passed(note);
    owedRow = passed(note);
    approvalsRow = passed(approvalNote === null ? note : `${note}; ${approvalNote}`);
  } else if (!parsedReviews.ok) {
    // pending_rounds is handed `{review_requests, checks, reviews}` from the RAW
    // state, and reviews are read first -- so an unreadable reviews array is the
    // rounds-owed row's own failure (obligation (A): a ParseError is not-ready,
    // loudly), exactly where the short-circuiting gate reported it.
    owedRow = failed(unreadable(parsedReviews.error));
    const missing = "the reviews could not be read (row 4 carries the parse error)";
    stalledRow = unknown(missing);
    approvalsRow = unknown(missing);
  } else {
    approvalsRow = approvalsFrom(parsedReviews.value);
    const parsedRequests = parseReviewRequests(state["review_requests"]);
    if (!parsedRequests.ok) {
      owedRow = failed(unreadable(parsedRequests.error));
      stalledRow = unknown("the review requests could not be read (row 4 carries the parse error)");
    } else {
      // The UN-excluded rollup, transcribed deliberately: `--exclude-run` is a
      // CON-32(a) carve-out for the asking job's own check, and it was never
      // scoped to change which reviewers owe a round.
      const roundInputs = {
        reviewRequests: parsedRequests.value,
        checks: parsedChecks.value,
        reviews: parsedReviews.value,
        // Option B of the 2026-09-29 ruling: earlier-head round-check runs,
        // counted under `bounded` only (./predicates.ts's `reviewerRound`).
        earlierChecks: earlierRoundChecks(state),
        // zheref/nen#546: workflow-run evidence for declared workflow producers.
        workflowRuns: roundCheckWorkflowRuns(state),
        pullRequest: judgedPullRequest(state),
      };
      const owed = pendingRounds(identities, roundInputs, head, reviewers, policy, delivery);
      // `round_quorum` (maintainer rulings 2026-09-29 and 2026-10-04) --
      // ADOPTION DIVERGENCE (9) in the header. The quorum is judged on the
      // SAME row. Unmet, it fails the row even when nothing is owed. MET, it
      // FULFILS the owed rounds of its own UNAVAILABLE `any_of` members
      // (`quorumExcusedRounds`); a member still in flight at head, and a
      // non-member, are still owed. It is read from
      // the FILE, so it applies under `--reviewers` too -- the configured set
      // decides who is OWED, the quorum is the repository's declared rule on
      // who HAS reviewed -- and it is `null` on the `--reviewers`-only
      // identity path, which names no file.
      const quorum =
        roundQuorum(identities, roundInputs, head, policy, delivery) ?? undefined;
      const { owed: quorumOwed, excused } = quorumExcusedRounds(owed, quorum);
      const aiPolicy = options.aiReviewers ?? "required";
      const waivedBots = new Set(aiPolicy === "required" ? [] : (options.trustedBotReviewers ?? []).filter((name): boolean => identities.reviewer(name)?.kind === "bot"));
      const stillOwed = quorumOwed.filter((entry): boolean => !waivedBots.has(entry.reviewer));
      // Keep the raw quorum/counts intact. Only its bot contributions can be waived.
      // Every human/unknown member remains eligible AND binding in a mixed quorum.
      const bindingMembers = quorum?.members.filter((member): boolean => !waivedBots.has(member.reviewer));
      const policyQuorumMet = quorum !== undefined && bindingMembers !== undefined &&
        bindingMembers.filter((member): boolean => member.round !== null).length >= Math.min(quorum.minimum, bindingMembers.length);

      // zheref/nen#240: the round counts, read off the SAME inputs and the
      // SAME quorum this row was judged by, so the counts and the row cannot
      // disagree about who has a round or who the quorum covers.
      const minRounds = identities.minRounds ?? null;
      const maxRounds = identities.maxRounds ?? null;
      if (minRounds !== null || maxRounds !== null) {
        const counted = [...reviewers, ...(quorum?.anyOf ?? []).filter((name): boolean => !reviewers.includes(name))];
        const rawRequested = state["review_requested_logins"];
        const requestedLogins =
          Array.isArray(rawRequested) && rawRequested.every((login): boolean => typeof login === "string")
            ? (rawRequested as string[])
            : null;
        roundCounts = countRounds(
          reviewerRoundFacts(identities, roundInputs, head, counted, policy, delivery),
          requestedLogins,
          minRounds,
          maxRounds,
          quorum,
        );
      }
      const owedReason =
        stillOwed.length === 0
          ? null
          : "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): " +
            stillOwed.map((entry): string => describeOwedRound(identities, entry)).join(";") +
            pendingRequestReading(
              identities,
              stillOwed,
              state,
              quorum,
              // R4: "a round at ANY head" is asked under `bounded` whatever
              // --round-policy says, so an earlier-head round check counts,
              // as the reading's own words claim.
              reviewerRoundFacts(
                identities,
                roundInputs,
                head,
                stillOwed.map((entry): string => entry.reviewer),
                "bounded",
                delivery,
              ),
            );
      if (quorum === undefined || quorum.met || policyQuorumMet) {
        const excusedClause =
          excused.length === 0
            ? ""
            : "; excused by the met round quorum (ruling 2026-10-04): " +
              excused
                .map((entry): string => `${describeOwedRound(identities, entry).replace(/\)$/, "")}; covered by round quorum)`)
                .join(", ");
        owedRow =
          owedReason === null
            ? passed(quorum === undefined ? null : `${describeQuorum(quorum)}${excusedClause}`, quorum)
            : failed(owedReason, quorum);
      } else {
        // Both failures on one row, owed first: the line a caller quotes
        // keeps its existing opening for every PR the per-reviewer limb
        // already refused, and the quorum's clause follows rather than hides.
        owedRow = failed(
          owedReason === null
            ? `not-ready: ${describeQuorum(quorum)}`
            : `${owedReason} — and ${describeQuorum(quorum)}`,
          quorum,
        );
      }
      if (owedRow.status === "failed") {
        const missing = quorum === undefined || quorum.met || policyQuorumMet ? [] : (bindingMembers ?? quorum.members).filter((member) => member.round === null);
        const quorumDeficit = missing.length === 0 || quorum === undefined || bindingMembers === undefined
          ? 0
          : Math.min(quorum.minimum, bindingMembers.length) - bindingMembers.filter((member) => member.round !== null).length;
        reviewerAction = reviewNextAction(identities, stillOwed, missing, quorumDeficit, roundInputs, state, options);
        owedRow = failed((owedRow.reason ?? "not-ready") + reviewerAction.text, quorum);
      }
      const covered = new Set(excused.map((entry): string => entry.reviewer));
      const owedRounds = owed.map((entry): OwedRoundReport => {
        const kind = identities.reviewer(entry.reviewer)?.kind;
        return { ...entry, coveredByQuorum: covered.has(entry.reviewer), ...(kind === undefined ? {} : { kind }) };
      });
      if (owedRow.status !== "unevaluated") owedRow = {
        ...owedRow,
        ...(quorum === undefined || aiPolicy === "required" ? {} : { aiPolicyQuorum: {
          waivedReviewers: quorum.anyOf.filter((name): boolean => waivedBots.has(name)),
          bindingMinimum: Math.min(quorum.minimum, bindingMembers?.length ?? 0),
          bindingCount: bindingMembers?.filter((member): boolean => member.round !== null).length ?? 0,
          met: policyQuorumMet,
        } }),
        owedRounds: owedRounds.map((entry): OwedRoundReport => waivedBots.has(entry.reviewer) && aiPolicy !== "required"
          ? { ...entry, waivedByAiPolicy: aiPolicy } : entry),
        ...(aiPolicy === "required" ? {} : owedRow.status === "ready"
          ? { note: `${owedRow.note ?? "round obligations satisfied"}; aiReviewers ${aiPolicy} waives bot rounds: ${[...waivedBots].join(", ") || "(none)"}` }
          : { reason: `${owedRow.reason?.replace(" Next action:", `; aiReviewers ${aiPolicy} waives bot rounds: ${[...waivedBots].join(", ") || "(none)"}. Next action:`)}` }),
      };
      stalledRow = passed();
      for (const entry of owed) {
        const event = eventRoundFacts(identities.reviewer(entry.reviewer), roundInputs.reviews, roundInputs.checks, head, policy, delivery);
        if (event?.state !== "in-flight" || event.startedAt === null) continue;
        const age = minutesSince(event.startedAt, options.now);
        if (age !== undefined && age >= options.stallMinutes) {
          stalledRow = failed(`not-ready: ${entry.reviewer} event-run stalled — in flight for ${age} min without a posted review (CON-32b). Next action: inspect the running lane.`);
          break;
        }
      }
      const requestedAt = state["stall_requested_at"];
      const requestedAtText = typeof requestedAt === "string" ? requestedAt : "";
      // PORT CHANGE (§3): `entry.reviewer === "copilot"` -> the reviewer the FILE
      // marks `bounded_policy_exempt`. That flag already names, structurally, the
      // reviewer nothing re-requests after a final push -- which is precisely the
      // reviewer a PENDING request can go stale on.
      const stalled = owed.find(
        (entry): boolean =>
          entry.reason === "review-requested-not-yet-posted" &&
          identities.reviewer(entry.reviewer)?.boundedPolicyExempt === true &&
          identities.reviewer(entry.reviewer)?.wake !== "event",
      );
      if (stalled !== undefined && requestedAtText !== "") {
        // Under BOTH policies a pending request older than the stall bound is
        // reported as STALLED -- loud, never silently ready. `bounded` is not
        // "ignore that reviewer": a pending request is the one footprint an
        // un-posted round has, and it is honoured either way.
        const age = minutesSince(requestedAtText, options.now);
        // `>=`, NOT `>`. The bound is "STALL_MINUTES old OR MORE", so a request
        // that is EXACTLY that old is already stalled. The distinction is one
        // character and was invisible to both the port's first test suite and
        // tests/pr_ready_gate.bats itself -- neither exercised the boundary, both
        // sampled 90 minutes against a 30-minute bound and 10 minutes against the
        // same -- so a deliberate `>=` -> `>` mutation replayed GREEN through the
        // whole corpus. Found by sabotage, closed by the two boundary cases in
        // ./ready.test.ts ("the stall bound fires AT the boundary").
        if (age !== undefined && age >= options.stallMinutes) {
          stalledRow = failed(
            `not-ready: ${stalled.reviewer} round stalled — requested ${age} min ago and never posted ` +
              "(CON-32b). Next action: re-request it with a user token.",
          );
        }
      }
    }
  }

  const checkFacts = parsedChecks.ok ? ((): NonNullable<Conjunct["checks"]> => {
    const included = new Set(excludeCheckNames(checksExcludedByRun, excludedNames));
    const evidence = [...latestChecks([...included], "judge-latest"), ...latestChecks(parsedChecks.value.filter((entry) => !included.has(entry)), "judge-latest")];
    const rollupFacts = evidence.map((entry) => ({ name: rollupEntryLabel(entry) ?? "unnamed check", conclusion: rollupEntryStatus(entry) ?? "PENDING", excluded: !included.has(entry) }));
    return [...rollupFacts, ...requiredFailures.filter((failure) => !rollupFacts.some((fact) =>
      fact.name === failure.name && fact.conclusion === failure.conclusion && fact.excluded === failure.excluded))];
  })() : [];
  const conjuncts = table({
    mergeable: mergeableRow,
    "checks-green": foldVersionCollision(checksRow, options.versionCollision),
    "round-stalled": stalledRow,
    "rounds-owed": owedRow,
    "approvals-at-head": approvalsRow,
    "unresolved-threads": threadsRow,
  }).map((row): Conjunct => row.id === "checks-green" && (row.status !== "ready" || checkFacts.some((check) => check.excluded)) ? { ...row, checks: checkFacts } : row);
  const failing = conjuncts
    .filter((conjunct): boolean => conjunct.status === "failed")
    .map((conjunct): ConjunctId => conjunct.id);
  const firstFailed = conjuncts.find((conjunct): boolean => conjunct.status === "failed");
  const firstUnknown = conjuncts.find((conjunct): boolean => conjunct.status === "unevaluated");
  // READY IS EVERY ROW READY. An `unevaluated` row is never a pass, so a table
  // with no failure but an unknown row in it is still not-ready -- with a line
  // that names the row and the missing fact rather than borrowing another
  // row's sentence.
  const ready = firstFailed === undefined && firstUnknown === undefined;
  const checkBlockers = checkFacts.filter((check) => !check.excluded && !["SUCCESS", "SKIPPED", "NEUTRAL"].includes(check.conclusion));
  let checkAction = "";
  if (reviewerAction !== undefined && firstFailed?.id === "checks-green" && checksRow.status === "failed" &&
      firstFailed.reason === checksRow.reason && checkBlockers.length > 0) {
    const { detail, text, checkEvidence, checkPatterns } = reviewerAction;
    const matches = (a: { readonly name: string; readonly conclusion: string }, b: typeof a): boolean =>
      a.name === b.name && a.conclusion === b.conclusion;
    const allReviewerChecks = checkBlockers.every((check) =>
      checkEvidence.some((known) => matches(check, known)) ||
      (requiredFailures.some((requiredFailure) => matches(check, requiredFailure)) &&
        checkPatterns.some((pattern) => pattern.test(check.name))));
    if (allReviewerChecks) {
      const terminal = checkBlockers.some((check) => !["PENDING", "EXPECTED", "MISSING"].includes(check.conclusion));
      const reviewerTag = detail === "" && reviewers.length > 0 ? ` reviewer: ${reviewers.join(", ")}` : "";
      checkAction = terminal ? `${detail}${reviewerTag} Next action: stop for the maintainer to recover the failed reviewer check.` : text;
    }
  }
  const line = ready
    ? humanMergeNote === null ? "ready" : `ready for the human merge decision: ${humanMergeNote}`
    : firstFailed !== undefined
      ? (firstFailed.reason ?? "not-ready") + checkAction
      : `not-ready: ${firstUnknown?.clause ?? "CON-32"} could not be judged — ${firstUnknown?.missing ?? "a fact was missing"}`;

  return {
    ready,
    line,
    conjuncts,
    firstFailing: failing[0] ?? null,
    failing,
    context: {
      reviewers,
      approvers,
      approvalPolicy: identities.approvalPolicy,
      policy,
      headSha: head === "null" ? "" : head,
      deliveryPr: delivery,
      // Fired only where it actually cleared rows: with no head read, the
      // CON-32(b) rows are unknown and the carve-out cleared nothing.
      dependabotCarveOut: carveOut && headKnown,
      // Feitan F3 on #546: a workflow producer in force through the
      // trusts_pull_request_revision opt-in warns on every evaluation.
      warnings: [...excludeCheckWarnings, ...producerOptInWarnings(identities)],
      declaredExclusions: declared.outcomes,
      settlement: settlementOf(),
      ...(roundCounts === undefined ? {} : { roundCounts }),
      ...waitingOf(),
    },
  };

  // ABSENT rather than `[]` when nothing waits, so a context with no waiting
  // check is exactly the context it was before zheref/nen#224.
  function waitingOf(): { waitingChecks?: readonly RollupEntry[] } {
    if (!parsedChecks.ok) return {};
    const waiting = waitingCheckEntries(excludeCheckNames(checksExcludedByRun, excludedNames));
    return waiting.length === 0 ? {} : { waitingChecks: waiting };
  }

  function settlementOf(): Settlement {
    const settledSet = parsedChecks.ok ? excludeCheckNames(checksExcludedByRun, excludedNames) : null;
    // The same parses the CON-32(b) rows read: the UN-excluded rollup (a
    // round check is a reviewer's, not a CON-32(a) carve-out's) and the same
    // reviews and requests, with the same delivery carve-out.
    const requests = parseReviewRequests(state["review_requests"]);
    const rounds =
      headKnown && parsedReviews.ok && requests.ok && parsedChecks.ok
        ? roundsAtHead(
            identities,
            {
              reviewRequests: requests.value,
              checks: parsedChecks.value,
              reviews: parsedReviews.value,
              // Nobunaga N1 on #546: the same producer evidence the verdict
              // reads, or a workflow producer's round never settles here and
              // `watch until --until review-posted` never wakes for it.
              workflowRuns: roundCheckWorkflowRuns(state),
              pullRequest: judgedPullRequest(state),
            },
            head,
            reviewers,
            delivery,
          )
        : null;
    const requiredPending = requiredFailures.filter((check) =>
      !check.excluded && (check.conclusion === "PENDING" || check.conclusion === "MISSING")).map((check) => check.name);
    return {
      checksSettled: settledSet === null || required.unread !== undefined ? null : requiredPending.length === 0 && checksSettled(settledSet),
      pendingChecks: settledSet === null ? [] : [...new Set([...pendingCheckLabels(settledSet), ...requiredPending])],
      roundsAtHead: rounds,
    };
  }
}
