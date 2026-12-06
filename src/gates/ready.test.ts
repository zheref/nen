// Tests for ../gates/ready.ts's COMPOSITION -- the conjunction, the
// short-circuit conjunct table, and the reason strings -- as distinct from the
// predicates it composes (already exercised, case for case, by
// ./predicates.test.ts against the SAME fixture identities). What this file
// proves that the predicate suite cannot: the evaluation ORDER, that a failure
// no longer stops the walk -- every row is evaluated and a row that cannot be
// computed names its missing fact (zheref/nen#248) -- that
// the reason attached is the gate's own sentence rather than a paraphrase, and
// the three PORT CHANGE mappings (§3) that route a structural identity flag
// (`bounded_policy_exempt`, `approves_when_posted_at_head`) to the string the
// shell used to hard-code a persona for.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAVEATS,
  deliveryEvidence,
  earlierRoundChecks,
  evaluateReady,
  minutesSince,
  roundCheckWorkflowRuns,
  type Conjunct,
  type ConjunctId,
} from "./ready.js";
import { loadGateIdentities, parseGateIdentities, type GateIdentities } from "../schema/gates.js";
import { parseCheckRollup } from "../github/parse.js";
import { defaultReviewers, reviewerRoundFacts } from "./predicates.js";
import { BANKAI_REPO, EVENT_REPO } from "../schema/fixtures/paths.js";

// The same fixture identities ./predicates.test.ts runs the ported bats cases
// against: sasuke/tenma (default approvers, review-check gated), copilot
// (bounded_policy_exempt), bisky (approves_when_posted_at_head, its check IS
// its round), bugbot (round_check only, no approval role).
const IDENTITIES = loadGateIdentities(BANKAI_REPO);

const HEAD = "deadbeef";
const NOW = "2025-06-01T12:00:00Z";

function greenCheck(name = "ci / build"): { name: string; status: string; conclusion: string } {
  return { name, status: "COMPLETED", conclusion: "SUCCESS" };
}

function beforeReviewerAction(line: string | null): string | undefined {
  return line?.split(/ — reviewer evidence:| Next action:/)[0];
}

function approvedAtHead(author: string, commit = HEAD): Record<string, unknown> {
  return { author, state: "APPROVED", commit_id: commit, submitted_at: NOW };
}

/** A state blob that passes every conjunct -- the baseline every failure case mutates ONE field of. */
function readyState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mergeable: "MERGEABLE",
    head_sha: HEAD,
    checks: [greenCheck()],
    reviews: [approvedAtHead("sasuke"), approvedAtHead("tenma")],
    review_requests: [],
    unresolved_threads: 0,
    ...overrides,
  };
}

// The rounds-owed row's pending-request reading (zheref/nen#240, criterion 4),
// appended when every still-owed round is a pending request.
const PENDING_ONLY =
  " — pending request only: no owed reviewer lacks a round at any head; each is owed because a review request for it is still pending (zheref/nen#240)";
// ...and the distinct reading when an owed reviewer never had a round (N1).
const NO_ROUND_YET = (names: string): string =>
  ` — no round at any head yet: ${names}; a review request for each is pending (zheref/nen#240)`;

const OPTIONS = {
  roundPolicyDefault: "bounded" as const,
  stallMinutes: 30,
  now: NOW,
  excludeCheckNames: [] as readonly string[],
};

describe("required checks at head (#659)", () => {
  it.each(["CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"])(
    "blocks a newer %s even when the same check succeeded earlier",
    (conclusion) => {
      const evaluation = evaluateReady(IDENTITIES, readyState({
        checks: [
          { ...greenCheck(), startedAt: "2025-06-01T10:00:00Z" },
          { ...greenCheck(), conclusion, startedAt: null, completedAt: "2025-06-01T11:00:00Z" },
          greenCheck("lint"),
        ],
      }), OPTIONS);
      expect(evaluation.ready).toBe(false);
      expect(evaluation.line).toContain("ci / build");
      expect(evaluation.line).toContain(conclusion);
    },
  );

  it.each(["action_required", "startup_failure", "cancelled"])(
    "names a required workflow that stopped with %s and emitted no check jobs",
    (conclusion) => {
      const evaluation = evaluateReady(IDENTITIES, readyState({
        required_check_contexts: [{ name: "package", appId: null }],
        required_workflow_runs: [{
          head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22, name: "package",
          conclusion, run_started_at: "2025-06-01T11:00:00Z",
        }],
      }), OPTIONS);
      expect(evaluation.ready).toBe(false);
      expect(evaluation.line).toContain(`package (${conclusion.toUpperCase()})`);
      expect(evaluation.conjuncts.find((row) => row.id === "checks-green")?.checks).toContainEqual({
        name: "package", conclusion: conclusion.toUpperCase(), excluded: false,
      });
    },
  );

  it("names the required context and a jobless failure when its workflow link is unknown", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "package", appId: 42 }],
      required_workflow_runs: [{
        head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22,
        name: "Readiness gate", conclusion: "startup_failure", run_started_at: "2025-06-01T11:00:00Z",
      }],
    }), OPTIONS);
    expect(evaluation.line).toContain("package (MISSING)");
    expect(evaluation.line).toContain("failed head workflows with unconfirmed context links: Readiness gate (STARTUP_FAILURE)");
  });

  it("a green legacy status cannot hide a same-name jobless workflow failure", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "package", appId: null }],
      checks: [greenCheck(), { context: "package", state: "SUCCESS" }],
      required_workflow_runs: [{
        head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22, name: "package",
        conclusion: "action_required", run_started_at: "2025-06-01T11:00:00Z",
      }],
    }), OPTIONS);
    expect(evaluation.line).toContain("package (ACTION_REQUIRED)");
  });

  it.each(["ACTION_REQUIRED", "STARTUP_FAILURE"])("names a newer %s above an earlier skip", (conclusion) => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      checks: [
        { ...greenCheck(), conclusion: "SKIPPED", startedAt: "2025-06-01T10:00:00Z" },
        { ...greenCheck(), conclusion, startedAt: null, completedAt: "2025-06-01T11:00:00Z" },
      ],
    }), OPTIONS);
    expect(evaluation.line).toContain(`ci / build (${conclusion})`);
  });

  it("does not hide a required cancellation behind a same-name legacy status", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: null }],
      checks: [
        { ...greenCheck(), conclusion: "CANCELLED", startedAt: "2025-06-01T10:00:00Z" },
        { context: "ci / build", state: "SUCCESS", startedAt: "2025-06-01T11:00:00Z" },
      ],
    }), OPTIONS);
    expect(evaluation.line).toContain("ci / build (CANCELLED)");
  });

  it("reports a required rollup failure only once in the checks payload", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: null }],
      checks: [{ ...greenCheck(), conclusion: "CANCELLED" }],
    }), OPTIONS);

    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.conjuncts.find((row) => row.id === "checks-green")?.checks).toEqual([
      { name: "ci / build", conclusion: "CANCELLED", excluded: false },
    ]);
  });

  it("reports a known missing check when a later required context is malformed", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "package", appId: null }, { name: 42, appId: null }],
    }), OPTIONS);

    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.line).toContain("package (MISSING)");
    expect(evaluation.conjuncts.find((row) => row.id === "checks-green")?.checks).toEqual([
      { name: "ci / build", conclusion: "SUCCESS", excluded: false },
      { name: "package", conclusion: "MISSING", excluded: false },
    ]);
  });

  it("ties jobless failures to earlier jobs from the same head workflow", () => {
    const run = { head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22, name: "delivery",
      conclusion: "success", run_started_at: "2025-06-01T10:00:00Z" };
    const state = readyState({
      required_check_contexts: [{ name: "ci / build", appId: 10 }],
      checks: [{ ...greenCheck(), checkSuite: { databaseId: 22, app: { databaseId: 10 } } }],
      required_workflow_runs: [run, { ...run, id: 8, check_suite_id: 23, conclusion: "action_required",
        run_started_at: "2025-06-01T11:00:00Z" }],
    });
    expect(evaluateReady(IDENTITIES, state, OPTIONS).line).toContain("ci / build (ACTION_REQUIRED)");
    expect(evaluateReady(IDENTITIES, state, { ...OPTIONS, excludeCheckNames: ["ci / build"] }).ready).toBe(false);
  });

  it("blocks a newer pending jobless attempt of a linked required workflow", () => {
    const run = { head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22, name: "delivery",
      conclusion: "success", run_started_at: "2025-06-01T10:00:00Z" };
    const state = readyState({
      required_check_contexts: [{ name: "ci / build", appId: 10 }],
      checks: [{ ...greenCheck(), checkSuite: { databaseId: 22, app: { databaseId: 10 } } }],
      required_workflow_runs: [run, { ...run, id: 8, check_suite_id: 23, conclusion: null,
        run_started_at: "2025-06-01T11:00:00Z" }],
    });
    const evaluation = evaluateReady(IDENTITIES, state, OPTIONS);
    expect(evaluation.line).toContain("ci / build (PENDING)");
    expect(evaluation.context.settlement.checksSettled).toBe(false);
    expect(evaluateReady(IDENTITIES, { ...state, exclude_run_id: "8" }, OPTIONS).ready).toBe(true);
  });

  it("keeps a linked workflow failure when a different workflow is self-excluded", () => {
    const run = { head_sha: HEAD, id: 1, workflow_id: 50, check_suite_id: 21, name: "primary",
      conclusion: "success", run_started_at: "2025-06-01T09:00:00Z" };
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: null }],
      checks: [
        { ...greenCheck(), checkSuite: { databaseId: 21 } },
        { ...greenCheck(), checkSuite: { databaseId: 22 } },
      ],
      required_workflow_runs: [
        run,
        { ...run, id: 2, workflow_id: 51, check_suite_id: 22, name: "secondary" },
        { ...run, id: 3, check_suite_id: 23, conclusion: "startup_failure", run_started_at: "2025-06-01T10:00:00Z" },
        { ...run, id: 4, workflow_id: 51, check_suite_id: 24, conclusion: null, run_started_at: "2025-06-01T11:00:00Z" },
      ],
      exclude_run_id: "4",
    }), OPTIONS);
    expect(evaluation.line).toContain("ci / build (STARTUP_FAILURE)");
  });

  it("leaves check settlement unknown when required workflow evidence could not be read", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: null }],
      required_workflow_runs: null,
    }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.settlement.checksSettled).toBeNull();
  });

  it("accepts a successful required job when an excluded sibling cancelled its workflow", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: null }],
      checks: [
        { ...greenCheck(), startedAt: "2025-06-01T11:01:00Z", checkSuite: { databaseId: 22 } },
        { ...greenCheck("optional"), conclusion: "CANCELLED", checkSuite: { databaseId: 22 } },
      ],
      required_workflow_runs: [{
        head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22, name: "ci",
        conclusion: "cancelled", run_started_at: "2025-06-01T11:00:00Z",
      }],
    }), { ...OPTIONS, excludeCheckNames: ["optional"] });
    expect(evaluation.ready).toBe(true);
  });

  it("does not admit a required App's missing context using another producer's success", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: 10 }],
      checks: [{ ...greenCheck(), checkSuite: { app: { databaseId: 11 } } }],
    }), OPTIONS);
    expect(evaluation.line).toContain("ci / build (MISSING)");
  });

  it("respects a named exclusion and leaves unrelated jobless workflows out of the gate", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "ci / build", appId: null }, { name: "package", appId: null }],
      required_workflow_runs: [{
        head_sha: HEAD, id: 7, workflow_id: 50, check_suite_id: 22, name: "optional",
        conclusion: "startup_failure", run_started_at: "2025-06-01T11:00:00Z",
      }],
    }), { ...OPTIONS, excludeCheckNames: ["package"] });
    expect(evaluation.ready).toBe(true);
    expect(evaluation.conjuncts.find((row) => row.id === "checks-green")?.checks).toContainEqual({
      name: "package", conclusion: "MISSING", excluded: true,
    });
  });

  it("blocks a named required context missing from a green rollup", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({
      required_check_contexts: [{ name: "package", appId: null }],
    }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.line).toContain("package (MISSING)");
  });
});

describe("reviewer deadline findings from PR #718", () => {
  const pattern = (text: string): { pattern: string; ignoreCase: boolean } => ({ pattern: text, ignoreCase: false });
  const isolated = parseGateIdentities("/fake/nen/gates.json", {
    "$schema": "nen.gates/v1",
    version: 1,
    reviewers: [
      { name: "observer", login_pattern: pattern("observer"), review_check_pattern: pattern("^audit$") },
      { name: "witness", login_pattern: pattern("^witness$"), round_check_pattern: pattern("^round$") },
    ],
    approval_policy: "review-round-only",
    default_approvers: [],
    base_reviewers: ["observer", "witness"],
    delivery: { author_pattern: pattern("^maintainer$"), head_ref_prefixes: ["deliver/"] },
  });
  const oldHead = "2025-06-01T11:00:00Z";
  const recent = "2025-06-01T11:55:00Z";
  const running = (name: string): { name: string; status: string; startedAt: string } => ({ name, status: "IN_PROGRESS", startedAt: recent });

  it("counts a running review-check towards a reviewer's stall deadline", () => {
    const evaluation = evaluateReady(isolated, readyState({
      head_observed_at: oldHead, reviewers: "observer", reviews: [],
      checks: [greenCheck(), running("audit")],
    }), OPTIONS);
    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.reason)
      .toContain("check pending, round still owed. Next action: wait up to 25 min");
  });

  it("a request for another login does not reset a reviewer's deadline", () => {
    const evaluation = evaluateReady(isolated, readyState({
      head_observed_at: oldHead, reviewers: "observer", reviews: [],
      review_requests: [{ login: "observer" }],
      review_request_events: [{ reviewer: "observer", createdAt: oldHead }, { reviewer: "not-observer", createdAt: recent }],
    }), OPTIONS);
    expect(evaluation.line).toContain("Next action: stop for the maintainer");
  });

  it("keeps the valid request deadline when review request events include non-objects", () => {
    const evaluation = evaluateReady(isolated, readyState({
      head_observed_at: oldHead, reviewers: "observer", reviews: [],
      review_requests: [{ login: "observer" }],
      review_request_events: [null, "unknown", { reviewer: "observer", createdAt: recent }],
    }), OPTIONS);

    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.reason)
      .toContain("request registered, round pending and still owed. Next action: wait up to 25 min");
  });

  it("an unnamed running check does not extend a reviewer's deadline", () => {
    const evaluation = evaluateReady(isolated, readyState({
      head_observed_at: oldHead, reviewers: "observer", reviews: [],
      checks: [greenCheck(), { ...running("audit"), name: null }],
    }), OPTIONS);

    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.reason)
      .toContain("observer: never enrolled at head. Next action: stop for the maintainer");
  });

  it("another running reviewer cannot extend an expired mandatory enrolment grace", () => {
    const evaluation = evaluateReady(isolated, readyState({
      head_observed_at: oldHead, reviewers: "observer,witness", reviews: [],
      checks: [greenCheck(), running("round")],
    }), OPTIONS);
    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.reason).toContain("Next action: stop for the maintainer");
  });
});

describe("evaluateReady -- the ready path", () => {
  it("passes all six conjuncts, in order, with no reason attached to any", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState(), OPTIONS);
    expect(evaluation.ready).toBe(true);
    expect(evaluation.line).toBe("ready");
    expect(evaluation.firstFailing).toBeNull();
    expect(evaluation.conjuncts.map((c): ConjunctId => c.id)).toEqual([
      "mergeable",
      "checks-green",
      "round-stalled",
      "rounds-owed",
      "approvals-at-head",
      "unresolved-threads",
    ]);
    expect(evaluation.conjuncts.map((c): number => c.order)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const conjunct of evaluation.conjuncts) {
      expect(conjunct.status).toBe("ready");
      expect(conjunct.reason).toBeNull();
    }
  });

  it("reports the context: reviewers, approvers, policy, head, both carve-outs", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState(), OPTIONS);
    expect(evaluation.context).toEqual({
      reviewers: ["sasuke", "tenma", "copilot"],
      approvers: ["sasuke", "tenma"],
      approvalPolicy: "required",
      policy: "bounded",
      headSha: HEAD,
      deliveryPr: false,
      // CON-30's carve-out is reported on EVERY evaluation, false included:
      // "this pull request was not carved out" is a fact a reader of a ready
      // verdict needs as much as the opposite one (zheref/nen#18).
      dependabotCarveOut: false,
      // No `--exclude-check <name>` was given, so there is nothing to warn
      // about matching or not matching.
      warnings: [],
      // The fixture declares no `checks.excluded` (zheref/nen#249).
      declaredExclusions: [],
      // What a `watch until --pr` wakes on (zheref/nen#264): every check on
      // the fixture has a verdict, and both approvers' rounds are at head.
      settlement: {
        checksSettled: true,
        pendingChecks: [],
        roundsAtHead: [
          { reviewer: "sasuke", via: "review" },
          { reviewer: "tenma", via: "review" },
        ],
      },
    });
  });
});

