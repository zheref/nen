// src/pr/mergedelivery.ts -- `nen pr merge <ref> --delivery`: a run's OWN
// pull request, merged into a NON-MAIN, UNPROTECTED base, and nothing wider
// (zheref/nen#286).
//
// NARROWED BY RULING (maintainer, 2026-10-03: "Narrow to non-main bases").
// zheref/nen#286 was filed on the 2026-09-29 ruling that a run merges the PR it
// authored at its terminus. The merge-authority ruling of 2026-09-30
// (zheref/hatsu docs/ROSTER.md § Rulings of 2026-09-30 -- En never merges)
// superseded it: a merge into the trunk is the maintainer's, and a run merges
// only into its own non-main integration branch (futon's). So this form
// REFUSES BY RULING -- exit 2, the whole transcript still printed and the
// `--json` document still emitted -- a pull request whose base is a PROTECTED
// NAME. There is no flag that widens it, and none will be added here.
//
// THE PROTECTED NAMES (hanten round 1 on NN#286, Feitan F2/F7):
//   * GitHub's default branch (`defaultBranchRef`);
//   * `branch.base` in THIS checkout's `nen/workflow.json`;
//   * `branch.base` in `nen/workflow.json` AT THE PR'S BASE COMMIT (the FEI-3
//     route ./mergeunit.ts takes for `release.unitPaths`) -- so a head that
//     edits `branch.base` cannot argue its own way past the refusal;
//   * `branch.base` in `nen/workflow.json` AT THE DEFAULT BRANCH;
//   * any branch GitHub reports `protected: true`, or that a ruleset targets.
// A `refs/heads/` prefix is stripped before any comparison. Every one of these
// reads that FAILS makes the base UNKNOWN: the base gate fails (exit 1),
// nothing is merged -- unless a name that WAS read already refuses (exit 2).
//
// AN AUTO-MERGE CHAIN IS REFUSED TOO (F4): an open pull request whose HEAD is
// this PR's base, aimed at a protected name with auto-merge enabled, would
// carry this merge into the trunk the moment it landed.
//
// A RUN'S OWN PR (F1) is the whose-pr gate's author/viewer check PLUS the head
// ref matching the run form of `branch.template` (base commit's policy):
// `{model}/{persona}/{descriptor}` reads as three non-empty segments.
//
// Every other gate is ../pr/mergeunit.ts's, reused rather than restated: `pr
// ready` IN-PROCESS (with `--require-head` passed through), the head pin
// against the ONE `gh pr view` this module makes, `pr body-check`, and the
// same `executeMerge` tail -- `gh pr merge <n> --merge --match-head-commit
// <judgedHead>`, never --admin, never --auto, `merged` only on a MERGED
// re-read.
//
// THE BASE IS READ THREE TIMES UNDER --run. `gh pr merge` pins the head but
// not the base, so the base is re-read immediately before the merge (a
// retarget onto a protected name is refused by ruling, any other retarget is
// a failed `base (re-read)` gate), and once more AFTER it: a merge that landed
// in a protected name, or in any base other than the one gated, is exit 7 --
// merged without authority, the maintainer must be told. The window between
// the pre-merge re-read and GitHub's own merge is the one nothing on this
// side can close; the post-merge read is what makes it loud when it bites.

import {
  runBodyCheckGate,
  computePinGate,
  executeMerge,
  resolveMergeRef,
  resolveTargetForMerge,
  runReadyGate,
  runWhoseGate,
  MergeUnitUsageError,
  type GateOutcome,
  type PrOnce,
} from "./mergeunit.js";
import type { BodyRequirement } from "./bodycheck.js";
import { loadWorkflow, parseBranchPolicy, parseChildAutonomyPolicy, type ChildAutonomyPolicy } from "../schema/workflow.js";
import { fetchChangedFiles, fetchJsonAtRef, UnitCheckTruncatedError, type JValue } from "../release/unitcheck.js";
import { SchemaError } from "../schema/errors.js";
import { GH, mustJson, redactRemoteCredentials, ToolError, type Seams } from "../seam/exec.js";
import type { PrReadyDeps } from "../verbs/pr_ready.js";
import type { Target } from "../github/target.js";
import { closingLinksConjunct, ConvergeReadError, convergeInputFromView, criteriaConjunct } from "./converge.js";
import { DEFAULT_COVERAGE_POLICY, type CoveragePolicy } from "../issue/criteria.js";
import type { IssueSectionsCatalogue } from "../issue/shape.js";
import { plainLine } from "../cli/plain.js";

export const MERGE_DELIVERY_CONTRACT = "nen.pr.merge-delivery/v0.1";

/** Refused by ruling: the base is a protected name. Shares 2 with usage, told apart by the transcript's own line and `refused: true`. */
export const EXIT_REFUSED_BY_RULING = 2;

/** gh merged the pull request into a protected name, or a base other than the one gated: merged WITHOUT authority. */
export const EXIT_MERGED_OUTSIDE_AUTHORITY = 7;

/** The ruling every base refusal names, verbatim, so a transcript can be traced back to it. */
export const MERGE_AUTHORITY_RULING =
  "the maintainer's merge-authority ruling of 2026-09-30: a merge into the trunk is the maintainer's, and a run merges only into a non-main integration branch";

