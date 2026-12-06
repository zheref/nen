// src/schema/gates.ts -- the REVIEWER IDENTITIES the readiness predicates are
// parameterised by, read from the TARGET repository's `nen/gates.json`.
//
// WHY THIS FILE EXISTS AT ALL. bankai-core's `cli/src/gates/predicates.ts`
// decides CON-32 readiness against identities written into the source: a
// `case "sasuke": return /^sasuke \/ audit$/i`, a
// `/(^|\/)roy-bankai(\[bot\])?$/`, a `labels.includes("bankai:epic")`, a
// `["sasuke", "tenma", "copilot"]`. Every one of those is a NAME, and the
// Akatsuki migration's §3 makes names data: "No binary may hard-code a persona,
// label, check name, or colour; they are read from the target repo's schemas."
// The predicate LOGIC is unchanged and must stay so -- each branch encodes a
// production incident and is byte-equivalent in behaviour when handed this
// repository's own identities -- but the VALUES those branches compare against
// now arrive from the repository being judged.
//
// WHAT THE FOUR STRUCTURAL DISTINCTIONS ARE. They are not new policy; they are
// the shell's own branches, named so a file can state which reviewer is which:
//
//   loginPattern          the login a reviewer's review is posted under.
//   reviewCheckPattern    that reviewer's REVIEW job in the check rollup -- the
//                         check a delivery-PR abstain reports through. It must
//                         be the review job specifically and never a name
//                         prefix, because a runner-probe check is green on every
//                         PR whether or not the review ever ran.
//   roundCheckPattern     for a reviewer whose CHECK IS THE ROUND: one that
//                         posts a review only when it has findings and otherwise
//                         concludes silently. Absent for a reviewer whose review
//                         is the evidence and whose check is only a proxy.
//   enrolmentCheckPattern presence of this check AT HEAD is the evidence that
//                         the reviewer is configured for THIS pull request.
//
// plus two flags:
//
//   boundedPolicyExempt   a reviewer that nothing re-requests after the final
//                         push, so under the bounded policy only a PENDING
//                         request owes a round.
//   deliveryHolisticPass  a reviewer that casts ONE holistic pass on `opened`
//                         and deliberately never re-casts, so an approval at
//                         head is unreachable by design on a delivery PR.
//   approvesWhenPostedAtHead
//                         a reviewer that is NOT in `default_approvers` but
//                         JOINS the approval set for one pull request once it
//                         has posted a review at that PR's current head.
//
// THE THIRD FLAG IS ../gates/ready.ts's, and it was added by the composition
// port (zheref/nen#2) rather than by the predicate port, because it is the one
// structural distinction `evaluate_ready` makes that no predicate needed. The
// shell builds its approver list as `grep -Ex 'sasuke|tenma'` over the reviewer
// set and then appends `bisky` -- and ONLY bisky -- when bisky has a review at
// head; a reviewer that said nothing is not an approver. Both names were
// literals. `default_approvers` already carries the first half; this flag is
// the second, and it must be STATED rather than inferred: "declares a
// round_check_pattern" would also select the other check-is-the-round reviewer,
// which the original never enrolled, and inferring it would silently ADD an
// approver the shell does not require -- a gate that reads not-ready where the
// original reads ready, or, with the inference pointed the other way, one that
// reads ready where the original does not. Neither is acceptable, so the file
// says which reviewer it means.
//
// It stays at `version: 1`. No repository ships `nen/gates.json` yet -- the
// schema is introduced by this migration and read only by builds that already
// understand the flag -- so the version's job (stopping an older nen from
// silently applying a SUBSET of a newer file's reviewer rules) has no older
// reader to protect against here. The first release that ships is the first
// version anyone can be behind.
//
// ── `round_quorum`, AND WHY IT DID NOT BUMP THE VERSION ────────────────────
//
// The maintainer's ruling of 2026-09-29, in their own words: "Copilot credits
// are exhausted. Expect Cursor instead. Let's make it canon on the repo so that
// we solve at least one round of reviews from both Copilot OR Cursor (or both)
// as applicable." Nothing above could say "at least one OF these reviewers":
// every reviewer is judged independently, so a file could either owe BOTH
// rounds (neither is exempt -- one exhausted reviewer then holds every pull
// request shut) or owe NEITHER unless requested or enrolled (both exempt -- a
// pull request nobody reviewed reads ready). `round_quorum` is the missing
// third shape:
//
//   "round_quorum": { "any_of": ["copilot", "bugbot"], "minimum": 1 }
//
// read by ../gates/predicates.ts's `roundQuorum` and enforced on the
// rounds-owed row by ../gates/ready.ts. ONE OBJECT, NOT A LIST OF GROUPS, and
// the choice is forward-compatible rather than final: the ruling names one
// group, and a later build that wants several can accept an ARRAY of these
// objects at the same key while still accepting every file written as one
// object today. The opposite order (a list now, "simplified" to an object
// later) would break every file that shipped in between.
//
// THE VERSION STAYS 1, DELIBERATELY, AND THE COST IS STATED. Every nen release
// before the one that ships this key reads a file carrying `round_quorum` by
// IGNORING it (verified live against v0.15.1, the pinned build, and against
// the v0.16.0 tag, whose source never names the key), i.e. it applies the
// per-reviewer declaration ALONE -- which is the
// "subset of a newer file's reviewer rules" the version exists to refuse. It is
// accepted here because (1) the maintainer required the declaration to stay
// VALID under the pinned v0.15.1, which a version bump would break outright for
// every consumer on that pin; (2) the subset an older reader applies is the
// declaration's own per-reviewer verdict -- never a reviewer excused that the
// file's per-reviewer rules owe. (Since the 2026-10-04 ruling, zheref/nen#361,
// a MET quorum also fulfils its own members' owed rounds; an older reader
// still owes them, which is STRICTER there, never wider);
// and (3) the file is written so that declaration is meaningful on its own
// (see this repository's own `nen/gates.json` `$comment`). What an older reader
// misses is exactly the quorum's floor -- "somebody reviewed". Making that
// omission LOUD on an older reader would take a schema version bump: a build
// that reads `version: 2`, and a file that states it, which every older pin
// then refuses outright. This build reads version 1 only, so that is not a
// file-side switch today; it is a maintainer call about the schema, not this
// loader's. (Superseded going forward, without a version bump, by the
// maintainer's 2026-10-03 ruling "Refuse unknown keys", zheref/nen#310: from
// the release that ships the known-key table below, a key a binary does not
// read fails its read. Releases before it still ignore what they do not know.)
//
// A REPOSITORY WITHOUT THE FILE GETS AN ERROR, NOT A DEFAULT SET. There is no
// built-in reviewer table, not even the one this code was ported from: a
// fallback would make `nen` judge readiness against another repository's
// reviewers while reporting success, which is the single most dangerous thing a
// readiness gate can do. See ./errors.ts.
//
// PATTERN CASE-SENSITIVITY IS PART OF THE DATA, and the asymmetry is
// load-bearing rather than untidy. In the system this was ported from, one
// reviewer's enrolment check is matched ANCHORED and CASE-SENSITIVELY (because a
// sibling probe job would otherwise enrol it) while another's is an UNANCHORED
// CASE-INSENSITIVE substring (because that check's name varies with the
// installation). "Tidying" either into the other's shape changes which reviewers
// a pull request is gated by -- so `ignoreCase` is per pattern, stated by the
// file, and never inferred.
//
// ── THE `.*` HAZARD, FOR ALL FIVE PATTERN FIELDS ────────────────────────────
//
// (zheref/nen#6 item 2, restated for every field rather than for
// `delivery.author_pattern` alone -- the narrow version of this note was the
// finding.) EVERY pattern here is applied with an UNANCHORED `.test(...)`, so it
// is a SUBSTRING test unless the file anchors it with `^`/`$`. An over-broad
// pattern therefore does not fail loudly; it silently WIDENS the gate, and each
// field widens it differently:
//
//   login_pattern            a login that should belong to one reviewer instead
//                            matches several, so a review by anyone whose login
//                            contains the fragment satisfies that reviewer's
//                            round and can join the approval set.
//   review_check_pattern     the reviewer's REVIEW job stops being the check a
//                            delivery-PR abstain reports through -- a green
//                            runner-probe job with a matching name stands in for
//                            a review that never ran.
//   round_check_pattern      an unrelated green check CLEARS a round nobody
//                            posted, which is the entire owed-round conjunct.
//   enrolment_check_pattern  the reviewer is enrolled on pull requests it was
//                            never configured for. This one narrows rather than
//                            widens -- more reviewers gate more PRs -- and it is
//                            listed all the same, because a gate that holds shut
//                            for a reason nobody configured is a gate people
//                            learn to route around.
//   delivery.author_pattern  every pull request reads as a delivery PR, so the
//                            CON-40 carve-out (which WIDENS by design) is
//                            available on pull requests it was never meant for.
//
// So: anchor patterns. `^name$` where a whole value is meant, `^prefix / job$`
// for a check name. The loader cannot decide this for a file -- an unanchored
// substring is exactly what one of the fixture reviewers' installation-varying
// check name requires -- so the file states it and this note says what is at
// stake. What the loader DOES refuse is the degenerate end of the same axis: a
// pattern that matches the empty string matches EVERYTHING, and ./pattern.ts
// carries that decision and its reasoning.
//
// ── AND THE PATTERNS ARE RUN AGAINST NETWORK-SOURCED STRINGS ────────────────
//
// Every one of the five is tested against a value GitHub hands back -- a PR
// author's login, a reviewer's login, a check-run name -- so a pattern that
// backtracks exponentially is a HANG in a readiness gate, not a slow read.
// ./pattern.ts is the guard, applied in `readPattern` below at the one seam
// where a gates-file pattern is compiled; its header carries the choice, the
// arithmetic that rules a length cap out, and what the guard does not claim.
// zheref/nen#8 item 3 and zheref/nen#6 item 2 are the same code path, filed
// twice from two different reviews, and both are answered there.

import { SchemaIdError } from "./schema-id.js";
import {
  describeValue,
  isRecord,
  requireArray,
  requireRecord,
  requireString,
  SchemaError,
} from "./errors.js";
import { patternHazard } from "./pattern.js";
import { GATES_FILE, readSchemaFile } from "./source.js";
import { VERSION } from "../version.js";

export interface ReviewerIdentity {
  readonly name: string;
  /** Explicit classification only; absence stays unknown. */
  readonly kind?: "bot" | "human";
  /** How the reviewer wakes; omitted hand-built identities retain request semantics. */
  readonly wake?: "request" | "event";
  readonly loginPattern: RegExp;
  readonly reviewCheckPattern: RegExp | null;
  readonly roundCheckPattern: RegExp | null;
  /**
   * WHO MAY PRODUCE the `round_check_pattern` check (zheref/nen#546): a
   * GitHub App, or a GitHub Actions workflow file in a named repository run
   * on named events. `null` (or absent, for a hand-built identity) is the
   * pre-#546 reading -- the name alone -- kept for every file that does not
   * declare one. See `readRoundCheckProducer` below.
   */
  readonly roundCheckProducer?: RoundCheckProducer | null;
  readonly enrolmentCheckPattern: RegExp | null;
  readonly boundedPolicyExempt: boolean;
  readonly deliveryHolisticPass: boolean;
  readonly approvesWhenPostedAtHead: boolean;
}

/**
 * A declared producer for a reviewer's round check (zheref/nen#546). The
 * evidence each is compared against is GitHub's own, never the check's name
 * or its details URL: the App that created the check suite (`app.slug`,
 * `app.id`) and, for `workflow`, the workflow run GitHub Actions attached to
 * that suite (its `path`, `repository.full_name` and `event`).
 */