describe("evaluateReady -- explicit review-round-only approval policy", () => {
  const roundsOnly = parseGateIdentities("/fake/nen/gates.json", {
    $schema: "nen.gates/v1", version: 1,
    reviewers: [{ name: "copilot", login_pattern: { pattern: "^copilot$", ignoreCase: true } }],
    approval_policy: "review-round-only",
    default_approvers: [],
    base_reviewers: ["copilot"],
    delivery: {
      author_pattern: { pattern: "^maintainer$", ignoreCase: true },
      head_ref_prefixes: ["codex/"],
    },
    dependabot_carve_out: {
      author_pattern: { pattern: "^dependency-bot$", ignoreCase: true },
      satisfied_by_context: ["review shim"],
    },
  });
  const commentedRound = {
    ...readyState(),
    reviews: [{ author: "copilot", state: "COMMENTED", commit_id: HEAD, submitted_at: NOW }],
  };

  it("reports honestly that no separate APPROVED review is required", () => {
    const evaluation = evaluateReady(roundsOnly, commentedRound, OPTIONS);
    expect(evaluation.ready).toBe(true);
    expect(evaluation.context.approvers).toEqual([]);
    expect(evaluation.context.approvalPolicy).toBe("review-round-only");
    expect(evaluation.conjuncts.find((row) => row.id === "approvals-at-head")?.note).toContain(
      "human merge authority remains separate",
    );
  });

  it("keeps the policy disclosure when a dependency carve-out also supplies review evidence", () => {
    const evaluation = evaluateReady(
      roundsOnly,
      {
        ...commentedRound,
        author: "dependency-bot",
        checks: [greenCheck(), greenCheck("review shim")],
      },
      OPTIONS,
    );
    const note = evaluation.conjuncts.find((row) => row.id === "approvals-at-head")?.note;
    expect(note).toContain("dependabot_carve_out");
    expect(note).toContain("human merge authority remains separate");
  });

  it("still refuses a missing current-head round and an unresolved thread", () => {
    expect(evaluateReady(roundsOnly, { ...commentedRound, reviews: [] }, OPTIONS).firstFailing).toBe(
      "rounds-owed",
    );
    expect(
      evaluateReady(roundsOnly, { ...commentedRound, unresolved_threads: 1 }, OPTIONS).firstFailing,
    ).toBe("unresolved-threads");
  });

  it("does not silently ignore a conditional approver that joins the effective set", () => {
    const withConditionalApprover = parseGateIdentities("/fake/nen/gates.json", {
      $schema: "nen.gates/v1", version: 1,
      reviewers: [
        { name: "copilot", login_pattern: { pattern: "^copilot$", ignoreCase: true } },
        {
          name: "audit",
          login_pattern: { pattern: "^audit$", ignoreCase: true },
          approves_when_posted_at_head: true,
          round_check_pattern: { pattern: "^audit / review$", ignoreCase: true },
        },
      ],
      approval_policy: "review-round-only",
      default_approvers: [],
      base_reviewers: ["copilot", "audit"],
      delivery: {
        author_pattern: { pattern: "^maintainer$", ignoreCase: true },
        head_ref_prefixes: ["codex/"],
      },
    });
    const evaluation = evaluateReady(
      withConditionalApprover,
      {
        ...commentedRound,
        checks: [greenCheck(), greenCheck("audit / review")],
        reviews: [
          ...commentedRound.reviews,
          { author: "audit", state: "COMMENTED", commit_id: HEAD, submitted_at: NOW },
        ],
      },
      OPTIONS,
    );
    expect(evaluation.firstFailing).toBe("approvals-at-head");
    expect(evaluation.conjuncts.find((row) => row.id === "approvals-at-head")?.note).toBeNull();
  });
});

describe("evaluateReady -- CON-30's dependency-author carve-out (zheref/nen#18)", () => {
  // The fixture declares `dependabot_carve_out`: author `^dependabot(\[bot\])?$`,
  // satisfied by `sasuke / audit` and `tenma / review` -- the two contexts the
  // review shim reports. A dependency bot's PR carries NO review round and NO
  // approval, which is exactly the state every case below starts from.
  const SHIMMED = [greenCheck(), greenCheck("sasuke / audit"), greenCheck("tenma / review")];

  function botState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return readyState({
      author: "dependabot[bot]",
      checks: SHIMMED,
      reviews: [],
      review_requests: [],
      ...overrides,
    });
  }

  it("never clears rows on a head nobody read: no head_sha is NEVER ready, carve-out or not (Copilot, zheref/nen#255)", () => {
    // The carve-out needs no head of its own. Evaluated ahead of the head
    // check, it marked rows 3-5 ready and the verdict came out `ready` with no
    // judged commit at all.
    const evaluation = evaluateReady(IDENTITIES, botState({ head_sha: "" }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.headSha).toBe("");
    expect(evaluation.context.dependabotCarveOut).toBe(false);
    for (const id of ["round-stalled", "rounds-owed", "approvals-at-head"] as const) {
      const row = evaluation.conjuncts.find((c): boolean => c.id === id);
      expect(row?.status).toBe("unevaluated");
      expect(row?.missing).toMatch(/no head SHA was read/);
      expect(row?.note).toBeNull();
    }
  });

  it("clears the three CON-32(b) rows for the declared author when every context is green", () => {
    const evaluation = evaluateReady(IDENTITIES, botState(), OPTIONS);
    expect(evaluation.ready).toBe(true);
    expect(evaluation.line).toBe("ready");
    expect(evaluation.context.dependabotCarveOut).toBe(true);
    // NEVER A SILENT EXEMPTION (CON-30): the rows it satisfied say so, by field
    // name, and no other row does.
    const noted = evaluation.conjuncts.filter((c): boolean => c.note !== null);
    expect(noted.map((c): ConjunctId => c.id)).toEqual([
      "round-stalled",
      "rounds-owed",
      "approvals-at-head",
    ]);
    for (const conjunct of noted) {
      expect(conjunct.status).toBe("ready");
      expect(conjunct.note).toContain("dependabot_carve_out");
      expect(conjunct.note).toContain("sasuke / audit, tenma / review");
    }
  });

  it("does NOT fire for anyone else with the identical context set", () => {
    // The control. Same shimmed checks, same absent reviews -- a different
    // author. If this passed, the carve-out would be an exemption for whoever
    // arranged the right check names, which is the opposite of what it is.
    const evaluation = evaluateReady(IDENTITIES, botState({ author: "alice" }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.dependabotCarveOut).toBe(false);
    expect(evaluation.firstFailing).toBe("rounds-owed");
    expect(evaluation.conjuncts.every((c): boolean => c.note === null)).toBe(true);
  });

  it("is satisfied by PRESENCE, never by absence: one context missing and the gate runs as usual", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      botState({ checks: [greenCheck(), greenCheck("sasuke / audit")] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.dependabotCarveOut).toBe(false);
    expect(evaluation.firstFailing).toBe("rounds-owed");
  });

  it("is not reached at all when a shimmed context is RED -- CON-32(a) still runs first", () => {
    // A dependency PR is never exempted from having checks, and never from
    // their being green. The carve-out sits AFTER row 2 for this reason.
    const evaluation = evaluateReady(
      IDENTITIES,
      botState({
        checks: [
          greenCheck(),
          { name: "sasuke / audit", status: "COMPLETED", conclusion: "FAILURE" },
          greenCheck("tenma / review"),
        ],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.context.dependabotCarveOut).toBe(false);
  });

  it("does not clear CON-32(d): an unresolved thread still fails, carve-out or not", () => {
    // A human who did open a thread on a dependency PR is owed an answer. The
    // carve-out stands in for review ROUNDS, not for a conversation.
    const evaluation = evaluateReady(IDENTITIES, botState({ unresolved_threads: 2 }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("unresolved-threads");
    expect(evaluation.context.dependabotCarveOut).toBe(true);
    // The rows it DID satisfy still explain themselves; the failing row does not
    // carry a passing note.
    expect(evaluation.conjuncts.find((c): boolean => c.id === "rounds-owed")?.note).toContain(
      "dependabot_carve_out",
    );
    expect(
      evaluation.conjuncts.find((c): boolean => c.id === "unresolved-threads")?.note,
    ).toBeNull();
  });

  it("reaches the SAME verdict a normally-reviewed pull request would", () => {
    // The shadow-window shape #18 asks for, as a fixture comparison: the only
    // difference between these two states is that one was reviewed by people
    // and the other was shimmed. Both are ready.
    const reviewed = evaluateReady(IDENTITIES, readyState(), OPTIONS);
    const shimmed = evaluateReady(IDENTITIES, botState(), OPTIONS);
    expect(shimmed.ready).toBe(reviewed.ready);
    expect(shimmed.line).toBe(reviewed.line);
    expect(shimmed.conjuncts.map((c): string => c.status)).toEqual(
      reviewed.conjuncts.map((c): string => c.status),
    );
  });
});

describe("evaluateReady -- every row is evaluated; the verdict stays the conjunction (zheref/nen#248)", () => {
  const status = (evaluation: ReturnType<typeof evaluateReady>): Map<ConjunctId, string> =>
    new Map(evaluation.conjuncts.map((c): [ConjunctId, string] => [c.id, c.status]));

  it("THE REGRESSION: a red check AND an unresolved thread are BOTH reported, not the first alone", () => {
    // zheref/nen#247, 2026-09-23: row 2 failed on a Windows job ruled out of
    // scope, and row 6 -- two real unresolved Copilot threads -- was printed
    // `unevaluated`. A caller reading the verdict saw one infrastructure
    // failure and the PR was called ready on that basis.
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        checks: [greenCheck(), { name: "windows / test", status: "COMPLETED", conclusion: "FAILURE" }],
        unresolved_threads: 2,
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.failing).toEqual(["checks-green", "unresolved-threads"]);
    // `firstFailing` and the LINE are exactly what they were: the first failure.
    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.line).toBe("not-ready: required checks reported but are not all green (CON-32a) — failing: windows / test (FAILURE)");
    const threads = evaluation.conjuncts.find((c): boolean => c.id === "unresolved-threads");
    expect(threads?.status).toBe("failed");
    expect(threads?.reason).toBe("not-ready: 2 unresolved review thread(s) (CON-32d)");
    // The rows between them were evaluated and passed -- not `unevaluated`.
    const statuses = status(evaluation);
    expect(statuses.get("round-stalled")).toBe("ready");
    expect(statuses.get("rounds-owed")).toBe("ready");
    expect(statuses.get("approvals-at-head")).toBe("ready");
  });

  it("mergeable failing first no longer hides the rest: every other row is evaluated on its own evidence", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ mergeable: "CONFLICTING" }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("mergeable");
    expect(evaluation.failing).toEqual(["mergeable"]);
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: mergeable=CONFLICTING (expected MERGEABLE — CON-42/1's added predicate)",
    );
    const [mergeable, ...rest] = evaluation.conjuncts;
    expect(mergeable?.status).toBe("failed");
    expect(mergeable?.reason).toBe(evaluation.line);
    for (const conjunct of rest) {
      expect(conjunct.status).toBe("ready");
      expect(conjunct.reason).toBeNull();
      expect(conjunct.missing).toBeNull();
    }
  });

  it("a stalled round fails BOTH CON-32(b) rows it is (stalled and owed); the line stays the stall's", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        review_requests: [{ login: "copilot-pull-request-reviewer[bot]" }],
        stall_requested_at: "2025-06-01T11:00:00Z",
      }),
      OPTIONS,
    );
    expect(evaluation.failing).toEqual(["round-stalled", "rounds-owed"]);
    expect(evaluation.line).toMatch(/^not-ready: copilot round stalled/);
  });

  it("an owed round and a missing APPROVE are both reported -- each is its own predicate", () => {
    // tenma posted nothing: its round is owed AND it has no APPROVE at head.
    const evaluation = evaluateReady(IDENTITIES, readyState({ reviews: [approvedAtHead("sasuke")] }), OPTIONS);
    expect(evaluation.failing).toEqual(["rounds-owed", "approvals-at-head"]);
    expect(evaluation.firstFailing).toBe("rounds-owed");
  });

  it("no head SHA: the three CON-32(b) rows are unknown and NAME the missing fact, never a blanket `unevaluated`", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ head_sha: "" }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.failing).toEqual([]);
    expect(evaluation.firstFailing).toBeNull();
    for (const id of ["round-stalled", "rounds-owed", "approvals-at-head"] as const) {
      const row = evaluation.conjuncts.find((c): boolean => c.id === id);
      expect(row?.status).toBe("unevaluated");
      expect(row?.missing).toMatch(/no head SHA was read/);
      expect(row?.reason).toBeNull();
    }
    // An unknown row is never a pass, so with no failure the line names it.
    expect(evaluation.line).toMatch(/^not-ready: CON-32\(b\) could not be judged — no head SHA was read/);
    expect(evaluation.context.headSha).toBe("");
  });

  it("an unreadable rollup fails row 2 and leaves the rows that read it unknown -- the thread row is still judged", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: "not-an-array", unresolved_threads: 1 }),
      OPTIONS,
    );
    expect(evaluation.failing).toEqual(["checks-green", "unresolved-threads"]);
    const owed = evaluation.conjuncts.find((c): boolean => c.id === "rounds-owed");
    expect(owed?.status).toBe("unevaluated");
    expect(owed?.missing).toMatch(/check rollup could not be read/);
  });

  it("unreadable reviews fail rounds-owed (obligation A) and leave stalled/approvals unknown by name", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ reviews: "nope" }), OPTIONS);
    expect(evaluation.firstFailing).toBe("rounds-owed");
    expect(evaluation.line).toMatch(/^not-ready: the PR state could not be read/);
    const approvals = evaluation.conjuncts.find((c): boolean => c.id === "approvals-at-head");
    expect(approvals?.status).toBe("unevaluated");
    expect(approvals?.missing).toMatch(/reviews could not be read/);
  });

  it("the LAST row failing still leaves every earlier row `ready`", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ unresolved_threads: 3 }), OPTIONS);
    expect(evaluation.firstFailing).toBe("unresolved-threads");
    expect(evaluation.failing).toEqual(["unresolved-threads"]);
    const statuses = status(evaluation);
    expect(statuses.get("mergeable")).toBe("ready");
    expect(statuses.get("checks-green")).toBe("ready");
    expect(statuses.get("round-stalled")).toBe("ready");
    expect(statuses.get("rounds-owed")).toBe("ready");
    expect(statuses.get("approvals-at-head")).toBe("ready");
    expect(statuses.get("unresolved-threads")).toBe("failed");
  });

  it("a ready verdict has an empty `failing` list", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState(), OPTIONS);
    expect(evaluation.ready).toBe(true);
    expect(evaluation.failing).toEqual([]);
  });
});

describe("evaluateReady -- CON-32(a), transcribed reason strings", () => {
  it("an EMPTY rollup is a different reason than a RED one (bankai-core#671), and carries no system name", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [] }), OPTIONS);
    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.line).toMatch(/^not-ready: NO checks reported at head \(CON-32a\)/);
    // ADOPTION DIVERGENCE (3), ../gates/ready.ts's header: the citation moved to
    // the comment, so the emitted string never carries the source system's name.
    expect(evaluation.line).not.toMatch(/bankai-core/i);
  });

  it("a RED check (not empty, not cancelled) names the failed check (#532)", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [{ name: "ci / build", status: "COMPLETED", conclusion: "FAILURE" }] }),
      OPTIONS,
    );
    expect(evaluation.line).toBe("not-ready: required checks reported but are not all green (CON-32a) — failing: ci / build (FAILURE)");
  });

  it("a PENDING run whose conclusion gh wrote as \"\" is judged, and never ready (zheref/nen#304)", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        checks: [greenCheck("ci / lint"), { name: "ci / build", status: "IN_PROGRESS", conclusion: "" }],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("checks-green");
    // Judged, not unreadable: the normalization reaches the gate as a run
    // still deciding, never as a parse failure and never as green.
    expect(evaluation.line).not.toMatch(/could not be read/);
    expect(evaluation.line).toMatch(/\(CON-32a\)/);
  });

  it("a CANCELLED latest run is named separately -- needs a re-run, not a fix", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [{ name: "ci / build", status: "COMPLETED", conclusion: "CANCELLED" }] }),
      OPTIONS,
    );
    expect(evaluation.line).toMatch(/^not-ready: required checks are not all green \(CON-32a\) — latest run CANCELLED/);
    expect(evaluation.line).toContain("ci / build");
  });

  it("an unparsable checks payload maps to the ONE unreadable-state sentence, never a guess", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ checks: "not-an-array" }), OPTIONS);
    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.line).toMatch(
      /^not-ready: the PR state could not be read, so CON-32 cannot be judged \(\$\.checks: /,
    );
  });
});