const SHA_PREFIX = /^[0-9a-f]{7,40}$/i;
/** A full commit object id: SHA-1 (40) or SHA-256 (64) hex. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export interface MergeDeliveryReport {
  readonly contract: string;
  readonly target: string;
  readonly pr: number;
  /** The pull request's base branch as read (`refs/heads/` stripped), or `null` when it could not be read. */
  readonly base: string | null;
  /** True only when every base read succeeded and the base is no protected name. */
  readonly baseOk: boolean;
  /** True when the base is a protected name: refused by ruling, exit 2. */
  readonly refused: boolean;
  readonly defaultBranch: string | null;
  readonly configuredBase: string;
  /** `branch.base` at the PR's base commit; `null` when it could not be read. */
  readonly baseCommitBase: string | null;
  /** `branch.base` at the default branch; `null` when it could not be read. */
  readonly defaultBranchBase: string | null;
  /** GitHub's `protected` for the base; `null` when unread. */
  readonly baseProtected: boolean | null;
  /** How many DISTINCT rulesets (by `ruleset_id`) target the base; `null` when unread. */
  readonly baseRulesets: number | null;
  readonly ready: boolean;
  readonly pinOk: boolean;
  readonly bodyOk: boolean;
  /** The criteria-coverage conjunct (Hatsu HR-11, Akatsuki CON-17(c); zheref/nen#479 AC-3) at the judged head. */
  readonly criteriaOk: boolean;
  /** The closing-issue links conjunct (zheref/nen#483 AC-1), read in the same fetch. */
  readonly linksOk: boolean;
  readonly wholeOk: boolean;
  readonly ok: boolean;
  readonly ran: boolean;
  readonly spawnFailed: boolean;
  readonly mergeArgv: readonly string[] | null;
  readonly judgedHead: string | null;
  readonly requiredHead: string | null;
  readonly state: string | null;
  /** The base the pre-merge re-read answered under --run; `null` when there was none or it named none. */
  readonly rereadBase: string | null;
  /** The base the post-merge re-read answered, whatever the state; `null` when there was none or it named none. */
  readonly mergedBase: string | null;
  /**
   * True when gh accepted the merge and the post-merge re-read names a
   * protected name, a base other than the one gated, no base at all, or could
   * not be read -- merged (or queued) without confirmed authority, exit 7.
   */
  readonly outsideAuthority: boolean;
  readonly gates: readonly GateOutcome[];
}

export interface MergeDeliveryOutcome {
  readonly report: MergeDeliveryReport;
  readonly lines: readonly string[];
}

export interface MergeDeliveryOptions {
  readonly child?: boolean;
  readonly beforeMerge?: (fact: { target: string; pr: number; base: string; judgedSha: string }) => void;
  readonly typedRef: string;
  readonly repoFlag: string | null;
  readonly requirements: readonly BodyRequirement[];
  readonly requireHead: string | null;
  readonly run: boolean;
  readonly seams: Seams;
  readonly root: string;
  readonly deps?: PrReadyDeps;
  /** The issue-sections catalogue the criteria are read with (`--catalogue`); null: `AC-{n}` rows anywhere in the body. */
  readonly catalogue?: IssueSectionsCatalogue | null;
  /** The catalogue's coverage rules; absent: the defaults (`missing`, `contradicts` block; evidence required). */
  readonly policy?: CoveragePolicy;
}

/** `PrOnce` plus the NAMES and the closing list the delivery form adds to the one fetch. */
interface DeliveryPrOnce extends PrOnce {
  readonly baseRefName?: unknown;
  readonly headRefName?: unknown;
  readonly closingIssuesReferences?: unknown;
  readonly url?: unknown;
}

const DELIVERY_PR_ONCE_FIELDS = "headRefOid,baseRefOid,baseRefName,headRefName,body,isCrossRepository,author,state,closingIssuesReferences,url";
const CHILD_HOLD_FIELDS = "isDraft,reviewDecision";

interface ChildHoldState {
  readonly isDraft?: unknown;
  readonly reviewDecision?: unknown;
}

function childHold(pr: ChildHoldState): string | null {
  if (pr.isDraft === true) return "the child PR is a draft";
  if (pr.isDraft !== false) return "draft status could not be read";
  switch (pr.reviewDecision) {
    case "CHANGES_REQUESTED": return "GitHub reports changes requested";
    case "REVIEW_REQUIRED": return "GitHub reports a required review is outstanding";
    case "APPROVED":
    case "":
    case null: return null;
    default: return "GitHub review decision could not be read";
  }
}

/**
 * The criteria and closing-link conjuncts (zheref/nen#479 AC-3, #483 AC-1):
 * the very facts `pr converge` reports, computed from the ONE fetch this
 * module made -- so the body, the closing list and the head are the head pin's
 * -- with each closing issue then read. A read that did not finish fails both
 * gates, never passes them.
 */
function runConvergenceGates(options: MergeDeliveryOptions, target: Target, prNumber: number, prOnce: DeliveryPrOnce | null, fetchFailure: string | null, defaultBranch: string | null): [GateOutcome, GateOutcome] {
  const failed = (why: string): [GateOutcome, GateOutcome] => [
    { name: "criteria", ok: false, lines: [`criteria: ${why} -- refused: could not look is never covered.`] },
    { name: "closing links", ok: false, lines: [`closing links: ${why} -- refused.`] },
  ];
  if (prOnce === null) return failed(fetchFailure ?? "the pull request was never fetched");
  try {
    const input = convergeInputFromView(options.seams, target, prNumber, prOnce as unknown as Record<string, unknown>, options.catalogue ?? null, defaultBranch);
    const criteria = criteriaConjunct(input, options.policy ?? DEFAULT_COVERAGE_POLICY);
    const links = closingLinksConjunct(input, target);
    // PLAIN AT THE BOUNDARY (Feitan F2 on zheref/nen#526): these lines quote
    // the pull request's body, text this merge did not write.
    return [
      { name: criteria.name, ok: criteria.ok, lines: criteria.lines.map(plainLine) },
      { name: links.name, ok: links.ok, lines: links.lines.map(plainLine) },
    ];
  } catch (error) {
    if (error instanceof ConvergeReadError) return failed(redactRemoteCredentials(error.message));
    throw error;
  }
}

