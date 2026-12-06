import { matchesBotLogin } from "../pr/bots.js";
import { readPrompt, type PromptIdentity } from "../stop/prompt.js";
import { sixthStopQuorum, unprovenReviewer, type SixthStopRead, type SixthStopReadiness } from "../stop/sixth-stop.js";
// src/loop/fromrun.ts -- `nen loop slots --from-run`: the efforts document
// BUILT from a run's manifest and live reads, never typed by the caller (SDD
// plan finding D4, autonomy-loop#5).
//
// WHY. `--efforts` is a file the caller writes, and its `prompted` field is a
// fact the caller asserts. Three canon sites freed a slot at three different
// moments, so the seven-slot cap was an honour system. Under a run every field
// is computed:
//
//   * which efforts exist   -- the manifest's `delivery` PRs (../run/manifest.ts);
//                              integration and release PRs are not efforts and
//                              hold no slot, and are listed so;
//   * prOpen / merged       -- the PR's live state (gh pr view);
//   * ready                 -- `nen pr ready`'s own verdict, in process;
//   * prompted              -- an explicit durable prompt receipt in the shared Git directory
//                              bound to the live PR head, effort and expected gate, never a marker
//                              on the PR's head branch: the bell rang there;
//   * stacked               -- the PR's live base is the head branch of another
//                              PR the run recorded.
//
// A CLAIMED EFFORT WITH NO PULL REQUEST YET HOLDS A SLOT (zheref/nen#521). A
// run claims an effort before it authors anything, and the PR comes later; a
// count of PRs alone let a batch launch past its budget in that window. So
// every row of the manifest's `claims[]` (../run/manifest.ts, `readClaims`)
// whose issue no delivery PR row names is an effort too -- local, no PR, held
// -- unless the run PARKED that issue at or after its latest claim, which
// frees it. A claim whose issue has a delivery PR is that PR's effort, counted
// once. Claim rows that will not read are `claimsUnread`: the caller reports
// it could not look and frees no slot (./command.ts). How a run RECORDS a
// claim is not this module's: it only reads.
//
// The rule that turns those facts into a free slot is still --repo's
// `monitor.localSlotFrees` (HR-5), read by the caller of this module.
//
// COULD NOT READ IS NEVER NOTHING FOUND. A PR that could not be read, a
// readiness that came back unevaluated, or a marker that will not parse keeps
// its effort OCCUPYING a slot -- the conservative count -- and is named under
// `unread`, so a reader can tell "held" from "held because unknown".

import { type LocalMergeRead } from "./integration.js";
import { type Seams } from "../seam/exec.js";

import { readClaims, type RunManifest } from "../run/manifest.js";
import type { LiveRead } from "../run/verify.js";
import type { Effort } from "./slots.js";
import { readReady } from "../verbs/pr_ready.js";

export type ReadinessRead = { readonly ok: true; readonly ready: boolean; readonly report?: SixthStopReadiness; readonly reviewerMatches?: (reviewer: string, login: string) => boolean } | { readonly ok: false; readonly reason: string };
export type MarkerRead = { readonly ok: true; readonly present: boolean; readonly where: string | null } | { readonly ok: false; readonly reason: string };

export interface FromRunDeps {
  readonly localMerge?: (branch: string, fork: string, integration: string) => LocalMergeRead;
  readonly readPr: (pr: number) => LiveRead;
  readonly readiness: (pr: number, head: string) => Promise<ReadinessRead>;
  readonly marker: (headBranch: string, identity?: PromptIdentity) => MarkerRead;
  readonly sixthStop?: (identity: PromptIdentity, repairOnly: boolean) => SixthStopRead;
  readonly promptGate?: string;
  /** The product code --repo's nen/repos.json assigns the run's repository, or null (none, or no registry). */
  readonly repoCode?: string | null;
}