export type RoundCheckProducer =
  | {
      readonly kind: "app";
      /** The GitHub App's slug, lower case, e.g. `cursor`. */
      readonly slug: string;
      /**
       * The App's numeric id -- REQUIRED (Feitan F4 on #546): a slug follows
       * the App's name and may be claimed again after a rename; an id does not.
       */
      readonly id: number;
    }
  | {
      readonly kind: "workflow";
      /** `.github/workflows/<file>.yml` -- the workflow file the run executed. */
      readonly path: string;
      /** `owner/name` -- the repository the run belongs to. */
      readonly repository: string;
      /** The triggering events a run may have (`pull_request_target`, ...). */
      readonly events: readonly string[];
      /**
       * The explicit opt-in that admits an event outside
       * DEFAULT_BRANCH_DEFINITION_EVENTS -- `pull_request_target` included
       * (Feitan F3, F7, F9 on #546). `false` unless the file writes `true`;
       * refused where it admits nothing, and every evaluation that reads it
       * warns.
       */
      readonly trustsPullRequestRevision: boolean;
    };

/**
 * The ONLY events a `workflow` producer is admitted on without an opt-in
 * (hanten round 2 on #546, Feitan F7 and F9): the ones on which GitHub runs
 * the workflow file as the DEFAULT BRANCH defines it. On every other event the
 * definition is a revision someone else chose -- the pull request's own
 * (`pull_request`, `push`, `merge_group`, `pull_request_review*`), an
 * actor-chosen ref (`workflow_dispatch`, `create`, `release`, `deployment*`),
 * or, for `pull_request_target`, the BASE the pull request names, which any
 * branch writer can point at a branch carrying a modified file. A run's
 * `pull_requests[]` cannot repair that: GitHub fills it from the head, not the
 * trigger, so a second pull request from the same head lists this one too. An
 * ALLOWLIST, so an event GitHub adds later is refused until named here.
 */
export const DEFAULT_BRANCH_DEFINITION_EVENTS: readonly string[] = [
  "workflow_run",
  "issue_comment",
  "schedule",
  "repository_dispatch",
];

/**
 * One line per reviewer whose `workflow` producer admits an event outside
 * the allowlist through the `trusts_pull_request_revision` opt-in -- what
 * `nen schema check` and `nen pr ready` warn on every read. The loader refuses
 * the opt-in where no listed event needs it, so this never warns about
 * nothing (Nobunaga N11).
 */
export function producerOptInWarnings(identities: { readonly reviewers: readonly ReviewerIdentity[] }): string[] {
  return identities.reviewers.flatMap((reviewer): string[] => {
    const producer = reviewer.roundCheckProducer;
    if (producer?.kind !== "workflow" || !producer.trustsPullRequestRevision) return [];
    const trusted = producer.events.filter((event): boolean => !DEFAULT_BRANCH_DEFINITION_EVENTS.includes(event));
    if (trusted.length === 0) return [];
    return [
      `round_check_producer of '${reviewer.name}' trusts a revision the default branch did not define (trusts_pull_request_revision: true, events ${trusted.join(", ")}): on those events the workflow file is the one the pull request, an actor or the named base carries -- on pull_request_target the base is whichever branch a writer names -- so any branch writer can produce this round; prefer an app producer (zheref/nen#546)`,
    ];
  });
}

export interface DeliveryIdentity {
  /** The author a delivery pull request must be opened by. */
  readonly authorPattern: RegExp;
  /** Head-ref prefixes that mark a delivery branch. */
  readonly headRefPrefixes: readonly string[];
  /** Labels that mark a delivery pull request. */
  readonly labels: readonly string[];
}

/**
 * The only `version` this reader understands. A file is REQUIRED to state it.
 *
 * It is an adoption discriminator, not decoration. This schema does not exist in
 * bankai-core today, so the repositories that grow one will grow it at different
 * times and a later phase will want to change its shape. Without a stated
 * version, an older `nen` meeting a newer file reads whichever fields it happens
 * to recognise and IGNORES the rest -- which for a gate means silently applying
 * a subset of the reviewer rules a repository asked for, with no signal that it
 * did. Refusing an unknown version turns that into one loud error naming both
 * numbers.
 */
export const GATES_SCHEMA_VERSION = 1;
export const GATES_SCHEMA_ID = "nen.gates/v1";

/**
 * CON-30's review carve-out for an automated dependency author, as data.
 *
 * A dependency bot opens pull requests nothing re-requests a review on and
 * nobody is going to review one at a time; the repository shims its review
 * contexts to `success` instead (`examples/dependabot-review-shim.yml`). The
 * carve-out is what lets the decider READ that shim rather than each caller
 * re-deriving the exemption from its own configuration -- CON-30's own words
 * for it: "CON-32's decider therefore carries the carve-out itself rather than
 * leaving it to configuration."
 *
 * IT IS SATISFIED BY PRESENCE, NEVER BY ABSENCE. `satisfiedByContext` names the
 * check contexts that must be present AND green for the carve-out to fire. A
 * pull request with none of them does not qualify, which is the difference
 * between "the shim ran and said the review rounds are covered" and "nothing
 * reviewed this and nothing said so" -- and the reason the field is a list of
 * contexts rather than a boolean.
 */
export interface DependabotCarveOut {
  /** The author login the carve-out belongs to. */
  readonly authorPattern: RegExp;
  /** The check contexts whose green presence satisfies the review rounds. */
  readonly satisfiedByContext: readonly string[];
}

/**
 * `round_quorum` -- at least `minimum` of the reviewers named in `anyOf` must
 * HAVE a round (maintainer ruling 2026-09-29; the header's `round_quorum`
 * section). Unmet, it ADDS a failure to CON-32(b)'s rounds-owed row. Met, it
 * FULFILS the rounds owed by its own `anyOf` members (maintainer ruling
 * 2026-10-04, zheref/nen#361); a reviewer outside `anyOf` is never excused.
 *
 * "Has a round" is decided by EXACTLY the rules that already satisfy one
 * reviewer (the round policy, a posted review under `login_pattern`, a
 * definitive-SUCCESS `round_check_pattern` run, CON-40's delivery reading), and it is counted for every member whether or not that member is
 * in the configured reviewer set or is `bounded_policy_exempt` -- the group is
 * the repository's declared policy, not a subset of whoever was enrolled.
 */
export interface RoundQuorum {
  /** The group, in the file's order. Every name is a declared reviewer; none repeats. */
  readonly anyOf: readonly string[];
  /** How many of `anyOf` must have a round: an integer, `1 <= minimum <= anyOf.length`. */
  readonly minimum: number;
}

export interface GateIdentities {
  readonly path: string;
  /** Always `GATES_SCHEMA_VERSION`; an unknown version is refused at load. */
  readonly version: number;
  readonly reviewers: readonly ReviewerIdentity[];
  /** The approval set when a caller names none. */
  readonly defaultApprovers: readonly string[];
  /** Whether a separate APPROVED review is required after reviewer rounds clear. */
  readonly approvalPolicy: "required" | "review-round-only" | "merge-is-approval";
  /** The reviewers configured on EVERY pull request, before enrolment. */
  readonly baseReviewers: readonly string[];
  /**
   * The stall bound (../gates/ready.ts's `evaluateReady` `stallMinutes`
   * option), as an OVERRIDE of this build's fixed default. `null` when the
   * file states none, in which case the caller's own default (nen's
   * `STALL_MINUTES = 30`) applies -- read from `round_policy.stallMinutes`
   * (zheref/nen#214 item 2). Repository-tunable because 30 minutes is nen's
   * operator default, not a canon number every consumer's review cadence
   * agrees with; a repository whose reviewers are slower or faster states its
   * own bound rather than living with one it did not choose.
   */
  readonly stallMinutes: number | null;
  readonly enrolmentGraceMinutes?: number | null;
  /**
   * `round_policy.minRounds` and `.maxRounds` (zheref/nen#240), each `null`
   * when the file states none. A non-negative integer, `minRounds <=
   * maxRounds` when both are stated. `maxRounds` caps the review rounds
   * REQUESTED of one reviewer on one pull request -- `nen pr request-reviews`
   * refuses the request past it; `minRounds` is how many POSTED rounds a
   * reviewer stands owed -- `nen pr ready --explain` reports each reviewer
   * against both.
   * Neither is a CON-32 conjunct. OPTIONAL in the type for the reason
   * `roundQuorum` is: the `--reviewers` identity path names no file.
   */
  readonly minRounds?: number | null;
  readonly maxRounds?: number | null;
  readonly delivery: DeliveryIdentity;
  /** CON-30's carve-out, or `null` when the file declares none. */
  readonly dependabotCarveOut: DependabotCarveOut | null;
  /**
   * `round_quorum`, or `null` when the file declares none -- in which case
   * the gate behaves exactly as it did before the key existed.
   *
   * OPTIONAL in the type (absent reads as `null`) because not every
   * `GateIdentities` comes from a file: the `--reviewers` identity path builds
   * one from a bare name list, names no file, and so declares no quorum --
   * the same reasoning that gives it no `dependabot_carve_out`. Optional keeps
   * that builder, and every other caller-built identity set, valid unchanged.
   */
  readonly roundQuorum?: RoundQuorum | null;
  /**
   * `checks.excluded` (zheref/nen#249), in the file's order; empty when the
   * file declares none. OPTIONAL in the type for the reason `roundQuorum` is:
   * the `--reviewers` identity path names no file and so declares no
   * exclusion, and every caller-built identity set stays valid unchanged.
   */
  readonly excludedChecks?: readonly DeclaredCheckExclusion[];
  /**
   * `version_collision` (zheref/nen#663), or `null` when the file declares
   * none. OPTIONAL in the type for the reason `roundQuorum` is. The copy that
   * DECIDES is the default-branch tip's (../pr/version_collision.ts); this one
   * -- local, `--gates` or base -- is compared against it, and only adds
   * evidence of the opt-in when the default tip cannot decide.
   */
  readonly versionCollision?: VersionCollisionPolicy | null;
  reviewer(name: string): ReviewerIdentity | undefined;
}

/**
 * `version_collision` (zheref/nen#663): which file carries the plugin version,
 * where in it (an RFC 6901 JSON pointer), and which paths ship. A pull
 * request that changes a shipped path must propose a version no target tip
 * and no other open same-repository pull request already holds.
 */
export interface VersionCollisionPolicy {
  /** Repository-relative, `/`-separated, no glob character, no `..`. */
  readonly versionFile: string;
  /** An RFC 6901 pointer, `/`-led, into the version file's JSON. */
  readonly versionPointer: string;
  /** ../shu/evidence/glob.ts globs (`*`, `**`, `?`), unique, at least one. */
  readonly shippedPaths: readonly string[];
}