/** `refs/heads/main` and `main` name one branch (F7). */
export function stripHeads(name: string): string {
  return name.startsWith("refs/heads/") ? name.slice("refs/heads/".length) : name;
}

/** A branch name as GitHub answered it: a non-empty string, `refs/heads/` stripped -- or `null` (F5). */
function branchName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = stripHeads(raw.trim());
  return name === "" ? null : name;
}

/**
 * A branch name as ONE percent-encoded path component (Copilot round 1 on
 * NN-PR-#377): `branches/{branch}` and `rules/branches/{branch}` take the
 * whole name as one segment, so `opus/kurapika/x` is sent as
 * `opus%2Fkurapika%2Fx` -- per-segment encoding addressed a different URL and
 * blocked every run-style base.
 */
function branchPath(name: string): string {
  return encodeURIComponent(name);
}

/** GitHub's own default branch -- the same `gh repo view` read ../runner/preflight.ts makes. `null` when it named none. */
function fetchDefaultBranch(seams: Seams, target: Target): string | null {
  const answer = mustJson<{ readonly defaultBranchRef?: { readonly name?: unknown } | null }>(seams, GH, [
    "repo",
    "view",
    target.slug,
    "--json",
    "defaultBranchRef",
  ]);
  return branchName(answer?.defaultBranchRef?.name);
}

/** What `nen/workflow.json` at one ref says; each field `null` when UNKNOWN, never a pass. */
interface PolicyAtRef {
  readonly child?: ChildAutonomyPolicy;
  readonly branchBase: string | null;
  readonly template: string | null;
}

/**
 * `branch.base` and `branch.template` as `nen/workflow.json` states them AT
 * ONE REF, through ../release/unitcheck.ts's `fetchJsonAtRef` (the FEI-3
 * route). A file that could not be read -- an absent file included, since the
 * contents route answers both alike -- is UNKNOWN for both. A file that was
 * read and states no `branch` (or a `branch` with no such key) takes the
 * schema's own default, exactly as ../schema/workflow.ts's loader does; a
 * `branch` that is not an object, or a value that is not a non-empty string,
 * is UNKNOWN.
 */
function readPolicyAt(seams: Seams, target: Target, ref: string): PolicyAtRef {
  const root = fetchJsonAtRef(seams, target, "nen/workflow.json", encodeURIComponent(ref));
  if (root === null || root.kind !== "object") return { branchBase: null, template: null };
  // Held to ../schema/workflow.ts's OWN `branch` rules (Copilot round 1):
  // a template with no `{descriptor}`, a base git or a shell would not take,
  // a near-miss key -- any refusal there is UNREADABLE here, never a pass.
  try {
    const policy = parseBranchPolicy(`${target.slug}@${ref}:nen/workflow.json`, toPlain(root.entries.get("branch")));
    return { branchBase: branchName(policy.base), template: policy.template, child: parseChildAutonomyPolicy(`${target.slug}@${ref}:nen/workflow.json`, toPlain(root.entries.get("childAutonomy"))) };
  } catch (error) {
    if (error instanceof SchemaError) return { branchBase: null, template: null };
    throw error;
  }
}

/** A `JValue` as the plain value `JSON.parse` would have produced -- what the schema parsers take. */
function toPlain(value: JValue | undefined): unknown {
  if (value === undefined) return undefined;
  switch (value.kind) {
    case "object":
      return Object.fromEntries([...value.entries].map(([key, entry]): [string, unknown] => [key, toPlain(entry)]));
    case "array":
      return value.items.map((item): unknown => toPlain(item));
    case "number":
      return value.value;
    case "string":
    case "boolean":
      return value.value;
    default:
      return null;
  }
}

/**
 * The run form of a `branch.template` as an anchored pattern (F1): every
 * `{token}` is one non-empty segment with no '/', every literal is itself.
 * `{model}/{persona}/{descriptor}` therefore reads as three non-empty segments.
 */
export function runBranchPattern(template: string): RegExp {
  const source = template
    .split(/(\{[^}]*\})/)
    .map((part): string => (/^\{[^}]*\}$/.test(part) ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`);
}

/** GitHub's protection for one branch (F2): the classic flag and the rulesets that target it. */
type Protection =
  | { readonly ok: true; readonly protected: boolean; readonly rules: number; readonly rulesets: number }
  | { readonly ok: false; readonly message: string };

/**
 * DISTINCT rulesets behind a `rules/branches` answer (hanten round 2, N2):
 * GitHub lists one entry per RULE, and one ruleset commonly carries several.
 * An entry with no `ruleset_id` counts as its own.
 */
function distinctRulesets(rules: readonly unknown[]): number {
  const ids = new Set<string>();
  rules.forEach((rule, index): void => {
    const id = typeof rule === "object" && rule !== null ? (rule as { readonly ruleset_id?: unknown }).ruleset_id : undefined;
    ids.add(typeof id === "number" || typeof id === "string" ? `id:${String(id)}` : `rule:${index}`);
  });
  return ids.size;
}

function readProtection(seams: Seams, target: Target, base: string): Protection {
  try {
    const branch = mustJson<{ readonly protected?: unknown } | null>(seams, GH, ["api", `repos/${target.slug}/branches/${branchPath(base)}`]);
    if (typeof branch?.protected !== "boolean") return { ok: false, message: `GitHub answered no 'protected' flag for '${base}'` };
    const rules = mustJson<unknown>(seams, GH, ["api", `repos/${target.slug}/rules/branches/${branchPath(base)}`]);
    if (!Array.isArray(rules)) return { ok: false, message: `GitHub's rules for '${base}' are not a list` };
    return { ok: true, protected: branch.protected, rules: rules.length, rulesets: distinctRulesets(rules) };
  } catch (error) {
    if (error instanceof ToolError) return { ok: false, message: redactRemoteCredentials(error.message) };
    throw error;
  }
}