/** KEY ORDER IS THE DOCUMENTED `--json` SHAPE (`fromRun`). */
export interface FromRunReport {
  readonly run: string;
  /** `pr` is null for a claimed effort with no pull request yet. */
  readonly efforts: readonly (Effort & { readonly pr: number | null; readonly issue: string; readonly facts: string })[];
  /** Integration and release PRs: recorded by the run, never a slot. */
  readonly notEfforts: readonly number[];
  /** Delivery PRs closed without a merge: no longer an effort, so no slot. */
  readonly closedUnmerged: readonly number[];
  readonly unread: readonly ({ readonly pr: number; readonly reason: string } | { readonly pr: null; readonly issue: string; readonly reason: string })[];
  /**
   * Whether the manifest records claims at all: `read`, `not-recorded` (no
   * `claims` key -- only PRs are counted, and that is said), or `unread`.
   */
  readonly claims: "read" | "not-recorded" | "unread";
  /** Claimed issues whose latest claim the run parked: no PR, no slot. */
  readonly parkedClaims: readonly string[];
  /** Why the claim rows could not be read, or null. Non-null frees no slot. */
  readonly claimsUnread: string | null;
}

/**
 * Whether two issue references name one issue. Never by number alone: `NN#5`
 * and `HA#5` are two issues, and folding them would drop a held slot.
 *
 *   * both `<owner/name>#<N>` -- equal, case-insensitively;
 *   * both `<CODE>#<N>`       -- the same code (case-insensitively) and number;
 *   * one of each             -- only when the `owner/name` IS the run's
 *                                repository and the code is the one --repo's
 *                                nen/repos.json assigns it (`repoCode`). With
 *                                no code known they stay two -- an over-count,
 *                                the safe direction.
 */
export function sameIssue(a: string, b: string, repo: string, repoCode: string | null): boolean {
  const split = (ref: string): { where: string; number: string } => ({ where: ref.slice(0, ref.lastIndexOf("#")).toLowerCase(), number: ref.slice(ref.lastIndexOf("#") + 1) });
  const left = split(a);
  const right = split(b);
  if (left.number !== right.number) return false;
  const slugA = left.where.includes("/");
  const slugB = right.where.includes("/");
  if (slugA === slugB) return left.where === right.where;
  const slug = slugA ? left.where : right.where;
  const code = slugA ? right.where : left.where;
  return repoCode !== null && slug === repo.toLowerCase() && code === repoCode.toLowerCase();
}