describe("evaluateReady -- skipped checks and drafts (zheref/nen#331, ruling 2026-10-02)", () => {
  const skipped = (name: string): Record<string, unknown> => ({
    name,
    status: "COMPLETED",
    conclusion: "SKIPPED",
  });
  const row = (evaluation: ReturnType<typeof evaluateReady>, id: ConjunctId): Conjunct | undefined =>
    evaluation.conjuncts.find((c): boolean => c.id === id);

  it("ONLY SKIPPED checks at head is not-ready, and the reason names each one instead of calling it green", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [skipped("readiness"), skipped("snapshots"), skipped("windows")] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.line).toMatch(/^not-ready: no check SUCCEEDED at head \(CON-32a\)/);
    expect(evaluation.line).toContain("readiness (SKIPPED), snapshots (SKIPPED), windows (SKIPPED)");
  });

  it("ONE SUCCESS beside ONE SKIPPED is ready, and the row's note names the skipped check", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [greenCheck(), skipped("windows")] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(row(evaluation, "checks-green")?.note).toBe(
      "admitted beside a SUCCESS, not verified: windows (SKIPPED)",
    );
  });

  it("an all-SUCCESS head carries no note", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState(), OPTIONS);
    expect(row(evaluation, "checks-green")?.note).toBeNull();
  });

  it("a DRAFT is never ready, even MERGEABLE with every other row passing", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ is_draft: true }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("mergeable");
    expect(evaluation.line).toMatch(/^not-ready: the PR is a DRAFT \(CON-42\/1\)/);
  });

  it("is_draft false or absent leaves row 1 to mergeable alone", () => {
    expect(evaluateReady(IDENTITIES, readyState({ is_draft: false }), OPTIONS).ready).toBe(true);
    expect(evaluateReady(IDENTITIES, readyState(), OPTIONS).ready).toBe(true);
  });
});

describe("evaluateReady -- --exclude-check (zheref/hatsu#81)", () => {
  it("with no exclusion, an all-green rollup that includes the consumer's own check reads ready", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [greenCheck(), greenCheck("readiness")] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
  });

  it("excluding the ONLY check present yields the DISTINCT 'no checks reported (after excluding: ...)' message, never `ready`", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [greenCheck("readiness")] }), {
      ...OPTIONS,
      excludeCheckNames: ["readiness"],
    });
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("checks-green");
    expect(evaluation.line).toMatch(/^not-ready: no checks reported \(after excluding: readiness\)/);
    expect(evaluation.line).not.toMatch(/EMPTY rollup, not a red one/);
  });

  it("a MIXED rollup drops only the named check and judges the rest -- ready when what remains is green", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [greenCheck(), greenCheck("readiness")] }),
      { ...OPTIONS, excludeCheckNames: ["readiness"] },
    );
    expect(evaluation.ready).toBe(true);
  });

  it("a MIXED rollup drops only the named check and still fails CON-32(a) on the check that remains red", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        checks: [
          { name: "ci / build", status: "COMPLETED", conclusion: "FAILURE" },
          greenCheck("readiness"),
        ],
      }),
      { ...OPTIONS, excludeCheckNames: ["readiness"] },
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.line).toBe("not-ready: required checks reported but are not all green (CON-32a) — failing: ci / build (FAILURE)");
  });

  it("a comma-joined multi-name exclusion drops every named check", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [greenCheck("readiness"), greenCheck("status-summary")] }),
      { ...OPTIONS, excludeCheckNames: ["readiness", "status-summary"] },
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.line).toMatch(
      /^not-ready: no checks reported \(after excluding: readiness, status-summary\)/,
    );
  });

  // The false-ready hazard `--exclude-check` exists to close: a typo'd name
  // that matches nothing in the rollup used to be a SILENT no-op. It now
  // surfaces as a `context.warnings` entry (rendered by `--explain` and in
  // `--json`'s `meta.warnings` -- see ../verbs/pr_ready.ts), and the rollup it
  // was applied to is left completely intact -- a typo excludes nothing, so
  // the gate judges every check exactly as if the flag had never been passed.
  it("a typo'd --exclude-check name produces a warning and leaves the rollup intact", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState(), {
      ...OPTIONS,
      excludeCheckNames: ["ci / biuld"],
    });
    expect(evaluation.context.warnings).toEqual([
      "--exclude-check 'ci / biuld' matched no check in the rollup",
    ]);
    // The rollup is untouched: the one real check ("ci / build") is still
    // judged, still green, and the gate still reaches `ready`.
    expect(evaluation.ready).toBe(true);
  });

  it("a mix of a matching and an unmatched --exclude-check name warns only about the unmatched one", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [greenCheck(), greenCheck("readiness")] }),
      { ...OPTIONS, excludeCheckNames: ["readiness", "does-not-exist"] },
    );
    expect(evaluation.context.warnings).toEqual([
      "--exclude-check 'does-not-exist' matched no check in the rollup",
    ]);
    expect(evaluation.ready).toBe(true);
  });
});

describe("evaluateReady -- declared checks.excluded (zheref/nen#249)", () => {
  // The fixture identities, plus a `checks.excluded` block: the same file a
  // repository would carry, read through the same loader.
  const FIXTURE_RAW = JSON.parse(
    readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"),
  ) as Record<string, unknown>;
  const WINDOWS = 'check (Windows, ["self-hosted","Windows","X64"])';
  const RULING = {
    name: WINDOWS,
    reason: "the maintainer ruled Windows out of scope until a runner exists",
    ruled: "2025-05-01",
    until: { condition: "a Windows runner exists" },
  };
  function declaring(...excluded: Record<string, unknown>[]): ReturnType<typeof parseGateIdentities> {
    return parseGateIdentities("/fixture/nen/gates.json", { ...FIXTURE_RAW, checks: { excluded } });
  }
  const redWindows = { name: WINDOWS, status: "COMPLETED", conclusion: "FAILURE" };

  it("an excluded RED matrix check still yields ready when every other row passes, and the row names it with its reason", () => {
    const evaluation = evaluateReady(
      declaring(RULING),
      readyState({ checks: [greenCheck(), redWindows] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    const row = evaluation.conjuncts.find((c): boolean => c.id === "checks-green");
    expect(row?.note).toBe(
      `excluded by declaration: ${WINDOWS} — ${RULING.reason} (ruled 2025-05-01, until a Windows runner exists)`,
    );
    expect(evaluation.context.declaredExclusions).toEqual([
      { ...RULING, match: "exact", status: "honoured", matched: [WINDOWS] },
    ]);
    // Never silent (Feitan F2): the notice rides in the warnings too, and a
    // condition nen cannot evaluate says so on every run (Feitan F3).
    expect(evaluation.context.warnings).toEqual([
      `excluded by declaration: ${WINDOWS} — ${RULING.reason} (ruled 2025-05-01, until a Windows runner exists)`,
      `declared exclusion '${WINDOWS}' (/fixture/nen/gates.json checks.excluded) is in force on a CONDITION nen cannot evaluate: "a Windows runner exists". It lapses only when the file is edited; re-check the condition.`,
    ]);
  });

  it("the SAME check undeclared yields not-ready", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ checks: [greenCheck(), redWindows] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("checks-green");
  });

  it("a check that never starts (queued forever, no runner) is excluded just the same", () => {
    const evaluation = evaluateReady(
      declaring(RULING),
      readyState({ checks: [greenCheck(), { name: WINDOWS, status: "QUEUED", conclusion: null }] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
  });

  it("a glob drops every matrix leg it names and nothing else", () => {
    const glob = { ...RULING, name: "check (Windows*", match: "glob" };
    const legs = [
      redWindows,
      { name: "check (Windows, arm64)", status: "COMPLETED", conclusion: "FAILURE" },
    ];
    const ready = evaluateReady(declaring(glob), readyState({ checks: [greenCheck(), ...legs] }), OPTIONS);
    expect(ready.ready).toBe(true);
    expect(ready.context.declaredExclusions[0]?.matched).toEqual([WINDOWS, "check (Windows, arm64)"]);
    const linux = evaluateReady(
      declaring(glob),
      readyState({
        checks: [greenCheck(), ...legs, { name: "check (Linux)", status: "COMPLETED", conclusion: "FAILURE" }],
      }),
      OPTIONS,
    );
    expect(linux.ready).toBe(false);
  });

  it("an exact name does not match a neighbour that merely contains it", () => {
    const evaluation = evaluateReady(
      declaring({ ...RULING, name: "check" }),
      readyState({ checks: [greenCheck(), redWindows] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.declaredExclusions[0]?.matched).toEqual([]);
  });

  it("is honoured THROUGH its until date and ignored -- and named EXPIRED -- the day after", () => {
    const dated = { ...RULING, until: "2025-06-01" };
    const onTheDay = evaluateReady(declaring(dated), readyState({ checks: [greenCheck(), redWindows] }), {
      ...OPTIONS,
      now: "2025-06-01T23:59:59Z",
    });
    expect(onTheDay.ready).toBe(true);
    const after = evaluateReady(declaring(dated), readyState({ checks: [greenCheck(), redWindows] }), {
      ...OPTIONS,
      now: "2025-06-02T00:00:00Z",
    });
    expect(after.ready).toBe(false);
    expect(after.firstFailing).toBe("checks-green");
    expect(after.context.declaredExclusions[0]?.status).toBe("expired");
    expect(after.context.declaredExclusions[0]?.matched).toEqual([WINDOWS]);
    expect(after.context.warnings).toEqual([
      `declared exclusion '${WINDOWS}' (/fixture/nen/gates.json checks.excluded) EXPIRED — until 2025-06-01 has passed, so it is no longer honoured; labels matched but not removed by this declaration: ${WINDOWS}. Renew the ruling with a new until, or delete the entry.`,
    ]);
  });

  it("an EXPIRED exact entry overlapping an honoured glob never claims the check was counted (Copilot on #359)", () => {
    const evaluation = evaluateReady(
      declaring(
        { ...RULING, ruled: "2025-01-01", until: "2025-03-01" },
        { ...RULING, name: "check (Windows*", match: "glob" },
      ),
      readyState({ checks: [greenCheck(), redWindows] }),
      OPTIONS,
    );
    // The glob removed it: ready.
    expect(evaluation.ready).toBe(true);
    expect(evaluation.context.declaredExclusions.map((o): string => o.status)).toEqual(["expired", "honoured"]);
    const expired = evaluation.context.warnings.find((w): boolean => w.includes("EXPIRED"));
    expect(expired).toContain(`labels matched but not removed by this declaration: ${WINDOWS}`);
    expect(evaluation.context.warnings.join("\n")).not.toMatch(/counted on CON-32/i);
    // ...and the same holds when --exclude-check is what removed it.
    const flagged = evaluateReady(
      declaring({ ...RULING, ruled: "2025-01-01", until: "2025-03-01" }),
      readyState({ checks: [greenCheck(), redWindows] }),
      { ...OPTIONS, excludeCheckNames: [WINDOWS] },
    );
    expect(flagged.ready).toBe(true);
    expect(flagged.context.warnings.join("\n")).toContain("labels matched but not removed by this declaration");
  });

  it("an expired exclusion is named even when it matches nothing at this head", () => {
    const evaluation = evaluateReady(
      declaring({ ...RULING, ruled: "2025-04-01", until: "2025-05-15" }),
      readyState(),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(evaluation.context.warnings[0]).toMatch(/EXPIRED[\s\S]*it names no check at this head/);
  });

  it("a ruling dated after today is NOT YET in force: not honoured, and named", () => {
    const evaluation = evaluateReady(
      declaring({ ...RULING, ruled: "2025-06-02", until: "2025-12-31" }),
      readyState({ checks: [greenCheck(), redWindows] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.declaredExclusions[0]?.status).toBe("not-yet-ruled");
    expect(evaluation.context.warnings).toEqual([
      `declared exclusion '${WINDOWS}' (/fixture/nen/gates.json checks.excluded) NOT honoured — ruled 2025-06-02 is after today (UTC), so the ruling is not in force yet; labels matched but not removed by this declaration: ${WINDOWS}.`,
    ]);
    // ...and from its own day on, it is.
    expect(
      evaluateReady(declaring({ ...RULING, ruled: "2025-06-01" }), readyState({ checks: [greenCheck(), redWindows] }), OPTIONS)
        .ready,
    ).toBe(true);
  });

  it("names the source the caller says the exclusions came from (the base, in pr ready)", () => {
    const evaluation = evaluateReady(
      declaring({ ...RULING, until: "2025-01-02", ruled: "2025-01-01" }),
      readyState(),
      { ...OPTIONS, declaredExclusionsSource: "o/r@base:nen/gates.json checks.excluded" },
    );
    expect(evaluation.context.warnings[0]).toContain("(o/r@base:nen/gates.json checks.excluded) EXPIRED");
  });

  it("an unreadable clock honours NO dated exclusion, and says so", () => {
    const evaluation = evaluateReady(
      declaring({ ...RULING, until: "2099-01-01" }),
      readyState({ checks: [greenCheck(), redWindows] }),
      { ...OPTIONS, now: "not a time" },
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.context.declaredExclusions[0]?.status).toBe("unknown-date");
    expect(evaluation.context.warnings[0]).toMatch(/NOT honoured — the evaluation time 'not a time'/);
    // An unreadable clock honours NO exclusion, a condition one included.
    expect(
      evaluateReady(declaring(RULING), readyState({ checks: [greenCheck(), redWindows] }), { ...OPTIONS, now: "x" })
        .context.declaredExclusions[0]?.status,
    ).toBe("unknown-date");
  });

  it("a rollup holding only declared-excluded checks keeps the ABSENT finding, naming them", () => {
    const evaluation = evaluateReady(declaring(RULING), readyState({ checks: [redWindows] }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.line).toMatch(
      /^not-ready: no checks reported \(after excluding: check \(Windows, \["self-hosted","Windows","X64"\]\)\) \(CON-32a\)/,
    );
  });

  it("combines with --exclude-check: both sources drop, and the absent finding names both once", () => {
    const evaluation = evaluateReady(
      declaring(RULING),
      readyState({ checks: [redWindows, greenCheck("readiness")] }),
      { ...OPTIONS, excludeCheckNames: ["readiness", WINDOWS] },
    );
    expect(evaluation.line).toMatch(/after excluding: readiness, check \(Windows/);
    expect(evaluation.line.split(WINDOWS).length - 1).toBe(1);
  });

  it("does not excuse an all-skipped head: a skip beside an excluded check is still nothing verified", () => {
    const evaluation = evaluateReady(
      declaring(RULING),
      readyState({
        checks: [redWindows, { name: "ci / build", status: "COMPLETED", conclusion: "SKIPPED" }],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(evaluation.line).toMatch(/no check SUCCEEDED at head/);
  });
});

describe("evaluateReady -- CON-32(b), the round-stalled / rounds-owed split", () => {
  // copilot is `bounded_policy_exempt` in the fixture -- the PORT CHANGE that
  // replaces the original's `entry.reviewer === "copilot"` literal. A pending
  // request naming it is the one footprint an un-posted round leaves.
  function pendingCopilot(requestedAt: string): Record<string, unknown> {
    return readyState({
      review_requests: [{ login: "copilot-pull-request-reviewer[bot]" }],
      stall_requested_at: requestedAt,
    });
  }

  it("fires AT the boundary (>=), not only past it -- the sabotage-caught mutation ../gates/ready.ts's header names", () => {
    // NOW - 30 minutes exactly.
    const evaluation = evaluateReady(IDENTITIES, pendingCopilot("2025-06-01T11:30:00Z"), OPTIONS);
    expect(evaluation.firstFailing).toBe("round-stalled");
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: copilot round stalled — requested 30 min ago and never posted (CON-32b).",
    );
  });

  it("does NOT fire one minute under the boundary -- falls through to the plain owed-round message instead", () => {
    // NOW - 29 minutes.
    const evaluation = evaluateReady(IDENTITIES, pendingCopilot("2025-06-01T11:31:00Z"), OPTIONS);
    expect(evaluation.firstFailing).toBe("rounds-owed");
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): copilot (review requested, not yet posted)" +
        NO_ROUND_YET("copilot"),
    );
  });

  it("an ordinary owed round (no pending request, nothing posted) is `rounds-owed`, not `round-stalled`", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ reviews: [approvedAtHead("sasuke")] }), // tenma never reviewed at all
      OPTIONS,
    );
    expect(evaluation.firstFailing).toBe("rounds-owed");
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): tenma (no round at head)",
    );
  });

  it("respects a repository-declared round_policy.stallMinutes override, not just the caller's fixed default", () => {
    // A stall bound of 5 minutes: a request 10 minutes old is already stalled,
    // where the 30-minute OPTIONS default would still be waiting.
    const evaluation = evaluateReady(
      IDENTITIES,
      pendingCopilot("2025-06-01T11:50:00Z"),
      { ...OPTIONS, stallMinutes: 5 },
    );
    expect(evaluation.firstFailing).toBe("round-stalled");
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: copilot round stalled — requested 10 min ago and never posted (CON-32b).",
    );
  });
});

describe("evaluateReady -- BOUNDED round policy, any-head limb (zheref/nen#214)", () => {
  // Sasuke posted its round at an EARLIER head; the current head carries only
  // a remediation push nothing re-reviewed. Under `bounded` (the default)
  // that round still satisfies CON-32(b)'s owed limb -- a THIRD round must
  // never become structurally required just because the head moved.
  function remediatedState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return readyState({
      reviews: [
        approvedAtHead("sasuke", "r1sha"),
        approvedAtHead("tenma", "r1sha"),
      ],
      ...overrides,
    });
  }

  it("under STRICT a round-only-at-an-earlier-head still owes -- the OLD behaviour, unchanged", () => {
    const evaluation = evaluateReady(IDENTITIES, remediatedState(), {
      ...OPTIONS,
      roundPolicyDefault: "strict",
    });
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("rounds-owed");
  });

  it("under BOUNDED the owed limb clears on the earlier-head round; the APPROVE-at-head conjunct still fails on its own", () => {
    // pendingRounds() clears (sasuke/tenma showed up), but
    // reviewsAllApprovedAtHead() still requires the LATEST round to be an
    // APPROVE AT the CURRENT head -- CON-16 -- so the gate still stops, one
    // row later, with a DIFFERENT reason than "no round at head" at all.
    const evaluation = evaluateReady(IDENTITIES, remediatedState(), OPTIONS);
    expect(evaluation.firstFailing).toBe("approvals-at-head");
    expect(evaluation.line).toContain("not every approving reviewer's latest round is an APPROVE");
  });

  it("the zheref/nen#214 shape: a NON-EXEMPT, non-approving reviewer's round at an EARLIER head, everything else at head, reads ready", () => {
    // `bisky` is deliberately NOT `bounded_policy_exempt` in the fixture --
    // its round is ordinarily current-head-only, exactly the shape #214 was
    // about for a reviewer that has no such exemption at all. It has no
    // `bisky / review` check in this rollup (so the round-check limb cannot
    // clear it either) and never posted AT head, only at the PR's first head,
    // so `approvesWhenPostedAtHead` never enrols it as an approver -- only
    // Sasuke and Tenma (current at head, as any ordinary ready PR) are.
    // #214's failure was exactly this shape reading
    // `not-ready: ... bisky (no round at head)` forever after a remediation
    // push; under `bounded` it now reads ready.
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviewers: "sasuke,tenma,bisky",
        reviews: [
          approvedAtHead("sasuke"),
          approvedAtHead("tenma"),
          { author: "bisky-bankai[bot]", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW },
        ],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(evaluation.line).toBe("ready");
  });
});

describe("evaluateReady -- CON-32(b), the approve-at-head split", () => {
  it("names the reviewer whose LATEST round at head is not an APPROVE, not merely 'someone'", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviews: [
          approvedAtHead("sasuke"),
          { author: "tenma", state: "COMMENTED", commit_id: HEAD, submitted_at: NOW },
        ],
      }),
      OPTIONS,
    );
    expect(evaluation.firstFailing).toBe("approvals-at-head");
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: not every approving reviewer's latest round is an APPROVE (CON-32b): tenma (no APPROVE at the current head)",
    );
  });

  it("a conditional approver (approves_when_posted_at_head) that HAS posted at head is REQUIRED to have approved", () => {
    // bisky enrols the moment its round check is at head; once enrolled it is
    // held to the same approve-at-head bar as sasuke/tenma.
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviewers: "sasuke,tenma,bisky",
        checks: [greenCheck(), { name: "bisky / review", status: "COMPLETED", conclusion: "NEUTRAL" }],
        reviews: [
          approvedAtHead("sasuke"),
          approvedAtHead("tenma"),
          { author: "bisky", state: "CHANGES_REQUESTED", commit_id: HEAD, submitted_at: NOW },
        ],
      }),
      OPTIONS,
    );
    expect(evaluation.firstFailing).toBe("approvals-at-head");
    expect(evaluation.line).toContain("bisky (no APPROVE at the current head)");
  });

  it("a conditional approver that has NOT posted at head stays OUT of the approver set entirely (vacuous, not owed)", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviewers: "sasuke,tenma,bisky",
        checks: [greenCheck(), { name: "bisky / review", status: "COMPLETED", conclusion: "SUCCESS" }],
        // bisky posts nothing; its round check alone satisfies rounds-owed.
        // SUCCESS, not the NEUTRAL this case once carried: since E7's finding
        // C1 only a definitive SUCCESS is a round-check round (a NEUTRAL may be
        // a run cancelled by the next push). The approver-set property this
        // case is about is unchanged by the conclusion.
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(evaluation.context.approvers).toEqual(["sasuke", "tenma"]);
  });

  it("a conditional approver posted at a SUPERSEDED commit stays OUT of the approver set -- `&& review.commitId === head` is not decoration", () => {
    // PORT ADDITION test (zheref/nen#2's review record, finding 8): the two
    // cases above only ever exercise "posted at head" and "posted nothing" --
    // neither distinguishes the `&& review.commitId === head` half of the
    // enrolment guard from its absence. bisky's round check being at head
    // satisfies rounds-owed on its own; a review it left at a STALE commit
    // must not additionally enrol it into the approver set, or a reviewer that
    // said nothing about the CURRENT head would be read as though it had.
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviewers: "sasuke,tenma,bisky",
        // SUCCESS, so the comment above is TRUE: since E7's finding C1 only a
        // SUCCESS run is a round-check round. With the NEUTRAL this case once
        // carried it still passed, but only because bisky's stale-commit review
        // is itself a round under `bounded` (Nobunaga's delta review, nit N1).
        checks: [greenCheck(), { name: "bisky / review", status: "COMPLETED", conclusion: "SUCCESS" }],
        reviews: [
          approvedAtHead("sasuke"),
          approvedAtHead("tenma"),
          // A round at a superseded commit -- the PR moved on since bisky
          // looked at it.
          { author: "bisky", state: "CHANGES_REQUESTED", commit_id: "stalecommit", submitted_at: NOW },
        ],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(evaluation.context.approvers).toEqual(["sasuke", "tenma"]);
  });
});