interface ChainEntry {
  readonly number?: unknown;
  readonly baseRefName?: unknown;
  readonly autoMergeRequest?: unknown;
}

/**
 * `gh pr list`'s ceiling for the chain read (Copilot round 1): its default of
 * 30 would silently drop the 31st open pull request. A page that comes back
 * FULL cannot be told from a list that was cut off, so it is refused as
 * incomplete -- unknown, exit 1 -- rather than read as every entry there is.
 */
export const CHAIN_LIMIT = 1000;

/** F4: the open pull requests whose HEAD is this PR's base -- all of them, or a refusal. */
function readChain(seams: Seams, target: Target, base: string): { readonly ok: true; readonly entries: readonly ChainEntry[] } | { readonly ok: false; readonly message: string } {
  let entries: unknown;
  try {
    entries = mustJson<unknown>(seams, GH, [
      "pr",
      "list",
      "--repo",
      target.slug,
      "--head",
      base,
      "--state",
      "open",
      "--limit",
      String(CHAIN_LIMIT),
      "--json",
      "number,baseRefName,autoMergeRequest",
    ]);
  } catch (error) {
    if (error instanceof ToolError) return { ok: false, message: redactRemoteCredentials(error.message) };
    throw error;
  }
  if (!Array.isArray(entries)) return { ok: false, message: "gh pr list answered something that is not a list" };
  if (entries.length >= CHAIN_LIMIT) {
    return { ok: false, message: `gh pr list returned ${entries.length} entries, its --limit of ${CHAIN_LIMIT}, so the list may be cut off and its completeness cannot be proven` };
  }
  return { ok: true, entries: entries as readonly ChainEntry[] };
}


// Check one hop: the base may itself be an open PR targeting a human gate.
function checkAutoMergeChain(seams: Seams, target: Target, base: string, names: ReadonlyMap<string, readonly string[]>): { unknowns: string[]; carried: string[] } {
  const chain = readChain(seams, target, base);
  const unknowns: string[] = [];
  const carried: string[] = [];
  if (!chain.ok) {
    unknowns.push(`could not list the open pull requests whose head is '${base}' (${chain.message})`);
    return { unknowns, carried };
  }
  for (const entry of chain.entries) {
    if (entry.autoMergeRequest === null || entry.autoMergeRequest === undefined) continue;
    const into = branchName(entry.baseRefName);
    if (into === null) {
      unknowns.push(`auto-merge pull request #${String(entry.number)} answered no base branch name, so where it would carry this merge is unknown`);
      continue;
    }
    const label = `#${String(entry.number)} into '${into}'`;
    if (names.has(into)) {
      carried.push(label);
      continue;
    }
    const protection = readProtection(seams, target, into);
    if (!protection.ok) {
      unknowns.push(`could not read GitHub's protection for auto-merge target '${into}' of #${String(entry.number)} (${protection.message})`);
      continue;
    }
    const why = protectedReasons(into, names, protection);
    if (why.length > 0) carried.push(`${label} (${why.join(" and ")})`);
  }
  return { unknowns, carried };
}

function protectedReasons(name: string, names: ReadonlyMap<string, readonly string[]>, protection: Protection | null): string[] {
  const reasons = [...(names.get(name) ?? [])];
  if (protection !== null && protection.ok) {
    if (protection.protected) reasons.push("a protected branch (GitHub branch protection)");
    if (protection.rules > 0) reasons.push(`targeted by ${protection.rules} rule(s) from ${protection.rulesets} ruleset(s)`);
  }
  return reasons;
}

/**
 * The maintainer's own lines (N9). Refused before the gates: `pr ready` was
 * NOT evaluated, so the check comes before the merge. Refused on the re-read
 * (round 2, N3): `pr ready` PASSED at the judged head and the base moved.
 */
function handOver(target: Target, prNumber: number, head: string, passedAt: string | null = null): string[] {
  return [
    passedAt === null
      ? "'pr ready' was NOT evaluated -- the maintainer's own check, then the merge:"
      : `'pr ready' passed at ${passedAt}; the base moved -- the maintainer's own check, then the merge:`,
    `  nen pr ready ${prNumber} --gh-repo ${target.slug} --require-head ${head}`,
    `  gh pr merge ${prNumber} --repo ${target.slug} --merge --match-head-commit ${head}`,
  ];
}

/**
 * The `--require-head` half of the head pin: `pr ready` already refuses a
 * mismatch (no verdict, no judged head), so this only restates, on the pin
 * gate's own line, which commit the caller pinned.
 */
function pinWithRequiredHead(pin: GateOutcome, requireHead: string | null, judgedHead: string | null): GateOutcome {
  if (requireHead === null) return pin;
  if (judgedHead === null || !judgedHead.toLowerCase().startsWith(requireHead.toLowerCase())) {
    return {
      name: pin.name,
      ok: false,
      lines: [...pin.lines, `head pin: --require-head ${requireHead} is not the head 'pr ready' judged (${judgedHead ?? "none"}) -- refused.`],
    };
  }
  return { name: pin.name, ok: pin.ok, lines: [...pin.lines, `head pin: --require-head ${requireHead} matches`] };
}

/** F1: the author/viewer gate, plus the head ref in the run form of the base commit's `branch.template`. */
function runOwnGate(seams: Seams, prOnce: DeliveryPrOnce | null, fetchFailure: string | null, template: string | null): GateOutcome {
  const whose = runWhoseGate(seams, prOnce, fetchFailure);
  if (prOnce === null) return whose;
  const head = branchName(prOnce.headRefName);
  let line: string;
  let ok = false;
  if (template === null) {
    line = "whose pr: branch.template at the pull request's base commit could not be read -- a run's own branch cannot be recognised, refused.";
  } else if (head === null) {
    line = "whose pr: the pull request answered no head branch name -- refused.";
  } else if (!runBranchPattern(template).test(head)) {
    line = `whose pr: head '${head}' is not in the run form of branch.template '${template}' -- not a run's own pull request, refused.`;
  } else {
    ok = true;
    line = `whose pr: head '${head}' is in the run form of branch.template '${template}'`;
  }
  return { name: whose.name, ok: whose.ok && ok, lines: [...whose.lines, line] };
}