export async function effortsFromRun(manifest: RunManifest, deps: FromRunDeps): Promise<FromRunReport> {
  const live = new Map(manifest.prs.map((row) => [row.pr, deps.readPr(row.pr)] as const));
  // Another EFFORT's head branch: a delivery PR's. An integration branch is
  // also the head of the run's integration PR, and a PR based on it is not
  // stacked on an effort -- it is on the run's integration line.
  const headBranches = new Map<number, string>();
  for (const row of manifest.prs) {
    const read = live.get(row.pr);
    if (row.kind === "delivery" && read !== undefined && read.ok) headBranches.set(row.pr, read.pr.headRef);
  }

  const efforts: FromRunReport["efforts"][number][] = [];
  const notEfforts: number[] = [];
  const closedUnmerged: number[] = [];
  const unread: FromRunReport["unread"][number][] = [];
  for (const row of manifest.prs) {
    if (row.kind !== "delivery") {
      notEfforts.push(row.pr);
      continue;
    }
    const id = `${row.issue ?? "-"} #${row.pr}`;
    const read = live.get(row.pr) as LiveRead;
    if (!read.ok) {
      unread.push({ pr: row.pr, reason: `PR not read: ${read.reason}` });
      efforts.push({ id, pr: row.pr, issue: row.issue ?? "-", plane: "local", prOpen: true, ready: false, prompted: false, merged: false, stacked: false, facts: "unread -- held" });
      continue;
    }
    if (read.pr.state === "closed-unmerged") {
      closedUnmerged.push(row.pr);
      continue;
    }
    if (read.pr.state === "merged") {
      efforts.push({ id, pr: row.pr, issue: row.issue ?? "-", plane: "local", prOpen: true, ready: true, prompted: true, merged: true, stacked: false, facts: "merged" });
      continue;
    }
    const stacked = [...headBranches].some(([other, branch]): boolean => other !== row.pr && branch === read.pr.base);
    const readiness = await deps.readiness(row.pr, read.pr.head);
    if (!readiness.ok) unread.push({ pr: row.pr, reason: `readiness unevaluated: ${readiness.reason}` });
    const identity = row.effort && deps.promptGate ? { effort: row.effort, pr: row.pr, head: read.pr.head, gate: deps.promptGate } : undefined;
    const marker = deps.marker(read.pr.headRef, identity);
    if (!marker.ok) unread.push({ pr: row.pr, reason: `prompt receipt unread: ${marker.reason}` });
    const ready = readiness.ok && readiness.ready;
    const prompted = marker.ok && marker.present;
    const handoff = checkHandoff(deps, identity, prompted, readiness);
    if (handoff.unread !== undefined) unread.push({ pr: row.pr, reason: handoff.unread });
    const facts = [
      "open",
      readiness.ok ? (readiness.ready ? "ready" : "not-ready") : "readiness unevaluated",
      marker.ok ? (marker.present ? `prompt receipt at ${marker.where ?? "?"}` : "no prompt receipt") : "prompt receipt unread",
      ...(handoff.fact === undefined ? [] : [handoff.fact]),
      stacked ? `stacked on ${read.pr.base}` : `base ${read.pr.base}`,
    ].join(", ");
    efforts.push({ id, pr: row.pr, issue: row.issue ?? "-", plane: "local", prOpen: true, ready, prompted, merged: false, stacked, ...handoff.slots, facts });
  }
  const parkedClaims: string[] = [];
  const repoCode = deps.repoCode ?? null;
  const same = (a: string, b: string): boolean => sameIssue(a, b, manifest.repo, repoCode);
  const claimRead = readClaims(manifest);
  if (!claimRead.ok) return { run: manifest.id, efforts, notEfforts, closedUnmerged, unread, claims: "unread", parkedClaims, claimsUnread: claimRead.reason };
  // The LATEST claim per issue decides: a park recorded before a re-claim does
  // not free the re-claimed effort.
  const latest: { issue: string; branch: string | null; fork: string | null; at: number }[] = [];
  for (const claim of claimRead.claims) {
    const at = Date.parse(claim.at);
    const seen = latest.find((entry): boolean => same(entry.issue, claim.issue));
    if (seen === undefined) latest.push({ issue: claim.issue, branch: claim.branch, fork: claim.fork ?? null, at });
    else if (at >= seen.at) Object.assign(seen, { issue: claim.issue, branch: claim.branch, fork: claim.fork ?? null, at });
  }
  for (const claim of latest) {
    const hasPr = manifest.prs.some((row): boolean => row.kind === "delivery" && ((row.issue !== null && same(row.issue, claim.issue)) || (claim.branch !== null && row.branch === claim.branch)));
    if (hasPr) continue;
    const parked = manifest.parked.some((row): boolean => same(row.issue, claim.issue) && Date.parse(row.at) >= claim.at);
    if (parked) {
      parkedClaims.push(claim.issue);
      continue;
    }
    const integrations = [...new Set(manifest.prs.filter((row) => row.kind === "integration").map((row) => row.branch))];
    const integration = integrations.length === 1 ? integrations[0] : undefined;
    const proof: LocalMergeRead = claim.fork === null ? { ok: false, reason: "claim has no recorded fork commit" }
      : claim.branch === null ? { ok: false, reason: "claim has no recorded branch" }
      : integration === undefined ? { ok: false, reason: "run has no unique recorded integration branch" }
      : deps.localMerge === undefined ? { ok: false, reason: "local integration ancestry reader unavailable" }
      : deps.localMerge(claim.branch, claim.fork, integration);
    if (!proof.ok) unread.push({ pr: null, issue: claim.issue, reason: proof.reason });
    efforts.push({
      id: `${claim.issue} (claimed)`,
      pr: null,
      issue: claim.issue,
      plane: "local",
      prOpen: false,
      ready: false,
      prompted: false,
      merged: proof.ok && proof.merged,
      stacked: false,
      facts: `claimed ${new Date(claim.at).toISOString()}, no PR yet${claim.branch === null ? "" : ` (branch ${claim.branch})`}; ${proof.ok ? proof.facts : `unread: ${proof.reason}`}`,
    });
  }
  return { run: manifest.id, efforts, notEfforts, closedUnmerged, unread, claims: claimRead.recorded ? "read" : "not-recorded", parkedClaims, claimsUnread: null };
}