describe("evaluateReady -- CON-32(d)", () => {
  it("`unresolved_threads` other than 0 fails, naming the count", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ unresolved_threads: 2 }), OPTIONS);
    expect(evaluation.line).toBe("not-ready: 2 unresolved review thread(s) (CON-32d)");
  });

  it("cannot confirm zero is not zero: an empty/unreadable count defaults to not-ready", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ unresolved_threads: "" }), OPTIONS);
    expect(evaluation.firstFailing).toBe("unresolved-threads");
  });
});

describe("deliveryEvidence -- the tolerant reader, absence reads as 'not a delivery PR'", () => {
  it("reads every field as its own default rather than throwing on a missing one", () => {
    expect(deliveryEvidence({})).toEqual({
      author: "",
      baseRef: "",
      headRef: "",
      defaultBranch: "",
      labels: [],
    });
  });

  it("stringifies a non-string label rather than dropping it (jq's `tostring`)", () => {
    expect(deliveryEvidence({ labels: [42, "bankai:epic"] }).labels).toEqual(["42", "bankai:epic"]);
  });
});

describe("minutesSince", () => {
  it("truncates toward zero, matching bash arithmetic", () => {
    expect(minutesSince("2025-06-01T11:59:31Z", "2025-06-01T12:00:00Z")).toBe(0);
    expect(minutesSince("2025-06-01T11:30:00Z", "2025-06-01T12:00:00Z")).toBe(30);
  });

  it("returns undefined for an unparseable timestamp rather than NaN", () => {
    expect(minutesSince("not-a-date", NOW)).toBeUndefined();
  });
});

describe("CAVEATS -- the fixed 'what the gate does not decide' set", () => {
  it("is exactly three entries, one per residual clause, and names no reviewer", () => {
    expect(CAVEATS.map((c): string => c.clause)).toEqual(["CON-32(c)", "CON-32(a)", "CON-32(e)"]);
    for (const caveat of CAVEATS) {
      expect(caveat.text).not.toMatch(/\bbisky\b/i);
    }
  });
});