/**
 * One `checks.excluded` entry (zheref/nen#249): a check the maintainer ruled
 * out of CON-32(a), declared where the verdict already reads its policy rather
 * than typed per invocation as `--exclude-check`.
 *
 * EVERY FIELD IS REQUIRED, because each is part of the binding's condition:
 * WHICH check (`name`), WHY (`reason`), WHEN it was ruled (`ruled`) and WHEN IT
 * LAPSES (`until`). An exclusion with no stated lapse is a permanent hole in
 * the gate that nobody decided to make permanent.
 *
 *   name   the check's own rollup label (a CheckRun's name, a StatusContext's
 *          context), compared WHOLE. A comma, a bracket or a quote inside it is
 *          part of the name -- the file is JSON, so nothing splits it. Under
 *          `match: "glob"` a `*` matches any run of characters (including none)
 *          and NOTHING ELSE is special: `[`, `]`, `?`, `(` and `"` are literal,
 *          because Actions matrix names carry them (`check (Windows,
 *          ["self-hosted","Windows","X64"])`). A name containing a `*` MUST
 *          state `match` -- it has two honest readings, a literal asterisk or a
 *          wildcard -- and a name with no `*` is the same check under either.
 *          MATCHING IS BY LABEL ONLY, WITH NO ORIGIN PINNING: any check run or
 *          status that reports under a matching name -- whichever app or
 *          workflow posted it -- is dropped. That is why a glob must carry a
 *          literal prefix (see `readCheckExclusions`).
 *   reason the ruling's reason, reported verbatim beside every check it drops.
 *   ruled  the ruling's date, strictly `YYYY-MM-DD`. A ruling dated after the
 *          evaluation day is not yet in force.
 *   until  EXACTLY ONE OF TWO SHAPES, so a typo cannot change which one it is:
 *          a strict `YYYY-MM-DD` string -- honoured through that UTC day and
 *          IGNORED (reported as expired) from the next one -- or an object
 *          `{ "condition": "<text>" }`, which nen cannot evaluate and so honours
 *          until the file is edited, warning on every evaluation it applies to.
 *          Any other string is refused at load: "2026/10/01" read as a
 *          condition would never lapse.
 */
export interface DeclaredCheckExclusion {
  readonly name: string;
  readonly match: "exact" | "glob";
  readonly reason: string;
  readonly ruled: string;
  /** As the file states it: the date string, or `{ condition }`. */
  readonly until: string | { readonly condition: string };
  /** `until` when it is a date, else `null` (a condition nen cannot evaluate). */
  readonly untilDate: string | null;
}

/** `until` as one line of prose: the date, or the condition's own text. */
export function untilText(until: DeclaredCheckExclusion["until"]): string {
  return typeof until === "string" ? until : until.condition;
}

function readPattern(
  path: string,
  pointer: string,
  raw: unknown,
  required: false,
): RegExp | null;
function readPattern(path: string, pointer: string, raw: unknown, required: true): RegExp;
function readPattern(
  path: string,
  pointer: string,
  raw: unknown,
  required: boolean,
): RegExp | null {
  if (raw === undefined || raw === null) {
    if (!required) return null;
    throw new SchemaError(path, pointer, "is required and must be a pattern object");
  }
  if (!isRecord(raw)) {
    throw new SchemaError(
      path,
      pointer,
      `expected { "pattern": "...", "ignoreCase": true|false }, got ${describeValue(raw)}`,
    );
  }
  const source = requireString(path, `${pointer}.pattern`, raw["pattern"]);
  const ignoreCase = raw["ignoreCase"];
  if (typeof ignoreCase !== "boolean") {
    throw new SchemaError(
      path,
      `${pointer}.ignoreCase`,
      // Stated rather than defaulted: whether a check-name match is
      // case-sensitive decides which reviewers gate a pull request, and a file
      // that leaves it out has not said which behaviour it wants.
      `is required and must be a boolean. Case-sensitivity decides which checks match, so it is stated by the file rather than assumed; got ${describeValue(ignoreCase)}`,
    );
  }
  let compiled: RegExp;
  try {
    compiled = new RegExp(source, ignoreCase ? "i" : "");
  } catch (error) {
    throw new SchemaError(
      path,
      `${pointer}.pattern`,
      `is not a valid regular expression (${error instanceof Error ? error.message : String(error)}). An unparseable pattern would match nothing, which silently excuses a reviewer from every round.`,
    );
  }
  // THE ONE SEAM every gates-file pattern is compiled at, which is why the
  // guard lives here rather than at the five call sites that later RUN these
  // patterns against logins and check names (./pattern.ts's header says why a
  // per-call-site length cap was rejected). A refusal here happens before any
  // pull request is judged, so it can never change a verdict -- only stop one
  // being computed from a file that would hang or that means "everyone".
  const hazard = patternHazard(source, compiled);
  if (hazard !== null) {
    throw new SchemaError(
      path,
      `${pointer}.pattern`,
      `is refused: '${hazard.fragment}' is ${hazard.why}. These patterns are run against strings GitHub supplies -- a PR author's login, a reviewer's login, a check-run name -- so a pattern with a potentially exponential-backtracking shape risks hanging the gate and a pattern that matches everything opens it. Rewrite it to say what it means (a character class rather than a quantified alternation, one quantifier rather than a nested pair, and an anchored '^...$' where a whole value is meant).`,
    );
  }
  return compiled;
}

/**
 * A review exemption names a finite bot identity, not an arbitrary regex
 * language. Admit literal [bot] logins, the legacy dependabot/renovate names,
 * and literal -bot names, optionally followed by [bot]. No alternation,
 * wildcard or character class can smuggle a human login into this exemption.
 */
function readBotAuthorPattern(path: string, raw: unknown): RegExp {
  const pointer = "dependabot_carve_out.author_pattern";
  const compiled = readPattern(path, pointer, raw, true);
  const source = compiled.source;
  let login = source.startsWith("^") && source.endsWith("$") ? source.slice(1, -1) : "";
  let requiresBotSuffix = false;
  if (login.endsWith("(\\[bot\\])?")) login = login.slice(0, -"(\\[bot\\])?".length);
  else if (login.endsWith("(?:\\[bot\\])?")) login = login.slice(0, -"(?:\\[bot\\])?".length);
  else if (login.endsWith("\\[bot\\]")) {
    login = login.slice(0, -"\\[bot\\]".length);
    requiresBotSuffix = true;
  }
  const literal = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(login);
  const legacy = /^(?:dependabot|renovate)$/i.test(login);
  if (!literal || (!requiresBotSuffix && !legacy && !/-bot$/i.test(login))) {
    throw new SchemaError(
      path,
      pointer + ".pattern",
      "must name one anchored literal bot account: ^name\\[bot\\]$, ^name-bot$, or legacy ^dependabot$ / ^renovate$ (an optional (\\[bot\\])? suffix is allowed on those legacy or -bot names). Catch-all patterns and patterns admitting human login forms would bypass review.",
    );
  }
  return compiled;
}

function readFlag(path: string, pointer: string, raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== "boolean") {
    throw new SchemaError(path, pointer, `expected a boolean, got ${describeValue(raw)}`);
  }
  return raw;
}

// ── `round_check_producer`: A NAME ALONE IS NEVER IDENTITY (zheref/nen#546) ──
//
// `round_check_pattern` names the check whose definitive SUCCESS IS a
// reviewer's round. A check's NAME is chosen by whoever creates it: a pull
// request that adds a workflow with a job called `Cursor Bugbot` produces a
// green check of that name at its own head, and before this key nothing in
// the gate asked who made it. Reading the gate file at the base (#372)
// protects the declaration; it does not authenticate the check. This key
// binds the round to its PRODUCER, read from GitHub's own record of who made
// the check -- never from the name, and never from an unvalidated details URL:
//
//   "round_check_producer": { "app": { "slug": "cursor", "id": 1210556 } }
//       the GitHub App that created the check suite. `id` is REQUIRED and
//       must match too: a slug follows a rename and may be claimed again; an
//       id does not (hanten round 1, Feitan F4).
//   "round_check_producer": { "workflow": {
//       "path": ".github/workflows/review.yml",
//       "repository": "owner/name",
//       "events": ["workflow_run"] } }
//       a GitHub Actions run of that workflow file, in that repository,
//       triggered by one of those events, and whose JOBS include the check
//       (../gates/producer.ts). `events` is REQUIRED and is an ALLOWLIST
//       (hanten round 2, Feitan F7 and F9): only DEFAULT_BRANCH_DEFINITION_
//       EVENTS (workflow_run, issue_comment, schedule, repository_dispatch)
//       run the file as the default branch defines it. Every other event --
//       pull_request_target, whose base any branch writer can name, the events
//       that run the pull request's own revision, and those at an
//       actor-chosen ref -- is REFUSED unless the workflow states
//       `"trusts_pull_request_revision": true`, which warns on every
//       `nen schema check` and every `pr ready`, and is itself refused where
//       it admits nothing. The run's `pull_requests[]` is still checked
//       against this pull request and base, as defence in depth only: GitHub
//       fills it from the head, so it is not the trigger.
//
// EXACTLY ONE of `app` / `workflow`, and only beside a `round_check_pattern`
// on a reviewer that is not `wake: "event"` (whose round is never its round
// check, Nobunaga N7): a producer with nothing to constrain is refused, and two
// producers would leave "either" or "both" unstated. An explicit `null` -- the
// key or either sibling -- is refused too (F6): ABSENT is the only spelling of
// the pre-#546 reading. Every malformed shape is refused at load with its
// pointer -- a constraint that silently matched nothing would hold every pull
// request shut, and one that silently matched everything would be the
// name-only gate wearing a constraint.
//
// ABSENT IS THE PRE-#546 READING, unchanged: a file without the key is judged
// by name and definitive SUCCESS exactly as before (compatibility, AC-5). A
// binary older than the release that tables the key REFUSES a file carrying
// it (the known-key table below, zheref/nen#310) -- it never drops it.
const APP_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/;
const WORKFLOW_PATH = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;
const REPOSITORY_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const EVENT_NAME = /^[a-z][a-z_]{0,63}$/;