/**
 * The policy a merge is judged against must not be the policy the same merge
 * changes (zheref/nen#372, Feitan 3) -- the refusal `--release-unit` has made
 * since Feitan FEI-3 item 5, now on the delivery form too. A pull request that
 * adds, edits, renames or deletes `nen/workflow.json` or `nen/gates.json` is
 * refused: its own `pr ready` reads both at the base, but a merge on a verdict
 * any fallback widened would land the widening. A changed-file list that
 * could not be read in full is a failed gate, never a pass.
 */
function runPolicyFilesGate(seams: Seams, target: Target, prNumber: number): GateOutcome {
  const name = "policy files";
  let changed;
  try {
    changed = fetchChangedFiles(seams, target, prNumber);
  } catch (error) {
    if (error instanceof UnitCheckTruncatedError || error instanceof ToolError) {
      return { name, ok: false, lines: [`policy files: the changed files could not be read in full (${redactRemoteCredentials(error.message)}) -- refused.`] };
    }
    throw error;
  }
  const policyFiles = new Set(["nen/workflow.json", "nen/gates.json"]);
  const touched = changed.filter(
    // Case-insensitively (round 2, Feitan 4): on a case-insensitive checkout
    // `NEN/gates.json` can supply the bytes local readers see as nen/gates.json.
    (file): boolean =>
      policyFiles.has(file.path.toLowerCase()) ||
      (file.previousPath !== null && policyFiles.has(file.previousPath.toLowerCase())),
  );
  if (touched.length > 0) {
    return {
      name,
      ok: false,
      lines: [
        `policy files: this pull request changes ${[...new Set(touched.map((file): string => `'${file.path}'`))].join(", ")} -- refused. The policy a merge is judged against must not be the policy this same merge is changing.`,
      ],
    };
  }
  return { name, ok: true, lines: ["policy files: changes neither 'nen/workflow.json' nor 'nen/gates.json'"] };
}

/**
 * Runs the delivery form. A base that is a protected name is REFUSED BY
 * RULING: the outcome carries `refused: true` and the adapter exits 2, the
 * transcript and `--json` document still emitted. A base that could not be
 * established is an ordinary failed gate (exit 1), every other gate still
 * evaluated, because "could not tell" is not the ruling's refusal.
 */