interface HandoffCheck {
  readonly slots?: Pick<Effort, "sixthStopHead" | "repairHold">;
  readonly fact?: string;
  readonly unread?: string;
}

function checkHandoff(deps: FromRunDeps, identity: PromptIdentity | undefined, prompted: boolean, readiness: ReadinessRead): HandoffCheck {
  if (identity === undefined || deps.sixthStop === undefined) return {};
  const report = readiness.ok ? readiness.report : undefined;
  const quorum = report?.judgedHead === identity.head && report.verdict !== "ready" ? sixthStopQuorum(report) : null;
  const evidence = deps.sixthStop(identity, quorum?.ok !== true || !prompted);
  if (evidence.status === "repair-hold") return { slots: { repairHold: true }, fact: "sixth-stop repair hold recorded" };
  if (evidence.status === "unread") {
    return { slots: { repairHold: true }, fact: "sixth-stop evidence unread", unread: evidence.reason };
  }
  if (!readiness.ok) return {};
  if (report?.judgedHead !== identity.head) {
    const reason = "sixth-stop readiness was judged at a different head";
    return { slots: { repairHold: true }, fact: reason, unread: reason };
  }
  if (quorum === null) return {};
  if (!quorum.ok) return { fact: quorum.reason, ...(quorum.unread === true ? { unread: quorum.reason, slots: { repairHold: true } } : {}) };
  if (!prompted) return { fact: "sixth stop needs a prompt receipt at the judged head" };
  if (evidence.status !== "verified") return { fact: "sixth-stop evidence missing" };
  const reviewer = unprovenReviewer(quorum.members, evidence.evidence, identity.head, readiness.reviewerMatches);
  if (reviewer !== undefined) return { fact: "sixth-stop unavailability unverified for " + reviewer };
  return { slots: { sixthStopHead: identity.head }, fact: "sixth-stop release at " + identity.head };
}

/** Read explicit durable handover evidence; attention markers never prove prompting. */
export function markerForBranch(seams: Seams, root: string, branch: string, identity?: PromptIdentity): MarkerRead {
  void branch;
  if (identity === undefined) return { ok: false, reason: "prompt evidence unread: effort or expected --prompt-gate is missing" };
  return readPrompt(seams, root, identity);
}

/**
 * `nen pr ready <pr> --gh-repo <slug> --json`, IN PROCESS -- the same function
 * the verb runs (../report/objects.ts's `readinessFromGate` reads it the same
 * way), so a slot count and a `pr ready` asked of one snapshot cannot
 * disagree. `unevaluated`, or no report at all, is a failed read, never "not
 * ready": the effort stays held and the reason is named.
 */
export async function readinessInProcess(slug: string, pr: number, repoRoot: string, head: string): Promise<ReadinessRead> {
  const read = await readReady(String(pr), {
    positionals: ["pr", "ready", String(pr)],
    values: { "gh-repo": slug, "require-head": head },
    booleans: new Set(),
    repoFlag: repoRoot,
  });
  if (read.kind === "usage") return { ok: false, reason: "pr ready produced no report (exit 2): " + read.message };
  if (read.kind === "head-mismatch") return { ok: false, reason: read.report.message };
  if (read.report.verdict === "unevaluated") return { ok: false, reason: read.report.remedy ?? read.report.gateLine };
  return {
    ok: true, ready: read.report.verdict === "ready", report: read.report,
    reviewerMatches: (reviewer, login): boolean => {
      const identity = read.identities?.reviewer(reviewer);
      return identity !== undefined && matchesBotLogin(identity.loginPattern, login);
    },
  };
}