function readRoundCheckProducer(
  path: string,
  pointer: string,
  reviewer: Record<string, unknown>,
): RoundCheckProducer | null {
  // ABSENT is the only spelling of the pre-#546 reading (Feitan F6): an
  // explicit `null` is refused, so a file cannot appear to state a producer
  // and be judged by name.
  if (!Object.prototype.hasOwnProperty.call(reviewer, "round_check_producer")) return null;
  const raw = reviewer["round_check_producer"];
  if (raw === undefined) return null;
  if (raw === null) {
    throw new SchemaError(path, pointer, "is null. Omit the key for a reviewer judged by name; state an 'app' or a 'workflow' to bind its round check.");
  }
  const record = requireRecord(path, pointer, raw);
  const roundCheckPattern = reviewer["round_check_pattern"];
  if (roundCheckPattern === undefined || roundCheckPattern === null) {
    throw new SchemaError(
      path,
      pointer,
      "is declared on a reviewer with no round_check_pattern. A producer constrains the round check; with no round check it would constrain nothing.",
    );
  }
  // An event-lane reviewer's round is decided before the round-check limb is
  // reached, so a producer there would be read by nothing (Nobunaga N7).
  if (reviewer["wake"] === "event") {
    throw new SchemaError(
      path,
      pointer,
      "is declared on a wake: 'event' reviewer, whose round is its posted review and never its round check, so the producer would constrain nothing.",
    );
  }
  for (const key of ["app", "workflow"]) {
    if (Object.prototype.hasOwnProperty.call(record, key) && record[key] === null) {
      throw new SchemaError(path, `${pointer}.${key}`, "is null. Omit the key, or state the producer.");
    }
  }
  const declared = ["app", "workflow"].filter((key): boolean => record[key] !== undefined);
  if (declared.length !== 1) {
    throw new SchemaError(
      path,
      pointer,
      `must declare exactly one of 'app' or 'workflow', got ${declared.length === 0 ? "neither" : "both"}. One producer is one identity; two would leave unstated whether either or both may make the check.`,
    );
  }
  if (declared[0] === "app") {
    const app = requireRecord(path, `${pointer}.app`, record["app"]);
    const slug = requireString(path, `${pointer}.app.slug`, app["slug"]);
    if (!APP_SLUG.test(slug)) {
      throw new SchemaError(
        path,
        `${pointer}.app.slug`,
        `expected a GitHub App slug (lower-case letters, digits and inner hyphens), got ${describeValue(slug)}`,
      );
    }
    const rawId = app["id"];
    if (typeof rawId !== "number" || !Number.isSafeInteger(rawId) || rawId < 1) {
      throw new SchemaError(
        path,
        `${pointer}.app.id`,
        `expected a positive integer GitHub App id, got ${describeValue(rawId)}. The id is required: a slug follows the App's name and can be claimed again after a rename, an id cannot.`,
      );
    }
    return { kind: "app", slug, id: rawId };
  }
  const workflow = requireRecord(path, `${pointer}.workflow`, record["workflow"]);
  const workflowPath = requireString(path, `${pointer}.workflow.path`, workflow["path"]);
  if (!WORKFLOW_PATH.test(workflowPath)) {
    throw new SchemaError(
      path,
      `${pointer}.workflow.path`,
      `expected a workflow file path '.github/workflows/<file>.yml' (or .yaml), got ${describeValue(workflowPath)}`,
    );
  }
  const repository = requireString(path, `${pointer}.workflow.repository`, workflow["repository"]);
  if (!REPOSITORY_NAME.test(repository)) {
    throw new SchemaError(
      path,
      `${pointer}.workflow.repository`,
      `expected 'owner/name', got ${describeValue(repository)}`,
    );
  }
  const rawOptIn = workflow["trusts_pull_request_revision"];
  if (rawOptIn !== undefined && typeof rawOptIn !== "boolean") {
    throw new SchemaError(path, `${pointer}.workflow.trusts_pull_request_revision`, `expected a boolean, got ${describeValue(rawOptIn)}`);
  }
  const trustsPullRequestRevision = rawOptIn === true;
  const events = requireArray(path, `${pointer}.workflow.events`, workflow["events"]).map((item, index): string => {
    const event = requireString(path, `${pointer}.workflow.events[${index}]`, item);
    if (!EVENT_NAME.test(event)) {
      throw new SchemaError(
        path,
        `${pointer}.workflow.events[${index}]`,
        `expected a GitHub Actions event name (lower case, e.g. 'workflow_run'), got ${describeValue(event)}`,
      );
    }
    if (!DEFAULT_BRANCH_DEFINITION_EVENTS.includes(event) && !trustsPullRequestRevision) {
      throw new SchemaError(
        path,
        `${pointer}.workflow.events[${index}]`,
        `is '${event}', which is not one of the events that run the default branch's definition of the workflow (${DEFAULT_BRANCH_DEFINITION_EVENTS.join(", ")}). On it GitHub runs a revision the pull request, an actor or the named base chose${event === "pull_request_target" ? " -- on pull_request_target the base is whichever branch a writer names, so any branch writer can produce this round" : ""}, so the declared path proves no reviewer. Prefer an app producer, or state "trusts_pull_request_revision": true beside events to accept that.`,
      );
    }
    return event;
  });
  if (events.length === 0) {
    throw new SchemaError(
      path,
      `${pointer}.workflow.events`,
      "is empty. A workflow producer must name the events its trusted runs come from: on pull_request GitHub runs the workflow file as the pull request changed it, so a path alone does not say whose definition ran.",
    );
  }
  if (trustsPullRequestRevision && events.every((event): boolean => DEFAULT_BRANCH_DEFINITION_EVENTS.includes(event))) {
    throw new SchemaError(
      path,
      `${pointer}.workflow.trusts_pull_request_revision`,
      `is true, but every listed event runs the default branch's definition, so the opt-in admits nothing. Remove it.`,
    );
  }
  const duplicate = events.find((event, index): boolean => events.indexOf(event) !== index);
  if (duplicate !== undefined) {
    throw new SchemaError(path, `${pointer}.workflow.events`, `names '${duplicate}' twice`);
  }
  return { kind: "workflow", path: workflowPath, repository, events, trustsPullRequestRevision };
}

// ── THE KNOWN-KEY TABLE, AND WHY AN UNKNOWN KEY IS REFUSED (zheref/nen#310) ──
//
// The maintainer's ruling of 2026-10-03, "Refuse unknown keys": this build
// carries every key it reads in `nen/gates.json`, each with the nen release
// that introduced it, and a key outside the table FAILS THE READ -- exit 2 in
// `nen pr ready` and `nen schema check` -- where it used to be silently
// ignored. Ignoring was the defect: v0.15.1 and v0.16.0 read a file carrying
// `round_quorum` by dropping it, and `pr ready` answered ready without the
// declared one-reviewer floor and without a word that it had. A declared gate
// is never again dropped by a binary that does not know it.
//
// WHAT THE REFUSAL CAN AND CANNOT NAME. A binary knows the keys up to its own
// release and nothing after. So the refusal names the running version, the
// keys the level takes with each one's `introducedIn`, and the two possible
// causes -- a key from a later nen (upgrade) or a misspelling (with the nearest
// known key, when one is close). It cannot name WHICH later release introduced
// a key it has never heard of; no table shipped before that release can carry
// it. Every release from this one on refuses instead of ignoring, which is the
// forward half of the fix; a release before it cannot refuse at all.
//
// TWO KINDS OF KEY ARE ALLOWED, AND NOTHING ELSE:
//
//   * nen's own keys, in the table below with `introducedIn`. A key is added
//     here in the same change that makes nen read it, never earlier.
//   * ANY key starting with `$`, at every level -- `$comment` and every other
//     annotation. The binding on nen that makes this safe: NEN NEVER
//     INTRODUCES A GATE UNDER A `$` KEY, so a `$` key can be neither a
//     misspelling of one nor a future one, and ignoring it can drop nothing.
//     `gates.test.ts` pins that no table key starts with `$`.
//
// THERE IS NO CONSUMER-OWNED CARVE-OUT (maintainer ruling of 2026-10-04,
// "Retire 2, adopt 2"). A tool that keeps its own data in this file keeps it
// under a `$` key. Unprefixed raw data is refused like any other unknown key:
// a key nen does not read and a key a consumer reads are indistinguishable
// from here, and only refusing both keeps the first from passing as the second.
//
// AND THE BINDING THAT KEEPS THE TABLE HONEST (proposed in review by
// Nobunaga, adopted with the same ruling), verbatim: "nen never starts reading
// a key under a name a consumer already uses for its own data; when nen adopts
// a feature, it introduces the key in its own table with introducedIn". A
// consumer's existing values were written to that consumer's meaning, not
// nen's; reading them under nen's would change a verdict nobody re-declared.
//
// THE ONE RULED EXCEPTION TO THAT BINDING. The maintainer's ruling of
// 2026-10-04 ("Retire 2, adopt 2") adopts `round_policy.minRounds` and
// `round_policy.maxRounds` -- until then Hatsu's own keys (zheref/hatsu#102) --
// as nen keys under the SAME names, through zheref/nen#240. It is an
// exception, made by name, and it is the only one: nen now reads two names a
// consumer already used for its own data. The meanings are close but not
// identical, and the difference is stated rather than hidden: `maxRounds` caps
// the review rounds REQUESTED of one reviewer on one pull request, as Hatsu
// reads it; `minRounds` is counted by nen as rounds POSTED (a posted review, or
// the round a reviewer's check holds), by that ruling, where Hatsu's skills
// count RESOLVED rounds. WHY IT IS SAFE: neither key is a CON-32 conjunct.
// `minRounds` only labels `pr ready --explain`'s counts, and `maxRounds` only
// refuses a further request in `pr request-reviews`; no readiness row, verdict
// or exit code moves on either, so no verdict changes that nobody re-declared.
// From that change on the keys are nen's: tabled here with `introducedIn`,
// validated by pointer like every other, and refused when misspelt. Any other
// same-name adoption needs a ruling of its own; without one the binding above
// holds.
//
// `introducedIn` for a key not yet in a release is NEXT_RELEASE, the next
// minor after this build's VERSION -- today none. A key that HAS shipped
// carries that release's literal number (`checks.*`, v0.20.0;
// `round_policy.minRounds` and `.maxRounds`, zheref/nen#240, v0.21.0). The
// next minor is derived from VERSION, so release proposals change only their
// version-bearing files, never a second hand-moved release constant.

/** One key nen reads, and the release that introduced it. */
export interface GatesKeySpec {
  readonly introducedIn: string;
  /** The keys of this key's value when it is an object. */
  readonly object?: GatesKeyLevel;
  /** The keys of each element when this key's value is an array of objects. */
  readonly items?: GatesKeyLevel;
}

export type GatesKeyLevel = Readonly<Record<string, GatesKeySpec>>;

/** The release a key tabled in this change ships in: the next minor after VERSION (R1). */
const [releaseMajor, releaseMinor] = VERSION.split(".").map(Number);
export const NEXT_RELEASE = `${releaseMajor}.${(releaseMinor ?? 0) + 1}.0`;

const pattern = (introducedIn: string): GatesKeySpec => ({
  introducedIn,
  object: { pattern: { introducedIn }, ignoreCase: { introducedIn } },
});

/**
 * Every key this build reads in `nen/gates.json`. `$`-prefixed keys are
 * allowed at every level and appear nowhere here. See the section header above.
 */
export const GATES_KNOWN_KEYS: GatesKeyLevel = {
  version: { introducedIn: "0.1.0" },
  reviewers: {
    introducedIn: "0.1.0",
    items: {
      name: { introducedIn: "0.1.0" },
      kind: { introducedIn: NEXT_RELEASE },
      wake: { introducedIn: NEXT_RELEASE },
      login_pattern: pattern("0.1.0"),
      review_check_pattern: pattern("0.1.0"),
      round_check_pattern: pattern("0.1.0"),
      // zheref/nen#546: who may produce the round check. Exactly one of the two.
      round_check_producer: {
        introducedIn: NEXT_RELEASE,
        object: {
          app: { introducedIn: NEXT_RELEASE, object: { slug: { introducedIn: NEXT_RELEASE }, id: { introducedIn: NEXT_RELEASE } } },
          workflow: {
            introducedIn: NEXT_RELEASE,
            object: {
              path: { introducedIn: NEXT_RELEASE },
              repository: { introducedIn: NEXT_RELEASE },
              events: { introducedIn: NEXT_RELEASE },
              trusts_pull_request_revision: { introducedIn: NEXT_RELEASE },
            },
          },
        },
      },
      enrolment_check_pattern: pattern("0.1.0"),
      bounded_policy_exempt: { introducedIn: "0.1.0" },
      delivery_holistic_pass: { introducedIn: "0.1.0" },
      approves_when_posted_at_head: { introducedIn: "0.1.0" },
    },
  },
  default_approvers: { introducedIn: "0.1.0" },
  base_reviewers: { introducedIn: "0.1.0" },
  delivery: {
    introducedIn: "0.1.0",
    object: {
      author_pattern: pattern("0.1.0"),
      head_ref_prefixes: { introducedIn: "0.1.0" },
      labels: { introducedIn: "0.1.0" },
    },
  },
  dependabot_carve_out: {
    introducedIn: "0.7.0",
    object: {
      author_pattern: pattern("0.7.0"),
      satisfied_by_context: { introducedIn: "0.7.0" },
    },
  },
  approval_policy: { introducedIn: "0.10.0" },
  round_policy: {
    introducedIn: "0.11.0",
    object: {
      stallMinutes: { introducedIn: "0.11.0" },
      enrolmentGraceMinutes: { introducedIn: NEXT_RELEASE },
      // Adopted under the consumer's own names (zheref/nen#240; ruling of
      // 2026-10-04, "Retire 2, adopt 2") -- see "THE ONE RULED EXCEPTION" in
      // the section header above.
      minRounds: { introducedIn: "0.21.0" },
      maxRounds: { introducedIn: "0.21.0" },
    },
  },
  round_quorum: {
    introducedIn: "0.17.0",
    object: {
      any_of: { introducedIn: "0.17.0" },
      minimum: { introducedIn: "0.17.0" },
    },
  },
  checks: {
    introducedIn: "0.20.0",
    object: {
      excluded: {
        introducedIn: "0.20.0",
        items: {
          name: { introducedIn: "0.20.0" },
          match: { introducedIn: "0.20.0" },
          reason: { introducedIn: "0.20.0" },
          ruled: { introducedIn: "0.20.0" },
          until: {
            introducedIn: "0.20.0",
            object: { condition: { introducedIn: "0.20.0" } },
          },
        },
      },
    },
  },
  // zheref/nen#663: the opt-in live plugin-version collision limb of CON-32(a).
  version_collision: {
    introducedIn: NEXT_RELEASE,
    object: {
      version_file: { introducedIn: NEXT_RELEASE },
      version_pointer: { introducedIn: NEXT_RELEASE },
      shipped_paths: { introducedIn: NEXT_RELEASE },
    },
  },
};