export async function mergeDelivery(options: MergeDeliveryOptions): Promise<MergeDeliveryOutcome> {
  if (options.child === true && options.requireHead === null) {
    throw new MergeUnitUsageError("--child requires --require-head <sha>");
  }
  if (options.requireHead !== null && !SHA_PREFIX.test(options.requireHead)) {
    throw new MergeUnitUsageError(`--require-head takes a commit SHA of 7 to 40 hex digits (got '${options.requireHead}').`);
  }
  const ref = resolveMergeRef(options.typedRef);
  const target = resolveTargetForMerge(options.seams, options.root, ref);

  let checkout: ReturnType<typeof loadWorkflow>["workflow"];
  try {
    checkout = loadWorkflow(options.root).workflow;
  } catch (error) {
    if (error instanceof SchemaError) throw new MergeUnitUsageError(error.message);
    throw error;
  }
  const configuredBase = stripHeads(checkout.branch.base);

  const unknowns: string[] = [];
  let prOnce: (DeliveryPrOnce & ChildHoldState) | null = null;
  let fetchFailure: string | null = null;
  try {
    const fields = options.child === true ? `${DELIVERY_PR_ONCE_FIELDS},${CHILD_HOLD_FIELDS}` : DELIVERY_PR_ONCE_FIELDS;
    prOnce = mustJson<DeliveryPrOnce & ChildHoldState>(options.seams, GH, ["pr", "view", String(ref.number), "--repo", target.slug, "--json", fields]);
  } catch (error) {
    if (error instanceof ToolError) fetchFailure = `could not fetch the pull request (${redactRemoteCredentials(error.message)})`;
    else throw error;
  }
  if (fetchFailure !== null) unknowns.push(fetchFailure);

  const base = prOnce === null ? null : branchName(prOnce.baseRefName);
  if (prOnce !== null && base === null) unknowns.push("the pull request answered no base branch name");
  const baseOid = prOnce !== null && typeof prOnce.baseRefOid === "string" && OBJECT_ID.test(prOnce.baseRefOid) ? prOnce.baseRefOid : null;
  if (prOnce !== null && baseOid === null) unknowns.push(`the pull request's baseRefOid '${String(prOnce.baseRefOid)}' is not a commit SHA`);

  let defaultBranch: string | null = null;
  try {
    defaultBranch = fetchDefaultBranch(options.seams, target);
    if (defaultBranch === null) unknowns.push(`${target.slug} answered no default branch`);
  } catch (error) {
    if (error instanceof ToolError) unknowns.push(`could not read the repository's default branch (${redactRemoteCredentials(error.message)})`);
    else throw error;
  }

  const baseCommitPolicy: PolicyAtRef = baseOid === null ? { branchBase: null, template: null } : readPolicyAt(options.seams, target, baseOid);
  if (baseOid !== null && baseCommitPolicy.branchBase === null) {
    unknowns.push(`could not read branch.base from nen/workflow.json at the pull request's base commit (${baseOid}) -- the configured base is unknown`);
  }
  const defaultPolicy = defaultBranch === null ? { branchBase: null, template: null } : readPolicyAt(options.seams, target, defaultBranch);
  const defaultBranchBase = defaultPolicy.branchBase;
  if (defaultBranch !== null && defaultBranchBase === null) {
    unknowns.push(`could not read branch.base from nen/workflow.json at the default branch ('${defaultBranch}')`);
  }
  const protection = base === null ? null : readProtection(options.seams, target, base);
  if (protection !== null && !protection.ok) unknowns.push(`could not read GitHub's protection for '${base}' (${protection.message})`);

  // Every protected NAME, each with what makes it one.
  const names = new Map<string, string[]>();
  const add = (name: string | null, why: string): void => {
    if (name !== null) names.set(name, [...(names.get(name) ?? []), why]);
  };
  add(defaultBranch, `the repository's default branch ('${defaultBranch}')`);
  add(configuredBase, `this checkout's nen/workflow.json branch.base ('${configuredBase}')`);
  add(baseCommitPolicy.branchBase, `the base commit's nen/workflow.json branch.base ('${baseCommitPolicy.branchBase}')`);
  add(defaultBranchBase, `the default branch's nen/workflow.json branch.base ('${defaultBranchBase}')`);
  const childPolicies = options.child === true ? [checkout.childAutonomy, baseCommitPolicy.child, defaultPolicy.child] : [];
  for (const policy of childPolicies) for (const name of policy?.humanGatedBases ?? []) add(stripHeads(name), "declared human-gated base (childAutonomy)");


  const readHead = prOnce !== null && typeof prOnce.headRefOid === "string" ? prOnce.headRefOid : "<head>";
  const facts = {
    contract: options.child === true ? "nen.pr.merge-child/v0.1" : MERGE_DELIVERY_CONTRACT,
    target: target.slug,
    pr: ref.number,
    base,
    defaultBranch,
    configuredBase,
    baseCommitBase: baseCommitPolicy.branchBase,
    defaultBranchBase,
    baseProtected: protection !== null && protection.ok ? protection.protected : null,
    baseRulesets: protection !== null && protection.ok ? protection.rulesets : null,
    requiredHead: options.requireHead,
    rereadBase: null as string | null,
  };

  /** Refused by ruling (N6): the gates so far plus the refusal, exit 2, the document still emitted. */
  const refuse = (refusal: string, gatesSoFar: readonly GateOutcome[], partial: Partial<MergeDeliveryReport> = {}): MergeDeliveryOutcome => {
    const onReread = gatesSoFar.length > 0;
    const head = partial.judgedHead ?? readHead;
    const refusalGate: GateOutcome = {
      name: onReread ? "base (re-read)" : "base",
      ok: false,
      lines: [refusal, ...handOver(target, ref.number, head, onReread ? head : null)],
    };
    const gates = [...gatesSoFar, refusalGate];
    const lines = gates.flatMap((gate): readonly string[] => gate.lines);
    lines.push(`nen pr merge: refused by ruling -- not merged (exit ${EXIT_REFUSED_BY_RULING}). Per ${MERGE_AUTHORITY_RULING}.`);
    return {
      report: {
        ready: false,
        pinOk: false,
        bodyOk: false,
        criteriaOk: false,
        linksOk: false,
        wholeOk: false,
        judgedHead: null,
        ...facts,
        ...partial,
        baseOk: false,
        refused: true,
        ok: false,
        ran: false,
        spawnFailed: false,
        mergeArgv: null,
        state: null,
        mergedBase: null,
        outsideAuthority: false,
        gates,
      },
      lines,
    };
  };

  if (base !== null) {
    const reasons = protectedReasons(base, names, protection);
    if (reasons.length > 0) {
      return refuse(`base: '${base}' is ${reasons.join(" and ")} -- --delivery merges a run's own pull request into a non-main, unprotected base only.`, []);
    }
    const chain = checkAutoMergeChain(options.seams, target, base, names);
    unknowns.push(...chain.unknowns);
    if (chain.carried.length > 0) {
      return refuse(`base: '${base}' is the head of ${chain.carried.join(", ")} with auto-merge enabled -- merging here would carry this pull request into a protected base.`, []);
    }
  }

  const baseGate: GateOutcome =
    unknowns.length > 0
      ? { name: "base", ok: false, lines: unknowns.map((why): string => `base: ${why} -- refused rather than merging into what may be the trunk.`) }
      : {
          name: "base",
          ok: true,
          lines: [
            `base: '${base}' is none of the protected names (${[...names.keys()].map((name): string => `'${name}'`).join(", ")}), is not protected, no ruleset targets it, and no auto-merge chain carries it -- a non-main base`,
          ],
        };

  const readReady = (): ReturnType<typeof runReadyGate> => runReadyGate({
    forAgentMerge: true,
    ...(options.child === true && baseOid !== null ? { requireBase: baseOid } : {}),
    target,
    prNumber: ref.number,
    repoFlag: options.repoFlag,
    ghRepoFlag: target.slug,
    seams: options.seams,
    deps: options.deps,
    ...(options.requireHead === null ? {} : { requireHead: options.requireHead }),
  });
  const readyGate = await readReady();
  const pinGate = pinWithRequiredHead(computePinGate(readyGate.judgedHead, prOnce, fetchFailure), options.requireHead, readyGate.judgedHead);
  const bodyGate = runBodyCheckGate(prOnce, fetchFailure, { requirements: options.requirements });
  const [criteriaGate, linksGate] = runConvergenceGates(options, target, ref.number, prOnce, fetchFailure, defaultBranch);
  const ownGate = options.child === true ? authorizeChild(options.seams, prOnce, base, childPolicies) : runOwnGate(options.seams, prOnce, fetchFailure, baseCommitPolicy.template);
  const policyGate = runPolicyFilesGate(options.seams, target, ref.number);

  const gates: GateOutcome[] = [baseGate, readyGate, pinGate, bodyGate, criteriaGate, linksGate, ownGate, policyGate];
  if (options.child === true) {
    const hold = prOnce === null ? "the child PR could not be read" : childHold(prOnce);
    gates.push({
      name: "child hold",
      ok: hold === null,
      lines: [`child hold: ${hold === null ? "the pull request is out of draft and has no outstanding GitHub review decision" : `${hold} -- refused`}`],
    });
  }
  const ok = gates.every((gate): boolean => gate.ok);
  const judgedHead = readyGate.judgedHead;
  const mergeArgv =
    judgedHead === null
      ? ["pr", "merge", String(ref.number), "--repo", target.slug, "--merge"]
      : ["pr", "merge", String(ref.number), "--repo", target.slug, "--merge", "--match-head-commit", judgedHead];

  const lines: string[] = gates.flatMap((gate): readonly string[] => gate.lines);
  const gateFacts = {
    ...facts,
    refused: false,
    baseOk: baseGate.ok,
    ready: readyGate.ok,
    pinOk: pinGate.ok,
    bodyOk: bodyGate.ok,
    criteriaOk: criteriaGate.ok,
    linksOk: linksGate.ok,
    wholeOk: ownGate.ok,
    judgedHead,
    mergedBase: null,
    outsideAuthority: false,
  };

  if (!ok) {
    lines.push("nen pr merge: not merged -- at least one gate above did not pass.");
    return { report: { ...gateFacts, ok: false, ran: false, spawnFailed: false, mergeArgv: null, state: null, gates }, lines };
  }

  if (!options.run) {
    lines.push(`plan only (pass --run to execute): gh ${mergeArgv.join(" ")}`);
    return { report: { ...gateFacts, ok: true, ran: false, spawnFailed: false, mergeArgv, state: null, gates }, lines };
  }

  // The pre-merge re-read (this file's header): `gh pr merge` has no base pin.
  // A failure or a retarget appends a FAILED 'base (re-read)' gate, so `gates`
  // and `baseOk` never disagree (N7).
  const failReread = (why: string, rereadBase: string | null): MergeDeliveryOutcome => {
    const rereadGate: GateOutcome = { name: "base (re-read)", ok: false, lines: [`base (re-read): ${why} -- refused.`] };
    return {
      report: { ...gateFacts, rereadBase, baseOk: false, ok: false, ran: false, spawnFailed: false, mergeArgv: null, state: null, gates: [...gates, rereadGate] },
      lines: [...lines, ...rereadGate.lines, "nen pr merge: not merged -- at least one gate above did not pass."],
    };
  };
  let baseNow: string | null;
  type MergeSnapshot = ChildHoldState & { baseRefName?: unknown; baseRefOid?: unknown; headRefOid?: unknown; state?: unknown };
  let currentChild: MergeSnapshot | null = null;
  try {
    currentChild = mustJson<MergeSnapshot | null>(options.seams, GH, ["pr", "view", String(ref.number), "--repo", target.slug, "--json", options.child === true ? `baseRefName,baseRefOid,headRefOid,state,${CHILD_HOLD_FIELDS}` : "baseRefName"]);
    baseNow = branchName(currentChild?.baseRefName);
  } catch (error) {
    if (error instanceof ToolError) return failReread(`could not re-read the base before merging (${redactRemoteCredentials(error.message)})`, null);
    throw error;
  }
  if (baseNow === null) return failReread("the pull request answered no base branch name on the re-read", null);
  const reasonsNow = protectedReasons(baseNow, names, baseNow === base ? protection : null);
  if (reasonsNow.length > 0) {
    return refuse(
      `base (re-read): the gates judged base '${base}', and the pull request has since been retargeted onto '${baseNow}', which is ${reasonsNow.join(" and ")}.`,
      gates,
      { ...gateFacts, rereadBase: baseNow },
    );
  }
  if (baseNow !== base) {
    return failReread(`the pull request was retargeted from '${base}' to '${baseNow}' after the gates above read it; run again so every gate judges the same base`, baseNow);
  }
  if (options.child === true) {
    if (currentChild === null || currentChild.headRefOid !== judgedHead || currentChild.state !== "OPEN" || baseOid === null || currentChild.baseRefOid !== baseOid) return failReread("child head/state/base identity changed after Ready judgment", baseNow);
    const hold = childHold(currentChild);
    if (hold !== null) return failReread(hold, baseNow);
    const defaultNow = fetchDefaultBranch(options.seams, target);
    if (defaultNow === null || defaultNow !== defaultBranch || defaultNow === baseNow) return failReread("repository default branch changed or now names the child base", baseNow);
    const currentBasePolicy = readPolicyAt(options.seams, target, baseOid);
    const currentDefaultPolicy = readPolicyAt(options.seams, target, defaultNow);
    const currentProtection = readProtection(options.seams, target, baseNow);
    if (!currentProtection.ok || currentProtection.protected || currentProtection.rulesets > 0 || currentBasePolicy.branchBase === null || currentDefaultPolicy.branchBase === null || currentBasePolicy.branchBase === baseNow || currentDefaultPolicy.branchBase === baseNow) return failReread("current child base protection or trusted branch policy is human-gated/unreadable", baseNow);
    let currentCheckout: typeof checkout;
    try {
      currentCheckout = loadWorkflow(options.root).workflow;
    } catch (error) {
      if (error instanceof SchemaError) return failReread("current checkout workflow could not be read", baseNow);
      throw error;
    }
    for (const branch of [currentCheckout.branch.base, currentBasePolicy.branchBase, currentDefaultPolicy.branchBase]) add(stripHeads(branch), "current workflow branch.base");
    const currentPolicies = [currentCheckout.childAutonomy, currentBasePolicy.child, currentDefaultPolicy.child];
    for (const policy of currentPolicies) for (const name of policy?.humanGatedBases ?? []) add(stripHeads(name), "current childAutonomy human-gated base");
    if (names.has(baseNow)) return failReread("current child base is declared human-gated", baseNow);
    const current = authorizeChild(options.seams, prOnce, baseNow, currentPolicies);
    if (!current.ok) return failReread("child authorization changed before merging", baseNow);
    const chain = checkAutoMergeChain(options.seams, target, baseNow, names);
    if (chain.unknowns.length > 0) return failReread(chain.unknowns.join("; "), baseNow);
    if (chain.carried.length > 0) return failReread(`auto-merge would carry the child through ${chain.carried.join(", ")}`, baseNow);
    const currentReady = { ...await readReady(), name: "pr ready (re-read)" };
    gates.push(currentReady);
    lines.push(...currentReady.lines);
    if (!currentReady.ok || currentReady.judgedHead !== judgedHead) return failReread("current-head Ready or required approval no longer holds", baseNow);
  }
  const rereadOk: GateOutcome = { name: "base (re-read)", ok: true, lines: [`base (re-read): still '${baseNow}'`] };
  lines.push(...rereadOk.lines);
  const rereadFacts = { ...gateFacts, rereadBase: baseNow };

  if (options.beforeMerge !== undefined) {
    if (judgedHead === null) return failReread("no judged head for the child ledger", baseNow);
    try { options.beforeMerge({ target: target.slug, pr: ref.number, base: baseNow, judgedSha: judgedHead }); }
    catch (error) { return failReread(`child ledger could not be prepared: ${error instanceof Error ? error.message : String(error)}`, baseNow); }
  }
  const executed = executeMerge(options.seams, target, ref.number, mergeArgv, "state,mergedAt,baseRefName");
  lines.push(...executed.lines);
  // N1 (round 2): EVERY post-merge re-read that answers is checked, whatever
  // the state -- a queued merge into the trunk lands there all the same --
  // and one that could not be read is "authority unconfirmed", never 0.
  let mergedBase: string | null = null;
  let outsideAuthority = false;
  if (executed.ran) {
    if (executed.reread === null) {
      outsideAuthority = true;
      lines.push(
        `nen pr merge: AUTHORITY UNCONFIRMED -- gh accepted the merge, and the re-read that would name its base could not be read; the gates judged '${base}'. Tell the maintainer now (exit ${EXIT_MERGED_OUTSIDE_AUTHORITY}). Per ${MERGE_AUTHORITY_RULING}.`,
      );
    } else {
      mergedBase = branchName(executed.reread["baseRefName"]);
      if (mergedBase === null || names.has(mergedBase) || mergedBase !== base) {
        outsideAuthority = true;
        const verb = executed.state === "MERGED" ? "MERGED" : `ACCEPTED (state '${executed.state ?? "unknown"}')`;
        lines.push(
          `nen pr merge: ${verb} INTO ${mergedBase === null ? "AN UNCONFIRMED BASE" : `'${mergedBase}'`} WITHOUT AUTHORITY -- the gates above judged '${base}'. Tell the maintainer now (exit ${EXIT_MERGED_OUTSIDE_AUTHORITY}). Per ${MERGE_AUTHORITY_RULING}.`,
        );
      }
    }
  }
  return {
    report: {
      ...rereadFacts,
      ok: executed.ok && !outsideAuthority,
      ran: executed.ran,
      spawnFailed: executed.spawnFailed,
      mergeArgv,
      state: executed.state,
      mergedBase,
      outsideAuthority,
      gates: [...gates, rereadOk],
    },
    lines,
  };
}