// ── round_quorum, on THIS repository's own nen/gates.json (ruling 2026-09-29) ──
//
// "Copilot credits are exhausted. Expect Cursor instead. Let's make it canon on
// the repo so that we solve at least one round of reviews from both Copilot OR
// Cursor (or both) as applicable." Everything below reads the file the
// maintainer's gate actually reads (vitest's cwd is the repository root), not a
// fixture of it -- so a later edit to that file that changes these verdicts
// fails here, where it can be read, rather than on a pull request.
describe("evaluateReady -- round_quorum on this repository's nen/gates.json (ruling 2026-09-29)", () => {
  const OWN = loadGateIdentities(process.cwd());
  const OWN_RAW = JSON.parse(readFileSync(join(process.cwd(), "nen", "gates.json"), "utf8")) as Record<string, unknown>;
  // THE PRE-QUORUM READING: every nen release before the one that ships
  // `round_quorum` (v0.15.1 and v0.16.0 verified) ignores the key and applies
  // the rest of the file. Parsing the file with the key removed IS that
  // reading -- the only field such a reader drops is this one.
  const DECLARATION_ALONE = parseGateIdentities(
    "/as-read-by-a-pre-quorum-release/nen/gates.json",
    Object.fromEntries(Object.entries(OWN_RAW).filter(([key]): boolean => key !== "round_quorum")),
  );

  type BugbotCheck = "absent" | "in-progress" | "completed" | "skipped" | "neutral";
  interface Combo {
    readonly copilotReview: boolean;
    readonly bugbotReview: boolean;
    readonly copilotRequested: boolean;
    readonly bugbotCheck: BugbotCheck;
    /**
     * A clean `Cursor Bugbot` run on an EARLIER commit of this PR (option B of
     * the 2026-09-29 ruling), as ../github/pr_state.ts hands it over in
     * `earlier_round_checks`. Optional so the named single cases below read
     * as they did; the matrix states it for every case.
     */
    readonly bugbotEarlierRun?: boolean;
  }

  const CHECK_SHAPES: Readonly<Record<BugbotCheck, Record<string, unknown> | null>> = {
    absent: null,
    "in-progress": { name: "Cursor Bugbot", status: "IN_PROGRESS", conclusion: null },
    completed: { name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" },
    skipped: { name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SKIPPED" },
    // Finding C1: completed, but not SUCCESS -- Bugbot's NEUTRAL may be a run
    // cancelled by the next push. It enrols (non-SKIPPED) and is not a round.
    neutral: { name: "Cursor Bugbot", status: "COMPLETED", conclusion: "NEUTRAL" },
  };

  /**
   * The state the transport would assemble. `reviewers` is derived exactly as
   * ../github/pr_state.ts derives it when no `--reviewers` is given --
   * `defaultReviewers` over the rollup -- so enrolment is the real rule, not a
   * value this test chose. Every round is COMMENTED at an EARLIER head: a
   * bounded any-head round, the shape Copilot and Bugbot actually leave.
   */
  function stateFor(combo: Combo): Record<string, unknown> {
    const bugbotCheck = CHECK_SHAPES[combo.bugbotCheck];
    const checks = bugbotCheck === null ? [greenCheck()] : [greenCheck(), bugbotCheck];
    const parsed = parseCheckRollup(checks, "$.checks");
    if (!parsed.ok) throw new Error("fixture rollup did not parse");
    const reviews: Record<string, unknown>[] = [];
    if (combo.copilotReview) {
      reviews.push({ author: "copilot-pull-request-reviewer", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW });
    }
    if (combo.bugbotReview) {
      reviews.push({ author: "cursor", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW });
    }
    return readyState({
      checks,
      reviews,
      review_requests: combo.copilotRequested ? [{ login: "Copilot" }] : [],
      reviewers: defaultReviewers(OWN, parsed.value).join(","),
      earlier_round_checks:
        combo.bugbotEarlierRun === true
          ? [{ sha: "r0sha", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" }]
          : [],
    });
  }

  const COMBOS: Combo[] = [];
  for (const copilotReview of [false, true]) {
    for (const bugbotReview of [false, true]) {
      for (const copilotRequested of [false, true]) {
        for (const bugbotCheck of ["absent", "in-progress", "completed", "skipped", "neutral"] as const) {
          for (const bugbotEarlierRun of [false, true]) {
            COMBOS.push({ copilotReview, bugbotReview, copilotRequested, bugbotCheck, bugbotEarlierRun });
          }
        }
      }
    }
  }

  const label = (c: Combo): string =>
    `copilot ${c.copilotReview ? "reviewed" : "silent"}${c.copilotRequested ? " + requested" : ""}, ` +
    `bugbot ${c.bugbotReview ? "reviewed" : "silent"}, 'Cursor Bugbot' check ${c.bugbotCheck} at head` +
    `${c.bugbotEarlierRun === true ? ", clean at an earlier head" : ""}`;

  const rowOf = (evaluation: ReturnType<typeof evaluateReady>, id: ConjunctId): Conjunct => {
    const row = evaluation.conjuncts.find((conjunct): boolean => conjunct.id === id);
    if (row === undefined) throw new Error(`no ${id} row`);
    return row;
  };

  it("covers all 80 combinations", () => {
    expect(COMBOS).toHaveLength(80);
  });

  it.each(COMBOS.map((combo): [string, Combo] => [label(combo), combo]))(
    "%s",
    (_name, combo) => {
      // Expected, from first principles rather than from the code under test:
      // Enrolment is any non-SKIPPED run at head -- a NEUTRAL one included.
      const enrolled =
        combo.bugbotCheck === "in-progress" || combo.bugbotCheck === "completed" || combo.bugbotCheck === "neutral";
      const copilotOwed = combo.copilotRequested; // exempt: owed only while requested
      const copilotHas = combo.copilotReview;
      // Option B under `bounded`: a clean earlier-head run is a round, unless a
      // run is IN FLIGHT at head -- work in progress supersedes history.
      const bugbotEarlierRound = combo.bugbotEarlierRun === true && combo.bugbotCheck !== "in-progress";
      const bugbotHas = combo.bugbotReview || combo.bugbotCheck === "completed" || bugbotEarlierRound;
      const bugbotOwed = enrolled && !bugbotHas;
      const quorumMet = copilotHas || bugbotHas;

      const evaluation = evaluateReady(OWN, stateFor(combo), OPTIONS);
      expect(evaluation.context.reviewers).toEqual(enrolled ? ["copilot", "bugbot"] : ["copilot"]);
      const owedRow = rowOf(evaluation, "rounds-owed");
      // The 2026-10-04 ruling (zheref/nen#361): a MET quorum fulfils the owed
      // rounds of its own UNAVAILABLE members, and both reviewers here are
      // members. A Bugbot whose run at head is still IN FLIGHT is mid-review,
      // not unavailable, and stays owed (the maintainer's clarification).
      const bugbotInFlight = combo.bugbotCheck === "in-progress";
      const bugbotStillOwed = bugbotOwed && (!quorumMet || bugbotInFlight);
      const copilotStillOwed = copilotOwed && !quorumMet;
      expect(owedRow.status).toBe(quorumMet && !bugbotStillOwed ? "ready" : "failed");

      // The quorum is carried on the row whatever its outcome.
      expect(owedRow.roundQuorum).toMatchObject({
        anyOf: ["copilot", "bugbot"],
        minimum: 1,
        count: Number(copilotHas) + Number(bugbotHas),
        met: quorumMet,
      });

      // Each failure is named, and nothing that did not fail is.
      const reason = owedRow.reason ?? "";
      expect(reason.includes("copilot (review requested, not yet posted)")).toBe(copilotStillOwed);
      expect(reason.includes("bugbot (no round at head)")).toBe(bugbotStillOwed);
      expect(reason.includes("round quorum not met")).toBe(!quorumMet);
      if (!quorumMet) {
        const lack = {
          absent: "bugbot (no round, no 'Cursor Bugbot' check)",
          "in-progress": "bugbot (no round, 'Cursor Bugbot' check not yet completed)",
          skipped: "bugbot (no round, 'Cursor Bugbot' check SKIPPED)",
          neutral: "bugbot (no round, 'Cursor Bugbot' check concluded NEUTRAL, not SUCCESS)",
          completed: "unreachable: a completed check is a round",
        }[combo.bugbotCheck];
        expect(reason).toContain(lack);
        expect(reason).toContain(
          combo.copilotRequested ? "copilot (no round, review requested, not yet posted)" : "copilot (no round)",
        );
      }
      if (owedRow.status === "ready") {
        expect(owedRow.note).toMatch(/^round quorum met \(/);
        // Each excused member is named, and why; nothing else is.
        const note = owedRow.note ?? "";
        expect(note.includes("copilot (review requested, not yet posted; covered by round quorum)")).toBe(copilotOwed);
        expect(note.includes("bugbot (no round at head; covered by round quorum)")).toBe(bugbotOwed);
        expect(note.includes("excused by the met round quorum")).toBe(copilotOwed || bugbotOwed);
      }

      // THE PRE-QUORUM READING -- the declaration alone -- is the per-reviewer
      // verdict. Under the 2026-10-04 ruling the quorum both ADDS (an unmet
      // quorum fails what the declaration passes) and FULFILS (a met quorum
      // passes a member the declaration owes): the row is the quorum's verdict.
      const alone = rowOf(evaluateReady(DECLARATION_ALONE, stateFor(combo), OPTIONS), "rounds-owed");
      expect(alone.status).toBe(!copilotOwed && !bugbotOwed ? "ready" : "failed");
      expect(alone).not.toHaveProperty("roundQuorum");
      // The rows other than CON-32(b)'s owed limb do not move with the quorum.
      const aloneAll = evaluateReady(DECLARATION_ALONE, stateFor(combo), OPTIONS);
      for (const id of ["round-stalled", "unresolved-threads"] as const) {
        expect(rowOf(evaluation, id).status).toBe(rowOf(aloneAll, id).status);
      }
    },
  );

  // zheref/nen#361's acceptance criteria, by name (ruling 2026-10-04).
  it("#361: Bugbot EXHAUSTED (its check errors NEUTRAL, which enrols it) plus a Copilot round is READY", () => {
    const errored = { name: "Cursor Bugbot", status: "COMPLETED", conclusion: "NEUTRAL", title: "Error" };
    const evaluation = evaluateReady(
      OWN,
      readyState({
        checks: [greenCheck(), errored],
        reviews: [{ author: "copilot-pull-request-reviewer", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW }],
        reviewers: "copilot,bugbot",
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    const row = rowOf(evaluation, "rounds-owed");
    expect(row.status).toBe("ready");
    expect(row.note).toContain("round quorum met (1 of 2 with a round, 1 required, CON-32b)");
    expect(row.note).toContain("excused by the met round quorum (ruling 2026-10-04): bugbot (no round at head; covered by round quorum)");
  });

  it("#361: Copilot OWED (requested, silent) plus a Bugbot SUCCESS is READY", () => {
    const evaluation = evaluateReady(
      OWN,
      readyState({
        checks: [greenCheck(), CHECK_SHAPES.completed],
        reviews: [],
        review_requests: [{ login: "Copilot" }],
        reviewers: "copilot,bugbot",
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(rowOf(evaluation, "rounds-owed").note).toContain(
      "copilot (review requested, not yet posted; covered by round quorum)",
    );
  });

  it("#361: a reviewer NOT in any_of is still owed, met quorum or not", () => {
    const withOutsider = parseGateIdentities("/fixture/nen/gates.json", {
      ...OWN_RAW,
      reviewers: [
        ...(OWN_RAW["reviewers"] as unknown[]),
        { name: "sasuke", login_pattern: { pattern: "^sasuke$", ignoreCase: true } },
      ],
      base_reviewers: ["copilot", "sasuke"],
    });
    const evaluation = evaluateReady(
      withOutsider,
      readyState({
        checks: [greenCheck(), CHECK_SHAPES.completed],
        reviews: [],
        review_requests: [{ login: "Copilot" }],
        reviewers: "copilot,bugbot,sasuke",
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    const row = rowOf(evaluation, "rounds-owed");
    expect(beforeReviewerAction(row.reason)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): sasuke (no round at head)",
    );
    expect(row.roundQuorum?.met).toBe(true);
  });

  it("#361: an UNMET quorum still fails, naming every owed member", () => {
    const evaluation = evaluateReady(
      OWN,
      readyState({
        checks: [greenCheck(), CHECK_SHAPES.neutral],
        reviews: [],
        review_requests: [{ login: "Copilot" }],
        reviewers: "copilot,bugbot",
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    expect(rowOf(evaluation, "rounds-owed").reason).toMatch(
      /^not-ready: a configured reviewer's round is still owed at the current head \(CON-32b\): copilot \(review requested, not yet posted\);bugbot \(no round at head\) — and round quorum not met/,
    );
  });

  it("#361: a file with NO quorum gets the per-reviewer verdict, byte for byte", () => {
    // DECLARATION_ALONE is this repository's file minus `round_quorum`. Copilot
    // requested and silent, Bugbot clean: the owed round still fails exactly as
    // before the 2026-10-04 ruling, with no quorum on the row and no note.
    const evaluation = evaluateReady(
      DECLARATION_ALONE,
      readyState({
        checks: [greenCheck(), CHECK_SHAPES.completed],
        reviews: [],
        review_requests: [{ login: "Copilot" }],
        reviewers: "copilot,bugbot",
      }),
      OPTIONS,
    );
    const row = rowOf(evaluation, "rounds-owed");
    // Byte for byte as before #361; the pending-request reading (#240,
    // criterion 4) is the one addition, since the pending request is all that
    // fails the row.
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): copilot (review requested, not yet posted)" +
        NO_ROUND_YET("copilot"),
    );
    expect(row).not.toHaveProperty("roundQuorum");
    expect(row.note).toBeNull();
  });

  it("#361: a met quorum leaves row 3 (a stalled request) and row 6 (threads) failing", () => {
    const evaluation = evaluateReady(
      OWN,
      readyState({
        checks: [greenCheck(), CHECK_SHAPES.completed],
        reviews: [],
        review_requests: [{ login: "Copilot" }],
        reviewers: "copilot,bugbot",
        stall_requested_at: "2025-06-01T10:00:00Z",
        unresolved_threads: 2,
      }),
      OPTIONS,
    );
    expect(rowOf(evaluation, "rounds-owed").status).toBe("ready");
    expect(rowOf(evaluation, "round-stalled").status).toBe("failed");
    expect(rowOf(evaluation, "unresolved-threads").status).toBe("failed");
    expect(evaluation.ready).toBe(false);
  });

  it.each([
    ["2025-06-01T11:55:00Z", "enrolment grace", /wait up to 25 min/],
    ["2025-06-01T11:30:00Z", "never enrolled at head", /stop for the maintainer/],
  ])("bounds an absent reviewer at %s (#605)", (headObservedAt, classification, next) => {
    const evaluation = evaluateReady(OWN, {
      ...stateFor({ copilotReview: false, bugbotReview: false, copilotRequested: false, bugbotCheck: "absent" }),
      head_observed_at: headObservedAt,
    }, OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.line).toContain(classification);
    expect(evaluation.line.split("Next action:")).toHaveLength(2);
    expect(evaluation.line.split("Next action:")[1]).toMatch(next);
  });

  it("identifies a failed reviewer when no separate reviewer fact is available", () => {
    const evaluation = evaluateReady(DECLARATION_ALONE, readyState({
      reviewers: "bugbot",
      checks: [greenCheck(), { name: "Cursor Bugbot", status: "COMPLETED", conclusion: "CANCELLED" }],
      reviews: [],
    }), OPTIONS);
    expect(evaluation.line).toContain("reviewer: bugbot");
    expect(evaluation.line.split("Next action:")).toHaveLength(2);
  });

  it.each(["CANCELLED", "ACTION_REQUIRED"])("prints one next action for a terminal %s reviewer check", (conclusion) => {
    const evaluation = evaluateReady(OWN, readyState({
      head_observed_at: "2025-06-01T11:15:00Z",
      reviewers: "bugbot",
      checks: [greenCheck(), { name: "Cursor Bugbot", status: "COMPLETED", conclusion }],
      reviews: [],
    }), OPTIONS);
    expect(evaluation.line).toContain(conclusion);
    expect(evaluation.line.split("Next action:")).toHaveLength(2);
    expect(evaluation.line).toContain("stop for the maintainer");
  });

  it("an unrelated App's running round check cannot extend the enrolment grace", () => {
    const identities = parseGateIdentities("/fake/nen/gates.json", {
      "$schema": "nen.gates/v1",
      version: 1,
      reviewers: [{
        name: "observer", login_pattern: { pattern: "^observer$", ignoreCase: false },
        round_check_pattern: { pattern: "^observer round$", ignoreCase: false },
        round_check_producer: { app: { slug: "trusted-review", id: 10 } },
      }],
      approval_policy: "review-round-only",
      default_approvers: [],
      base_reviewers: ["observer"],
      delivery: { author_pattern: { pattern: "^maintainer$", ignoreCase: false }, head_ref_prefixes: ["deliver/"] },
    });
    const evaluation = evaluateReady(identities, readyState({
      head_observed_at: "2025-06-01T11:00:00Z",
      reviews: [],
      checks: [greenCheck(), {
        name: "observer round", status: "IN_PROGRESS", startedAt: "2025-06-01T11:55:00Z",
        checkSuite: { databaseId: 22, app: { slug: "different-review", databaseId: 11 } },
      }],
    }), OPTIONS);
    expect(rowOf(evaluation, "rounds-owed").reason).toContain("never enrolled at head");
    expect(rowOf(evaluation, "rounds-owed").reason).toContain("Next action: stop for the maintainer");
    expect(evaluation.line).not.toContain("wait up to");
  });

  it("prints the reviewer action when the reviewer's required check never enrolled", () => {
    const evaluation = evaluateReady(OWN, readyState({
      head_observed_at: "2025-06-01T11:25:00Z",
      required_check_contexts: [{ name: "Cursor Bugbot", appId: null }],
      reviews: [],
    }), OPTIONS);
    expect(evaluation.line).toContain("Cursor Bugbot (MISSING)");
    expect(evaluation.line).toContain("bugbot: never enrolled at head");
    expect(evaluation.line.split("Next action:")).toHaveLength(2);
    expect(evaluation.context.settlement.checksSettled).toBe(false);
  });

  it("distinguishes a running round check from the separate check that enrolled its reviewer", () => {
    const identities = parseGateIdentities("/fake/nen/gates.json", {
      "$schema": "nen.gates/v1",
      version: 1,
      reviewers: [{
        name: "observer", login_pattern: { pattern: "^observer$", ignoreCase: false },
        enrolment_check_pattern: { pattern: "^register$", ignoreCase: false },
        round_check_pattern: { pattern: "^round$", ignoreCase: false },
      }],
      approval_policy: "review-round-only",
      default_approvers: [],
      base_reviewers: ["observer"],
      round_policy: { enrolmentGraceMinutes: 0 },
      delivery: { author_pattern: { pattern: "^maintainer$", ignoreCase: false }, head_ref_prefixes: ["deliver/"] },
    });
    const evaluation = evaluateReady(identities, readyState({
      head_observed_at: "2025-06-01T11:30:00Z",
      checks: [greenCheck("register"), { name: "round", status: "IN_PROGRESS", startedAt: "2025-06-01T11:59:00Z" }],
      reviews: [],
    }), OPTIONS);
    expect(rowOf(evaluation, "rounds-owed").reason).toMatch(/observer: check pending, round still owed[.] Next action: wait up to 29 min/);
  });

  it("reports a running reviewer as pending and owed, with one recheck deadline", () => {
    const evaluation = evaluateReady(OWN, readyState({
      head_observed_at: "2025-06-01T11:30:00Z",
      reviewers: "bugbot",
      checks: [greenCheck(), { name: "Cursor Bugbot", status: "IN_PROGRESS", startedAt: "2025-06-01T11:55:00Z" }],
      reviews: [{ author: "copilot-pull-request-reviewer", state: "COMMENTED", commit_id: HEAD, submitted_at: NOW }],
    }), OPTIONS);
    expect(rowOf(evaluation, "rounds-owed").reason).toMatch(/bugbot: check pending, round still owed[.] Next action: wait up to 25 min/);
    expect(evaluation.line).toMatch(/bugbot: check pending, round still owed[.] Next action: wait up to 25 min/);
    expect(evaluation.line.split("Next action:")).toHaveLength(2);
  });

  it("NOBODY reviewed: the line is the quorum's, word for word, and it is the only failing row", () => {
    // No review, no run at head, and no run on any earlier head either -- a
    // pull request no reviewer has touched. A pre-quorum release, which ignores
    // the quorum, reads this `ready`.
    const evaluation = evaluateReady(
      OWN,
      stateFor({ copilotReview: false, bugbotReview: false, copilotRequested: false, bugbotCheck: "absent" }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: round quorum not met (0 of 2 with a round, 1 required, CON-32b): " +
        "copilot (no round), bugbot (no round, no 'Cursor Bugbot' check)",
    );
    expect(evaluation.failing).toEqual(["rounds-owed"]);
    expect(
      evaluateReady(
        DECLARATION_ALONE,
        stateFor({ copilotReview: false, bugbotReview: false, copilotRequested: false, bugbotCheck: "absent" }),
        OPTIONS,
      ).line,
    ).toBe("ready");
  });

  it("zheref/nen#281's shape (C1): NO review, and Bugbot's only run was CANCELLED (NEUTRAL) -- the quorum is NOT met", () => {
    // cc7a948 carried a NEUTRAL `Cursor Bugbot` run cancelled by the push of
    // 322a492, and nobody posted a review. Nothing about that is a round,
    // whether the run is at head or on an earlier commit.
    for (const state of [
      readyState({ reviews: [], reviewers: "copilot,bugbot", checks: [greenCheck(), CHECK_SHAPES.neutral] }),
      readyState({
        reviews: [],
        reviewers: "copilot",
        earlier_round_checks: [{ sha: "cc7a948", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "NEUTRAL" }],
      }),
    ]) {
      const row = rowOf(evaluateReady(OWN, state, OPTIONS), "rounds-owed");
      expect(row.status).toBe("failed");
      expect(row.reason).toContain("round quorum not met (0 of 2 with a round");
      expect(row.roundQuorum?.met).toBe(false);
    }
  });

  it("zheref/nen#279's shape: Bugbot ran ONCE, clean, at an EARLIER head -- under BOUNDED that is its round", () => {
    // 2851d2e carried the clean `Cursor Bugbot` run; 7cee8a5 was pushed after
    // and Bugbot never re-ran. The head rollup has no run, and no review was
    // posted -- the evidence is the earlier run, and option B counts it.
    const state = readyState({
      head_sha: "7cee8a59bb43b3859de705bbdf4ff5eaf278fddc",
      reviews: [],
      reviewers: "copilot",
      earlier_round_checks: [
        { sha: "2851d2ec9cae06fc0d4718a27afd085577014b53", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" },
      ],
    });
    const bounded = evaluateReady(OWN, state, OPTIONS);
    expect(bounded.ready).toBe(true);
    const row = rowOf(bounded, "rounds-owed");
    expect(row.note).toBe(
      "round quorum met (1 of 2 with a round, 1 required, CON-32b): " +
        "copilot (no round), bugbot (round: 'Cursor Bugbot' check completed at earlier head 2851d2e)",
    );
    expect(row.roundQuorum?.members[1]).toMatchObject({
      round: "round-check-earlier-head",
      roundCheck: { from: "earlier-head", sha: "2851d2ec9cae06fc0d4718a27afd085577014b53" },
    });

    // ...and under STRICT only the head counts, so the same blob is not-ready.
    const strict = evaluateReady(OWN, state, { ...OPTIONS, roundPolicyDefault: "strict" });
    expect(rowOf(strict, "rounds-owed").reason).toContain("bugbot (no round at head, no 'Cursor Bugbot' check)");
  });

  it("an owed round AND an unmet quorum: the owed sentence leads, byte for byte, and the quorum follows it", () => {
    const evaluation = evaluateReady(
      OWN,
      stateFor({ copilotReview: false, bugbotReview: false, copilotRequested: true, bugbotCheck: "absent" }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): " +
        "copilot (review requested, not yet posted)" +
        " — and round quorum not met (0 of 2 with a round, 1 required, CON-32b): " +
        "copilot (no round, review requested, not yet posted), bugbot (no round, no 'Cursor Bugbot' check)",
    );
  });

  it("a clean Cursor Bugbot run at head reads ready, and --explain's note says which member met the floor", () => {
    const evaluation = evaluateReady(
      OWN,
      stateFor({ copilotReview: false, bugbotReview: false, copilotRequested: false, bugbotCheck: "completed" }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    expect(rowOf(evaluation, "rounds-owed").note).toBe(
      "round quorum met (1 of 2 with a round, 1 required, CON-32b): " +
        "copilot (no round), bugbot (round: 'Cursor Bugbot' check completed)",
    );
  });

  // SUPERSEDED by the 2026-10-04 ruling (zheref/nen#361): under 2026-09-29 a
  // met quorum never excused an owed round; now it fulfils its members'.
  it("a met quorum EXCUSES an owed member: Copilot requested, Bugbot's round had, ready (ruling 2026-10-04)", () => {
    const evaluation = evaluateReady(
      OWN,
      stateFor({ copilotReview: false, bugbotReview: true, copilotRequested: true, bugbotCheck: "absent" }),
      OPTIONS,
    );
    expect(rowOf(evaluation, "rounds-owed").roundQuorum?.met).toBe(true);
    expect(evaluation.line).toBe("ready");
  });

  // The 2026-10-04 ruling covers an UNAVAILABLE member, not one mid-review:
  // a run still in flight at head keeps it owed even though the quorum is met.
  it("a Cursor Bugbot check still RUNNING keeps bugbot owed even though Copilot's round meets the quorum", () => {
    const evaluation = evaluateReady(
      OWN,
      stateFor({ copilotReview: true, bugbotReview: false, copilotRequested: false, bugbotCheck: "in-progress" }),
      OPTIONS,
    );
    const row = rowOf(evaluation, "rounds-owed");
    expect(evaluation.ready).toBe(false);
    expect(row.status).toBe("failed");
    // The met quorum rides on the row; it does not excuse a member mid-review.
    expect(row.roundQuorum?.met).toBe(true);
    expect(beforeReviewerAction(row.reason)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): bugbot (no round at head)",
    );
  });

  it("...while a Cursor Bugbot run that COMPLETED without a round (errored, cancelled, failed, skipped) is excused", () => {
    for (const conclusion of ["NEUTRAL", "CANCELLED", "FAILURE", "TIMED_OUT"]) {
      const evaluation = evaluateReady(
        OWN,
        readyState({
          checks: [greenCheck(), { name: "Cursor Bugbot", status: "COMPLETED", conclusion }],
          reviews: [{ author: "copilot-pull-request-reviewer", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW }],
          reviewers: "copilot,bugbot",
        }),
        OPTIONS,
      );
      const row = rowOf(evaluation, "rounds-owed");
      expect(row.status, conclusion).toBe("ready");
      expect(row.note, conclusion).toContain("bugbot (no round at head; covered by round quorum)");
    }
  });

  it("every in-flight status keeps the member owed: QUEUED, IN_PROGRESS, PENDING, WAITING", () => {
    for (const status of ["QUEUED", "IN_PROGRESS", "PENDING", "WAITING"]) {
      const evaluation = evaluateReady(
        OWN,
        readyState({
          checks: [greenCheck(), { name: "Cursor Bugbot", status, conclusion: null }],
          reviews: [{ author: "copilot-pull-request-reviewer", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW }],
          reviewers: "copilot,bugbot",
        }),
        OPTIONS,
      );
      expect(beforeReviewerAction(rowOf(evaluation, "rounds-owed").reason), status).toBe(
        "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): bugbot (no round at head)",
      );
    }
  });

  it("the stall bound is unchanged: a stalled Copilot request is row 3's line; row 4 carries owed AND quorum", () => {
    const evaluation = evaluateReady(
      OWN,
      {
        ...stateFor({ copilotReview: false, bugbotReview: false, copilotRequested: true, bugbotCheck: "absent" }),
        stall_requested_at: "2025-06-01T11:00:00Z",
      },
      OPTIONS,
    );
    expect(evaluation.firstFailing).toBe("round-stalled");
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: copilot round stalled — requested 60 min ago and never posted (CON-32b).",
    );
    expect(rowOf(evaluation, "rounds-owed").reason).toContain("— and round quorum not met");
  });

  describe("--reviewers given explicitly: the quorum is the FILE's policy and still applies", () => {
    it("--reviewers copilot, nobody reviewed: not-ready on the quorum alone", () => {
      const evaluation = evaluateReady(OWN, readyState({ reviews: [], reviewers: "copilot" }), OPTIONS);
      expect(evaluation.firstFailing).toBe("rounds-owed");
      expect(evaluation.line).toMatch(/^not-ready: round quorum not met \(0 of 2/);
    });

    it("--reviewers copilot, Bugbot reviewed though never named: the floor counts it and the row passes", () => {
      const evaluation = evaluateReady(
        OWN,
        readyState({
          reviews: [{ author: "cursor", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW }],
          reviewers: "copilot",
        }),
        OPTIONS,
      );
      expect(evaluation.ready).toBe(true);
    });

    it("--reviewers bugbot with only Copilot's round: the met quorum fulfils bugbot's round (ruling 2026-10-04)", () => {
      const evaluation = evaluateReady(
        OWN,
        readyState({
          reviews: [{ author: "copilot-pull-request-reviewer", state: "COMMENTED", commit_id: "r1sha", submitted_at: NOW }],
          reviewers: "bugbot",
        }),
        OPTIONS,
      );
      const row = rowOf(evaluation, "rounds-owed");
      expect(row.roundQuorum?.met).toBe(true);
      expect(row.status).toBe("ready");
      expect(row.note).toContain("bugbot (no round at head; covered by round quorum)");
    });
  });

  it("under STRICT an earlier-head review no longer meets the floor, and the member says 'at head'", () => {
    const evaluation = evaluateReady(
      OWN,
      stateFor({ copilotReview: true, bugbotReview: false, copilotRequested: false, bugbotCheck: "absent" }),
      { ...OPTIONS, roundPolicyDefault: "strict" },
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): copilot (no round at head)" +
        " — and round quorum not met (0 of 2 with a round, 1 required, CON-32b): " +
        "copilot (no round at head), bugbot (no round at head, no 'Cursor Bugbot' check)",
    );
  });

  it("an unreadable reviews array fails row 4 with the parse error and carries NO quorum -- nothing was counted", () => {
    const evaluation = evaluateReady(OWN, readyState({ reviews: "not-an-array" }), OPTIONS);
    const row = rowOf(evaluation, "rounds-owed");
    expect(row.reason).toMatch(/the PR state could not be read/);
    expect(row).not.toHaveProperty("roundQuorum");
  });

  it("no head SHA: row 4 is unknown and carries NO quorum", () => {
    const row = rowOf(evaluateReady(OWN, readyState({ head_sha: "" }), OPTIONS), "rounds-owed");
    expect(row.status).toBe("unevaluated");
    expect(row).not.toHaveProperty("roundQuorum");
  });

  it("only row 4 ever carries the quorum, and it serialises there in --json", () => {
    const evaluation = evaluateReady(OWN, readyState({ reviews: [] }), OPTIONS);
    for (const conjunct of evaluation.conjuncts) {
      expect(Object.prototype.hasOwnProperty.call(conjunct, "roundQuorum")).toBe(conjunct.id === "rounds-owed");
    }
    const json = JSON.parse(JSON.stringify(evaluation.conjuncts)) as Record<string, unknown>[];
    expect(json[3]?.["roundQuorum"]).toMatchObject({ anyOf: ["copilot", "bugbot"], minimum: 1, met: false });
  });
});

describe("earlierRoundChecks -- the tolerant reader of `earlier_round_checks`", () => {
  it("reads well-formed runs and DROPS everything else -- a dropped run can only go uncounted", () => {
    expect(
      earlierRoundChecks({
        earlier_round_checks: [
          { sha: "a1", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" },
          { sha: "", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" },
          { sha: "b2", name: 7, status: "COMPLETED", conclusion: "SUCCESS" },
          { sha: "c3", name: "Cursor Bugbot", status: 1, conclusion: null },
          "not a run",
          null,
          ["a", "b"],
        ],
      }),
    ).toEqual([
      { sha: "a1", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" },
      { sha: "c3", name: "Cursor Bugbot", status: null, conclusion: null },
    ]);
  });

  it("reads absent, null and non-array as NONE -- every older blob and replay keeps its head-only reading", () => {
    expect(earlierRoundChecks({})).toEqual([]);
    expect(earlierRoundChecks({ earlier_round_checks: null })).toEqual([]);
    expect(earlierRoundChecks({ earlier_round_checks: "a1" })).toEqual([]);
  });
});

describe("evaluateReady -- round_quorum is ADDITIVE for a repository that declares none", () => {
  it("no row carries the key, row 4's note stays null, and the serialised table never mentions it", () => {
    // IDENTITIES is the bankai fixture, which declares no quorum: its report
    // must be byte-for-byte what it was before the key existed.
    const evaluation = evaluateReady(IDENTITIES, readyState(), OPTIONS);
    for (const conjunct of evaluation.conjuncts) {
      expect(conjunct).not.toHaveProperty("roundQuorum");
    }
    expect(evaluation.conjuncts.find((c) => c.id === "rounds-owed")?.note).toBeNull();
    expect(JSON.stringify(evaluation)).not.toContain("roundQuorum");
    expect(JSON.stringify(evaluation)).not.toContain("round quorum");
  });

  it("CON-30's carve-out satisfies the quorum's row too: the shim stands in for review rounds, all of them", () => {
    const raw = JSON.parse(
      readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"),
    ) as Record<string, unknown>;
    const withQuorum = parseGateIdentities("/fixture/nen/gates.json", {
      ...raw,
      round_quorum: { any_of: ["copilot", "bugbot"], minimum: 1 },
    });
    const evaluation = evaluateReady(
      withQuorum,
      readyState({
        author: "dependabot[bot]",
        checks: [greenCheck(), greenCheck("sasuke / audit"), greenCheck("tenma / review")],
        reviews: [],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
    const row = evaluation.conjuncts.find((c) => c.id === "rounds-owed");
    expect(row?.note).toMatch(/^satisfied by dependabot_carve_out/);
    expect(row).not.toHaveProperty("roundQuorum");
  });
});

// ── the pending-request and own-request readings (zheref/nen#240, criterion 4) ──
//
// "The CON-32(b) row distinguishes 'no round at any head' from 'a pending
// request exists' in its detail text." Detail text only: the row still fails,
// so the verdict and the exit code are unchanged.
describe("evaluateReady -- the rounds-owed row's pending-request and own-request readings (zheref/nen#240)", () => {
  const OWED_PREFIX = "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): ";
  // sasuke posted at an EARLIER head and is requested again: a round at some
  // head, owed only because of the pending request.
  const earlier = (author: string): Record<string, unknown> => ({
    author,
    state: "COMMENTED",
    commit_id: "0ldhead",
    submitted_at: "2025-05-01T00:00:00Z",
  });
  const pendingSasuke = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
    readyState({
      reviews: [earlier("sasuke"), approvedAtHead("tenma")],
      review_requests: [{ login: "sasuke" }],
      ...extra,
    });
  const asked = (reviewer: string, actor: string | null): Record<string, unknown> => ({ reviewer, actor });

  it("a pending request for a reviewer that posted at an earlier head: says no owed reviewer lacks a round at any head", () => {
    const evaluation = evaluateReady(IDENTITIES, pendingSasuke(), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.status).toBe("failed");
    expect(beforeReviewerAction(evaluation.line)).toBe(`${OWED_PREFIX}sasuke (review requested, not yet posted)${PENDING_ONLY}`);
  });

  it("N1: a pending request for a reviewer that NEVER posted reads 'no round at any head yet', never the pending-only claim -- and no own-request rides on it", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviews: [approvedAtHead("tenma")],
        review_requests: [{ login: "sasuke" }],
        gate_identity: "zheref",
        review_request_events: [asked("sasuke", "zheref")],
      }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(`${OWED_PREFIX}sasuke (review requested, not yet posted)${NO_ROUND_YET("sasuke")}`);
    expect(evaluation.line).not.toContain("lacks a round");
    expect(evaluation.line).not.toContain("own-request");
  });

  it("N1: one owed reviewer with a round and one without reads 'no round at any head yet', naming only the one without", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({ reviews: [earlier("sasuke")], review_requests: [{ login: "sasuke" }, { login: "tenma" }] }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(
      `${OWED_PREFIX}sasuke (review requested, not yet posted);tenma (review requested, not yet posted)${NO_ROUND_YET("tenma")}`,
    );
  });

  it("N1: a met quorum's member whose round check is IN FLIGHT at head, requested and never posted, stays owed with the no-round reading", () => {
    const own = loadGateIdentities(process.cwd());
    const evaluation = evaluateReady(
      own,
      readyState({
        checks: [greenCheck(), { name: "Cursor Bugbot", status: "IN_PROGRESS", conclusion: null }],
        reviews: [earlier("copilot-pull-request-reviewer[bot]")],
        review_requests: [{ login: "cursor" }],
        reviewers: "copilot,bugbot",
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false);
    // Row 2 fails first (the run is still going); the rounds-owed row is read
    // on its own, as every row is evaluated (zheref/nen#248).
    expect(beforeReviewerAction(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.reason ?? null)).toBe(
      `${OWED_PREFIX}bugbot (review requested, not yet posted)${NO_ROUND_YET("bugbot")}`,
    );
  });

  it("Copilot on #388 (A): a DRAFT review -- PENDING, or on no commit -- is not a round at any head", () => {
    for (const draft of [
      { author: "sasuke", state: "PENDING", commit_id: null, submitted_at: null },
      { author: "sasuke", state: "PENDING", commit_id: "0ldhead", submitted_at: null },
      { author: "sasuke", state: "COMMENTED", commit_id: null, submitted_at: NOW },
    ]) {
      const evaluation = evaluateReady(
        IDENTITIES,
        readyState({ reviews: [draft, approvedAtHead("tenma")], review_requests: [{ login: "sasuke" }] }),
        OPTIONS,
      );
      expect(beforeReviewerAction(evaluation.line), JSON.stringify(draft)).toBe(
        `${OWED_PREFIX}sasuke (review requested, not yet posted)${NO_ROUND_YET("sasuke")}`,
      );
    }
  });

  it("Copilot on #388 (A): a draft review is not counted as a POSTED round in the round counts either", () => {
    const facts = reviewerRoundFacts(
      IDENTITIES,
      {
        reviewRequests: [],
        checks: [],
        reviews: [
          { author: "sasuke", state: "PENDING", commitId: null, submittedAt: null },
          { author: "sasuke", state: "PENDING", commitId: "0ldhead", submittedAt: null },
          { author: "sasuke", state: "COMMENTED", commitId: "0ldhead", submittedAt: NOW },
        ],
      },
      HEAD,
      ["sasuke"],
      "bounded",
    );
    expect(facts[0]?.posted).toBe(1);
  });

  it("R4: under --round-policy strict, an EARLIER-head round check still counts as a round at some head", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        review_requests: [{ login: "bisky" }],
        reviewers: "sasuke,tenma,bisky",
        earlier_round_checks: [{ sha: "0ldhead", name: "bisky / review", status: "COMPLETED", conclusion: "SUCCESS" }],
      }),
      { ...OPTIONS, roundPolicyDefault: "strict" as const },
    );
    expect(beforeReviewerAction(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.reason ?? null)).toBe(
      `${OWED_PREFIX}bisky (review requested, not yet posted)${PENDING_ONLY}`,
    );
  });

  it("own-request: the identity running the gate made the pending request, and the row names it", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      pendingSasuke({
        gate_identity: "zheref",
        review_request_events: [asked("sasuke", "someone-else"), asked("tenma", "zheref"), asked("sasuke", "ZHEREF")],
      }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(false); // the verdict does not move
    expect(beforeReviewerAction(evaluation.line)).toBe(
      `${OWED_PREFIX}sasuke (review requested, not yet posted)${PENDING_ONLY}; own-request: every pending request was made by zheref, the identity running this gate`,
    );
  });

  it("a request someone else made is NOT own-request -- the latest event's actor decides", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      pendingSasuke({ gate_identity: "zheref", review_request_events: [asked("sasuke", "zheref"), asked("sasuke", "maintainer")] }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(`${OWED_PREFIX}sasuke (review requested, not yet posted)${PENDING_ONLY}`);
  });

  it("N10: a request event for a login the pattern only CONTAINS is not this reviewer's request", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      pendingSasuke({ gate_identity: "zheref", review_request_events: [asked("sasuke", "maintainer"), asked("not-sasuke", "zheref")] }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(`${OWED_PREFIX}sasuke (review requested, not yet posted)${PENDING_ONLY}`);
  });

  it("an unread identity or unread events make no own-request claim, never a guess", () => {
    for (const extra of [
      { gate_identity: null, review_request_events: [asked("sasuke", "zheref")] },
      { gate_identity: "zheref", review_request_events: null },
      { gate_identity: "zheref", review_request_events: [asked("sasuke", null)] },
      { gate_identity: "zheref", review_request_events: [] },
    ]) {
      expect(beforeReviewerAction(evaluateReady(IDENTITIES, pendingSasuke(extra), OPTIONS).line)).toBe(
        `${OWED_PREFIX}sasuke (review requested, not yet posted)${PENDING_ONLY}`,
      );
    }
  });

  it("every owed reviewer must be own-request for the claim: one requested by another identity withholds it", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviews: [earlier("sasuke"), earlier("tenma")],
        review_requests: [{ login: "sasuke" }, { login: "tenma" }],
        gate_identity: "zheref",
        review_request_events: [asked("sasuke", "zheref"), asked("tenma", "maintainer")],
      }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(
      `${OWED_PREFIX}sasuke (review requested, not yet posted);tenma (review requested, not yet posted)${PENDING_ONLY}`,
    );
  });

  it("a reviewer with NO round at any head and no request keeps the row's reason byte for byte: no reading is added", () => {
    const evaluation = evaluateReady(
      IDENTITIES,
      readyState({
        reviews: [approvedAtHead("tenma")],
        review_requests: [{ login: "tenma" }],
        gate_identity: "zheref",
        review_request_events: [asked("tenma", "zheref")],
      }),
      OPTIONS,
    );
    expect(beforeReviewerAction(evaluation.line)).toBe(
      `${OWED_PREFIX}sasuke (no round at head);tenma (review requested, not yet posted)`,
    );
  });
});


describe("structured owedRounds (#403)", () => {
  const rowOf = (evaluation: ReturnType<typeof evaluateReady>, id: ConjunctId): Conjunct => {
    const found = evaluation.conjuncts.find((row) => row.id === id);
    if (found === undefined) throw new Error(`missing row ${id}`);
    return found;
  };
  const identities = (quorum = true): ReturnType<typeof parseGateIdentities> => parseGateIdentities("fixture", {
    $schema: "nen.gates/v1", version: 1,
    reviewers: [
      { name: "a", kind: "bot", login_pattern: { pattern: "^a$", ignoreCase: false } },
      { name: "b", kind: "bot", login_pattern: { pattern: "^b$", ignoreCase: false }, round_check_pattern: { pattern: "^b-check$", ignoreCase: false } },
      { name: "c", kind: "human", login_pattern: { pattern: "^c$", ignoreCase: false } },
    ],
    approval_policy: "review-round-only", default_approvers: [], base_reviewers: ["a", "b", "c"],
    delivery: { author_pattern: { pattern: "^delivery$", ignoreCase: false }, head_ref_prefixes: ["delivery/"] },
    ...(quorum ? { round_quorum: { any_of: ["a", "b"], minimum: 1 } } : {}),
  });
  const row = (state: Record<string, unknown>, quorum = true): Conjunct => rowOf(evaluateReady(identities(quorum), readyState(state), OPTIONS), "rounds-owed");
  it("includes quorum-excused members and outsiders in original reviewer order, with declared kinds", () => {
    const result = row({ reviews: [approvedAtHead("a")] });
    expect(result.owedRounds).toEqual([
      { reviewer: "b", reason: "no-round-at-head", coveredByQuorum: true, kind: "bot" },
      { reviewer: "c", reason: "no-round-at-head", coveredByQuorum: false, kind: "human" },
    ]);
    expect(result.reason).toContain("c (no round at head)");
  });
  it("keeps a pending quorum member owed despite an otherwise met quorum", () => {
    const result = row({ reviews: [approvedAtHead("a"), approvedAtHead("c")], checks: [greenCheck(), { name: "b-check", status: "IN_PROGRESS", conclusion: null }] });
    expect(result.status).toBe("failed");
    expect(result.owedRounds).toEqual([{ reviewer: "b", reason: "no-round-at-head", coveredByQuorum: false, kind: "bot" }]);
  });
  it("marks no obligation covered while quorum is unmet, or when no quorum exists", () => {
    for (const quorum of [true, false]) {
      const result = row({ reviews: [] }, quorum);
      expect(result.owedRounds?.map((entry) => entry.coveredByQuorum)).toEqual([false, false, false]);
      expect(result.status).toBe("failed");
    }
  });
  it("publishes [] only after the ordinary calculation found no obligation", () => {
    expect(row({ reviews: [approvedAtHead("a"), approvedAtHead("b"), approvedAtHead("c")] }).owedRounds).toEqual([]);
    for (const state of [{ head_sha: "" }, { reviews: "unreadable" }, { review_requests: "unreadable" }]) {
      expect(row(state)).not.toHaveProperty("owedRounds");
    }
    const carved = evaluateReady(IDENTITIES, readyState({ author: "dependabot[bot]", checks: [greenCheck("sasuke / audit"), greenCheck("tenma / review")], reviews: [] }), OPTIONS);
    expect(rowOf(carved, "rounds-owed")).not.toHaveProperty("owedRounds");
  });
  it("carries a pending-request obligation without inferring a kind", () => {
    const result = evaluateReady(IDENTITIES, readyState({ review_requests: [{ login: "Copilot" }] }), OPTIONS);
    expect(rowOf(result, "rounds-owed").owedRounds).toContainEqual({ reviewer: "copilot", reason: "review-requested-not-yet-posted", coveredByQuorum: false });
  });
  it("carries delivery obligations and leaves undeclared kinds absent", () => {
    const result = evaluateReady(IDENTITIES, readyState({ author: "roy-bankai", base_ref: "main", default_branch: "main", head_ref: "integration/x", checks: [greenCheck("sasuke / audit"), greenCheck("tenma / review")], reviews: [] }), OPTIONS);
    expect(rowOf(result, "rounds-owed").owedRounds).toContainEqual({ reviewer: "sasuke", reason: "delivery-holistic-pass-never-posted", coveredByQuorum: false });
  });
});

describe("aiReviewers waivers preserve raw evidence and other obligations (#408)", () => {
  function identities(kinds: readonly ("bot" | "human" | undefined)[] = ["bot"], quorum = true, base = true): ReturnType<typeof parseGateIdentities> {
    const names = kinds.map((_kind, i) => `rev${i}`);
    const parsed = parseGateIdentities("fixture", {
      $schema: "nen.gates/v1", version: 1, reviewers: names.map((name, i) => ({ name, ...(kinds[i] === undefined ? {} : { kind: kinds[i] }), login_pattern: { pattern: `^${name}$`, ignoreCase: false }, bounded_policy_exempt: false })),
      base_reviewers: names, default_approvers: [], approval_policy: "review-round-only",
      delivery: { author_pattern: { pattern: "^delivery$", ignoreCase: false }, head_ref_prefixes: ["delivery/"] },
      round_policy: { minRounds: 1, maxRounds: 3 },
      ...(quorum ? { round_quorum: { any_of: names, minimum: names.length } } : {}),
    });
    return base ? parsed : { ...parsed, baseReviewers: [] };
  }
  const opts = { ...OPTIONS, aiReviewers: "optional" as const, trustedBotReviewers: ["rev0"] };
  const owed = (evaluation: ReturnType<typeof evaluateReady>): Conjunct => evaluation.conjuncts.find((row) => row.id === "rounds-owed")!;
  it.each(["optional", "off"] as const)("%s waives missing bot rounds and bot-only quorum, retaining actual zero counts", (aiReviewers) => {
    const result = evaluateReady(identities(), readyState({ reviews: [] }), { ...opts, aiReviewers });
    expect(result.ready).toBe(true);
    expect(owed(result).owedRounds).toEqual([{ reviewer: "rev0", reason: "no-round-at-head", coveredByQuorum: false, kind: "bot", waivedByAiPolicy: aiReviewers }]);
    expect(owed(result).roundQuorum).toMatchObject({ minimum: 1, count: 0, met: false });
    expect(owed(result).aiPolicyQuorum).toEqual({ waivedReviewers: ["rev0"], bindingMinimum: 0, bindingCount: 0, met: true });
    expect(result.context.roundCounts?.reviewers[0]).toMatchObject({ posted: 0, rounds: 0, min: "owed" });
  });
  it("also accounts for a missing quorum-only bot without fabricating an owed round", () => {
    const result = evaluateReady(identities(["bot"], true, false), readyState({ reviews: [] }), opts);
    expect(result.ready).toBe(true); expect(owed(result).owedRounds).toEqual([]);
    expect(owed(result).aiPolicyQuorum?.waivedReviewers).toEqual(["rev0"]);
  });
  it("required, absent policy, or untrusted/absent classification preserve the failure", () => {
    for (const options of [OPTIONS, { ...opts, aiReviewers: "required" as const }, { ...opts, trustedBotReviewers: [] }]) {
      expect(evaluateReady(identities(), readyState({ reviews: [] }), options).ready).toBe(false);
    }
    // The production caller provides only positively trusted bots, not a pattern-derived name.
    expect(evaluateReady(identities([undefined]), readyState({ reviews: [] }), { ...opts, trustedBotReviewers: [] }).ready).toBe(false);
  });
  it.each(["human", undefined] as const)("a mixed quorum keeps the %s member binding even when not base-enrolled", (kind) => {
    const ids = identities(["bot", kind], true, false);
    expect(evaluateReady(ids, readyState({ reviews: [] }), opts).ready).toBe(false);
    const result = evaluateReady(ids, readyState({ reviews: [approvedAtHead("rev1")] }), opts);
    expect(result.ready).toBe(true); expect(owed(result).roundQuorum).toMatchObject({ count: 1, minimum: 2, met: false });
  });
  it("waivers never clear other failed or unreadable conjuncts", () => {
    for (const state of [{ mergeable: "CONFLICTING" }, { checks: [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] }, { unresolved_threads: 1 }, { reviews: "broken" }, { review_requests: "broken" }, { checks: "broken" }]) {
      expect(evaluateReady(identities(), readyState({ reviews: [], ...state }), opts).ready).toBe(false);
    }
    const stallIds = identities();
    const stalled = evaluateReady({ ...stallIds, reviewer: (name) => { const id = stallIds.reviewer(name); return id === undefined ? undefined : { ...id, boundedPolicyExempt: true }; } }, readyState({ reviews: [], review_requests: ["rev0"], stall_requested_at: "2025-06-01T11:00:00Z" }), opts);
    expect(stalled.failing).toContain("round-stalled");
    expect(owed(stalled).status).toBe("ready");
    const ids = { ...identities(), approvalPolicy: "required" as const, defaultApprovers: ["rev0"] };
    expect(evaluateReady(ids, readyState({ reviews: [] }), opts).failing).toContain("approvals-at-head");
  });
});


describe("event lane ready rows (#440)", () => {
  const identities = loadGateIdentities(EVENT_REPO);
  const state = (startedAt: unknown, status = "IN_PROGRESS", conclusion: string | null = null): Record<string, unknown> => readyState({
    reviews: [approvedAtHead("human"), approvedAtHead("lane-a[bot]"), approvedAtHead("lane-b[bot]")],
    checks: [{ name: "lane-c / review", status, conclusion, startedAt }],
    stall_requested_at: "2020-01-01T00:00:00Z", review_requests: ["lane-c[bot]"],
  });
  const row = (blob: Record<string, unknown>, id: ConjunctId): Conjunct => evaluateReady(identities, blob, OPTIONS).conjuncts.find((entry): boolean => entry.id === id)!;
  it("reports owed, in flight structurally and in text without excusing the lane", () => {
    const owed = row(state("2025-06-01T11:50:00Z"), "rounds-owed");
    expect(owed.reason).toContain("lane-c (owed, in flight)");
    expect(owed.owedRounds).toContainEqual({ reviewer: "lane-c", reason: "no-round-at-head", state: "in-flight", coveredByQuorum: false, kind: "bot" });
    expect(row(state("2025-06-01T11:50:00Z"), "round-stalled").status).toBe("ready");
  });
  it("stalls at the run start boundary and never recommends a request", () => {
    const stalled = row(state("2025-06-01T11:30:00Z"), "round-stalled");
    expect(stalled.status).toBe("failed");
    expect(stalled.reason).toContain("lane-c event-run stalled");
    expect(stalled.reason).not.toContain("re-request");
  });
  it.each([null, undefined, "invalid", "2025-06-01T12:10:00Z"])("cannot manufacture elapsed run time from %s", (startedAt) => {
    expect(row(state(startedAt), "round-stalled").status).toBe("ready");
  });
  it("retains terminal event state on a quorum-excused owed entry", () => {
    const owed = row(state("2025-06-01T11:00:00Z", "COMPLETED", "SUCCESS"), "rounds-owed");
    expect(owed.status).toBe("ready");
    expect(owed.owedRounds).toContainEqual({ reviewer: "lane-c", reason: "no-round-at-head", state: "completed-without-review", coveredByQuorum: true, kind: "bot" });
  });
});


it("#440: AI bot-round waivers do not waive an event-run stall", () => {
  const identities = loadGateIdentities(EVENT_REPO);
  const evaluation = evaluateReady(identities, readyState({
    reviews: [approvedAtHead("human")],
    checks: [{ name: "lane-c / review", status: "IN_PROGRESS", conclusion: null, startedAt: "2025-06-01T11:30:00Z" }],
  }), { ...OPTIONS, aiReviewers: "optional", trustedBotReviewers: ["lane-a", "lane-b", "lane-c"] });
  expect(evaluation.conjuncts.find((row): boolean => row.id === "round-stalled")?.status).toBe("failed");
});

describe("event delivery readiness (F440-1)", () => {
  const raw = JSON.parse(readFileSync(join(EVENT_REPO, "nen/gates.json"), "utf8")) as { reviewers: Record<string, unknown>[] };
  const identities = parseGateIdentities("event-delivery/nen/gates.json", {
    ...raw,
    reviewers: raw.reviewers.map((identity) => identity.name === "lane-c" ? { ...identity, delivery_holistic_pass: true } : identity),
  });
  const historical = readyState({
    author: "delivery-bot", base_ref: "main", default_branch: "main", head_ref: "delivery/feature",
    reviews: [approvedAtHead("human"), approvedAtHead("lane-a[bot]"), approvedAtHead("lane-c[bot]", "opensha")],
  });
  const options = { ...OPTIONS, aiReviewers: "required" as const };
  it("F440-1: required AI delivery readiness refuses an old holistic review without current SUCCESS", () => {
    const evaluation = evaluateReady(identities, historical, options);
    expect.soft(evaluation.context.deliveryPr).toBe(true);
    expect.soft(evaluation.ready).toBe(false);
    const owed = evaluation.conjuncts.find((row): boolean => row.id === "rounds-owed")!;
    expect.soft(owed.status).toBe("failed");
    expect.soft(owed.owedRounds).toContainEqual({ reviewer: "lane-c", reason: "delivery-no-definitive-success-review-check", state: "no-run", coveredByQuorum: false, kind: "bot" });
    expect.soft(owed.roundQuorum).toMatchObject({ count: 1, minimum: 2, met: false });
  });
  it("accepts a current formal review, and reports the CON-40 historical-review-plus-SUCCESS exception truthfully", () => {
    const current = { ...historical, reviews: [approvedAtHead("human"), approvedAtHead("lane-a[bot]"), approvedAtHead("lane-c[bot]")] };
    expect(evaluateReady(identities, current, options).ready).toBe(true);
    for (const roundPolicyDefault of ["bounded", "strict"] as const) {
      const evaluation = evaluateReady(identities, { ...historical, checks: [greenCheck(), greenCheck("lane-c / review")] }, { ...options, roundPolicyDefault });
      expect(evaluation.ready).toBe(true);
      expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.roundQuorum?.members[2]).toMatchObject({ round: "delivery-holistic-pass", reading: "current-head", eventRun: { state: "posted" } });
    }
  });
  it("a current SUCCESS without any posted holistic review leaves required AI readiness owed", () => {
    const evaluation = evaluateReady(identities, { ...historical, reviews: [approvedAtHead("human"), approvedAtHead("lane-a[bot]")], checks: [greenCheck(), greenCheck("lane-c / review")] }, options);
    expect(evaluation.ready).toBe(false);
    const owed = evaluation.conjuncts.find((row) => row.id === "rounds-owed")!;
    expect(owed.owedRounds).toContainEqual({ reviewer: "lane-c", reason: "delivery-holistic-pass-never-posted", state: "completed-without-review", coveredByQuorum: false, kind: "bot" });
    expect(owed.roundQuorum).toMatchObject({ count: 1, met: false });
  });
  const activeState = (startedAt: unknown, status = "IN_PROGRESS"): Record<string, unknown> => ({
    ...historical,
    reviews: [approvedAtHead("human"), approvedAtHead("lane-a[bot]"), approvedAtHead("lane-b[bot]"), approvedAtHead("lane-c[bot]")],
    checks: [greenCheck(), { name: "lane-c / review", status, conclusion: null, startedAt }],
    stall_requested_at: "2020-01-01T00:00:00Z",
  });
  it.each(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING"])("%s supersedes even the current formal delivery review, binds despite met quorum, and stalls from its run start", (status) => {
    const evaluation = evaluateReady(identities, activeState("2025-06-01T11:30:00Z", status), options);
    expect(evaluation.ready).toBe(false);
    const owed = evaluation.conjuncts.find((row) => row.id === "rounds-owed")!;
    expect(owed.status).toBe("failed");
    expect(owed.owedRounds).toContainEqual({ reviewer: "lane-c", reason: "no-round-at-head", state: "in-flight", coveredByQuorum: false, kind: "bot" });
    expect(owed.roundQuorum).toMatchObject({ count: 2, met: true });
    expect(owed.roundQuorum?.members[2]).toMatchObject({ round: null, eventRun: { state: "in-flight", startedAt: "2025-06-01T11:30:00Z" } });
    expect(evaluation.conjuncts.find((row) => row.id === "round-stalled")).toMatchObject({ status: "failed", reason: expect.stringContaining("30 min") });
  });
  it.each(["2025-06-01T11:30:01Z", "2025-06-01T12:01:00Z", "invalid", null])("run start %s cannot establish a 30 minute stall, while the active delivery lane stays owed", (startedAt) => {
    const evaluation = evaluateReady(identities, activeState(startedAt), options);
    expect(evaluation.conjuncts.find((row) => row.id === "round-stalled")?.status).toBe("ready");
    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.status).toBe("failed");
  });
  it("passes actual non-delivery context through the bounded event reading", () => {
    const evaluation = evaluateReady(identities, { ...historical, head_ref: "fix/ordinary" }, options);
    expect(evaluation.context.deliveryPr).toBe(false);
    expect(evaluation.ready).toBe(true);
    expect(evaluation.conjuncts.find((row) => row.id === "rounds-owed")?.roundQuorum?.members[2]).toMatchObject({ round: "review", reading: "any-head", eventRun: { state: "posted" } });
  });
});


describe("readiness verdict did not report (#532)", () => {
  const placeholder = {
    ...greenCheck("readiness / verdict"),
    title: "readiness undetermined — the verdict step did not report",
  };
  const checks = [
    placeholder,
    { ...greenCheck("readiness / pull_request_review / 1"), conclusion: "FAILURE" },
    { ...greenCheck("readiness / pull_request_review / 2"), conclusion: "FAILURE" },
  ];
  it("replays the placeholder and failed runs three times with zero ready results (SC-1)", () => {
    const results = Array.from({ length: 3 }, () => evaluateReady(IDENTITIES, readyState({ checks }), OPTIONS));
    expect(results.filter((result) => result.ready)).toHaveLength(0);
    for (const result of results) {
      const row = result.conjuncts.find((entry) => entry.id === "checks-green");
      expect(row?.status).toBe("unevaluated");
      expect(row?.missing).toContain(placeholder.title);
      for (const check of checks) expect(row?.missing).toContain(check.name);
    }
  });
  it("names cancelled no-verdict siblings distinctly beside a placeholder and failure (AC-3)", () => {
    const cancelled = { ...greenCheck("readiness / cancelled"), conclusion: "CANCELLED" };
    const failure = { ...greenCheck("readiness / failed"), conclusion: "FAILURE" };
    const result = evaluateReady(IDENTITIES, readyState({ checks: [placeholder, cancelled, failure] }), OPTIONS);
    expect(result.ready).toBe(false);
    const row = result.conjuncts.find((entry) => entry.id === "checks-green");
    expect(row?.status).toBe("unevaluated");
    expect(row?.missing).toContain(placeholder.name);
    expect(row?.missing).toContain("cancelled (no verdict): readiness / cancelled");
    expect(row?.missing).toContain("failing: readiness / failed");
  });
  it("a successful placeholder alone is unknown, never green", () => {
    const result = evaluateReady(IDENTITIES, readyState({ checks: [placeholder] }), OPTIONS);
    expect(result.ready).toBe(false);
    expect(result.conjuncts.find((row) => row.id === "checks-green")?.status).toBe("unevaluated");
    expect(result.line).toContain("readiness undetermined");
  });
  it("names failed checks even when no placeholder reported", () => {
    const result = evaluateReady(IDENTITIES, readyState({ checks: checks.slice(1) }), OPTIONS);
    for (const check of checks.slice(1)) expect(result.line).toContain(check.name);
  });
});

// --- zheref/nen#546: the verdict explains a producer mismatch ---------------
describe("evaluateReady -- round_check_producer (zheref/nen#546)", () => {
  const RAW = JSON.parse(readFileSync(join(process.cwd(), "nen", "gates.json"), "utf8")) as {
    reviewers: Record<string, unknown>[];
  } & Record<string, unknown>;
  const constrained = (producer: unknown): GateIdentities =>
    parseGateIdentities("/fixture/nen/gates.json", {
      ...RAW,
      reviewers: RAW.reviewers.map((reviewer): Record<string, unknown> =>
        reviewer["name"] === "bugbot" ? { ...reviewer, round_check_producer: producer } : reviewer,
      ),
    });
  const APP = constrained({ app: { slug: "cursor", id: 1210556 } });
  const WORKFLOW = constrained({
    workflow: { path: ".github/workflows/bugbot.yml", repository: "zheref/nen", events: ["workflow_run"] },
  });
  const bugbotCheck = (slug: string, appId: number, suite: number): Record<string, unknown> => ({
    name: "Cursor Bugbot",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    checkSuite: { databaseId: suite, app: { slug, databaseId: appId } },
  });
  const state = (overrides: Record<string, unknown>): Record<string, unknown> =>
    readyState({ reviews: [], reviewers: "copilot,bugbot", ...overrides });
  const owedReason = (evaluation: ReturnType<typeof evaluateReady>): string | null =>
    evaluation.conjuncts.find((row): boolean => row.id === "rounds-owed")?.reason ?? null;

  it("CORRECT producer: the declared App's SUCCESS is the round and the PR is ready", () => {
    const evaluation = evaluateReady(APP, state({ checks: [greenCheck(), bugbotCheck("cursor", 1210556, 11)] }), OPTIONS);
    expect(evaluation.ready).toBe(true);
  });

  it("SAME-NAME IMPERSONATION: a github-actions check named 'Cursor Bugbot' is not ready, and the row says why", () => {
    const evaluation = evaluateReady(APP, state({ checks: [greenCheck(), bugbotCheck("github-actions", 15368, 22)] }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(evaluation.firstFailing).toBe("rounds-owed");
    const reason = owedReason(evaluation) ?? "";
    expect(reason).toContain(
      "bugbot (round check from the wrong producer: 'Cursor Bugbot' at head produced by app 'github-actions', not app 'cursor' (id 1210556) — a check's name is not its identity)",
    );
    expect(reason).toContain("'Cursor Bugbot' check SUCCESS not counted: produced by app 'github-actions', not app 'cursor' (id 1210556)");
  });

  it("the SAME impostor state reads ready under the unconstrained file -- the compatibility reading (AC-5)", () => {
    const evaluation = evaluateReady(
      loadGateIdentities(process.cwd()),
      state({ checks: [greenCheck(), bugbotCheck("github-actions", 15368, 22)] }),
      OPTIONS,
    );
    expect(evaluation.ready).toBe(true);
  });

  it("MISSING evidence: a SUCCESS with no App read is owed as unverified", () => {
    const evaluation = evaluateReady(APP, state({ checks: [greenCheck(), greenCheck("Cursor Bugbot")] }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(owedReason(evaluation)).toContain("bugbot (round check producer unverified: 'Cursor Bugbot' at head no producing App was read");
  });

  const RUNS = [
    {
      check_suite_id: 33,
      run_id: 3300,
      path: ".github/workflows/bugbot.yml",
      repository: "zheref/nen",
      event: "workflow_run",
      pull_requests: [{ number: 7, base_ref: "main" }],
      job_ids: [3301],
    },
  ];
  const wfCheck = (databaseId = 3301): Record<string, unknown> => ({ ...bugbotCheck("github-actions", 15368, 33), databaseId });
  const wfState = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
    state({ checks: [greenCheck(), wfCheck()], pr_number: 7, base_ref: "main", round_check_workflow_runs: RUNS, ...overrides });

  it("WORKFLOW producer: the blob's run, pull request and job decide it, and an unlisted suite is unverified", () => {
    expect(evaluateReady(WORKFLOW, wfState(), OPTIONS).ready).toBe(true);
    const unread = evaluateReady(WORKFLOW, wfState({ round_check_workflow_runs: [] }), OPTIONS);
    expect(unread.ready).toBe(false);
    expect(owedReason(unread)).toContain("the workflow run of check suite 33 was not read");
    const prRun = [{ ...RUNS[0], event: "pull_request" }];
    expect(owedReason(evaluateReady(WORKFLOW, wfState({ round_check_workflow_runs: prRun }), OPTIONS))).toContain(
      "on 'pull_request', not workflow zheref/nen/.github/workflows/bugbot.yml on workflow_run",
    );
  });

  it("F1 through the verdict: a check written into the trusted suite, no job of its run, is not ready", () => {
    const evaluation = evaluateReady(WORKFLOW, wfState({ checks: [greenCheck(), wfCheck(9999)] }), OPTIONS);
    expect(evaluation.ready).toBe(false);
    expect(owedReason(evaluation)).toContain("round check from the wrong producer: 'Cursor Bugbot' at head check run 9999 is not a job of run 3300");
  });

  it("F2 through the verdict: a run naming another pull request, or the judged pull request unknown, is not ready", () => {
    const scratch = [{ ...RUNS[0], pull_requests: [{ number: 8, base_ref: "scratch" }] }];
    expect(owedReason(evaluateReady(WORKFLOW, wfState({ round_check_workflow_runs: scratch }), OPTIONS))).toContain(
      "does not name pull request #7 onto 'main'",
    );
    expect(evaluateReady(WORKFLOW, wfState({ pr_number: undefined }), OPTIONS).ready).toBe(false);
    expect(evaluateReady(WORKFLOW, wfState({ base_ref: "release" }), OPTIONS).ready).toBe(false);
  });

  it("N1: settlement's roundsAtHead counts a matching workflow producer and leaves out an unread suite", () => {
    expect(evaluateReady(WORKFLOW, wfState(), OPTIONS).context.settlement.roundsAtHead).toEqual([
      { reviewer: "bugbot", via: "round-check" },
    ]);
    expect(evaluateReady(WORKFLOW, wfState({ round_check_workflow_runs: [] }), OPTIONS).context.settlement.roundsAtHead).toEqual([]);
  });

  it("F3: a producer in force through trusts_pull_request_revision warns on every evaluation", () => {
    const optIn = constrained({
      workflow: { path: ".github/workflows/bugbot.yml", repository: "zheref/nen", events: ["pull_request_target"], trusts_pull_request_revision: true },
    });
    expect(evaluateReady(optIn, wfState(), OPTIONS).context.warnings).toContain(
      "round_check_producer of 'bugbot' trusts a revision the default branch did not define (trusts_pull_request_revision: true, events pull_request_target): on those events the workflow file is the one the pull request, an actor or the named base carries -- on pull_request_target the base is whichever branch a writer names -- so any branch writer can produce this round; prefer an app producer (zheref/nen#546)",
    );
    expect(evaluateReady(WORKFLOW, wfState(), OPTIONS).context.warnings).toEqual([]);
  });

  it("EARLIER HEAD: the blob carries producer evidence per earlier run, and only the declared producer's counts", () => {
    const earlier = (fields: Record<string, unknown>): Record<string, unknown>[] => [
      { sha: "r0sha", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS", ...fields },
    ];
    expect(
      evaluateReady(APP, state({ checks: [greenCheck()], earlier_round_checks: earlier({ app_slug: "cursor", app_id: 1210556 }) }), OPTIONS).ready,
    ).toBe(true);
    expect(
      evaluateReady(APP, state({ checks: [greenCheck()], earlier_round_checks: earlier({ app_slug: "github-actions", app_id: 15368 }) }), OPTIONS).ready,
    ).toBe(false);
    expect(earlierRoundChecks({ earlier_round_checks: earlier({ app_slug: "cursor", app_id: "x", check_suite_id: 4 }) })).toEqual([
      { sha: "r0sha", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS", appSlug: "cursor", checkSuiteId: 4 },
    ]);
  });

  it("roundCheckWorkflowRuns drops malformed entries -- which can only leave a round unverified", () => {
    expect(roundCheckWorkflowRuns({})).toEqual([]);
    expect(
      roundCheckWorkflowRuns({
        round_check_workflow_runs: [
          { check_suite_id: 1, run_id: 10, path: ".github/workflows/a.yml", repository: "o/r", event: "push", pull_requests: [{ number: 7, base_ref: "main" }, { number: "8" }], job_ids: [11] },
          { check_suite_id: 4, path: ".github/workflows/a.yml", repository: "o/r", event: "push", job_ids: [1, "2"] },
          { check_suite_id: "1", path: ".github/workflows/a.yml", repository: "o/r", event: "push" },
          { check_suite_id: 2, path: "", repository: "o/r", event: "push" },
          { check_suite_id: 3, path: ".github/workflows/a.yml", repository: "o/r" },
          null,
        ],
      }),
    ).toEqual([
      { checkSuiteId: 1, runId: 10, path: ".github/workflows/a.yml", repository: "o/r", event: "push", pullRequests: [{ number: 7, baseRef: "main" }], jobIds: [11] },
      { checkSuiteId: 4, runId: null, path: ".github/workflows/a.yml", repository: "o/r", event: "push", pullRequests: [], jobIds: null },
    ]);
  });
});

describe("per-check readiness evidence (#531)", () => {
  it("names all failing and pending checks, with exclusions separated in JSON", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [greenCheck(), { name: "ubuntu real error", status: "COMPLETED", conclusion: "FAILURE" }, { name: "pending macOS", status: "QUEUED", conclusion: null }, { name: "offline windows", status: "QUEUED", conclusion: null }] }), { ...OPTIONS, excludeCheckNames: ["offline windows"] });
    const row = evaluation.conjuncts.find((row) => row.id === "checks-green");
    expect(row?.reason).toContain("ubuntu real error (FAILURE)");
    expect(row?.reason).toContain("pending macOS (PENDING)");
    expect(row?.checks).toEqual(expect.arrayContaining([{ name: "offline windows", conclusion: "PENDING", excluded: true }, { name: "ubuntu real error", conclusion: "FAILURE", excluded: false }]));
  });
  it("keeps per-check facts on an all-skipped non-green row", () => {
    const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [{ name: "not run", status: "COMPLETED", conclusion: "SKIPPED" }] }), OPTIONS);
    expect(evaluation.conjuncts.find((row) => row.id === "checks-green")?.checks).toEqual([{ name: "not run", conclusion: "SKIPPED", excluded: false }]);
  });
});

it("does not report terminal STALE/STARTUP_FAILURE checks as pending (#531)", () => {
  for (const conclusion of ["STALE", "STARTUP_FAILURE"]) {
    const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [{ name: "terminal failure", status: "COMPLETED", conclusion }] }), OPTIONS);
    expect(evaluation.line).toContain(conclusion);
    expect(evaluation.line).not.toContain("pending:");
  }
});

 it("keeps anonymous failing checks separate from anonymous successes (#531)", () => {
  const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [{ status: "COMPLETED", conclusion: "FAILURE" }, { status: "COMPLETED", conclusion: "SUCCESS" }] }), OPTIONS);
  const row = evaluation.conjuncts.find((row) => row.id === "checks-green");
  expect(row?.reason).toContain("unnamed check (FAILURE)");
  expect(row?.reason).not.toContain("SUCCESS");
});
it("reports the older evaluated attempt beside an excluded newer run (#531)", () => {
  const evaluation = evaluateReady(IDENTITIES, readyState({ checks: [
    { name: "build", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-01-01T00:00:00Z", detailsUrl: "https://github.com/o/r/actions/runs/10/job/1" },
    { name: "build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-02T00:00:00Z", detailsUrl: "https://github.com/o/r/actions/runs/20/job/2" },
  ], exclude_run_id: "20" }), OPTIONS);
  const row = evaluation.conjuncts.find((row) => row.id === "checks-green");
  expect(row?.reason).toContain("build (FAILURE)");
  expect(row?.checks).toEqual([
    { name: "build", conclusion: "FAILURE", excluded: false },
    { name: "build", conclusion: "SUCCESS", excluded: true },
  ]);
});


describe("named human merge decision (NEN-661/AC-2, AC-3, AC-5)", () => {
  const config = JSON.parse(readFileSync(new URL("../schema/fixtures/human-merge/nen/gates.json", import.meta.url), "utf8"));
  const ids = parseGateIdentities("gates.json", config);
  const own = readyState({ author: "solo-maintainer", author_type: "User", reviews: [{ author: "review-bot", state: "COMMENTED", commit_id: HEAD, submitted_at: NOW }] });
  it("retains the named approver outside base_reviewers and only promises readiness for their decision", () => {
    const result = evaluateReady(ids, own, OPTIONS);
    expect(result.ready).toBe(true);
    expect(result.context.approvers).toEqual(["maintainer"]);
    expect(result.line).toContain("the merge decision remains with maintainer (solo-maintainer)");
    expect(result.line).toContain("no human approval is inferred and no merge has occurred");
    expect(result.line).toContain("does not authorize an agent merge");
    expect(own.reviews).toHaveLength(1);
  });
  it.each([
    [{ checks: [{ ...greenCheck(), conclusion: "FAILURE" }] }, "checks-green"],
    [{ reviews: [] }, "rounds-owed"],
    [{ unresolved_threads: 1 }, "unresolved-threads"],
    [{ author: "someone-else" }, "approvals-at-head"],
    [{ author: undefined }, "approvals-at-head"],
    [{ author_type: "Bot" }, "approvals-at-head"],
    [{ author_type: undefined }, "approvals-at-head"],
  ])("retains other conditions and refuses an unverified author: %j", (change, failure) => {
    const result = evaluateReady(ids, { ...own, ...(change as object) }, OPTIONS);
    expect(result.ready).toBe(false);
    expect(result.failing).toContain(failure);
  });
  it("does not promise readiness in the approval limb while another condition fails", () => {
    const result = evaluateReady(ids, { ...own, unresolved_threads: 1 }, OPTIONS);
    expect(result.ready).toBe(false);
    expect(JSON.stringify(result)).not.toContain("ready for the human merge decision");
    expect(JSON.stringify(result)).toContain("no human approval is inferred");
  });
  it("does not deny an actual conditional approval", () => {
    const conditional = parseGateIdentities("gates.json", { ...config, reviewers: [config.reviewers[0], { ...config.reviewers[1], approves_when_posted_at_head: true }] });
    const result = evaluateReady(conditional, { ...own, reviews: [{ author: "review-bot", state: "APPROVED", commit_id: HEAD, submitted_at: NOW }] }, OPTIONS);
    expect(result.ready).toBe(true);
    expect(result.line).not.toContain("no review approval");
    expect(result.context.approvers).toEqual(["maintainer", "review-bot"]);
  });
  it("does not waive a human's separately configured review round", () => {
    const withRound = parseGateIdentities("gates.json", { ...config, base_reviewers: ["review-bot", "maintainer"] });
    expect(evaluateReady(withRound, own, OPTIONS).ready).toBe(false);
  });
  it("keeps required-policy behavior unchanged", () => {
    const required = parseGateIdentities("gates.json", { ...config, approval_policy: "required", base_reviewers: ["review-bot", "maintainer"] });
    expect(evaluateReady(required, own, OPTIONS).ready).toBe(false);
  });
  it("keeps conditional approvers binding", () => {
    const conditional = parseGateIdentities("gates.json", { ...config, reviewers: [config.reviewers[0], { ...config.reviewers[1], approves_when_posted_at_head: true }] });
    expect(evaluateReady(conditional, own, OPTIONS).firstFailing).toBe("approvals-at-head");
  });
});