/** One key a file carries that this build does not read. */
export interface UnreadGatesKey {
  /** The object it sits in: `$` for the file's root, else e.g. `round_policy`. */
  readonly pointer: string;
  /** The key, as written. */
  readonly key: string;
}

/**
 * Every unknown key in one `nen/gates.json` -- a `SchemaError` (so every
 * existing sink prints it whole), told apart so `nen schema check` can exit 2
 * for it, as `nen pr ready` already does for any refused identity file. ALL of
 * them, not the first: a file written for a newer nen usually carries several,
 * and naming one per run turns one upgrade into a round of edits.
 */
export class GatesUnknownKeyError extends SchemaError {
  readonly unread: readonly UnreadGatesKey[];
  /** The nen version that refused them. */
  readonly runningVersion: string;

  constructor(path: string, unread: readonly UnreadGatesKey[], message: string) {
    super(path, unread[0]?.pointer ?? "$", message);
    this.name = "GatesUnknownKeyError";
    this.unread = unread;
    this.runningVersion = VERSION;
  }
}

function describeLevel(level: GatesKeyLevel): string {
  return Object.entries(level)
    .map(([key, spec]): string => `${key} (nen >= ${spec.introducedIn})`)
    .join(", ");
}

/**
 * A key as a message shows it (Feitan F2). A key is the FILE's text, so it is
 * never interpolated raw: a plain printable-ASCII key is quoted as `'key'`;
 * any other -- a quote, a backslash, a control or escape sequence, a newline,
 * a non-ASCII or zero-width character -- is shown JSON-escaped with every
 * character outside printable ASCII as `\uXXXX`, so a terminal renders it as
 * text and a look-alike key is visibly not the key it imitates.
 */