/**
 * The delivery form's exit code: 2 refused by ruling, 7 merged without
 * authority, otherwise the code both merge forms share (0 / 1 / 5 / 6).
 */
export function deliveryExit(report: MergeDeliveryReport, shared: (report: MergeDeliveryReport) => number): number {
  if (report.refused) return EXIT_REFUSED_BY_RULING;
  if (report.outsideAuthority) return EXIT_MERGED_OUTSIDE_AUTHORITY;
  return shared(report);
}


function authorizeChild(seams: Seams, pr: DeliveryPrOnce | null, base: string | null, policies: readonly (ChildAutonomyPolicy | undefined)[]): GateOutcome {
  const fail = (reason: string): GateOutcome => ({ name: "child authorization", ok: false, lines: [plainLine(`child authorization: ${reason} -- refused`)] });
  if (pr === null || base === null || policies.length < 3 || policies.some((policy) => policy?.enabled !== true)) return fail("explicit childAutonomy opt-in is required in checkout, PR base commit and default-branch policy");
  const author = pr.author !== null && typeof pr.author === "object" ? (pr.author as { login?: unknown }).login : null;
  if (typeof author !== "string") return fail("PR author identity is unreadable");
  const actor = seams.run(GH, ["api", "user", "--jq", ".login"]);
  const login = actor.stdout.trim();
  if (actor.code !== 0 || login === "") return fail("acting maintainer identity could not be read");
  for (const policy of policies) {
    if (policy === undefined || !policy.allowedBases.map(stripHeads).includes(base) || !policy.allowedActors.some((item) => item.toLowerCase() === login.toLowerCase()) || !policy.allowedAuthors.some((item) => item.toLowerCase() === author.toLowerCase()) || policy.humanGatedBases.map(stripHeads).includes(base)) return fail(`actor '${login}', author '${author}' and base '${base}' are not jointly authorized by every trusted policy`);
  }
  if (pr.isCrossRepository !== false) return fail("cross-repository child PRs are not authorized");
  return { name: "child authorization", ok: true, lines: [`child authorization: '${login}' may merge '${author}' child into exact base '${base}' under explicit trusted opt-in`] };
}