export function visibleKey(key: string): string {
  if (/^[\x20-\x7e]*$/.test(key) && !/['"\\]/.test(key)) return `'${key}'`;
  return JSON.stringify(key).replace(
    /[^\x20-\x7e]/g,
    (char): string => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * One key as a POINTER segment (Copilot on zheref/nen#388): bare when
 * printable ASCII with no quote or backslash, else the F2 escaped form -- so an
 * ancestor key a file chose (`$note\u001b[2J\nforged`) never reaches a
 * terminal raw inside a pointer either.
 */
export function pointerSegment(key: string): string {
  const visible = visibleKey(key);
  return visible.startsWith("'") ? visible.slice(1, -1) : visible;
}

/** The edit distance between `a` and `b`, ignoring case, `_` and `-`. */
function keyDistance(a: string, b: string): number {
  const x = a.toLowerCase().replace(/[_-]/g, "");
  const y = b.toLowerCase().replace(/[_-]/g, "");
  if (x === y) return 0;
  if (Math.abs(x.length - y.length) > 2) return Number.POSITIVE_INFINITY;
  let previous = Array.from({ length: y.length + 1 }, (_, index): number => index);
  for (let i = 1; i <= x.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      current.push(
        Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
      );
    }
    previous = current;
  }
  return previous[y.length] ?? Number.POSITIVE_INFINITY;
}

/**
 * The known key `key` most likely means, or `null` (Feitan F4): an exact match
 * once case, `_` and `-` are ignored first, then the smallest edit distance up
 * to two, ties broken by the table's own order -- so `MaxRounds` and
 * `max_rounds` both mean `maxRounds`, never the `minRounds` two edits away.
 */
function nearestKey(key: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = 3;
  for (const candidate of candidates) {
    const distance = keyDistance(key, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

interface UnreadAt extends UnreadGatesKey {
  readonly level: GatesKeyLevel;
}

function collectUnknownKeys(
  pointer: string,
  record: Record<string, unknown>,
  level: GatesKeyLevel,
  found: UnreadAt[],
): void {
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith("$")) continue;
    const spec = Object.hasOwn(level, key) ? level[key] : undefined;
    if (spec === undefined) {
      found.push({ pointer, key, level });
      continue;
    }
    const here = pointer === "$" ? pointerSegment(key) : `${pointer}.${pointerSegment(key)}`;
    if (spec.object !== undefined && isRecord(value)) {
      collectUnknownKeys(here, value, spec.object, found);
    }
    const items = spec.items;
    if (items !== undefined && Array.isArray(value)) {
      value.forEach((item, index): void => {
        if (isRecord(item)) collectUnknownKeys(`${here}[${index}]`, item, items, found);
      });
    }
  }
}

/**
 * Walk the file against GATES_KNOWN_KEYS and refuse it if any key is neither
 * nen's nor `$`-prefixed -- naming every such key, grouped by
 * the object it sits in. It refuses KEYS only: a value of the wrong type is
 * left for that field's own reader to refuse by pointer, with the message it
 * already gives.
 */
function refuseUnknownKeys(path: string, root: Record<string, unknown>): void {
  const found: UnreadAt[] = [];
  collectUnknownKeys("$", root, GATES_KNOWN_KEYS, found);
  if (found.length === 0) return;
  const groups = new Map<string, UnreadAt[]>();
  for (const entry of found) groups.set(entry.pointer, [...(groups.get(entry.pointer) ?? []), entry]);
  const sentences = [...groups.values()].map((group, index): string => {
    const level = group[0]?.level ?? {};
    const keys = group.map((entry): string => visibleKey(entry.key)).join(", ");
    const near = group
      .map((entry): string | null => {
        const known = nearestKey(entry.key, Object.keys(level));
        return known === null ? null : `${visibleKey(entry.key)} -> '${known}'?`;
      })
      .filter((hint): hint is string => hint !== null);
    const head = index === 0 ? `carries ${keys}` : `Also at ${group[0]?.pointer ?? "$"}: ${keys}`;
    return `${head}${index === 0 ? ", which this build does not read" : ""}. ${
      near.length === 0 ? "" : `Did you mean ${near.join(" ")} `
    }That object takes ${describeLevel(level)}; and any '$'-prefixed annotation.`;
  });
  throw new GatesUnknownKeyError(
    path,
    found.map(({ pointer, key }): UnreadGatesKey => ({ pointer, key })),
    `${sentences.join(" ")} This is nen ${VERSION}: a key a newer nen introduced is read only by that nen, so upgrade nen; a misspelling, correct or remove. Refused rather than ignored, so a declared gate is never dropped by a binary that does not know it (zheref/nen#310).`,
  );
}

/**
 * The `version` guard every reader of this file applies before interpreting
 * any field -- `parseGateIdentities` and the base-only `parseCheckExclusions`
 * alike (Copilot on zheref/nen#359): an exclusion read out of a file this build
 * cannot version-check is a ruling read under rules nobody stated.
 */
function requireGatesVersion(path: string, root: Record<string, unknown>): void {
  if (root["$schema"] !== GATES_SCHEMA_ID) throw new SchemaIdError(path, "$schema", root["$schema"], GATES_SCHEMA_ID);
  const rawVersion = root["version"];
  if (rawVersion === undefined || rawVersion === null) {
    throw new SchemaError(
      path,
      "version",
      `is required. State \`"version": ${GATES_SCHEMA_VERSION}\`. An unversioned file cannot be told apart from a future one, and an older nen reading a newer file would silently apply a subset of the reviewer rules it asks for.`,
    );
  }
  if (rawVersion !== GATES_SCHEMA_VERSION) {
    throw new SchemaError(
      path,
      "version",
      `is ${describeValue(rawVersion)}, and this build of nen understands version ${GATES_SCHEMA_VERSION} only. Refusing rather than reading the fields it happens to recognise: a gate that applied part of a repository's reviewer rules would report a readiness verdict nobody configured.`,
    );
  }
}

export function parseGateIdentities(path: string, value: unknown): GateIdentities {
  const root = requireRecord(path, "$", value);

  // The version is read FIRST, before any field is interpreted. Validating a
  // file against the wrong schema and then complaining about its fields is how a
  // version mismatch gets diagnosed as five unrelated defects.
  requireGatesVersion(path, root);
  // Then the keys, before any field is read (zheref/nen#310): a key this build
  // does not know is refused here, so a newer file meets "upgrade" rather than
  // a subset of its own rules applied in silence.
  refuseUnknownKeys(path, root);

  const rawReviewers = requireArray(path, "reviewers", root["reviewers"]);
  const reviewers: ReviewerIdentity[] = [];
  const seen = new Map<string, number>();

  rawReviewers.forEach((entry, index): void => {
    const pointer = `reviewers[${index}]`;
    const record = requireRecord(path, pointer, entry);
    const name = requireString(path, `${pointer}.name`, record["name"]);
    const previous = seen.get(name);
    if (previous !== undefined) {
      throw new SchemaError(
        path,
        `${pointer}.name`,
        `duplicates reviewers[${previous}].name ('${name}'); two identities for one reviewer means the gate would use whichever it indexed last`,
      );
    }
    seen.set(name, index);

    const kind = record["kind"];
    if (kind !== undefined && kind !== "bot" && kind !== "human") {
      throw new SchemaError(path, `${pointer}.kind`, `expected 'bot' or 'human', got ${describeValue(kind)}`);
    }
    const wake = record["wake"] === undefined ? "request" : record["wake"];
    if (wake !== "request" && wake !== "event") {
      throw new SchemaError(path, `${pointer}.wake`, `expected 'request' or 'event', got ${describeValue(wake)}`);
    }
    reviewers.push({
      name,
      wake,
      ...(kind === undefined ? {} : { kind }),
      loginPattern: readPattern(path, `${pointer}.login_pattern`, record["login_pattern"], true),
      reviewCheckPattern: readPattern(
        path,
        `${pointer}.review_check_pattern`,
        record["review_check_pattern"],
        false,
      ),
      roundCheckPattern: readPattern(
        path,
        `${pointer}.round_check_pattern`,
        record["round_check_pattern"],
        false,
      ),
      roundCheckProducer: readRoundCheckProducer(
        path,
        `${pointer}.round_check_producer`,
        record,
      ),
      enrolmentCheckPattern: readPattern(
        path,
        `${pointer}.enrolment_check_pattern`,
        record["enrolment_check_pattern"],
        false,
      ),
      boundedPolicyExempt: readFlag(
        path,
        `${pointer}.bounded_policy_exempt`,
        record["bounded_policy_exempt"],
      ),
      deliveryHolisticPass: readFlag(
        path,
        `${pointer}.delivery_holistic_pass`,
        record["delivery_holistic_pass"],
      ),
      approvesWhenPostedAtHead: readFlag(
        path,
        `${pointer}.approves_when_posted_at_head`,
        record["approves_when_posted_at_head"],
      ),
    });
  });

  const declared = new Set(reviewers.map((reviewer): string => reviewer.name));

  // A name in either list that is not a declared reviewer is REFUSED rather than
  // tolerated. Both lists feed the gate: an approver with no identity would be
  // matched by the fall-back "a name matches itself" rule and could silently
  // approve under a login nobody intended, and a base reviewer with no identity
  // owes a round no check can ever satisfy -- a gate with no path out.
  //
  // AN OMITTED LIST IS ALWAYS REFUSED, AND AN EMPTY LIST IS REFUSED UNLESS THE
  // file explicitly selects review-round-only policy. This is a merge-blocking
  // correction, not tidiness: `default_approvers` fed
  // `reviewsAllApprovedAtHead`'s default, and that predicate is VACUOUSLY TRUE
  // over an empty approver set -- deliberately, because it reproduces jq's `all`
  // over an empty list and because owed rounds are still enforced elsewhere. The
  // consequence of pairing that with a silent `[]` here is that a
  // `nen/gates.json` which simply forgets the key leaves CON-32(b)'s APPROVE
  // LIMB OPEN, and the gate reports ready with nobody having approved anything.
  //
  // The vacuous reading stays only behind that explicit policy. What is refused
  // by default is the FILE being silent or accidentally empty, because
  // "no approvers configured" and "the author forgot a key" are indistinguishable
  // from here and only one of them is safe. Same reasoning, same shape, as the
  // delivery-block refusal below: a gate that cannot be failed is worse than no
  // gate, because it looks configured.
  const rawApprovalPolicy = root["approval_policy"];
  const approvalPolicy =
    rawApprovalPolicy === undefined || rawApprovalPolicy === null ? "required" : rawApprovalPolicy;
  if (approvalPolicy !== "required" && approvalPolicy !== "review-round-only" && approvalPolicy !== "merge-is-approval") {
    throw new SchemaError(
      path,
      "approval_policy",
      `expected 'required', 'review-round-only' or 'merge-is-approval', got ${describeValue(rawApprovalPolicy)}`,
    );
  }

  const readNames = (key: string, why: string, allowEmpty = false): string[] => {
    const raw = root[key];
    if (raw === undefined || raw === null) {
      throw new SchemaError(
        path,
        key,
        `is required and must name at least one declared reviewer. ${why} Declared reviewers: ${[...declared].join(", ")}.`,
      );
    }
    const names = requireArray(path, key, raw).map((item, index): string => {
      const name = requireString(path, `${key}[${index}]`, item);
      if (!declared.has(name)) {
        throw new SchemaError(
          path,
          `${key}[${index}]`,
          `names '${name}', which is not declared in 'reviewers'. Declared: ${[...declared].join(", ")}.`,
        );
      }
      return name;
    });
    if (names.length === 0 && !allowEmpty) {
      throw new SchemaError(
        path,
        key,
        `is empty. ${why} If that is genuinely intended, it has to be said somewhere a reviewer will read it, not by omission.`,
      );
    }
    return names;
  };

  const defaultApprovers = readNames(
    "default_approvers",
    "An empty approval set makes the approve limb of the readiness gate VACUOUSLY TRUE, so a pull request would read ready with nobody having approved it.",
    approvalPolicy === "review-round-only",
  );
  if (approvalPolicy === "review-round-only" && defaultApprovers.length !== 0) {
    throw new SchemaError(
      path,
      "default_approvers",
      "must be empty when approval_policy is 'review-round-only'. Naming approvers while declaring that no separate approval is required is contradictory.",
    );
  }
  if (approvalPolicy === "merge-is-approval") {
    // Round selection still uses CSV and POSIX-space normalization. Reject
    // aliases that could lose a declared round before evaluating this mode.
    for (const [index, reviewer] of reviewers.entries()) {
      if (reviewer.name.includes(",") || /^[ \t\n\v\f\r]|[ \t\n\v\f\r]$/.test(reviewer.name)) {
        throw new SchemaError(path, `reviewers[${index}].name`,
          "merge-is-approval requires reviewer names without commas or surrounding whitespace so every declared round retains its identity.");
      }
    }
    const human = reviewers.find((reviewer) => reviewer.name === defaultApprovers[0]);
    if (defaultApprovers.length !== 1 || human?.kind !== "human" ||
        !/^\^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\$$/.test(human.loginPattern.source)) {
      throw new SchemaError(path, "default_approvers",
        "merge-is-approval requires exactly one declared reviewer with kind 'human' and a login_pattern naming one whole literal GitHub login (^login$).");
    }
  }
  const baseReviewers = readNames(
    "base_reviewers",
    "An empty base set means no reviewer is configured on any pull request unless a check enrols one, so nothing owes a round by default.",
  );

  const roundQuorum = readRoundQuorum(path, root["round_quorum"], declared);
  const excludedChecks = readCheckExclusions(path, root["checks"]);
  const versionCollision = readVersionCollision(path, root["version_collision"]);

  // `round_policy.stallMinutes` -- OPTIONAL (zheref/nen#214 item 2). A
  // repository that does not declare it gets the caller's own fixed default,
  // which is why `null` -- not a number -- is what "the file said nothing"
  // means here; a silently-substituted 30 would make this field
  // indistinguishable from "the file explicitly chose nen's default".
  const rawRoundPolicy = root["round_policy"];
  const { minRounds, maxRounds } = readRoundCaps(path, rawRoundPolicy);
  function readMinutes(key: "stallMinutes" | "enrolmentGraceMinutes"): number | null {
    if (rawRoundPolicy === undefined || rawRoundPolicy === null) return null;
    const value = requireRecord(path, "round_policy", rawRoundPolicy)[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new SchemaError(path, `round_policy.${key}`,
        `expected a non-negative number of minutes, got ${describeValue(value)}`);
    }
    return value;
  }
  const stallMinutes = readMinutes("stallMinutes");
  const enrolmentGraceMinutes = readMinutes("enrolmentGraceMinutes");

  const rawDelivery = requireRecord(path, "delivery", root["delivery"]);
  const rawPrefixes = rawDelivery["head_ref_prefixes"];
  const headRefPrefixes =
    rawPrefixes === undefined || rawPrefixes === null
      ? []
      : requireArray(path, "delivery.head_ref_prefixes", rawPrefixes).map(
          (item, index): string =>
            requireString(path, `delivery.head_ref_prefixes[${index}]`, item),
        );
  const rawLabels = rawDelivery["labels"];
  const labels =
    rawLabels === undefined || rawLabels === null
      ? []
      : requireArray(path, "delivery.labels", rawLabels).map((item, index): string =>
          requireString(path, `delivery.labels[${index}]`, item),
        );

  if (headRefPrefixes.length === 0 && labels.length === 0) {
    throw new SchemaError(
      path,
      "delivery",
      "declares neither a head-ref prefix nor a label, so no pull request could ever be recognised as a delivery PR and the carve-out is unreachable. State at least one, or delete the reviewers that rely on it.",
    );
  }

  const delivery: DeliveryIdentity = {
    authorPattern: readPattern(path, "delivery.author_pattern", rawDelivery["author_pattern"], true),
    headRefPrefixes,
    labels,
  };

  // CON-30's carve-out. OPTIONAL: a repository that has no dependency bot
  // declares none and the gate behaves exactly as it always has. Declared, it is
  // validated to the same standard as every other block here -- a carve-out that
  // is malformed must be a loud refusal at load, never a rule that silently
  // applies to nobody, because the thing it governs is whether a pull request
  // nobody reviewed can read as ready.
  const rawCarveOut = root["dependabot_carve_out"];
  let dependabotCarveOut: DependabotCarveOut | null = null;
  if (rawCarveOut !== undefined && rawCarveOut !== null) {
    const record = requireRecord(path, "dependabot_carve_out", rawCarveOut);
    const contexts = requireArray(
      path,
      "dependabot_carve_out.satisfied_by_context",
      record["satisfied_by_context"],
    ).map((item, index): string =>
      requireString(path, `dependabot_carve_out.satisfied_by_context[${index}]`, item),
    );
    // AN EMPTY LIST IS REFUSED, and this is the same refusal shape as the
    // empty-approver-set one above, for the same reason. A carve-out satisfied
    // by NO context is satisfied by nothing at all -- so it would fire on every
    // pull request that bot opens, on no evidence, and open CON-32(b) outright
    // for an author whose whole point is that nobody reviews its work. "This
    // author needs no review" and "the author forgot to list the shim's
    // contexts" are indistinguishable from here, and only one of them is safe.
    if (contexts.length === 0) {
      throw new SchemaError(
        path,
        "dependabot_carve_out.satisfied_by_context",
        "is empty. A carve-out satisfied by no context is satisfied by nothing, so it would clear the review rounds for every pull request that author opens on no evidence at all. Name the check contexts the review shim reports, or delete the block.",
      );
    }
    dependabotCarveOut = {
      authorPattern: readBotAuthorPattern(path, record["author_pattern"]),
      satisfiedByContext: contexts,
    };
  }

  const byName = new Map(
    reviewers.map((reviewer): [string, ReviewerIdentity] => [reviewer.name, reviewer]),
  );

  return {
    path,
    version: GATES_SCHEMA_VERSION,
    reviewers,
    defaultApprovers,
    approvalPolicy,
    baseReviewers,
    stallMinutes,
    ...(enrolmentGraceMinutes === null ? {} : { enrolmentGraceMinutes }),
    minRounds,
    maxRounds,
    delivery,
    dependabotCarveOut,
    roundQuorum,
    excludedChecks,
    // Spread so an identity set from a file without the key is unchanged.
    ...(versionCollision === null ? {} : { versionCollision }),
    reviewer: (name): ReviewerIdentity | undefined => byName.get(name),
  };
}

/**
 * `round_quorum` -- OPTIONAL, and REFUSED BY POINTER at load when malformed.
 *
 * Every refusal below is a quorum that would silently mean something other
 * than what it says, and each is named for the direction it would fail in:
 *
 *   * a name that is not a declared reviewer has no login pattern and no round
 *     check, so it can never have a round -- it would pad the group with a
 *     member that only ever counts as "no round";
 *   * a DUPLICATE name would count one reviewer's one round twice toward the
 *     minimum -- `any_of: [a, a], minimum: 2` reads "two reviewers" and is met
 *     by one;
 *   * `minimum` below 1 is met by nobody having reviewed -- no requirement at
 *     all, dressed as one;
 *   * `minimum` above the group's size is met by NO set of rounds -- every pull
 *     request not-ready forever, with no path out;
 *   * a non-integer `minimum` has no count of reviewers it could equal.
 *
 * `minimum` is REQUIRED rather than defaulted to 1, for the reason
 * `ignoreCase` is: "at least one" and "all of them" are both plausible
 * readings of a group, and a file that leaves it out has not said which.
 */
function readRoundQuorum(
  path: string,
  raw: unknown,
  declared: ReadonlySet<string>,
): RoundQuorum | null {
  if (raw === undefined || raw === null) return null;
  const record = requireRecord(path, "round_quorum", raw);
  const declaredList = [...declared].join(", ");

  const rawAnyOf = record["any_of"];
  if (rawAnyOf === undefined || rawAnyOf === null) {
    throw new SchemaError(
      path,
      "round_quorum.any_of",
      `is required and must name the declared reviewers the quorum is counted over. Declared reviewers: ${declaredList}.`,
    );
  }
  const anyOf: string[] = [];
  const seenAt = new Map<string, number>();
  requireArray(path, "round_quorum.any_of", rawAnyOf).forEach((item, index): void => {
    const pointer = `round_quorum.any_of[${index}]`;
    const name = requireString(path, pointer, item);
    if (!declared.has(name)) {
      throw new SchemaError(
        path,
        pointer,
        `names '${name}', which is not declared in 'reviewers'. An undeclared member has no login pattern and no round check, so it could never have a round. Declared: ${declaredList}.`,
      );
    }
    const previous = seenAt.get(name);
    if (previous !== undefined) {
      throw new SchemaError(
        path,
        pointer,
        `duplicates round_quorum.any_of[${previous}] ('${name}'); a reviewer named twice would count its one round twice toward the minimum`,
      );
    }
    seenAt.set(name, index);
    anyOf.push(name);
  });
  if (anyOf.length === 0) {
    throw new SchemaError(
      path,
      "round_quorum.any_of",
      "is empty. A quorum over nobody can never be met, so every pull request would be held not-ready with no path out. Name the reviewers, or delete the block.",
    );
  }

  const rawMinimum = record["minimum"];
  if (typeof rawMinimum !== "number" || !Number.isInteger(rawMinimum)) {
    throw new SchemaError(
      path,
      "round_quorum.minimum",
      `is required and must be an integer count of reviewers (1 to ${anyOf.length} for this any_of). It is stated rather than defaulted: "at least one" and "all of them" are both plausible readings of a group. Got ${describeValue(rawMinimum)}`,
    );
  }
  if (rawMinimum < 1) {
    throw new SchemaError(
      path,
      "round_quorum.minimum",
      `is ${rawMinimum}. A quorum below 1 is met by nobody having reviewed, which is no requirement at all; delete the block if none is meant.`,
    );
  }
  if (rawMinimum > anyOf.length) {
    throw new SchemaError(
      path,
      "round_quorum.minimum",
      `is ${rawMinimum}, but round_quorum.any_of names only ${anyOf.length} reviewer(s). No set of rounds could meet it, so every pull request would be held not-ready with no path out.`,
    );
  }
  return { anyOf, minimum: rawMinimum };
}

const ISO_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** Whether `text` is a real calendar date written `YYYY-MM-DD` (no `2026-02-30`). */
export function isIsoDate(text: string): boolean {
  const parts = ISO_DATE.exec(text);
  if (parts === null) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/**
 * The shortest literal prefix a glob must carry before its first `*`
 * (Feitan F4). Matching is by label with no origin pinning, so `*)` or `*e*`
 * would drop checks nobody named -- any app's, any workflow's. Three
 * characters is the least that still names a job (`ci *`, `check (*`).
 */
export const GLOB_MIN_LITERAL_PREFIX = 3;

/** `round_policy.minRounds` / `.maxRounds` (zheref/nen#240), each `null` when unstated. */
export interface RoundCaps {
  readonly minRounds: number | null;
  readonly maxRounds: number | null;
}

/**
 * `round_policy.minRounds` and `.maxRounds` -- OPTIONAL, and REFUSED BY
 * POINTER when malformed (zheref/nen#240). Each is a non-negative integer:
 * `0` is a statement (`maxRounds: 0` requests no round at all; `minRounds: 0`
 * owes none), never "unset" -- unset is `null`. Both stated, `minRounds` above
 * `maxRounds` is refused: the rounds owed could never be requested, so the
 * pair would hold every reviewer owed forever and say nothing about why.
 */
function readRoundCaps(path: string, raw: unknown): RoundCaps {
  if (raw === undefined || raw === null) return { minRounds: null, maxRounds: null };
  const record = requireRecord(path, "round_policy", raw);
  const read = (key: "minRounds" | "maxRounds"): number | null => {
    const value = record[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new SchemaError(
        path,
        `round_policy.${key}`,
        `expected a non-negative integer number of review rounds, got ${describeValue(value)}`,
      );
    }
    return value;
  };
  const minRounds = read("minRounds");
  const maxRounds = read("maxRounds");
  if (minRounds !== null && maxRounds !== null && minRounds > maxRounds) {
    throw new SchemaError(
      path,
      "round_policy.minRounds",
      `is ${minRounds}, above round_policy.maxRounds (${maxRounds}). The rounds a reviewer stands owed could never all be requested, so every reviewer would stay owed with no request left to make. State minRounds <= maxRounds.`,
    );
  }
  return { minRounds, maxRounds };
}

/**
 * The base-only reader `nen pr request-reviews` uses for its ceiling
 * (zheref/nen#240): the version guard and the unknown-key sweep every reader
 * of this file applies, then `round_policy`'s two caps and nothing else -- a
 * reviewer identity the verb never consults is not refused here.
 */
export function parseRoundCaps(path: string, rootValue: unknown): RoundCaps {
  const root = requireRecord(path, "$", rootValue);
  requireGatesVersion(path, root);
  refuseUnknownKeys(path, root);
  return readRoundCaps(path, root["round_policy"]);
}

/**
 * `checks.excluded` -- OPTIONAL, and REFUSED BY POINTER at load when malformed
 * (zheref/nen#249). An exclusion only ever WIDENS the verdict -- it removes a
 * check CON-32(a) would otherwise wait on -- so a malformed one must be a loud
 * refusal, never an entry silently read as something its author did not write.
 * Each refusal below is named for what it would have done instead:
 *
 *   * a missing or blank `name`, `reason`, `ruled` or `until` is a binding
 *     with part of its condition unstated;
 *   * surrounding whitespace on any field is refused on its own: a name with
 *     it matches no label, and a date with it is not the strict shape;
 *   * a name with a `*` and no `match` has two readings (literal or wildcard)
 *     and the file has not said which; guessing changes which check is dropped;
 *   * a glob whose literal prefix before the first `*` is shorter than
 *     GLOB_MIN_LITERAL_PREFIX matches checks nobody named (`*`, `*)`, `?*`);
 *   * a `ruled` or a string `until` that is not a strict, real `YYYY-MM-DD`
 *     date has no day it was ruled on or lapses on -- and a near-date string
 *     ("2026/10/01", "2026-10-1", a timestamp, fullwidth digits, a Unicode
 *     hyphen) read as a condition would NEVER lapse, so it is refused rather
 *     than reinterpreted; a condition is the explicit `{ "condition": ... }`;
 *   * an `until` date BEFORE `ruled` is born expired;
 *   * a key an entry (or its `until` object) does not define, `$` keys
 *     aside, is a condition nobody reads -- refused by the file-wide
 *     known-key sweep (zheref/nen#310) before this reader runs;
 *   * the same `name` twice (under the same `match`) is two reasons for one
 *     exclusion, and the report could quote only one of them.
 */
export function parseCheckExclusions(path: string, rootValue: unknown): DeclaredCheckExclusion[] {
  const root = requireRecord(path, "$", rootValue);
  requireGatesVersion(path, root);
  refuseUnknownKeys(path, root);
  return readCheckExclusions(path, root["checks"]);
}

/**
 * The base-only reader for `version_collision` (zheref/nen#663), modelled on
 * `parseCheckExclusions`: the version guard and the unknown-key sweep every
 * reader of this file applies, then the block and nothing else. `null` when
 * the file declares none (absent or `null`).
 */
export function parseVersionCollision(path: string, rootValue: unknown): VersionCollisionPolicy | null {
  const root = requireRecord(path, "$", rootValue);
  requireGatesVersion(path, root);
  refuseUnknownKeys(path, root);
  return readVersionCollision(path, root["version_collision"]);
}

/** The most `**` segments one `shipped_paths` glob may carry (Feitan, zheref/nen#663 round 1). */
export const MAX_GLOBSTARS = 4;

// Any C0 control, DEL or C1 control: never part of a path or a pointer a
// reader can see, and a terminal would act on it.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * `version_collision` -- OPTIONAL, and REFUSED BY POINTER when malformed. Each
 * refusal is a block that would silently read something its author did not
 * write:
 *
 *   * `version_file` is ONE file at a repository-relative path: a glob
 *     character, a `..` or `.` segment, an empty segment, a backslash, a
 *     leading `/` or a control character would name another file, several, or
 *     none;
 *   * `version_pointer` is an RFC 6901 JSON pointer (`/version`), never a
 *     pattern -- a regex over text the pull request's head controls is a ReDoS
 *     surface -- so it must start with `/` and every `~` must be `~0` or `~1`;
 *   * `shipped_paths` is a non-empty list of unique globs in
 *     ../shu/evidence/glob.ts's grammar (`*`, `**` as a whole segment, `?`).
 *     A bracket or a brace reads like a class or an expansion that grammar
 *     does not have, so it is refused rather than matched literally; more
 *     than MAX_GLOBSTARS `**` segments is refused as a backtracking bound.
 */
function readVersionCollision(path: string, raw: unknown): VersionCollisionPolicy | null {
  if (raw === undefined || raw === null) return null;
  const record = requireRecord(path, "version_collision", raw);
  const repoPath = (pointer: string, value: unknown, glob: boolean): string => {
    const stated = requireString(path, pointer, value);
    const refuse = (why: string): never => {
      throw new SchemaError(path, pointer, `(${JSON.stringify(stated)}) ${why}`);
    };
    if (stated === "") refuse("is empty; name a repository-relative path.");
    if (CONTROL_CHARACTER.test(stated)) refuse("carries a control character, which no repository path a reader can see contains.");
    if (stated.includes("\\")) refuse("carries a backslash; paths are '/'-separated on every platform.");
    if (stated.startsWith("/")) refuse("starts with '/'; it is repository-relative, never absolute.");
    if (!glob && /[*?[\]{}]/.test(stated)) refuse("carries a glob character; it names exactly ONE file.");
    if (glob && /[[\]{}]/.test(stated)) {
      refuse("carries '[', ']', '{' or '}'. The glob grammar is '*', '**' (a whole segment) and '?', so a class or a brace expansion would be matched literally -- not what it reads as.");
    }
    const segments = stated.split("/");
    if (glob && segments.filter((segment): boolean => segment === "**").length > MAX_GLOBSTARS) {
      refuse(`has more than ${MAX_GLOBSTARS} '**' segments; each one multiplies the matcher's backtracking over every changed path, and no shipped tree needs more.`);
    }
    for (const segment of segments) {
      if (segment === "") refuse("has an empty segment (a doubled or trailing '/').");
      if (segment === ".." || segment === ".") refuse(`has a '${segment}' segment, which would name a path outside what it spells.`);
      if (glob && segment !== "**" && segment.includes("**")) refuse("uses '**' inside a segment; '**' is a whole segment ('a/**/b'), and inside one it would mean '*'.");
    }
    return stated;
  };
  const versionFile = repoPath("version_collision.version_file", record["version_file"], false);
  const versionPointer = requireString(path, "version_collision.version_pointer", record["version_pointer"]);
  if (!versionPointer.startsWith("/") || CONTROL_CHARACTER.test(versionPointer) || /~(?![01])/.test(versionPointer)) {
    throw new SchemaError(
      path,
      "version_collision.version_pointer",
      `(${JSON.stringify(versionPointer)}) is not an RFC 6901 JSON pointer to a member: it must start with '/', every '~' must be written '~0' or '~1', and it carries no control character -- e.g. "/version". A pointer, never a pattern: a regex over the head's text would be a ReDoS surface.`,
    );
  }
  const rawPaths = requireArray(path, "version_collision.shipped_paths", record["shipped_paths"]);
  if (rawPaths.length === 0) {
    throw new SchemaError(
      path,
      "version_collision.shipped_paths",
      "is empty. With no shipped path no pull request ships anything, so the block would never apply; name the paths that ship (e.g. \"claude/**\"), or delete the block.",
    );
  }
  const seenAt = new Map<string, number>();
  const shippedPaths = rawPaths.map((item, index): string => {
    const pointer = `version_collision.shipped_paths[${index}]`;
    const glob = repoPath(pointer, item, true);
    const previous = seenAt.get(glob);
    if (previous !== undefined) {
      throw new SchemaError(path, pointer, `duplicates version_collision.shipped_paths[${previous}] ('${glob}').`);
    }
    seenAt.set(glob, index);
    return glob;
  });
  return { versionFile, versionPointer, shippedPaths };
}

function readCheckExclusions(path: string, raw: unknown): DeclaredCheckExclusion[] {
  if (raw === undefined || raw === null) return [];
  const checks = requireRecord(path, "checks", raw);
  const rawExcluded = checks["excluded"];
  if (rawExcluded === undefined || rawExcluded === null) return [];
  const exclusions: DeclaredCheckExclusion[] = [];
  const seenAt = new Map<string, number>();
  const text = (pointer: string, value: unknown): string => {
    const stated = requireString(path, pointer, value);
    if (stated.trim() === "") {
      throw new SchemaError(
        path,
        pointer,
        "is blank. A declared exclusion states which check, why, when it was ruled and when it lapses -- all four, because each is part of the condition the exclusion binds under.",
      );
    }
    if (stated !== stated.trim()) {
      throw new SchemaError(
        path,
        pointer,
        `(${JSON.stringify(stated)}) has leading or trailing whitespace. Every field is compared or parsed exactly as written -- a name against a check label that carries none, a date against the strict YYYY-MM-DD shape -- so the whitespace would silently change what it means. Remove it.`,
      );
    }
    return stated;
  };
  const strictDate = (pointer: string, stated: string, what: string): string => {
    if (!isIsoDate(stated)) {
      throw new SchemaError(
        path,
        pointer,
        `expected ${what} as a strict, real YYYY-MM-DD date (ASCII digits and '-', nothing else), got ${describeValue(stated)}.`,
      );
    }
    return stated;
  };
  requireArray(path, "checks.excluded", rawExcluded).forEach((entry, index): void => {
    const pointer = `checks.excluded[${index}]`;
    const record = requireRecord(path, pointer, entry);
    // An unknown key in an entry (a misspelt `untill`, hanten round 2, N10) or
    // in its `until` object was refused before this function ran, by the
    // file-wide known-key sweep (zheref/nen#310, `refuseUnknownKeys`).
    const name = text(`${pointer}.name`, record["name"]);
    const rawMatch = record["match"];
    let match: "exact" | "glob";
    if (rawMatch === undefined || rawMatch === null) {
      if (name.includes("*")) {
        throw new SchemaError(
          path,
          `${pointer}.match`,
          `is required because name '${name}' contains '*', which reads two ways: a literal asterisk or a wildcard. State "match": "glob" or "match": "exact"; a guess would change which check is dropped.`,
        );
      }
      match = "exact";
    } else if (rawMatch === "exact" || rawMatch === "glob") {
      match = rawMatch;
    } else {
      throw new SchemaError(
        path,
        `${pointer}.match`,
        `expected 'exact' or 'glob', got ${describeValue(rawMatch)}`,
      );
    }
    if (match === "glob") {
      const star = name.indexOf("*");
      const prefix = star === -1 ? name : name.slice(0, star);
      if (star !== -1 && prefix.length < GLOB_MIN_LITERAL_PREFIX) {
        throw new SchemaError(
          path,
          `${pointer}.name`,
          `('${name}') is a glob whose literal prefix before the first '*' is ${prefix.length === 0 ? "empty" : `'${prefix}'`}, shorter than ${GLOB_MIN_LITERAL_PREFIX} characters. Matching is by check label with no origin pinning, so it would drop checks nobody named -- any app's, any workflow's. Start it with the job's own name, e.g. 'check (*'.`,
        );
      }
    }
    const reason = text(`${pointer}.reason`, record["reason"]);
    const ruled = strictDate(`${pointer}.ruled`, text(`${pointer}.ruled`, record["ruled"]), "the ruling's date");
    const rawUntil = record["until"];
    let until: DeclaredCheckExclusion["until"];
    let untilDate: string | null = null;
    if (typeof rawUntil === "string") {
      until = strictDate(
        `${pointer}.until`,
        text(`${pointer}.until`, rawUntil),
        `the lapse date (a condition nen cannot evaluate is written { "condition": "<text>" })`,
      );
      if (until < ruled) {
        throw new SchemaError(
          path,
          `${pointer}.until`,
          `(${until}) is before ruled (${ruled}): the exclusion lapsed before it was ruled, so it never applied. Delete it, or correct the date.`,
        );
      }
      untilDate = until;
    } else if (isRecord(rawUntil)) {
      until = { condition: text(`${pointer}.until.condition`, rawUntil["condition"]) };
    } else {
      throw new SchemaError(
        path,
        `${pointer}.until`,
        `is required: a strict YYYY-MM-DD lapse date, or { "condition": "<text>" } for a lapse nen cannot evaluate. Got ${describeValue(rawUntil)}.`,
      );
    }
    const key = `${match}\u0000${name}`;
    const previous = seenAt.get(key);
    if (previous !== undefined) {
      throw new SchemaError(
        path,
        `${pointer}.name`,
        `duplicates checks.excluded[${previous}].name ('${name}'); two declarations for one exclusion means the report could quote only one reason and one lapse`,
      );
    }
    seenAt.set(key, index);
    exclusions.push({ name, match, reason, ruled, until, untilDate });
  });
  return exclusions;
}

export function loadGateIdentities(repoRoot: string): GateIdentities {
  const { path, text } = readSchemaFile(repoRoot, GATES_FILE);
  return parseGateIdentities(path, parseGatesText(path, text));
}

// ── DUPLICATE KEYS ARE REFUSED, NEVER COLLAPSED (Feitan F3) ──────────────────
//
// `JSON.parse` keeps the LAST of two equal keys in one object and says nothing,
// so `{"round_policy":{"maxRounds":1,"maxRounds":999}}` reads as 999 -- and a
// reviewer of the file sees the 1. Every reader of `nen/gates.json` text goes
// through `parseGatesText`, which scans for a repeated key BEFORE parsing and
// refuses the file by pointer (a usage error, exit 2, where the verb refuses a
// gates file at all).

/** A key that appears twice in one object of `nen/gates.json`. */
export class GatesDuplicateKeyError extends SchemaError {
  readonly key: string;

  constructor(path: string, pointer: string, key: string) {
    super(
      path,
      pointer,
      `carries the key ${visibleKey(key)} twice. JSON keeps only the last of the two, so the other value would be dropped without a word -- refused, so the file says one thing (Feitan F3). Remove one of them.`,
    );
    this.name = "GatesDuplicateKeyError";
    this.key = key;
  }
}

/**
 * The first key repeated within one object of `text`, with the pointer of
 * that object (`$` for the root, else e.g. `round_policy` or `reviewers[1]`),
 * or `null`. A scan over the raw text, string- and escape-aware; text that is
 * not JSON is left for `JSON.parse` to refuse.
 */
export function findDuplicateKey(text: string): { readonly pointer: string; readonly key: string } | null {
  return findDuplicateKeys(text)[0] ?? null;
}

/**
 * EVERY key repeated within one object of `text`, in document order -- the
 * same scan as `findDuplicateKey`, which is its first entry. Exported so a
 * loader that refuses repeats only inside ONE block (`nen/contract.json`'s
 * `project.targets`, `nen/workflow.json`'s `deploy` -- zheref/nen#300) is not
 * blinded by an earlier, out-of-scope repeat elsewhere in the same file.
 */
export function findDuplicateKeys(text: string): readonly { readonly pointer: string; readonly key: string }[] {
  const found: { readonly pointer: string; readonly key: string }[] = [];
  interface ObjectFrame {
    readonly kind: "object";
    readonly path: string;
    readonly keys: Set<string>;
    expectKey: boolean;
    lastKey: string | null;
  }
  interface ArrayFrame {
    readonly kind: "array";
    readonly path: string;
    index: number;
  }
  const stack: (ObjectFrame | ArrayFrame)[] = [];
  const childPath = (): string => {
    const top = stack[stack.length - 1];
    if (top === undefined) return "$";
    if (top.kind === "array") return `${top.path}[${top.index}]`;
    const key = pointerSegment(top.lastKey ?? "?");
    return top.path === "$" ? key : `${top.path}.${key}`;
  };
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top?.kind === "object" && top.expectKey) {
        let key: string;
        try {
          key = JSON.parse(text.slice(i, j + 1)) as string;
        } catch {
          return found;
        }
        if (top.keys.has(key)) found.push({ pointer: top.path, key });
        top.keys.add(key);
        top.lastKey = key;
        top.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (char === "{") stack.push({ kind: "object", path: childPath(), keys: new Set(), expectKey: true, lastKey: null });
    else if (char === "[") stack.push({ kind: "array", path: childPath(), index: 0 });
    else if (char === "}" || char === "]") stack.pop();
    else if (char === ",") {
      const top = stack[stack.length - 1];
      if (top?.kind === "object") top.expectKey = true;
      else if (top?.kind === "array") top.index += 1;
    }
    i += 1;
  }
  return found;
}

/**
 * Refuse, by pointer, the first key repeated inside one BLOCK of a file
 * (zheref/nen#300, Feitan N1). `within` names the block's pointer -- a repeat
 * in the block's own object, in any object below it, or of the block's own
 * key at the root is refused; every other repeat in the file is left alone,
 * because that file's other blocks have not adopted the rule. The scan is
 * `findDuplicateKeys`, the one gates.json goes through.
 */
export function refuseDuplicateKeyWithin(path: string, text: string, within: string): void {
  const dot = within.lastIndexOf(".");
  const parent = dot === -1 ? "$" : within.slice(0, dot);
  const own = dot === -1 ? within : within.slice(dot + 1);
  const hit = findDuplicateKeys(text).find(
    ({ pointer, key }): boolean =>
      pointer === within || pointer.startsWith(`${within}.`) || (pointer === parent && key === own),
  );
  if (hit === undefined) return;
  throw new SchemaError(
    path,
    hit.pointer === "$" ? hit.key : hit.pointer,
    `carries the key ${visibleKey(hit.key)} twice. JSON keeps only the last of the two, so the other value would be dropped without a word -- refused, so the file says one thing. Remove one of them.`,
  );
}

/**
 * `nen/gates.json` text to a value: duplicate keys refused by pointer
 * (`GatesDuplicateKeyError`), then `JSON.parse`, its failure a path-bearing
 * `SchemaError`. The one door every reader of the file's text goes through.
 */
export function parseGatesText(path: string, text: string): unknown {
  const duplicate = findDuplicateKey(text);
  if (duplicate !== null) throw new GatesDuplicateKeyError(path, duplicate.pointer, duplicate.key);
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new SchemaError(path, null, `is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
}
