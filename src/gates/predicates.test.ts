// Tests for the CON-32 readiness predicates (BC-IS-#736, epic BC-IS-#733
// Phase 1), ported case-for-case from tests/pr_ready_gate.bats.
//
// Every case whose bats counterpart exercises one of these predicates -- directly
// or through `evaluate_ready` in a way expressible without the composition -- is
// reproduced here, and the field-lesson cases are reproduced with the SAME
// fixtures the bats suite uses (the live shapes observed on bankai-core#577,
// #708, #720, KP-PR-#460), so a divergence shows up as a failing assertion
// rather than as a difference nobody looked for. Cases with no bats counterpart
// are marked ADDED: the bats suite is a floor, not a ceiling (BC-9).

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rollupEntryLabel } from "../github/types.js";
import type {
  CheckRun,
  Review,
  ReviewRequest,
  RollupEntry,
  StatusContext,
} from "../github/types.js";
import {
  cancelledLatestReport,
  checkAdmissible,
  checksAllGreen,
  defaultReviewers,
  excludeCheckNames,
  unmatchedExcludeCheckNames,
  excludeCheckRun,
  isDeliveryPr,
  latestChecks,
  normalizeReviewerNames,
  normalizeReviewers,
  pendingRounds,
  reviewerLoginPattern,
  reviewerReviewCheckPattern,
  reviewsAllApprovedAtHead,
  roundQuorum,
  reviewerRoundFacts,
  unapprovedApprovers,
  uncheckedChecks,
  waitingCheckEntries,
  defaultApprovers,
  type EarlierHeadCheck,
  type OwedRound,
  type RoundInputs,
  checkExclusionMatches,
  quorumExcusedRounds,
  utcDay,
  type QuorumMember,
  type QuorumResult,
  roundsAtHead,
} from "./predicates.js";
import type { WorkflowRunEvidence } from "./producer.js";
import { loadGateIdentities, parseGateIdentities, type GateIdentities } from "../schema/gates.js";
import { ALT_REPO, BANKAI_REPO, EVENT_REPO } from "../schema/fixtures/paths.js";

// --- the identities every case below is run against --------------------------
//
// PORT CHANGE (zheref/nen#1). Every reviewer-aware predicate now takes a
// `GateIdentities` as its first argument, and this is the one the ported cases
// use: a fixture repository whose `nen/gates.json` states EXACTLY the
// identities the original wrote into its own source. That is what makes this
// suite a regression test for the refactor rather than merely a test of new
// code -- the assertions below are the originals, unchanged, so a behavioural
// divergence shows up here instead of in production.
//
// `ALT` is the same structure with entirely different names, used by the
// NAMES ARE DATA section at the end of this file. Nothing in the shipped tree
// knows any of its strings, so a predicate that behaves identically against
// both cannot be carrying reviewer knowledge of its own.
const BANKAI = loadGateIdentities(BANKAI_REPO);
const ALT = loadGateIdentities(ALT_REPO);

// --- fixtures ----------------------------------------------------------------

function checkRun(fields: Partial<Omit<CheckRun, "kind">> = {}): CheckRun {
  return {
    kind: "check_run",
    name: null,
    status: null,
    conclusion: null,
    startedAt: null,
    completedAt: null,
    detailsUrl: null,
    ...fields,
  };
}

function statusContext(
  fields: Partial<Omit<StatusContext, "kind">> = {},
): StatusContext {
  return {
    kind: "status_context",
    context: null,
    state: null,
    startedAt: null,
    completedAt: null,
    targetUrl: null,
    ...fields,
  };
}

function review(fields: Partial<Review> = {}): Review {
  return {
    author: "sasuke-bankai[bot]",
    state: "APPROVED",
    commitId: "headsha",
    submittedAt: "2026-08-14T01:00:00Z",
    ...fields,
  };
}

function request(login: string): ReviewRequest {
  return { login, name: null };
}

function rounds(
  overrides: Partial<RoundInputs> = {},
): RoundInputs {
  return { reviewRequests: [], checks: [], reviews: [], ...overrides };
}

function owedNames(owed: readonly OwedRound[]): string[] {
  return owed.map((entry): string => entry.reviewer);
}

// The KP-PR-#460 shape, as tests/pr_ready_gate.bats' `delivery_state` builds it:
// a product-epic delivery PR one `synchronize` past `opened`, with both
// reviewers' holistic pass on `opensha` and their abstain-green review checks at
// `headsha`.
const DELIVERY_CHECKS: RollupEntry[] = [
  checkRun({ name: "sasuke / audit", conclusion: "SUCCESS", status: "COMPLETED" }),
  checkRun({ name: "tenma / review", conclusion: "SUCCESS", status: "COMPLETED" }),
];
const DELIVERY_REVIEWS: Review[] = [
  review({
    author: "sasuke-bankai[bot]",
    commitId: "opensha",
    submittedAt: "2026-08-25T02:41:03Z",
  }),
  review({
    author: "tenma-bankai[bot]",
    commitId: "opensha",
    submittedAt: "2026-08-25T02:42:00Z",
  }),
];

// --- latestChecks ------------------------------------------------------------

describe("latestChecks", () => {
  it.each([false, true])("judges a cancellation ahead of a success with either input order (equal times: %s)", (equalTimes) => {
    const success = checkRun({
      name: "ci / build",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2025-06-01T10:00:00Z",
      completedAt: "2025-06-01T10:01:00Z",
    });
    const cancelled = checkRun({
      ...success,
      conclusion: "CANCELLED",
      startedAt: equalTimes ? success.startedAt : null,
      completedAt: equalTimes ? success.completedAt : null,
    });

    expect(latestChecks([success, cancelled], "judge-latest")).toEqual([cancelled]);
    expect(latestChecks([cancelled, success], "judge-latest")).toEqual([cancelled]);
    expect(latestChecks([success, cancelled])).toEqual([success]);
    expect(latestChecks([cancelled, success])).toEqual([success]);
  });

  it("discards a CANCELLED attempt that started AFTER the SUCCESS -- concurrency retires the superseded run, it is not a verdict", () => {
    // The live shape observed on bankai-core#577's own head: five overlapping
    // runs inside 90s, so `kisuke / probe / probe` has a SUCCESS started
    // 23:03:05Z and a CANCELLED started 23:03:19Z. Ordering by time alone picks
    // the CANCELLED one and reports not-ready forever.
    const reduced = latestChecks([
      checkRun({
        name: "kisuke / probe / probe",
        conclusion: "SUCCESS",
        status: "COMPLETED",
        startedAt: "2026-08-22T23:03:05Z",
      }),
      checkRun({
        name: "kisuke / probe / probe",
        conclusion: "CANCELLED",
        status: "COMPLETED",
        startedAt: "2026-08-22T23:03:19Z",
      }),
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]).toMatchObject({ conclusion: "SUCCESS" });
  });

  it("keeps a CANCELLED entry when EVERY attempt for that name was cancelled -- never green on no verdict", () => {
    const reduced = latestChecks([
      checkRun({
        name: "flaky / probe",
        conclusion: "CANCELLED",
        startedAt: "2026-08-22T23:03:05Z",
      }),
      checkRun({
        name: "flaky / probe",
        conclusion: "CANCELLED",
        startedAt: "2026-08-22T23:03:19Z",
      }),
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]).toMatchObject({ conclusion: "CANCELLED" });
  });

  it("lets an IN-FLIGHT rerun supersede an earlier SUCCESS -- work in progress is not green", () => {
    const reduced = latestChecks([
      checkRun({
        name: "sasuke / audit",
        conclusion: "SUCCESS",
        status: "COMPLETED",
        startedAt: "2026-08-22T23:03:05Z",
      }),
      checkRun({
        name: "sasuke / audit",
        conclusion: null,
        status: "IN_PROGRESS",
        startedAt: "2026-08-22T23:03:19Z",
      }),
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]).toMatchObject({ status: "IN_PROGRESS" });
  });

  it("ADDED: groups a legacy StatusContext by its .context, the way the display label does", () => {
    const reduced = latestChecks([
      statusContext({
        context: "external-ci/status",
        state: "FAILURE",
        startedAt: "2026-08-22T10:00:00Z",
      }),
      statusContext({
        context: "external-ci/status",
        state: "SUCCESS",
        startedAt: "2026-08-22T11:00:00Z",
      }),
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]).toMatchObject({ state: "SUCCESS" });
  });

  it("ADDED: never collapses UNNAMED entries into one another -- each keeps its own group", () => {
    const reduced = latestChecks([
      checkRun({ conclusion: "SUCCESS" }),
      checkRun({ conclusion: "FAILURE" }),
    ]);

    expect(reduced).toHaveLength(2);
  });

  it("ADDED: breaks a startedAt tie on completedAt", () => {
    const reduced = latestChecks([
      checkRun({
        name: "kisuke / build",
        conclusion: "FAILURE",
        startedAt: "2026-08-22T10:00:00Z",
        completedAt: "2026-08-22T10:05:00Z",
      }),
      checkRun({
        name: "kisuke / build",
        conclusion: "SUCCESS",
        startedAt: "2026-08-22T10:00:00Z",
        completedAt: "2026-08-22T10:09:00Z",
      }),
    ]);

    expect(reduced[0]).toMatchObject({ conclusion: "SUCCESS" });
  });

  it("ADDED: falls back to the entry's position when both timestamps are absent -- the last reported wins, as jq's sort key does", () => {
    const reduced = latestChecks([
      checkRun({ name: "kisuke / build", conclusion: "FAILURE" }),
      checkRun({ name: "kisuke / build", conclusion: "SUCCESS" }),
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]).toMatchObject({ conclusion: "SUCCESS" });
  });

  it("ADDED: an empty rollup reduces to an empty rollup, never to a synthetic entry", () => {
    expect(latestChecks([])).toEqual([]);
  });
});

// --- checksAllGreen ----------------------------------------------------------

describe("latestChecks -- a re-run that has not started is the latest (zheref/nen#317)", () => {
  const older = checkRun({
    name: "ci / build",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-09-30T09:00:00Z",
    completedAt: "2026-09-30T09:04:00Z",
  });

  it("keeps a QUEUED re-run with NO startedAt over the older SUCCESS, and CON-32(a) reads not-ready", () => {
    const queued = checkRun({ name: "ci / build", status: "QUEUED", conclusion: null, startedAt: null });
    expect(latestChecks([older, queued])).toEqual([queued]);
    expect(latestChecks([queued, older])).toEqual([queued]);
    expect(checksAllGreen([older, queued])).toBe(false);
  });

  it("keeps a QUEUED re-run carrying gh's ZERO TIME over the older SUCCESS", () => {
    const queued = checkRun({
      name: "ci / build",
      status: "QUEUED",
      conclusion: null,
      startedAt: "0001-01-01T00:00:00Z",
    });
    expect(latestChecks([older, queued])).toEqual([queued]);
    expect(checksAllGreen([older, queued])).toBe(false);
  });

  it("keeps a re-run with an EMPTY startedAt and a PENDING status the same way", () => {
    const pending = checkRun({ name: "ci / build", status: "PENDING", conclusion: null, startedAt: "" });
    expect(latestChecks([older, pending])).toEqual([pending]);
  });

  it("leaves a COMPLETED run without a startedAt ordered as before -- before every started run", () => {
    const undated = checkRun({ name: "ci / build", status: "COMPLETED", conclusion: "FAILURE", startedAt: null });
    expect(latestChecks([undated, older])).toEqual([older]);
  });

  it("RECORDED: GitHub stamps a QUEUED run's startedAt, so the plain ordering already waits for it (NN-PR-#342)", () => {
    // gh api graphql on zheref/nen#342, head 1e6cb9b, 2026-10-02T23:02:49Z: the
    // `compile` run was QUEUED with a real startedAt, not null or zero time.
    // The no-start-time precedence above is therefore defensive, for shapes a
    // hand-built or gh-rendered rollup can carry.
    const queued = checkRun({
      name: "compile",
      status: "QUEUED",
      conclusion: null,
      startedAt: "2026-10-02T23:02:39Z",
      completedAt: null,
    });
    const earlier = checkRun({ name: "compile", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-10-02T22:10:00Z" });
    expect(latestChecks([earlier, queued])).toEqual([queued]);
    expect(checksAllGreen([earlier, queued])).toBe(false);
  });

  it("never pushes a run that already carries a conclusion ahead of a later FAILURE (Feitan F1)", () => {
    const failed = checkRun({ name: "ci / build", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-09-30T10:00:00Z" });
    const odd = checkRun({ name: "ci / build", status: "QUEUED", conclusion: "SUCCESS", startedAt: null });
    expect(latestChecks([failed, odd])).toEqual([failed]);
    expect(checksAllGreen([failed, odd])).toBe(false);
  });

  it("waits for a run with NO status, no conclusion and no start time (Feitan F2)", () => {
    const bare = checkRun({ name: "ci / build", status: null, conclusion: null, startedAt: null });
    expect(latestChecks([older, bare])).toEqual([bare]);
    expect(checksAllGreen([older, bare])).toBe(false);
  });

  it("a stuck not-started run holds its name not-ready even beside a LATER SUCCESS -- fail-closed by design", () => {
    const stuck = checkRun({ name: "ci / build", status: "QUEUED", conclusion: null, startedAt: null });
    const later = checkRun({ name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-10-01T10:00:00Z" });
    expect(latestChecks([stuck, later])).toEqual([stuck]);
    expect(checksAllGreen([stuck, later])).toBe(false);
  });

  it("still orders two not-yet-started runs by their own keys, never dropping both", () => {
    const first = checkRun({ name: "ci / build", status: "QUEUED", startedAt: null, completedAt: null });
    const second = checkRun({ name: "ci / build", status: "WAITING", startedAt: null, completedAt: null });
    expect(latestChecks([older, first, second])).toEqual([second]);
  });
});

describe("checksAllGreen (CON-32a)", () => {
  it("is true when every check is SUCCESS", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "a", conclusion: "SUCCESS" }),
        checkRun({ name: "b", conclusion: "SUCCESS" }),
      ]),
    ).toBe(true);
  });

  it("accepts NEUTRAL and SKIPPED alongside SUCCESS", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "a", conclusion: "SUCCESS" }),
        checkRun({ name: "b", conclusion: "NEUTRAL" }),
        checkRun({ name: "c", conclusion: "SKIPPED" }),
      ]),
    ).toBe(true);
  });

  it("is FALSE when every check SKIPPED -- a skip is not a build (zheref/nen#331)", () => {
    // KWI-PR-#101's head: readiness, snapshots and windows all SKIPPED.
    expect(
      checksAllGreen([
        checkRun({ name: "readiness", status: "COMPLETED", conclusion: "SKIPPED" }),
        checkRun({ name: "snapshots", status: "COMPLETED", conclusion: "SKIPPED" }),
        checkRun({ name: "windows", status: "COMPLETED", conclusion: "SKIPPED" }),
      ]),
    ).toBe(false);
  });

  it("is FALSE when every check is SKIPPED or NEUTRAL, with no SUCCESS among them", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "a", conclusion: "NEUTRAL" }),
        checkRun({ name: "b", conclusion: "SKIPPED" }),
      ]),
    ).toBe(false);
    expect(checksAllGreen([checkRun({ name: "a", conclusion: "NEUTRAL" })])).toBe(false);
  });

  it("is TRUE for one SUCCESS beside one SKIPPED, and names the skipped one (zheref/nen#331)", () => {
    const entries = [
      checkRun({ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }),
      checkRun({ name: "windows", status: "COMPLETED", conclusion: "SKIPPED" }),
    ];
    expect(checksAllGreen(entries)).toBe(true);
    expect(uncheckedChecks(entries)).toEqual(["windows (SKIPPED)"]);
  });

  it("keeps failing closed for absent, pending, failed and unknown checks beside a SUCCESS", () => {
    const ok = checkRun({ name: "a", status: "COMPLETED", conclusion: "SUCCESS" });
    expect(checksAllGreen([])).toBe(false);
    expect(checksAllGreen([ok, checkRun({ name: "b", status: "IN_PROGRESS", conclusion: null })])).toBe(false);
    expect(checksAllGreen([ok, checkRun({ name: "b", status: "COMPLETED", conclusion: "FAILURE" })])).toBe(false);
    expect(checksAllGreen([ok, checkRun({ name: "b", status: "COMPLETED", conclusion: null })])).toBe(false);
  });

  it("reads a legacy StatusContext's .state where a CheckRun has .conclusion", () => {
    expect(checksAllGreen([statusContext({ context: "ci", state: "SUCCESS" })])).toBe(
      true,
    );
  });

  it("is false when any check is not green", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "a", conclusion: "SUCCESS" }),
        checkRun({ name: "b", conclusion: "FAILURE" }),
      ]),
    ).toBe(false);
  });

  it("is false for an EMPTY array -- no signal is not green (bankai-core#671)", () => {
    // The field lesson in one assertion: "no reported check" is not evidence
    // that checks passed. BC-PR-#660 and BC-PR-#610 each sat 11 hours on a
    // startup_failure that produced no job, no log and no check run.
    expect(checksAllGreen([])).toBe(false);
  });

  it("is false for an in-flight run -- a null conclusion is a run still deciding, not a pass (bankai-core#727)", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "kisuke / build", conclusion: null, status: "IN_PROGRESS" }),
      ]),
    ).toBe(false);
  });

  it("blocks when cancellation is the latest attempt at head (#659)", () => {
    expect(
      checksAllGreen([
        checkRun({
          name: "kisuke / probe / probe",
          conclusion: "SUCCESS",
          startedAt: "2026-08-22T23:03:05Z",
        }),
        checkRun({
          name: "kisuke / probe / probe",
          conclusion: "CANCELLED",
          startedAt: "2026-08-22T23:03:19Z",
        }),
      ]),
    ).toBe(false);
  });

  it("is false when every attempt for a name was CANCELLED -- a cancellation carries no verdict (bankai-core#698)", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "kisuke / probe / probe", conclusion: "CANCELLED" }),
        checkRun({ name: "kisuke / probe / probe", conclusion: "CANCELLED" }),
      ]),
    ).toBe(false);
  });

  it("ADDED: is false for a legacy StatusContext still PENDING", () => {
    expect(checksAllGreen([statusContext({ context: "ci", state: "PENDING" })])).toBe(
      false,
    );
  });

  it("ADDED: an in-flight run alongside greens still blocks -- the gate waits for it", () => {
    expect(
      checksAllGreen([
        checkRun({ name: "sasuke / audit", conclusion: "SUCCESS" }),
        checkRun({ name: "kisuke / build", conclusion: null, status: "IN_PROGRESS" }),
      ]),
    ).toBe(false);
  });
});

// --- excludeCheckRun ---------------------------------------------------------

describe("excludeCheckRun (CON-36 self-run carve-out, bankai-core#708)", () => {
  const selfRun = "32789507863";
  const otherRun = "32789485088";
  const rollup: RollupEntry[] = [
    checkRun({
      name: "kisuke / build",
      detailsUrl: `https://github.com/zheref/bankai-core/actions/runs/${selfRun}/job/97631309568`,
    }),
    checkRun({
      name: "sasuke / audit",
      detailsUrl: `https://github.com/zheref/bankai-core/actions/runs/${otherRun}/job/97629838319`,
    }),
  ];

  it("drops every entry whose detailsUrl names the given run id", () => {
    const kept = excludeCheckRun(rollup, selfRun);

    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ name: "sasuke / audit" });
  });

  it("is a no-op when RUN_ID is empty -- every other caller of this gate is unaffected", () => {
    expect(excludeCheckRun(rollup, "")).toHaveLength(2);
    expect(excludeCheckRun(rollup, null)).toHaveLength(2);
    expect(excludeCheckRun(rollup, undefined)).toHaveLength(2);
  });

  it("never touches a legacy StatusContext (no detailsUrl) even when a run id is given", () => {
    const contexts: RollupEntry[] = [
      statusContext({ context: "external-ci/status", state: "SUCCESS" }),
    ];

    expect(excludeCheckRun(contexts, selfRun)).toHaveLength(1);
  });

  it("ADDED: drops EVERY job and attempt the run posted, not just the first", () => {
    const kept = excludeCheckRun(
      [
        checkRun({
          name: "kisuke / build",
          detailsUrl: `https://x/actions/runs/${selfRun}/job/1`,
        }),
        checkRun({
          name: "kisuke / probe",
          detailsUrl: `https://x/actions/runs/${selfRun}/job/2`,
        }),
      ],
      selfRun,
    );

    expect(kept).toEqual([]);
  });

  it("ADDED: matches a detailsUrl that ENDS at the run id, with no /job suffix", () => {
    expect(
      excludeCheckRun(
        [checkRun({ detailsUrl: `https://x/actions/runs/${selfRun}` })],
        selfRun,
      ),
    ).toEqual([]);
  });

  it("ADDED: a run id that is a PREFIX of another run's id is not excluded -- the exclusion is narrow, never a prefix skip", () => {
    const kept = excludeCheckRun(
      [checkRun({ name: "sasuke / audit", detailsUrl: "https://x/actions/runs/9991/job/1" })],
      "999",
    );

    expect(kept).toHaveLength(1);
  });

  it("ADDED: a non-numeric run id can only ever match LESS -- the pattern is literal, never a regex the caller injected", () => {
    // `main`'s numeric validation belongs to the caller; escaping here means a
    // metacharacter cannot widen the exclusion into a wildcard that drops a
    // still-blocking check.
    const kept = excludeCheckRun(
      [checkRun({ detailsUrl: "https://x/actions/runs/12345/job/1" })],
      ".*",
    );

    expect(kept).toHaveLength(1);
  });

  it("a self-job in flight AND excluded reads green -- the #708 shape", () => {
    const excluded = excludeCheckRun(
      [
        checkRun({
          name: "kisuke / build",
          status: "IN_PROGRESS",
          detailsUrl: `https://github.com/zheref/bankai-core/actions/runs/${selfRun}/job/97631309568`,
        }),
        checkRun({
          name: "sasuke / audit",
          conclusion: "SUCCESS",
          detailsUrl: `https://github.com/zheref/bankai-core/actions/runs/${otherRun}/job/97629838319`,
        }),
      ],
      selfRun,
    );

    expect(checksAllGreen(excluded)).toBe(true);
  });

  it("a self-job in flight and NOT excluded stays not-green -- the default is unchanged", () => {
    const untouched = excludeCheckRun(
      [
        checkRun({
          name: "kisuke / build",
          status: "IN_PROGRESS",
          detailsUrl: `https://github.com/zheref/bankai-core/actions/runs/${selfRun}/job/1`,
        }),
        checkRun({ name: "sasuke / audit", conclusion: "SUCCESS" }),
      ],
      null,
    );

    expect(checksAllGreen(untouched)).toBe(false);
  });

  it("a NON-self job in flight stays blocking even with an exclusion set", () => {
    const excluded = excludeCheckRun(
      [
        checkRun({
          name: "kisuke / build",
          conclusion: "SUCCESS",
          detailsUrl: `https://github.com/zheref/bankai-core/actions/runs/${selfRun}/job/1`,
        }),
        checkRun({
          name: "sasuke / audit",
          status: "IN_PROGRESS",
          detailsUrl: "https://github.com/zheref/bankai-core/actions/runs/32790532610/job/2",
        }),
      ],
      selfRun,
    );

    expect(checksAllGreen(excluded)).toBe(false);
  });

  it("a rollup holding ONLY the excluded run empties, and an empty rollup is never green (bankai-core#671)", () => {
    // The caller can still tell this apart from an always-empty rollup, because
    // the INPUT was non-empty -- which is the distinction the not-ready reason
    // turns on: "your own run is the only thing reporting" is a different
    // finding from "CI never started".
    const input: RollupEntry[] = [
      checkRun({
        name: "kisuke / build",
        status: "IN_PROGRESS",
        detailsUrl: "https://github.com/o/r/actions/runs/999/job/1",
      }),
    ];
    const excluded = excludeCheckRun(input, "999");

    expect(input.length).toBeGreaterThan(0);
    expect(excluded).toEqual([]);
    expect(checksAllGreen(excluded)).toBe(false);
  });
});

// --- excludeCheckNames --------------------------------------------------------

describe("excludeCheckNames (zheref/hatsu#81 name-based check exclusion)", () => {
  it("an empty name list is the identity function", () => {
    const rollup = [checkRun({ name: "kisuke / build", conclusion: "SUCCESS" })];
    expect(excludeCheckNames(rollup, [])).toEqual(rollup);
  });

  it("drops a CheckRun by EXACT name match", () => {
    const kept = excludeCheckNames(
      [
        checkRun({ name: "readiness", conclusion: "SUCCESS" }),
        checkRun({ name: "kisuke / build", conclusion: "SUCCESS" }),
      ],
      ["readiness"],
    );

    expect(kept.map((entry): string | null => rollupEntryLabel(entry))).toEqual([
      "kisuke / build",
    ]);
  });

  it("drops a legacy StatusContext by its .context, the same field dependabotCarveOutSatisfied matches", () => {
    const kept = excludeCheckNames(
      [statusContext({ context: "readiness", state: "SUCCESS" })],
      ["readiness"],
    );

    expect(kept).toEqual([]);
  });

  it("a SUBSTRING does not match -- exact only, never a pattern that could drop a still-blocking neighbour", () => {
    const rollup = [checkRun({ name: "readiness / summary", conclusion: "SUCCESS" })];
    expect(excludeCheckNames(rollup, ["readiness"])).toEqual(rollup);
  });

  it("multiple names are all applied", () => {
    const kept = excludeCheckNames(
      [
        checkRun({ name: "readiness", conclusion: "SUCCESS" }),
        checkRun({ name: "status-summary", conclusion: "FAILURE" }),
        checkRun({ name: "kisuke / build", conclusion: "SUCCESS" }),
      ],
      ["readiness", "status-summary"],
    );

    expect(kept.map((entry): string | null => rollupEntryLabel(entry))).toEqual([
      "kisuke / build",
    ]);
  });

  it("an ANONYMOUS entry (no name at all) is never excluded -- there is nothing to compare against", () => {
    const rollup = [checkRun({ name: null, conclusion: "SUCCESS" })];
    expect(excludeCheckNames(rollup, ["readiness"])).toEqual(rollup);
  });

  it("the Hatsu#81 shape: excluding the consumer's own readiness check empties a rollup that held only it", () => {
    const kept = excludeCheckNames(
      [checkRun({ name: "readiness", conclusion: "SUCCESS", status: "COMPLETED" })],
      ["readiness"],
    );

    expect(kept).toEqual([]);
    expect(checksAllGreen(kept)).toBe(false);
  });
});

// --- unmatchedExcludeCheckNames -----------------------------------------------

describe("unmatchedExcludeCheckNames (zheref/nen#216 follow-up: the silent-no-op hazard)", () => {
  it("an empty name list yields no warnings", () => {
    const rollup = [checkRun({ name: "kisuke / build", conclusion: "SUCCESS" })];
    expect(unmatchedExcludeCheckNames(rollup, [])).toEqual([]);
  });

  it("a name that matches an entry is not reported as unmatched", () => {
    const rollup = [checkRun({ name: "readiness", conclusion: "SUCCESS" })];
    expect(unmatchedExcludeCheckNames(rollup, ["readiness"])).toEqual([]);
  });

  it("a typo'd name that matches nothing is reported, by itself", () => {
    const rollup = [checkRun({ name: "readiness", conclusion: "SUCCESS" })];
    expect(unmatchedExcludeCheckNames(rollup, ["readinesss"])).toEqual(["readinesss"]);
  });

  it("of several names, only the ones that matched nothing are reported", () => {
    const rollup = [
      checkRun({ name: "readiness", conclusion: "SUCCESS" }),
      checkRun({ name: "kisuke / build", conclusion: "SUCCESS" }),
    ];
    expect(
      unmatchedExcludeCheckNames(rollup, ["readiness", "does-not-exist", "kisuke / build"]),
    ).toEqual(["does-not-exist"]);
  });

  it("matching is EXACT, same as excludeCheckNames -- a substring is still unmatched", () => {
    const rollup = [checkRun({ name: "readiness / summary", conclusion: "SUCCESS" })];
    expect(unmatchedExcludeCheckNames(rollup, ["readiness"])).toEqual(["readiness"]);
  });

  it("an empty rollup reports every name as unmatched", () => {
    expect(unmatchedExcludeCheckNames([], ["readiness", "status-summary"])).toEqual([
      "readiness",
      "status-summary",
    ]);
  });

  it("an ANONYMOUS entry (no name at all) can never match -- it has nothing to compare against", () => {
    const rollup = [checkRun({ name: null, conclusion: "SUCCESS" })];
    expect(unmatchedExcludeCheckNames(rollup, ["readiness"])).toEqual(["readiness"]);
  });
});

// --- normalizeReviewers ------------------------------------------------------

describe("normalizeReviewers (bankai-core#577)", () => {
  it("trims a whitespace-padded CSV -- ' tenma' matches no login and would pin the PR not-ready", () => {
    expect(normalizeReviewers("sasuke, tenma, copilot")).toEqual([
      "sasuke",
      "tenma",
      "copilot",
    ]);
  });

  it("drops empty entries and preserves order", () => {
    expect(normalizeReviewers(" sasuke ,, ,  tenma ")).toEqual(["sasuke", "tenma"]);
  });

  it("ADDED: an empty, null or undefined list is no reviewers, never a default set", () => {
    expect(normalizeReviewers("")).toEqual([]);
    expect(normalizeReviewers(null)).toEqual([]);
    expect(normalizeReviewers(undefined)).toEqual([]);
  });

  it("ADDED: normalizeReviewerNames applies the same trimming to an already-split list", () => {
    expect(normalizeReviewerNames([" sasuke ", "", "  tenma"])).toEqual([
      "sasuke",
      "tenma",
    ]);
  });

  // --- bankai-core#826: parity with the shell on UNICODE whitespace ----------
  //
  // The shell trims with POSIX `[[:space:]]`, which in the C locale is exactly
  // six ASCII characters. `.trim()` strips the whole Unicode White_Space set, so
  // the port read READY where the shell reads NOT-READY -- the one direction of
  // divergence that cannot ship.
  //
  // Every character below is written as a \u escape deliberately: a literal
  // U+00A0 in a test file is invisible, and an editor or formatter that
  // normalises whitespace would silently delete the thing being tested.

  it("#826 POSITIVE CONTROL: a trailing NON-BREAKING space is NOT trimmed, as in the shell", () => {
    // The exact input from the report. Under `.trim()` this returned ["sasuke"],
    // which matches `sasuke-bankai[bot]` and enters the CON-40 delivery branch;
    // the shell keeps the U+00A0, matches nothing, and owes a round.
    expect(normalizeReviewerNames(["sasuke\u00A0"])).toEqual(["sasuke\u00A0"]);
    expect(normalizeReviewers("sasuke\u00A0,tenma")).toEqual(["sasuke\u00A0", "tenma"]);
  });

  it("#826: the wider Unicode whitespace class is left alone too", () => {
    // Not just U+00A0 -- `.trim()` strips all of these, and the shell strips none.
    for (const ch of ["\u00A0", "\u2007", "\u202F", "\u2003", "\u3000", "\uFEFF"]) {
      expect(normalizeReviewerNames([`sasuke${ch}`])).toEqual([`sasuke${ch}`]);
    }
  });

  it("#826: all six POSIX space characters ARE still trimmed", () => {
    // The other half of parity: narrowing the trim must not stop it doing the
    // job bankai-core#577 added it for.
    for (const ch of [" ", "\t", "\n", "\v", "\f", "\r"]) {
      expect(normalizeReviewerNames([`${ch}sasuke${ch}`])).toEqual(["sasuke"]);
    }
  });

  it("#826: the #577 case still works -- the fix must not regress into the bug", () => {
    // `--reviewers "sasuke, tenma, copilot"` is the natural way to write it and
    // is the whole reason the trim exists.
    expect(normalizeReviewers("sasuke, tenma, copilot")).toEqual([
      "sasuke",
      "tenma",
      "copilot",
    ]);
  });

  it("#826: a name that is ONLY unicode whitespace survives, matching the shell", () => {
    // The shell drops entries that are empty AFTER its ASCII trim. A lone U+00A0
    // is not empty to the shell, so it survives as a (never-matching) name, and
    // the port must agree rather than silently dropping it.
    expect(normalizeReviewerNames(["\u00A0"])).toEqual(["\u00A0"]);
    // ...while a lone ASCII space IS dropped, by both.
    expect(normalizeReviewerNames([" "])).toEqual([]);
  });
});

// --- reviewerLoginPattern ----------------------------------------------------

describe("reviewerLoginPattern", () => {
  it("maps copilot to the login Copilot actually posts under", () => {
    expect(
      reviewerLoginPattern(BANKAI, "copilot").test("copilot-pull-request-reviewer[bot]"),
    ).toBe(true);
  });

  it("maps bugbot to cursor OR bugbot -- the login varies with the installation", () => {
    expect(reviewerLoginPattern(BANKAI, "bugbot").test("cursor[bot]")).toBe(true);
    expect(reviewerLoginPattern(BANKAI, "bugbot").test("bugbot[bot]")).toBe(true);
  });

  it("maps every other name to itself, unanchored and case-insensitive", () => {
    expect(reviewerLoginPattern(BANKAI, "sasuke").test("sasuke-bankai[bot]")).toBe(true);
    expect(reviewerLoginPattern(BANKAI, "tenma").test("TENMA-bankai[bot]")).toBe(true);
    expect(reviewerLoginPattern(BANKAI, "sasuke").test("tenma-bankai[bot]")).toBe(false);
  });

  it("ADDED: a name that is not a valid regex matches NOTHING -- conservative, so it can only fail to satisfy a round, never satisfy one", () => {
    expect(reviewerLoginPattern(BANKAI, "sasuke[").test("sasuke-bankai[bot]")).toBe(false);
  });

  it("ADDED (zheref/nen#8 item 3): a CATASTROPHIC name matches nothing too, on THIS path -- the steady-state one", () => {
    // THE PATH THIS PINS, because it is the one production takes. When the
    // target repository ships a `nen/gates.json` -- the steady state --
    // `../verbs/pr_ready.ts`'s `identitiesFromFlags` is never called at all,
    // and every `--reviewers` name the FILE does not declare falls through
    // here, is compiled here, and is `.test`-ed against logins that came off
    // the network. `safePattern` was duplicated, and only the other copy was
    // guarded; measured before the fix, `(a+)+$` cost ~305ms per `.test`
    // through this one and 0ms through the guarded twin.
    const pattern = reviewerLoginPattern(BANKAI, "(a+)+$");
    // The compiled SOURCE, not the timing, is the real assertion: a timing
    // bound alone would pass on a machine fast enough to hide the bug. Since
    // zheref/nen#264 the name is the LITERAL login, escaped and anchored, so
    // nothing in it is a quantifier at all -- and it matches only itself.
    expect(pattern.source).toBe("^(?:\\(a\\+\\)\\+\\$)(\\[bot\\])?$");
    expect(pattern.test("(a+)+$")).toBe(true);

    // And the property that assertion stands for, measured. A 38-character
    // subject is inside GitHub's 39-character login limit, so this is the size
    // of a real input rather than a contrived one.
    const subject = `${"a".repeat(38)}!`;
    const started = performance.now();
    expect(pattern.test(subject)).toBe(false);
    // Generous by two orders of magnitude against the ~305ms measurement: the
    // claim is "this does not backtrack", not a benchmark.
    expect(performance.now() - started).toBeLessThan(100);
  });
});

// --- reviewerReviewCheckPattern ----------------------------------------------

describe("reviewerReviewCheckPattern (CON-40, bankai-core#720)", () => {
  it("names the REVIEW job, never a name prefix", () => {
    expect(reviewerReviewCheckPattern(BANKAI, "sasuke")?.source).toBe("^sasuke \\/ audit$");
    expect(reviewerReviewCheckPattern(BANKAI, "tenma")?.source).toBe("^tenma \\/ review$");
    expect(reviewerReviewCheckPattern(BANKAI, "bisky")?.source).toBe("^bisky \\/ review$");
    expect(reviewerReviewCheckPattern(BANKAI, "copilot")).toBeNull();
  });

  it("ADDED: the runner probe does not match -- it is green on every PR whether or not the review ran", () => {
    const pattern = reviewerReviewCheckPattern(BANKAI, "sasuke");

    expect(pattern?.test("sasuke / probe / probe")).toBe(false);
    expect(pattern?.test("sasuke / audit")).toBe(true);
  });
});

// --- reviewsAllApprovedAtHead ------------------------------------------------

describe("reviewsAllApprovedAtHead (CON-32b approve limb, CON-16 current head)", () => {
  it("is true when every reviewer's latest review approves the head", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({ author: "sasuke-bankai[bot]", submittedAt: "2026-08-14T01:00:00Z" }),
          review({ author: "tenma-bankai[bot]", submittedAt: "2026-08-14T01:05:00Z" }),
        ],
        "headsha",
      ),
    ).toBe(true);
  });

  it("takes the LATEST review per author, not the first", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({
            author: "sasuke-bankai[bot]",
            state: "CHANGES_REQUESTED",
            commitId: "oldsha",
            submittedAt: "2026-08-14T01:00:00Z",
          }),
          review({ author: "sasuke-bankai[bot]", submittedAt: "2026-08-14T02:00:00Z" }),
          review({ author: "tenma-bankai[bot]", submittedAt: "2026-08-14T02:05:00Z" }),
        ],
        "headsha",
      ),
    ).toBe(true);
  });

  it("is false when a reviewer's latest review is stale (superseded commit)", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [review({ author: "sasuke-bankai[bot]", commitId: "oldsha" })],
        "headsha",
      ),
    ).toBe(false);
  });

  it("is false when any reviewer's latest round is not an approval", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({ author: "sasuke-bankai[bot]" }),
          review({ author: "tenma-bankai[bot]", state: "COMMENTED" }),
        ],
        "headsha",
      ),
    ).toBe(false);
  });

  it("is false for an EMPTY array -- no review signal is not ready", () => {
    expect(reviewsAllApprovedAtHead(BANKAI, [], "headsha")).toBe(false);
  });

  it("is false when a NON-approving, NON-required reviewer (Copilot) is the only entry -- it must not block, and it also must not satisfy", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({
            author: "copilot-pull-request-reviewer[bot]",
            state: "COMMENTED",
          }),
        ],
        "headsha",
      ),
    ).toBe(false);
  });

  it("is true when sasuke+tenma approved at head even with a Copilot COMMENTED round present -- Copilot never blocks here", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({ author: "sasuke-bankai[bot]" }),
          review({ author: "tenma-bankai[bot]", submittedAt: "2026-08-14T01:05:00Z" }),
          review({
            author: "copilot-pull-request-reviewer[bot]",
            state: "COMMENTED",
            submittedAt: "2026-08-14T01:06:00Z",
          }),
        ],
        "headsha",
      ),
    ).toBe(true);
  });

  it("is false when only ONE required reviewer approved -- a single approver must not satisfy", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI, [review({ author: "sasuke-bankai[bot]" })], "headsha"),
    ).toBe(false);
  });

  it("handles reviews INTERLEAVED by author rather than grouped", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({
            author: "tenma-bankai[bot]",
            commitId: "oldsha",
            submittedAt: "2026-08-14T01:00:00Z",
          }),
          review({
            author: "sasuke-bankai[bot]",
            commitId: "oldsha",
            submittedAt: "2026-08-14T01:01:00Z",
          }),
          review({ author: "tenma-bankai[bot]", submittedAt: "2026-08-14T02:00:00Z" }),
          review({ author: "sasuke-bankai[bot]", submittedAt: "2026-08-14T02:01:00Z" }),
        ],
        "headsha",
      ),
    ).toBe(true);
  });

  it("an EMPTY approver list is vacuously true -- the caller configured no approving reviewer, so there is no approval to require", () => {
    // DIVERGENCE FROM THE SHELL, verified against it and deliberate: there,
    // `reviews_all_approved_at_head "$head" ""` falls through `${2:-sasuke,tenma}`
    // and demands the approvals the caller excluded, which is why
    // `evaluate_ready` guards the call with `[ -n "$approvers" ]` and skips the
    // predicate -- behaviourally the same as this vacuous true. Here "omitted"
    // and "empty" are different values, so no caller-side guard is needed
    // (bankai-core#577).
    expect(reviewsAllApprovedAtHead(BANKAI, [], "headsha", [])).toBe(true);
    expect(unapprovedApprovers(BANKAI, [], "headsha", [])).toEqual([]);
  });

  it("ADDED: defaults to CON-32(b)'s approval set, sasuke and tenma", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI, [review({ author: "sasuke-bankai[bot]" })], "headsha"),
    ).toBe(false);
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [review({ author: "sasuke-bankai[bot]" })],
        "headsha",
        ["sasuke"],
      ),
    ).toBe(true);
  });

  it("ADDED: a review with NO submitted_at never displaces a timestamped one", () => {
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [
          review({ author: "sasuke-bankai[bot]", submittedAt: "2026-08-14T02:00:00Z" }),
          review({
            author: "sasuke-bankai[bot]",
            state: "CHANGES_REQUESTED",
            submittedAt: null,
          }),
        ],
        "headsha",
        ["sasuke"],
      ),
    ).toBe(true);
  });

  it("does NOT trim the approver names it is handed -- the shell asks for ' tenma' literally, and so does this", () => {
    // WAS A DIVERGENCE, AND THE ONLY PERMISSIVE ONE (BC-PR-#802 verification).
    // This predicate used to trim, so `[" sasuke ", " tenma "]` with both
    // approving at head read APPROVED here and NOT_APPROVED in
    // scripts/pr_ready_gate.sh, whose `split(",") | map(select(length > 0))`
    // drops empties and keeps whitespace. Every other divergence found made the
    // port stricter; this one made it looser, which is the direction a gate must
    // never drift in -- even where no current caller can reach it, since
    // `evaluate_ready` pre-normalizes and these are exported APIs now. Trimming
    // lives in normalizeReviewers() (bankai-core#577); a caller that wants it
    // calls that first, exactly as evaluate_ready does.
    const approvedAtHead: Review[] = [
      review({ author: "sasuke-bankai[bot]" }),
      review({ author: "tenma-bankai[bot]" }),
    ];

    expect(
      reviewsAllApprovedAtHead(BANKAI, approvedAtHead, "headsha", [" sasuke ", " tenma "]),
    ).toBe(false);

    // ... and unapprovedApprovers must name the SAME set, or the verdict and the
    // reason disagree about who the approvers even are -- BC-PR-#773's failure
    // mode approached from the other end.
    expect(
      unapprovedApprovers(BANKAI, approvedAtHead, "headsha", [" sasuke ", " tenma "]),
    ).toEqual([
      { reviewer: " sasuke ", reading: "current-head" },
      { reviewer: " tenma ", reading: "current-head" },
    ]);

    // Normalizing FIRST is the supported path, and restores the approval.
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        approvedAtHead,
        "headsha",
        normalizeReviewers(" sasuke , tenma "),
      ),
    ).toBe(true);
  });

  it("still DROPS empty names, exactly as `map(select(length > 0))` does -- an empty pattern matches every author", () => {
    // The half of the shell's idiom that is kept, and it is load-bearing: `""`
    // compiles to a regex matching every login, so a stray comma in
    // `--approvers` would otherwise satisfy the approve limb against any review
    // at all.
    expect(
      reviewsAllApprovedAtHead(BANKAI,
        [review({ author: "sasuke-bankai[bot]" })],
        "headsha",
        ["sasuke", ""],
      ),
    ).toBe(true);
    expect(
      unapprovedApprovers(BANKAI, [review({ author: "sasuke-bankai[bot]" })], "headsha", [
        "sasuke",
        "",
      ]),
    ).toEqual([]);
  });

  describe("CON-40 delivery-PR carve-out (bankai-core#720)", () => {
    const staleButApproved: Review[] = [
      ...DELIVERY_REVIEWS,
      review({
        author: "bisky-bankai[bot]",
        commitId: "opensha",
        submittedAt: "2026-08-25T02:43:00Z",
      }),
    ];

    it("sasuke and tenma pass under the delivery reading, on their `opened` pass", () => {
      expect(
        reviewsAllApprovedAtHead(BANKAI, staleButApproved, "headsha", ["sasuke", "tenma"], true),
      ).toBe(true);
    });

    it("... and fail without it -- the ordinary path is unchanged", () => {
      expect(
        reviewsAllApprovedAtHead(BANKAI, staleButApproved, "headsha", ["sasuke", "tenma"], false),
      ).toBe(false);
    });

    it("... while bisky is refused even WITH it -- the relaxation reaches the two reviewers CON-40 names and no others", () => {
      expect(
        reviewsAllApprovedAtHead(BANKAI,
          staleButApproved,
          "headsha",
          ["sasuke", "tenma", "bisky"],
          true,
        ),
      ).toBe(false);
    });

    it("a holistic pass that ended CHANGES_REQUESTED stays not-ready -- dropping `at head` must never drop `is an APPROVE`", () => {
      const changesRequested = DELIVERY_REVIEWS.map((entry): Review =>
        entry.author.includes("sasuke")
          ? { ...entry, state: "CHANGES_REQUESTED" }
          : entry,
      );

      expect(
        reviewsAllApprovedAtHead(BANKAI, changesRequested, "headsha", ["sasuke", "tenma"], true),
      ).toBe(false);
    });

    it("defaults DELIVERY_PR to false -- every pre-#720 caller is unchanged", () => {
      expect(
        reviewsAllApprovedAtHead(BANKAI,
          [review({ author: "sasuke-bankai[bot]", commitId: "opensha" })],
          "headsha",
          ["sasuke"],
        ),
      ).toBe(false);
    });

    it("ADDED: a delivery reviewer with NO review at all is still not approved -- the carve-out relocates the round, it does not waive it", () => {
      expect(reviewsAllApprovedAtHead(BANKAI, [], "headsha", ["sasuke", "tenma"], true)).toBe(
        false,
      );
    });
  });
});

// --- unapprovedApprovers -----------------------------------------------------

describe("unapprovedApprovers (BC-PR-#773 mis-blame)", () => {
  const mixed: Review[] = [
    review({
      author: "sasuke-bankai[bot]",
      state: "CHANGES_REQUESTED",
      commitId: "opensha",
      submittedAt: "2026-08-25T02:41:03Z",
    }),
    review({
      author: "tenma-bankai[bot]",
      commitId: "opensha",
      submittedAt: "2026-08-25T02:42:00Z",
    }),
    review({
      author: "bisky-bankai[bot]",
      commitId: "opensha",
      submittedAt: "2026-08-25T02:43:00Z",
    }),
  ];

  it("reports the READING applied per name under the delivery reading", () => {
    expect(unapprovedApprovers(BANKAI, mixed, "headsha", ["sasuke", "tenma", "bisky"], true)).toEqual(
      [
        { reviewer: "sasuke", reading: "con40-holistic-pass" },
        { reviewer: "bisky", reading: "current-head" },
      ],
    );
  });

  it("reports the at-head reading for everyone on the ordinary path", () => {
    expect(unapprovedApprovers(BANKAI, mixed, "headsha", ["sasuke", "tenma", "bisky"], false)).toEqual(
      [
        { reviewer: "sasuke", reading: "current-head" },
        { reviewer: "tenma", reading: "current-head" },
        { reviewer: "bisky", reading: "current-head" },
      ],
    );
  });

  it("names nobody when every approver approved at head, and agrees with the predicate that decides", () => {
    const approved: Review[] = [
      review({ author: "sasuke-bankai[bot]" }),
      review({ author: "tenma-bankai[bot]" }),
    ];

    expect(unapprovedApprovers(BANKAI, approved, "headsha", ["sasuke", "tenma"], false)).toEqual([]);
    expect(reviewsAllApprovedAtHead(BANKAI, approved, "headsha", ["sasuke", "tenma"], false)).toBe(
      true,
    );
  });

  it("names BISKY, not sasuke/tenma, when bisky is the only failing approver on a delivery PR", () => {
    // The mis-blame Bugbot caught: the verdict was right and the reason pointed
    // at the wrong reviewer, sending a reader to re-run the wrong thing.
    const state: Review[] = [
      ...DELIVERY_REVIEWS,
      review({
        author: "bisky-bankai[bot]",
        state: "CHANGES_REQUESTED",
        commitId: "headsha",
        submittedAt: "2026-08-25T02:43:00Z",
      }),
    ];

    expect(
      unapprovedApprovers(BANKAI, state, "headsha", ["sasuke", "tenma", "bisky"], true),
    ).toEqual([{ reviewer: "bisky", reading: "current-head" }]);
  });

  it("ADDED: it decides nothing -- an empty result and a true verdict always coincide", () => {
    const cases: readonly Review[][] = [[], DELIVERY_REVIEWS, mixed];
    for (const reviews of cases) {
      for (const delivery of [false, true]) {
        const named = unapprovedApprovers(BANKAI, reviews, "headsha", ["sasuke", "tenma"], delivery);
        const verdict = reviewsAllApprovedAtHead(BANKAI,
          reviews,
          "headsha",
          ["sasuke", "tenma"],
          delivery,
        );
        expect(named.length === 0).toBe(verdict);
      }
    }
  });
});

// --- pendingRounds -----------------------------------------------------------

describe("pendingRounds (CON-32b owed limb)", () => {
  it("names every reviewer owed a round when nothing has been posted (strict)", () => {
    const owed = pendingRounds(BANKAI, rounds(), "headsha", ["sasuke", "tenma", "copilot"], "strict");

    expect(owedNames(owed)).toEqual(["sasuke", "tenma", "copilot"]);
    expect(owed.every((entry): boolean => entry.reason === "no-round-at-head")).toBe(true);
  });

  it("under BOUNDED does not wait on a Copilot round nobody requested", () => {
    // 0 of 8 merged PRs sampled carried a Copilot round at their final head, so
    // `strict` holds every one of them not-ready indefinitely (bankai-core#570).
    const owed = pendingRounds(BANKAI, rounds(), "headsha", ["sasuke", "tenma", "copilot"], "bounded");

    expect(owedNames(owed)).toEqual(["sasuke", "tenma"]);
  });

  it("under BOUNDED still owes Copilot while its review request is PENDING -- the #564 shape", () => {
    // bounded is not "ignore Copilot": a pending request is the one footprint an
    // un-posted Copilot round has, and it is honoured under both policies.
    const owed = pendingRounds(BANKAI,
      rounds({
        reviewRequests: [request("Copilot")],
        reviews: [
          review({ author: "sasuke-bankai[bot]" }),
          review({ author: "tenma-bankai[bot]" }),
        ],
      }),
      "headsha",
      ["sasuke", "tenma", "copilot"],
      "bounded",
    );

    expect(owed).toEqual([
      { reviewer: "copilot", reason: "review-requested-not-yet-posted" },
    ]);
  });

  it("ADDED: a pending request is owed under STRICT too", () => {
    const owed = pendingRounds(BANKAI,
      rounds({ reviewRequests: [request("Copilot")] }),
      "headsha",
      ["copilot"],
      "strict",
    );

    expect(owed).toEqual([
      { reviewer: "copilot", reason: "review-requested-not-yet-posted" },
    ]);
  });

  it("ADDED: a request naming an UNCONFIGURED login (the human maintainer) is ignored -- the human is the gate, never a round the gate waits on", () => {
    const owed = pendingRounds(BANKAI,
      rounds({
        reviewRequests: [request("zheref")],
        reviews: [review({ author: "sasuke-bankai[bot]" })],
      }),
      "headsha",
      ["sasuke"],
      "bounded",
    );

    expect(owed).toEqual([]);
  });

  it("a COMPLETED non-SKIPPED 'bisky / review' check at head satisfies bisky's round without a posted review", () => {
    // Bisky posts a review only when it has findings; a clean run concludes its
    // check silently, so the check IS the round.
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [
          checkRun({ name: "bisky / review", conclusion: "SUCCESS", status: "COMPLETED" }),
        ],
        reviews: [
          review({ author: "sasuke-bankai[bot]", commitId: "h" }),
          review({ author: "tenma-bankai[bot]", commitId: "h" }),
          review({
            author: "copilot-pull-request-reviewer[bot]",
            state: "COMMENTED",
            commitId: "h",
          }),
        ],
      }),
      "h",
      ["sasuke", "tenma", "copilot", "bisky"],
      "strict",
    );

    expect(owed).toEqual([]);
  });

  it("#728: still credits a review check's SUCCESS after a newer cancellation", () => {
    const inputs = rounds({
      checks: [
        checkRun({ name: "bisky / review", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-08-22T10:00:00Z" }),
        checkRun({ name: "bisky / review", status: "COMPLETED", conclusion: "CANCELLED", startedAt: "2026-08-22T11:00:00Z" }),
      ],
    });

    expect(checksAllGreen(inputs.checks)).toBe(false);
    expect(pendingRounds(BANKAI, inputs, "h", ["bisky"], "strict")).toEqual([]);
    expect(roundsAtHead(BANKAI, inputs, "h", ["bisky"])).toEqual([{ reviewer: "bisky", via: "round-check" }]);
  });

  it("a still-running 'bisky / review' check does NOT satisfy bisky's round", () => {
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [
          checkRun({ name: "bisky / review", conclusion: null, status: "IN_PROGRESS" }),
        ],
      }),
      "h",
      ["bisky"],
      "strict",
    );

    expect(owed).toEqual([{ reviewer: "bisky", reason: "no-round-at-head" }]);
  });

  it("a SUPERSEDED non-SKIPPED bisky run must not satisfy the round when the LATEST is SKIPPED (bankai-core#577)", () => {
    // The reduction must happen BEFORE the round test. Reading the raw rollup
    // let an obsolete SUCCESS clear a reviewer whose latest run says otherwise.
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [
          checkRun({
            name: "bisky / review",
            conclusion: "SUCCESS",
            status: "COMPLETED",
            startedAt: "2026-08-22T10:00:00Z",
          }),
          checkRun({
            name: "bisky / review",
            conclusion: "SKIPPED",
            status: "COMPLETED",
            startedAt: "2026-08-22T11:00:00Z",
          }),
        ],
      }),
      "h",
      ["bisky"],
      "strict",
    );

    expect(owed).toEqual([{ reviewer: "bisky", reason: "no-round-at-head" }]);
  });

  it("a green 'sasuke / audit' check at head is NOT a substitute for Sasuke's review", () => {
    // The proxy-vs-evidence rule, and the shape KroApple#329 merged in.
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [
          checkRun({ name: "sasuke / audit", conclusion: "SUCCESS", status: "COMPLETED" }),
        ],
      }),
      "h",
      ["sasuke"],
      "strict",
    );

    expect(owed).toEqual([{ reviewer: "sasuke", reason: "no-round-at-head" }]);
  });

  it("tolerates a whitespace-padded reviewer list (bankai-core#577)", () => {
    const owed = pendingRounds(BANKAI,
      rounds({
        reviews: [
          review({ author: "sasuke-bankai[bot]", commitId: "h" }),
          review({ author: "tenma-bankai[bot]", commitId: "h" }),
        ],
      }),
      "h",
      [" sasuke ", "  tenma "],
      "strict",
    );

    expect(owed).toEqual([]);
  });

  it("ADDED: a COMPLETED, non-SKIPPED Cursor Bugbot check satisfies bugbot's round", () => {
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [
          checkRun({ name: "Cursor Bugbot", conclusion: "SUCCESS", status: "COMPLETED" }),
        ],
      }),
      "h",
      ["bugbot"],
      "strict",
    );

    expect(owed).toEqual([]);
  });

  it("ADDED: a SKIPPED Bugbot check does NOT satisfy the round -- accepting it would be a gate that can never clear", () => {
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [
          checkRun({ name: "Cursor Bugbot", conclusion: "SKIPPED", status: "COMPLETED" }),
        ],
      }),
      "h",
      ["bugbot"],
      "strict",
    );

    expect(owed).toEqual([{ reviewer: "bugbot", reason: "no-round-at-head" }]);
  });

  it("ADDED: a review at head in ANY state satisfies the owed limb -- a COMMENTED round IS a round", () => {
    // The owed limb asks whether the reviewer SHOWED UP; whether it approved is
    // the approve limb's question, one clause later.
    const owed = pendingRounds(BANKAI,
      rounds({ reviews: [review({ author: "sasuke-bankai[bot]", state: "COMMENTED" })] }),
      "headsha",
      ["sasuke"],
      "strict",
    );

    expect(owed).toEqual([]);
  });

  it("ADDED: a review on a SUPERSEDED commit does not satisfy the owed limb", () => {
    const owed = pendingRounds(BANKAI,
      rounds({ reviews: [review({ author: "sasuke-bankai[bot]", commitId: "oldsha" })] }),
      "headsha",
      ["sasuke"],
      "strict",
    );

    expect(owed).toEqual([{ reviewer: "sasuke", reason: "no-round-at-head" }]);
  });

  describe("BOUNDED ANY-HEAD limb (zheref/nen#214)", () => {
    it("under STRICT a round on a SUPERSEDED commit still owes -- unchanged old behaviour", () => {
      const owed = pendingRounds(BANKAI,
        rounds({ reviews: [review({ author: "sasuke-bankai[bot]", commitId: "oldsha" })] }),
        "headsha",
        ["sasuke"],
        "strict",
      );

      expect(owed).toEqual([{ reviewer: "sasuke", reason: "no-round-at-head" }]);
    });

    it("under BOUNDED a round posted at an EARLIER head satisfies the owed limb -- the fix-and-push shape #214 reports", () => {
      // Sasuke posted its round at the PR's FIRST head; the current head only
      // carries a remediation commit and nothing re-reviewed it. Under bounded
      // that no longer re-opens CON-32(b)'s owed limb -- whether the round's
      // findings were actually addressed is CON-32(d)'s job, a separate
      // conjunct in ../gates/ready.ts, not this predicate's.
      const owed = pendingRounds(BANKAI,
        rounds({ reviews: [review({ author: "sasuke-bankai[bot]", commitId: "oldsha" })] }),
        "headsha",
        ["sasuke"],
        "bounded",
      );

      expect(owed).toEqual([]);
    });

    it("under BOUNDED a PENDING (unsubmitted) record with no commit is NOT a posted round -- the limb still owes it", () => {
      // A review somebody started and never submitted carries state PENDING
      // and commitId null; counting it would satisfy CON-32(b) on a PR nobody
      // reviewed (Copilot review on zheref/nen#217).
      const owed = pendingRounds(BANKAI,
        rounds({ reviews: [review({ author: "sasuke-bankai[bot]", state: "PENDING", commitId: null })] }),
        "headsha",
        ["sasuke"],
        "bounded",
      );

      expect(owedNames(owed)).toEqual(["sasuke"]);
    });

    it("under BOUNDED a round is still owed when NONE was ever posted, at any head", () => {
      const owed = pendingRounds(BANKAI, rounds(), "headsha", ["sasuke"], "bounded");

      expect(owed).toEqual([{ reviewer: "sasuke", reason: "no-round-at-head" }]);
    });

    it("under BOUNDED a FRESH pending review request re-opens the owed limb even though an earlier round was posted", () => {
      // Limb (i) -- the pending-request test -- runs BEFORE the any-head
      // leniency and still wins: a new request is the one footprint that says
      // the round IS being re-asked for.
      const owed = pendingRounds(BANKAI,
        rounds({
          reviews: [review({ author: "sasuke-bankai[bot]", commitId: "oldsha" })],
          reviewRequests: [request("sasuke-bankai[bot]")],
        }),
        "headsha",
        ["sasuke"],
        "bounded",
      );

      expect(owed).toEqual([{ reviewer: "sasuke", reason: "review-requested-not-yet-posted" }]);
    });

    it("under BOUNDED a COMMENTED round at an earlier head still counts -- the owed limb asks only whether the reviewer showed up", () => {
      const owed = pendingRounds(BANKAI,
        rounds({
          reviews: [
            review({ author: "sasuke-bankai[bot]", state: "COMMENTED", commitId: "r1sha" }),
          ],
        }),
        "headsha",
        ["sasuke"],
        "bounded",
      );

      expect(owed).toEqual([]);
    });
  });

  it("ADDED: a legacy StatusContext named like a reviewer check cannot satisfy a round -- the rule reads .name alone", () => {
    // A commit status from an external CI system is not bisky's review job
    // concluding silently, however it is named.
    const owed = pendingRounds(BANKAI,
      rounds({
        checks: [statusContext({ context: "bisky / review", state: "SUCCESS" })],
      }),
      "h",
      ["bisky"],
      "strict",
    );

    expect(owed).toEqual([{ reviewer: "bisky", reason: "no-round-at-head" }]);
  });

  it("ADDED: an empty reviewer set owes nothing", () => {
    expect(pendingRounds(BANKAI, rounds(), "headsha", [], "strict")).toEqual([]);
  });

  describe("CON-40 delivery-PR carve-out (bankai-core#720)", () => {
    const deliveryInputs = (
      overrides: Partial<RoundInputs> = {},
    ): RoundInputs =>
      rounds({ checks: DELIVERY_CHECKS, reviews: DELIVERY_REVIEWS, ...overrides });

    it("a delivery PR one synchronize past `opened` owes nothing -- the abstain-green round counts", () => {
      expect(
        pendingRounds(BANKAI, deliveryInputs(), "headsha", ["sasuke", "tenma"], "bounded", true),
      ).toEqual([]);
    });

    it("the SAME state WITHOUT the delivery reading is still owed -- the carve-out fires on evidence, never on shape", () => {
      // STRICT, deliberately (zheref/nen#214 changed what BOUNDED alone
      // means): under `bounded`, a round posted at ANY head now satisfies the
      // ordinary owed limb regardless of `deliveryPr`, so this case's own
      // point -- that the CON-40 carve-out itself needs BOTH `deliveryPr` and
      // the flag, not just the flag -- has to be read under `strict`, the one
      // policy this predicate still applies the CURRENT-head rule under
      // unconditionally.
      const owed = pendingRounds(BANKAI,
        deliveryInputs(),
        "headsha",
        ["sasuke", "tenma"],
        "strict",
        false,
      );

      expect(owed).toEqual([
        { reviewer: "sasuke", reason: "no-round-at-head" },
        { reviewer: "tenma", reason: "no-round-at-head" },
      ]);
    });

    it("a delivery reviewer that NEVER posted its one holistic pass is still owed, distinctly (KP-PR-#460)", () => {
      // Tenma's `opened` pass was concurrency-cancelled by the synchronize that
      // followed it, so Tenma abstained green having never reviewed at all. An
      // abstain-green check cannot stand in for a review that never happened --
      // and Sasuke, who DID post, must clear.
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          reviews: DELIVERY_REVIEWS.filter(
            (entry): boolean => !entry.author.includes("tenma"),
          ),
        }),
        "headsha",
        ["sasuke", "tenma"],
        "bounded",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "tenma", reason: "delivery-holistic-pass-never-posted" },
      ]);
    });

    it("a delivery reviewer whose review check is SKIPPED at head is owed -- CON-40 requires a definitive pass, never a skip", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          checks: DELIVERY_CHECKS.map((entry): RollupEntry =>
            entry.kind === "check_run" && entry.name === "tenma / review"
              ? { ...entry, conclusion: "SKIPPED" }
              : entry,
          ),
        }),
        "headsha",
        ["sasuke", "tenma"],
        "bounded",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "tenma", reason: "delivery-no-definitive-success-review-check" },
      ]);
    });

    it("a green 'sasuke / probe / probe' does NOT satisfy sasuke's delivery round -- only the REVIEW job does", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          checks: DELIVERY_CHECKS.map((entry): RollupEntry =>
            entry.kind === "check_run" && entry.name === "sasuke / audit"
              ? { ...entry, name: "sasuke / probe / probe" }
              : entry,
          ),
        }),
        "headsha",
        ["sasuke", "tenma"],
        "bounded",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "sasuke", reason: "delivery-no-definitive-success-review-check" },
      ]);
    });

    it("ADDED: a NEUTRAL review check is not a definitive pass either", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          checks: [
            checkRun({ name: "sasuke / audit", conclusion: "NEUTRAL", status: "COMPLETED" }),
            checkRun({ name: "tenma / review", conclusion: "SUCCESS", status: "COMPLETED" }),
          ],
        }),
        "headsha",
        ["sasuke", "tenma"],
        "bounded",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "sasuke", reason: "delivery-no-definitive-success-review-check" },
      ]);
    });

    it("ADDED: an IN_PROGRESS review check is not a definitive pass either", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          checks: [
            checkRun({ name: "sasuke / audit", conclusion: "SUCCESS", status: "IN_PROGRESS" }),
            checkRun({ name: "tenma / review", conclusion: "SUCCESS", status: "COMPLETED" }),
          ],
        }),
        "headsha",
        ["sasuke", "tenma"],
        "bounded",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "sasuke", reason: "delivery-no-definitive-success-review-check" },
      ]);
    });

    it("ADDED: a delivery reviewer WITH a round at head clears by the ordinary path, never reaching the carve-out", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          checks: [],
          reviews: [
            review({ author: "sasuke-bankai[bot]" }),
            review({ author: "tenma-bankai[bot]" }),
          ],
        }),
        "headsha",
        ["sasuke", "tenma"],
        "bounded",
        true,
      );

      expect(owed).toEqual([]);
    });

    it("ADDED: the carve-out never reaches bisky or copilot, however green their checks are", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({
          checks: [
            ...DELIVERY_CHECKS,
            checkRun({ name: "bisky / review", conclusion: "SKIPPED", status: "COMPLETED" }),
          ],
        }),
        "headsha",
        ["bisky", "copilot"],
        "strict",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "bisky", reason: "no-round-at-head" },
        { reviewer: "copilot", reason: "no-round-at-head" },
      ]);
    });

    it("defaults DELIVERY_PR to false -- every pre-#720 caller is unchanged", () => {
      const owed = pendingRounds(BANKAI,
        rounds({
          checks: [
            checkRun({ name: "sasuke / audit", conclusion: "SUCCESS", status: "COMPLETED" }),
          ],
        }),
        "headsha",
        ["sasuke"],
        "bounded",
      );

      expect(owed).toEqual([{ reviewer: "sasuke", reason: "no-round-at-head" }]);
    });

    it("ADDED: a PENDING request still wins over the carve-out -- limb (i) is tested first", () => {
      const owed = pendingRounds(BANKAI,
        deliveryInputs({ reviewRequests: [request("sasuke-bankai")] }),
        "headsha",
        ["sasuke"],
        "bounded",
        true,
      );

      expect(owed).toEqual([
        { reviewer: "sasuke", reason: "review-requested-not-yet-posted" },
      ]);
    });
  });
});

// --- cancelledLatestReport (BC-IS-#737, bankai-core#698) ---------------------

describe("cancelledLatestReport (CON-32a reason taxonomy)", () => {
  it("splits a reduced rollup into cancelled vs failing name buckets", () => {
    expect(
      cancelledLatestReport([
        checkRun({ name: "kisuke / probe", conclusion: "CANCELLED" }),
        checkRun({ name: "sasuke / audit", conclusion: "FAILURE" }),
        checkRun({ name: "tenma / audit", conclusion: "SUCCESS" }),
      ]),
    ).toEqual({ cancelled: ["kisuke / probe"], failing: ["sasuke / audit"] });
  });

  it("does NOT bucket a still-running check as failing (bankai-core#727)", () => {
    // A CheckRun's LATEST run is IN_PROGRESS: no conclusion yet, and a CheckRun
    // never carries `.state` either, so the effective status is null -- which is
    // neither a failure nor a cancellation. Landing it in `failing` would send
    // the reader to FIX something that has not finished deciding.
    expect(
      cancelledLatestReport([
        checkRun({ name: "kisuke / probe", conclusion: "CANCELLED" }),
        checkRun({ name: "kisuke / build", conclusion: null, status: "IN_PROGRESS" }),
      ]),
    ).toEqual({ cancelled: ["kisuke / probe"], failing: [] });
  });

  it("ADDED: names an entry that named itself nothing, rather than dropping it", () => {
    // "One check is red" with no name at all sends the reader to the rollup to
    // guess which. The shell's `// "unnamed check"` exists for that, and a
    // dropped entry would under-report the finding.
    expect(cancelledLatestReport([checkRun({ conclusion: "FAILURE" })])).toEqual({
      cancelled: [],
      failing: ["unnamed check"],
    });
  });

  it("ADDED: buckets every terminal conclusion the allowlist names, and no other", () => {
    // The allowlist is the point (bankai-core#727 review): `failing` is not
    // "everything left over". QUEUED/WAITING and a NEUTRAL/SKIPPED green land in
    // neither bucket.
    const terminal = ["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"] as const;
    for (const conclusion of terminal) {
      expect(
        cancelledLatestReport([checkRun({ name: conclusion, conclusion })]).failing,
        conclusion,
      ).toEqual([conclusion]);
    }
    expect(
      cancelledLatestReport([
        checkRun({ name: "green", conclusion: "NEUTRAL" }),
        checkRun({ name: "skipped", conclusion: "SKIPPED" }),
        checkRun({ name: "queued", conclusion: null, status: "QUEUED" }),
      ]),
    ).toEqual({ cancelled: [], failing: [] });
  });

  it("ADDED: reads a legacy StatusContext's ERROR as failing and its PENDING as neither", () => {
    // A commit status carries its verdict in `.state`, and ERROR is that API's
    // terminal red. PENDING is a status not yet decided, exactly like a null
    // conclusion.
    expect(
      cancelledLatestReport([
        statusContext({ context: "external-ci", state: "ERROR" }),
        statusContext({ context: "external-pending", state: "PENDING" }),
      ]),
    ).toEqual({ cancelled: [], failing: ["external-ci"] });
  });
});

// --- isDeliveryPr (BC-IS-#737, CON-40 / bankai-core#720) ---------------------

describe("isDeliveryPr (CON-40 delivery-PR carve-out)", () => {
  const DELIVERY = {
    author: "app/roy-bankai",
    baseRef: "main",
    headRef: "integration/epic-193",
    defaultBranch: "main",
    labels: ["bankai:epic"],
  };

  it("accepts both of issue #106's login formats", () => {
    expect(isDeliveryPr(BANKAI, DELIVERY)).toBe(true);
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, author: "roy-bankai[bot]" })).toBe(true);
  });

  it("accepts the bankai:epic label as the head-ref fallback (BC-PR-#372)", () => {
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, headRef: "roy/epic-193-delivery" })).toBe(true);
  });

  it("accepts an integration/* head with NO labels at all", () => {
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, labels: [] })).toBe(true);
  });

  it("REFUSES the label alone on a non-Roy author — BC-PR-#372's security fix", () => {
    // The label is self-declared (CON-34, applied by Roy). Accepting it without
    // the author would let ANY actor attach `bankai:epic` to an ordinary PR and
    // permanently exempt its reviewers from a round at head.
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, author: "some-human", headRef: "x/y" })).toBe(false);
  });

  it("REFUSES a near-miss login — the match is anchored, never a substring", () => {
    for (const author of ["roy-bankai-evil", "app/roy-bankai-evil", "evilroy-bankai2", "notroy-bankai-x"]) {
      expect(isDeliveryPr(BANKAI, { ...DELIVERY, author }), author).toBe(false);
    }
  });

  it("REFUSES a non-default base — a child PR onto integration/* is not a delivery PR", () => {
    expect(
      isDeliveryPr(BANKAI, { ...DELIVERY, baseRef: "integration/epic-193", headRef: "roy/193-child" }),
    ).toBe(false);
  });

  it("REFUSES when any of the three REQUIRED fields is empty — absent evidence never widens a gate", () => {
    for (const field of ["author", "baseRef", "defaultBranch"] as const) {
      expect(isDeliveryPr(BANKAI, { ...DELIVERY, [field]: "" }), field).toBe(false);
    }
  });

  it("ADDED: an empty head ref AND no labels is false, but either one alone suffices", () => {
    // The fourth conjunct is a DISJUNCTION: neither of its two limbs is
    // individually required, and what it cannot do is pass on nothing.
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, headRef: "", labels: [] })).toBe(false);
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, headRef: "", labels: ["bankai:epic"] })).toBe(true);
    expect(isDeliveryPr(BANKAI, { ...DELIVERY, headRef: "integration/x", labels: [] })).toBe(true);
  });
});

// --- defaultReviewers (BC-IS-#737, bankai-core#577) -------------------------

describe("defaultReviewers (the DEFAULT production path)", () => {
  it("is the base three when no reviewer check is present at head", () => {
    expect(defaultReviewers(BANKAI, [checkRun({ name: "sasuke / audit", conclusion: "SUCCESS" })])).toEqual([
      "sasuke",
      "tenma",
      "copilot",
    ]);
  });

  it("enrols bisky on a present, non-SKIPPED `bisky / review` check", () => {
    expect(defaultReviewers(BANKAI, [checkRun({ name: "bisky / review", conclusion: "SUCCESS" })])).toEqual([
      "sasuke",
      "tenma",
      "copilot",
      "bisky",
    ]);
  });

  it("does NOT enrol bisky on a SKIPPED check — the job gated this PR out", () => {
    expect(defaultReviewers(BANKAI, [checkRun({ name: "bisky / review", conclusion: "SKIPPED" })])).toEqual([
      "sasuke",
      "tenma",
      "copilot",
    ]);
  });

  it("does NOT enrol bugbot on a SKIPPED check — enrolling it created an UNSATISFIABLE gate", () => {
    // Sasuke's high-severity finding on bankai-core#577: pendingRounds(BANKAI, ) accepts
    // only a COMPLETED, non-SKIPPED check as bugbot's round, so a SKIPPED Bugbot
    // check enrolled a reviewer that could never clear -- no review ever posts,
    // the check never un-skips, not-ready forever with no path out.
    expect(defaultReviewers(BANKAI, [checkRun({ name: "Cursor Bugbot", conclusion: "SKIPPED" })])).toEqual([
      "sasuke",
      "tenma",
      "copilot",
    ]);
    expect(defaultReviewers(BANKAI, [checkRun({ name: "Cursor Bugbot", conclusion: "SUCCESS" })])).toEqual([
      "sasuke",
      "tenma",
      "copilot",
      "bugbot",
    ]);
  });

  it("evaluates the LATEST run per name — a superseded non-SKIPPED run must not enrol", () => {
    expect(
      defaultReviewers(BANKAI, [
        checkRun({ name: "bisky / review", conclusion: "SUCCESS", startedAt: "2026-08-22T10:00:00Z" }),
        checkRun({ name: "bisky / review", conclusion: "SKIPPED", startedAt: "2026-08-22T11:00:00Z" }),
      ]),
    ).toEqual(["sasuke", "tenma", "copilot"]);
  });

  it("survives an empty rollup", () => {
    expect(defaultReviewers(BANKAI, [])).toEqual(["sasuke", "tenma", "copilot"]);
  });

  it("ADDED: bisky's pattern is ANCHORED — `bisky / probe / probe` must not enrol it", () => {
    // The probe is green on every PR whether or not the review ever ran, so a
    // prefix match would gate the PR on a check that says nothing about review.
    expect(defaultReviewers(BANKAI, [checkRun({ name: "bisky / probe / probe", conclusion: "SUCCESS" })])).toEqual([
      "sasuke",
      "tenma",
      "copilot",
    ]);
  });

  it("ADDED: bugbot's pattern is an UNANCHORED, case-insensitive substring", () => {
    // The Bugbot check's name varies with the installation, so the asymmetry
    // with bisky's anchored pattern is deliberate and carried across.
    for (const name of ["Cursor Bugbot", "bugbot", "BUGBOT / review"]) {
      expect(defaultReviewers(BANKAI, [checkRun({ name, conclusion: "SUCCESS" })]), name).toContain("bugbot");
    }
  });

  it("ADDED: a legacy StatusContext can never enrol a reviewer, however it is named", () => {
    // `.name // ""` alone -- an external CI system's commit status is not
    // bisky's or Bugbot's review job concluding silently.
    expect(
      defaultReviewers(BANKAI, [
        statusContext({ context: "bisky / review", state: "SUCCESS" }),
        statusContext({ context: "Cursor Bugbot", state: "SUCCESS" }),
      ]),
    ).toEqual(["sasuke", "tenma", "copilot"]);
  });
});

// =============================================================================
// NAMES ARE DATA (ADDED for zheref/nen#1; no counterpart in the original suite)
// =============================================================================
//
// Everything above this line runs against `BANKAI` -- a fixture repository whose
// `nen/gates.json` states exactly the identities the original wrote into its
// own source -- and passes UNCHANGED. That proves the refactor did not move the
// behaviour.
//
// It does NOT prove the second half of the claim. A predicate that still had a
// reviewer name written into it somewhere would also pass every case above,
// because every case above uses those names. So this section runs the SAME
// structural cases against `ALT`: a repository with different reviewer names,
// different logins, different check names, a different delivery author, a
// different delivery branch prefix and a different delivery label. Not one of
// its strings appears anywhere in the shipped tree.
//
// If any predicate carried a reviewer identity of its own, these would fail.

describe("names are data -- the same predicates against a different vocabulary", () => {
  it("matches a reviewer's login through the FILE's pattern", () => {
    expect(reviewerLoginPattern(ALT, "itachi").test("itachi-akatsuki[bot]")).toBe(true);
    expect(reviewerLoginPattern(ALT, "sentry").test("watchtower-app[bot]")).toBe(true);
    // A reviewer the ALT file does not declare falls through to its name AS
    // its login -- the WHOLE login, case-insensitively, optional `[bot]`
    // (zheref/nen#264). The original's unanchored reading is gone: a login
    // that merely CONTAINS the name is somebody else.
    expect(reviewerLoginPattern(ALT, "sasuke").test("SASUKE[bot]")).toBe(true);
    expect(reviewerLoginPattern(ALT, "sasuke").test("sasuke-bankai[bot]")).toBe(false);
    expect(reviewerLoginPattern(ALT, "sasuke").test("Not-Sasuke-Fan")).toBe(false);
    // ...but it does NOT inherit the other repository's identity: the bankai
    // fixture's `bugbot` matches `cursor`, and ALT declares no such reviewer.
    expect(reviewerLoginPattern(BANKAI, "bugbot").test("cursor[bot]")).toBe(true);
    expect(reviewerLoginPattern(ALT, "bugbot").test("cursor[bot]")).toBe(false);
  });

  it("resolves a reviewer's review check through the FILE's pattern", () => {
    const itachi = reviewerReviewCheckPattern(ALT, "itachi");
    expect(itachi?.test("itachi / inspect")).toBe(true);
    // ANCHORED, never a name prefix: a probe job is green on every PR whether
    // or not the review ever ran, so `^itachi / ` would clear a round on a
    // check that says nothing about review.
    expect(itachi?.test("itachi / probe / probe")).toBe(false);
    expect(reviewerReviewCheckPattern(ALT, "sasuke")).toBeNull();
    expect(reviewerReviewCheckPattern(BANKAI, "itachi")).toBeNull();
  });

  it("uses the FILE's default approver set", () => {
    expect(defaultApprovers(ALT)).toEqual(["itachi", "kisame"]);
    expect(defaultApprovers(BANKAI)).toEqual(["sasuke", "tenma"]);

    const approvals: Review[] = [
      review({ author: "itachi-akatsuki[bot]", commitId: "headsha" }),
      review({ author: "kisame-akatsuki[bot]", commitId: "headsha" }),
    ];
    expect(reviewsAllApprovedAtHead(ALT, approvals, "headsha")).toBe(true);
    // The same reviews against the OTHER repository's approver set: nobody it
    // names approved, so it is not approved there.
    expect(reviewsAllApprovedAtHead(BANKAI, approvals, "headsha")).toBe(false);
  });

  it("enrols reviewers from the FILE's base set plus its enrolment checks", () => {
    expect(defaultReviewers(ALT, [])).toEqual(["itachi", "kisame", "scribe"]);
    expect(
      defaultReviewers(ALT, [checkRun({ name: "sentry / sweep", conclusion: "SUCCESS" })]),
    ).toEqual(["itachi", "kisame", "scribe", "sentry"]);
    // ANCHORED and CASE-SENSITIVE, exactly as the file states -- the same
    // asymmetry the original hard-coded, now carried as data.
    expect(
      defaultReviewers(ALT, [checkRun({ name: "Sentry / Sweep", conclusion: "SUCCESS" })]),
    ).toEqual(["itachi", "kisame", "scribe"]);
    // The non-SKIPPED filter is not optional: enrolling on a skipped check
    // creates a gate that can never be satisfied (bankai-core#577).
    expect(
      defaultReviewers(ALT, [checkRun({ name: "sentry / sweep", conclusion: "SKIPPED" })]),
    ).toEqual(["itachi", "kisame", "scribe"]);
  });

  it("owes and clears rounds by the FILE's structural flags", () => {
    // The bounded-policy exemption follows the FLAG, not a name: `scribe` is
    // ALT's exempt reviewer and clears with no round, while `itachi` owes one.
    expect(
      owedNames(pendingRounds(ALT, rounds(), "headsha", ["scribe", "itachi"], "bounded")),
    ).toEqual(["itachi"]);
    // Under `strict` the exemption does not apply.
    expect(
      owedNames(pendingRounds(ALT, rounds(), "headsha", ["scribe"], "strict")),
    ).toEqual(["scribe"]);

    // A reviewer whose CHECK IS THE ROUND clears on a completed, non-skipped
    // check -- identified by the file's `round_check_pattern`.
    expect(
      owedNames(
        pendingRounds(
          ALT,
          rounds({
            checks: [
              checkRun({ name: "sentry / sweep", status: "COMPLETED", conclusion: "SUCCESS" }),
            ],
          }),
          "headsha",
          ["sentry"],
          "bounded",
        ),
      ),
    ).toEqual([]);
    // ...and the SAME shape of check leaves the round owed for a reviewer whose
    // review is the evidence and whose check is only a proxy.
    expect(
      owedNames(
        pendingRounds(
          ALT,
          rounds({
            checks: [
              checkRun({ name: "itachi / inspect", status: "COMPLETED", conclusion: "SUCCESS" }),
            ],
          }),
          "headsha",
          ["itachi"],
          "bounded",
        ),
      ),
    ).toEqual(["itachi"]);
  });

  it("applies the delivery carve-out by the FILE's convention", () => {
    const evidence = {
      author: "train-bot[bot]",
      baseRef: "main",
      headRef: "train/2-something",
      defaultBranch: "main",
      labels: [] as readonly string[],
    };
    expect(isDeliveryPr(ALT, evidence)).toBe(true);
    // The other repository's convention says no: different author, different
    // prefix, different label.
    expect(isDeliveryPr(BANKAI, evidence)).toBe(false);

    // The label limb, with a head ref that matches no prefix.
    expect(
      isDeliveryPr(ALT, { ...evidence, headRef: "fix/x", labels: ["akatsuki:migration"] }),
    ).toBe(true);
    expect(
      isDeliveryPr(ALT, { ...evidence, headRef: "fix/x", labels: ["bankai:epic"] }),
    ).toBe(false);

    // BC-PR-#372's security property survives the move to data: the author
    // pattern the file states is anchored, so a look-alike is refused.
    expect(isDeliveryPr(ALT, { ...evidence, author: "train-bot-evil" })).toBe(false);
    expect(isDeliveryPr(ALT, { ...evidence, author: "eviltrain-bot2" })).toBe(false);
  });

  it("reads the delivery holistic-pass carve-out off the FILE's flag", () => {
    const checks: RollupEntry[] = [
      checkRun({ name: "itachi / inspect", status: "COMPLETED", conclusion: "SUCCESS" }),
      checkRun({ name: "kisame / inspect", status: "COMPLETED", conclusion: "SUCCESS" }),
    ];
    const reviews: Review[] = [
      review({ author: "itachi-akatsuki[bot]", commitId: "opensha" }),
      review({ author: "kisame-akatsuki[bot]", commitId: "opensha" }),
    ];

    // On a delivery PR the one holistic pass plus a definitive green review
    // check satisfies both rounds, even though neither review is at head.
    expect(
      owedNames(
        pendingRounds(
          ALT,
          rounds({ checks, reviews }),
          "headsha",
          ["itachi", "kisame"],
          "bounded",
          true,
        ),
      ),
    ).toEqual([]);
    // Off a delivery PR under STRICT the ordinary at-head rule binds and both
    // owe a round. (zheref/nen#214: under `bounded` a round at ANY head now
    // satisfies the ordinary limb even off a delivery PR, so this half of the
    // case -- proving the carve-out needs `deliveryPr` and not just the flag
    // -- reads under `strict`, same as the equivalent BANKAI case above.)
    expect(
      owedNames(
        pendingRounds(
          ALT,
          rounds({ checks, reviews }),
          "headsha",
          ["itachi", "kisame"],
          "strict",
          false,
        ),
      ),
    ).toEqual(["itachi", "kisame"]);

    // The approval limb reads the same flag: their latest round is an APPROVE
    // cast on `opensha`, and the carve-out drops the at-head requirement.
    expect(
      reviewsAllApprovedAtHead(ALT, reviews, "headsha", ["itachi", "kisame"], true),
    ).toBe(true);
    expect(
      reviewsAllApprovedAtHead(ALT, reviews, "headsha", ["itachi", "kisame"], false),
    ).toBe(false);
    expect(
      unapprovedApprovers(ALT, reviews, "headsha", ["itachi", "kisame"], false).map(
        (entry): string => entry.reviewer,
      ),
    ).toEqual(["itachi", "kisame"]);
  });

  it("leaves the identity-FREE predicates identity-free", () => {
    // These take no identities and must not have grown any: each is a function
    // of a check rollup or a string alone.
    const entries: RollupEntry[] = [
      checkRun({ name: "anything", conclusion: "SUCCESS", startedAt: "2026-01-01T00:00:00Z" }),
      checkRun({ name: "anything", conclusion: "CANCELLED", startedAt: "2026-01-01T00:00:01Z" }),
    ];
    expect(latestChecks(entries).length).toBe(1);
    expect(checksAllGreen(entries)).toBe(false);
    expect(cancelledLatestReport(latestChecks(entries))).toEqual({
      cancelled: [],
      failing: [],
    });
    expect(excludeCheckRun(entries, null).length).toBe(2);
    expect(normalizeReviewers(" a , b ")).toEqual(["a", "b"]);
    expect(normalizeReviewerNames([" a ", ""])).toEqual(["a"]);
  });
});

// =============================================================================
// THE PARAMETERIZATION'S CONSERVATIVE DEFAULTS (added in review)
// =============================================================================
//
// The most important property of making the identities data, and the one that
// was previously carried only by a comment: a reviewer the FILE DOES NOT DECLARE
// must reproduce the original's `default:` world exactly, and every branch of
// that world is the SHUT direction. It matches its own login, has no review
// check, is not policy-exempt, gets no delivery carve-out, and has no check that
// can stand in for its round -- so it OWES one, under every policy, on every
// kind of pull request.
//
// This matters because an undeclared reviewer is reachable in production, not
// hypothetically: `--reviewers` takes names from a caller, and a repository can
// rename a reviewer in nen/gates.json without touching the caller that names
// it. The dangerous direction would be for that mismatch to CLEAR a round.

describe("an UNDECLARED reviewer owes a round, in every configuration", () => {
  const undeclared = "nobody-declares-this";

  it("owes a round under the bounded policy", () => {
    expect(
      pendingRounds(BANKAI, rounds(), "headsha", [undeclared], "bounded"),
    ).toEqual([{ reviewer: undeclared, reason: "no-round-at-head" }]);
  });

  it("owes a round under the strict policy", () => {
    expect(
      pendingRounds(BANKAI, rounds(), "headsha", [undeclared], "strict"),
    ).toEqual([{ reviewer: undeclared, reason: "no-round-at-head" }]);
  });

  it("owes a round on a DELIVERY pull request, even with a matching green check", () => {
    // The carve-out cannot be inherited by a name the file says nothing about.
    // A green check named after the reviewer is the most plausible way it might
    // have leaked in, so that is the case asserted.
    const checks: RollupEntry[] = [
      checkRun({
        name: `${undeclared} / audit`,
        status: "COMPLETED",
        conclusion: "SUCCESS",
      }),
      checkRun({
        name: `${undeclared} / review`,
        status: "COMPLETED",
        conclusion: "SUCCESS",
      }),
    ];
    expect(
      pendingRounds(BANKAI, rounds({ checks }), "headsha", [undeclared], "bounded", true),
    ).toEqual([{ reviewer: undeclared, reason: "no-round-at-head" }]);
  });

  it("is not policy-exempt, however the exempt reviewer is spelled", () => {
    // `boundedPolicyExempt` is a FLAG on a declared identity, never a guess from
    // a name. A caller naming something copilot-ish that the file does not
    // declare must still owe a round.
    expect(
      owedNames(pendingRounds(BANKAI, rounds(), "headsha", ["copilot-lookalike"], "bounded")),
    ).toEqual(["copilot-lookalike"]);
  });

  it("gets no review check, so nothing can satisfy it by check alone", () => {
    expect(reviewerReviewCheckPattern(BANKAI, undeclared)).toBeNull();
  });

  it("still matches its own login, exactly as the original's `default:` arm did", () => {
    // The fall-through is a REPRODUCTION, not a fallback: a review actually
    // posted by that login satisfies the round, which is what keeps an
    // undeclared reviewer usable rather than permanently blocking.
    expect(reviewerLoginPattern(BANKAI, undeclared).test(`${undeclared}[bot]`)).toBe(true);
    expect(
      pendingRounds(
        BANKAI,
        rounds({ reviews: [review({ author: `${undeclared}[bot]`, commitId: "headsha" })] }),
        "headsha",
        [undeclared],
        "bounded",
      ),
    ).toEqual([]);
  });
});

// =============================================================================
// THE APPROVE LIMB READS THE FILE'S login_pattern (added in review)
// =============================================================================
//
// MERGE-BLOCKING CORRECTION. `approverApproved` matched the approver by its NAME
// (`safePattern(name)`) rather than by the identity's declared `login_pattern`.
// The original defends that with "the approver set is only ever
// sasuke/tenma/bisky, each of which matches its own login" -- a statement about
// ONE repository's names, which stops being true the moment the names are data.
//
// The consequence is an UNSATISFIABLE gate plus a wrong reason, which is the
// BC-PR-#773 class exactly: `pendingRounds` clears the round through the
// declared pattern while the approve limb cannot see the approval, so no round
// is owed, the approval never registers, and `unapprovedApprovers` blames the
// reviewer who did nothing wrong.
describe("the approve limb matches through the FILE's login_pattern", () => {
  // ALT's `sentry` posts as `watchtower`/`sentry` and its `scribe` posts as
  // `scribe-reviewer` -- neither login is spelled like the reviewer's name,
  // which is the shape the original's assumption cannot survive.
  const reviews: Review[] = [
    review({ author: "watchtower-app[bot]", commitId: "headsha" }),
    review({ author: "scribe-reviewer[bot]", commitId: "headsha" }),
  ];

  it("sees an approval posted under a login that is NOT the reviewer's name", () => {
    expect(reviewsAllApprovedAtHead(ALT, reviews, "headsha", ["sentry", "scribe"])).toBe(true);
    expect(unapprovedApprovers(ALT, reviews, "headsha", ["sentry", "scribe"])).toEqual([]);
  });

  it("agrees with pendingRounds about who has posted -- the gate stays satisfiable", () => {
    // The property the defect broke: both limbs must read the SAME evidence. If
    // one clears the round and the other cannot see the approval, there is no
    // action a reviewer can take that makes the pull request ready.
    const owed = pendingRounds(ALT, rounds({ reviews }), "headsha", ["sentry", "scribe"], "strict");
    expect(owedNames(owed)).toEqual([]);
    expect(reviewsAllApprovedAtHead(ALT, reviews, "headsha", ["sentry", "scribe"])).toBe(true);
  });

  it("still refuses an approval from a login the pattern does not match", () => {
    // The fix widens nothing: a login the FILE does not associate with the
    // reviewer cannot approve on its behalf.
    const impostor: Review[] = [review({ author: "someone-else[bot]", commitId: "headsha" })];
    expect(reviewsAllApprovedAtHead(ALT, impostor, "headsha", ["sentry"])).toBe(false);
    expect(
      unapprovedApprovers(ALT, impostor, "headsha", ["sentry"]).map((e): string => e.reviewer),
    ).toEqual(["sentry"]);
  });

  it("keeps the CON-16 current-head rule -- a stale approval is not an approval", () => {
    const stale: Review[] = [review({ author: "watchtower-app[bot]", commitId: "oldsha" })];
    expect(reviewsAllApprovedAtHead(ALT, stale, "headsha", ["sentry"])).toBe(false);
  });

  it("falls through to the name for an UNDECLARED approver, as the original did", () => {
    const posted: Review[] = [review({ author: "stranger[bot]", commitId: "headsha" })];
    expect(reviewsAllApprovedAtHead(ALT, posted, "headsha", ["stranger"])).toBe(true);
    expect(reviewsAllApprovedAtHead(ALT, posted, "headsha", ["someone-absent"])).toBe(false);
  });
});

// --- roundQuorum (maintainer ruling 2026-09-29) --------------------------------
//
// "Copilot credits are exhausted. Expect Cursor instead. Let's make it canon on
// the repo so that we solve at least one round of reviews from both Copilot OR
// Cursor (or both) as applicable." The quorum counts members that HAVE a round
// through `reviewerRound` -- the same function `pendingRounds` clears a
// reviewer with -- so these cases prove each of that function's branches is
// reachable from the quorum, and that the two facts `pendingRounds` uses to
// decide who is OWED (enrolment, the bounded exemption) do not decide who HAS.
describe("roundQuorum (the `round_quorum` floor, ruling 2026-09-29)", () => {
  const RAW = JSON.parse(
    readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"),
  ) as Record<string, unknown>;
  const quorumOver = (anyOf: string[], minimum = 1): GateIdentities =>
    parseGateIdentities("/fixture/nen/gates.json", {
      ...RAW,
      round_quorum: { any_of: anyOf, minimum },
    });
  const COPILOT_OR_BUGBOT = quorumOver(["copilot", "bugbot"]);

  it("is null when the file declares no quorum -- the fixture as shipped", () => {
    expect(roundQuorum(BANKAI, rounds(), "headsha", "bounded")).toBeNull();
  });

  it("counts NOBODY when nothing was posted and no check attached, naming each member's state", () => {
    const result = roundQuorum(COPILOT_OR_BUGBOT, rounds(), "headsha", "bounded");
    expect(result).toEqual({
      anyOf: ["copilot", "bugbot"],
      minimum: 1,
      count: 0,
      met: false,
      members: [
        { reviewer: "copilot", round: null, reading: "any-head", requested: false, roundCheck: null },
        {
          reviewer: "bugbot",
          round: null,
          reading: "any-head",
          requested: false,
          roundCheck: { pattern: "bugbot", name: null, state: "absent", conclusion: null, from: null, sha: null },
        },
      ],
    });
  });

  it("counts a bounded_policy_exempt member's review at an EARLIER head -- exempt from being owed, not from having", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ reviews: [review({ author: "copilot-pull-request-reviewer[bot]", state: "COMMENTED", commitId: "oldsha" })] }),
      "headsha",
      "bounded",
    );
    expect(result?.met).toBe(true);
    expect(result?.members[0]).toMatchObject({ reviewer: "copilot", round: "review" });
  });

  it("counts a member that was never ENROLLED once it has posted -- the configured set does not bound the count", () => {
    // No Bugbot check at head, so defaultReviewers() would not enrol bugbot;
    // its review posted at an earlier head still counts toward the floor.
    const inputs = rounds({ reviews: [review({ author: "cursor[bot]", state: "COMMENTED", commitId: "oldsha" })] });
    expect(defaultReviewers(COPILOT_OR_BUGBOT, inputs.checks)).not.toContain("bugbot");
    const result = roundQuorum(COPILOT_OR_BUGBOT, inputs, "headsha", "bounded");
    expect(result?.members[1]).toMatchObject({ reviewer: "bugbot", round: "review" });
    expect(result?.count).toBe(1);
  });

  it("counts a round-check member whose check concluded SUCCESS at head, naming the check it found", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ checks: [checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" })] }),
      "headsha",
      "bounded",
    );
    expect(result?.met).toBe(true);
    expect(result?.members[1]).toMatchObject({
      round: "round-check",
      roundCheck: { pattern: "bugbot", name: "Cursor Bugbot", state: "completed", conclusion: "SUCCESS", from: "head" },
    });
  });

  it("C1: a NEUTRAL, FAILURE or CANCELLED run AT HEAD is NOT a round -- only SUCCESS is (zheref/nen#281)", () => {
    // Bugbot's NEUTRAL is "found N issues" OR "cancelled because a newer commit
    // was pushed"; findings always come with a review, which counts on its own.
    for (const conclusion of ["NEUTRAL", "FAILURE", "CANCELLED", "TIMED_OUT"] as const) {
      const inputs = rounds({ checks: [checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion })] });
      const result = roundQuorum(COPILOT_OR_BUGBOT, inputs, "headsha", "bounded");
      expect(result?.met, conclusion).toBe(false);
      expect(result?.members[1]).toMatchObject({
        round: null,
        roundCheck: { state: "unsuccessful", conclusion, from: "head", sha: "headsha" },
      });
      // ...and an ENROLLED round-check reviewer stays owed on it: it is
      // configured, and its run did not show a clean round.
      expect(pendingRounds(BANKAI, inputs, "headsha", ["bugbot"], "bounded"), conclusion).toEqual([
        { reviewer: "bugbot", reason: "no-round-at-head" },
      ]);
    }
  });

  it("C1: a NEUTRAL run WITH the review Bugbot posts for its findings counts -- through the review", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({
        checks: [checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "NEUTRAL" })],
        reviews: [review({ author: "cursor[bot]", state: "COMMENTED", commitId: "headsha" })],
      }),
      "headsha",
      "bounded",
    );
    expect(result?.members[1]?.round).toBe("review");
  });

  it("does NOT count an in-flight or SKIPPED round check, and says which", () => {
    const pending = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ checks: [checkRun({ name: "Cursor Bugbot", status: "IN_PROGRESS" })] }),
      "headsha",
      "bounded",
    );
    expect(pending?.met).toBe(false);
    expect(pending?.members[1]?.roundCheck).toMatchObject({ name: "Cursor Bugbot", state: "pending" });

    const skipped = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ checks: [checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SKIPPED" })] }),
      "headsha",
      "bounded",
    );
    expect(skipped?.met).toBe(false);
    expect(skipped?.members[1]?.roundCheck).toMatchObject({ name: "Cursor Bugbot", state: "skipped" });
  });

  it("reads the LATEST run per name: a rerun in flight supersedes an earlier completed run (bankai-core#577)", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({
        checks: [
          checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-09-29T10:00:00Z" }),
          checkRun({ name: "Cursor Bugbot", status: "IN_PROGRESS", startedAt: "2026-09-29T11:00:00Z" }),
        ],
      }),
      "headsha",
      "bounded",
    );
    expect(result?.met).toBe(false);
    expect(result?.members[1]?.roundCheck?.state).toBe("pending");
  });

  it("an unanchored pattern matching several names reports the most-advanced state", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({
        checks: [
          checkRun({ name: "Bugbot probe", status: "COMPLETED", conclusion: "SKIPPED" }),
          checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" }),
        ],
      }),
      "headsha",
      "bounded",
    );
    expect(result?.members[1]).toMatchObject({
      round: "round-check",
      roundCheck: { name: "Cursor Bugbot", state: "completed" },
    });
  });

  it("a legacy StatusContext can never be a round check, however it is spelled", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ checks: [statusContext({ context: "Cursor Bugbot", state: "SUCCESS" })] }),
      "headsha",
      "bounded",
    );
    expect(result?.met).toBe(false);
    expect(result?.members[1]?.roundCheck?.state).toBe("absent");
  });

  it("REPORTS a pending request and never counts it -- a request is not a round, and it does not un-have one", () => {
    const requestedOnly = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ reviewRequests: [request("Copilot")] }),
      "headsha",
      "bounded",
    );
    expect(requestedOnly?.members[0]).toMatchObject({ round: null, requested: true });
    expect(requestedOnly?.met).toBe(false);

    const requestedAfterARound = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({
        reviewRequests: [request("Copilot")],
        reviews: [review({ author: "copilot-pull-request-reviewer[bot]", state: "COMMENTED", commitId: "oldsha" })],
      }),
      "headsha",
      "bounded",
    );
    // Counted: the earlier round was had. Whether copilot is OWED again is
    // pendingRounds' limb (i), which this predicate does not replace.
    expect(requestedAfterARound?.members[0]).toMatchObject({ round: "review", requested: true });
    expect(requestedAfterARound?.met).toBe(true);
  });

  it("under STRICT only a review AT HEAD counts, and the member says it was judged at head", () => {
    const earlier = rounds({
      reviews: [review({ author: "copilot-pull-request-reviewer[bot]", state: "COMMENTED", commitId: "oldsha" })],
    });
    const strict = roundQuorum(COPILOT_OR_BUGBOT, earlier, "headsha", "strict");
    expect(strict?.met).toBe(false);
    expect(strict?.members[0]).toMatchObject({ round: null, reading: "current-head" });

    const atHead = rounds({
      reviews: [review({ author: "copilot-pull-request-reviewer[bot]", state: "COMMENTED", commitId: "headsha" })],
    });
    expect(roundQuorum(COPILOT_OR_BUGBOT, atHead, "headsha", "strict")?.met).toBe(true);
  });

  it("never counts a PENDING (unsubmitted) review under bounded (zheref/nen#217)", () => {
    const result = roundQuorum(
      COPILOT_OR_BUGBOT,
      rounds({ reviews: [review({ author: "cursor", state: "PENDING", commitId: null })] }),
      "headsha",
      "bounded",
    );
    expect(result?.met).toBe(false);
  });

  it("follows CON-40's reading for a delivery-holistic-pass member on a delivery PR", () => {
    const holistic = quorumOver(["sasuke", "copilot"]);
    // The KP-PR-#460 shape: holistic pass at `opensha`, abstain-green check at head.
    const ok = roundQuorum(
      holistic,
      rounds({ checks: DELIVERY_CHECKS, reviews: DELIVERY_REVIEWS }),
      "headsha",
      "bounded",
      true,
    );
    expect(ok?.members[0]).toMatchObject({ reviewer: "sasuke", round: "delivery-holistic-pass", reading: "current-head" });
    expect(ok?.met).toBe(true);

    // No definitive-SUCCESS review check at head: CON-40's round is not had.
    const noCheck = roundQuorum(
      holistic,
      rounds({ reviews: DELIVERY_REVIEWS }),
      "headsha",
      "bounded",
      true,
    );
    expect(noCheck?.members[0]?.round).toBeNull();
    expect(noCheck?.met).toBe(false);
  });

  it("minimum 2 requires two DIFFERENT members with a round", () => {
    const both = quorumOver(["copilot", "bugbot"], 2);
    const one = roundQuorum(
      both,
      rounds({ reviews: [review({ author: "cursor[bot]", state: "COMMENTED" })] }),
      "headsha",
      "bounded",
    );
    expect(one).toMatchObject({ count: 1, met: false });
    const two = roundQuorum(
      both,
      rounds({
        reviews: [
          review({ author: "cursor[bot]", state: "COMMENTED" }),
          review({ author: "copilot-pull-request-reviewer[bot]", state: "COMMENTED" }),
        ],
      }),
      "headsha",
      "bounded",
    );
    expect(two).toMatchObject({ count: 2, met: true });
  });

  it("leaves pendingRounds' verdict untouched -- the quorum is a separate question on the same inputs", () => {
    // The extraction of `reviewerRound` is behaviour-neutral: the whole ported
    // suite above still passes against it, and on a quorum-carrying identity
    // set pendingRounds answers exactly what it answers without one.
    const inputs = rounds({ reviewRequests: [request("Copilot")] });
    expect(pendingRounds(COPILOT_OR_BUGBOT, inputs, "headsha", ["copilot", "bugbot"], "bounded")).toEqual(
      pendingRounds(BANKAI, inputs, "headsha", ["copilot", "bugbot"], "bounded"),
    );
  });
});

// --- the BOUNDED earlier-head round-check limb (ruling 2026-09-29, option B) ---
//
// Not a new policy: zheref/nen#214's `bounded` reading, applied to a reviewer
// whose check IS its round. A completed, non-SKIPPED run on an EARLIER commit
// of this pull request is the same fact a review at an earlier head is -- the
// reviewer showed up for this PR -- so it counts under `bounded`, and under
// `strict` only the head counts, exactly as for a review.
describe("reviewerRound's bounded earlier-head round-check limb (option B, ruling 2026-09-29)", () => {
  const RAW = JSON.parse(
    readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"),
  ) as Record<string, unknown>;
  const QUORUM = parseGateIdentities("/fixture/nen/gates.json", {
    ...RAW,
    round_quorum: { any_of: ["copilot", "bugbot"], minimum: 1 },
  });
  const cleanEarlier = (fields: Partial<EarlierHeadCheck> = {}): EarlierHeadCheck => ({
    sha: "earliersha",
    name: "Cursor Bugbot",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    ...fields,
  });

  it("a clean run on an EARLIER head counts under BOUNDED -- for the quorum, reported with its head", () => {
    const result = roundQuorum(QUORUM, rounds({ earlierChecks: [cleanEarlier()] }), "headsha", "bounded");
    expect(result?.met).toBe(true);
    expect(result?.members[1]).toEqual({
      reviewer: "bugbot",
      round: "round-check-earlier-head",
      reading: "any-head",
      requested: false,
      roundCheck: {
        pattern: "bugbot",
        name: "Cursor Bugbot",
        state: "completed",
        conclusion: "SUCCESS",
        from: "earlier-head",
        sha: "earliersha",
      },
    });
  });

  it("...and clears a CONFIGURED round-check reviewer's owed round under BOUNDED, as an earlier review would", () => {
    const inputs = rounds({ earlierChecks: [cleanEarlier()] });
    expect(pendingRounds(BANKAI, inputs, "headsha", ["bugbot"], "bounded")).toEqual([]);
    expect(pendingRounds(BANKAI, rounds(), "headsha", ["bugbot"], "bounded")).toEqual([
      { reviewer: "bugbot", reason: "no-round-at-head" },
    ]);
  });

  it("does NOT count under STRICT: only the head counts there, exactly as for a review", () => {
    const inputs = rounds({ earlierChecks: [cleanEarlier()] });
    expect(roundQuorum(QUORUM, inputs, "headsha", "strict")?.met).toBe(false);
    expect(pendingRounds(BANKAI, inputs, "headsha", ["bugbot"], "strict")).toEqual([
      { reviewer: "bugbot", reason: "no-round-at-head" },
    ]);
  });

  it("does NOT count a SKIPPED, an unfinished, or a conclusion-less earlier run", () => {
    for (const earlier of [
      cleanEarlier({ conclusion: "SKIPPED" }),
      cleanEarlier({ status: "IN_PROGRESS", conclusion: null }),
      cleanEarlier({ status: "QUEUED", conclusion: null }),
      cleanEarlier({ conclusion: null }),
      cleanEarlier({ status: null }),
    ]) {
      expect(roundQuorum(QUORUM, rounds({ earlierChecks: [earlier] }), "headsha", "bounded")?.met).toBe(false);
      expect(pendingRounds(BANKAI, rounds({ earlierChecks: [earlier] }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
    }
  });

  it("C1: a CANCELLED run's NEUTRAL at an earlier head does NOT count -- zheref/nen#281's cc7a948", () => {
    // #281 had no review at all; its only Bugbot run, on cc7a948, concluded
    // NEUTRAL because the next push cancelled it. It is not a round.
    const cancelled = cleanEarlier({ sha: "cc7a948", conclusion: "NEUTRAL" });
    expect(roundQuorum(QUORUM, rounds({ earlierChecks: [cancelled] }), "headsha", "bounded")?.met).toBe(false);
    expect(pendingRounds(BANKAI, rounds({ earlierChecks: [cancelled] }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
  });

  it("C1: a FAILURE at an earlier head does not count either", () => {
    for (const conclusion of ["FAILURE", "CANCELLED", "TIMED_OUT"]) {
      expect(
        roundQuorum(QUORUM, rounds({ earlierChecks: [cleanEarlier({ conclusion })] }), "headsha", "bounded")?.met,
        conclusion,
      ).toBe(false);
    }
  });

  it("C1: a newer cancelled run does not hide an older SUCCESS the blob also carries", () => {
    const result = roundQuorum(
      QUORUM,
      rounds({
        earlierChecks: [
          cleanEarlier({ sha: "newer", conclusion: "NEUTRAL" }),
          cleanEarlier({ sha: "older", conclusion: "SUCCESS" }),
        ],
      }),
      "headsha",
      "bounded",
    );
    expect(result?.members[1]?.roundCheck).toMatchObject({ from: "earlier-head", sha: "older" });
  });

  it("never reads a run AT THE HEAD through the earlier limb, nor one with no sha", () => {
    expect(roundQuorum(QUORUM, rounds({ earlierChecks: [cleanEarlier({ sha: "headsha" })] }), "headsha", "bounded")?.met).toBe(false);
    expect(roundQuorum(QUORUM, rounds({ earlierChecks: [cleanEarlier({ sha: "" })] }), "headsha", "bounded")?.met).toBe(false);
  });

  it("does not count a run whose name the pattern does not match", () => {
    expect(
      roundQuorum(QUORUM, rounds({ earlierChecks: [cleanEarlier({ name: "ci / build" })] }), "headsha", "bounded")?.met,
    ).toBe(false);
  });

  it("a run IN FLIGHT at head supersedes history: an enrolled reviewer stays owed, and the member has no round", () => {
    const inputs = rounds({
      checks: [checkRun({ name: "Cursor Bugbot", status: "IN_PROGRESS" })],
      earlierChecks: [cleanEarlier()],
    });
    expect(pendingRounds(BANKAI, inputs, "headsha", ["bugbot"], "bounded")).toEqual([
      { reviewer: "bugbot", reason: "no-round-at-head" },
    ]);
    const member = roundQuorum(QUORUM, inputs, "headsha", "bounded")?.members[1];
    expect(member?.round).toBeNull();
    expect(member?.roundCheck).toMatchObject({ state: "pending", from: "head", sha: "headsha" });
  });

  it("a SKIPPED run at head does not erase an earlier completed one under BOUNDED", () => {
    const inputs = rounds({
      checks: [checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SKIPPED" })],
      earlierChecks: [cleanEarlier()],
    });
    expect(roundQuorum(QUORUM, inputs, "headsha", "bounded")?.members[1]).toMatchObject({
      round: "round-check-earlier-head",
      roundCheck: { from: "earlier-head", sha: "earliersha" },
    });
  });

  it("a completed run AT HEAD is reported as the head's, not history's, even with an earlier one present", () => {
    const inputs = rounds({
      checks: [checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS" })],
      earlierChecks: [cleanEarlier()],
    });
    expect(roundQuorum(QUORUM, inputs, "headsha", "bounded")?.members[1]).toMatchObject({
      round: "round-check",
      roundCheck: { from: "head", sha: "headsha", state: "completed" },
    });
  });

  it("enrolment still keys on the HEAD only: an earlier-head run enrols nobody", () => {
    // defaultReviewers() takes the head rollup and nothing else -- an earlier
    // run is evidence a reviewer SHOWED UP, not that it is configured NOW.
    expect(defaultReviewers(QUORUM, [])).toEqual(["sasuke", "tenma", "copilot"]);
  });

  it("a reviewer with no round_check_pattern is untouched by earlier runs of any name", () => {
    const inputs = rounds({ earlierChecks: [cleanEarlier({ name: "copilot" })] });
    expect(roundQuorum(QUORUM, inputs, "headsha", "bounded")?.members[0]?.round).toBeNull();
  });
});

describe("checkAdmissible / uncheckedChecks (zheref/nen#331)", () => {
  it("admits SUCCESS, NEUTRAL and SKIPPED one entry at a time, never a pending or red one", () => {
    expect(checkAdmissible(checkRun({ name: "a", conclusion: "SKIPPED" }))).toBe(true);
    expect(checkAdmissible(checkRun({ name: "a", conclusion: "NEUTRAL" }))).toBe(true);
    expect(checkAdmissible(checkRun({ name: "a", conclusion: "SUCCESS" }))).toBe(true);
    expect(checkAdmissible(checkRun({ name: "a", conclusion: "FAILURE" }))).toBe(false);
    expect(checkAdmissible(checkRun({ name: "a", status: "QUEUED", conclusion: null }))).toBe(false);
  });

  it("names the latest SKIPPED and NEUTRAL entries only, after the per-name reduction", () => {
    expect(
      uncheckedChecks([
        checkRun({ name: "a", conclusion: "SUCCESS" }),
        checkRun({ name: "b", conclusion: "NEUTRAL" }),
        checkRun({ name: "c", conclusion: "SKIPPED", startedAt: "2026-10-02T09:00:00Z" }),
        checkRun({ name: "c", conclusion: "SUCCESS", startedAt: "2026-10-02T10:00:00Z" }),
      ]),
    ).toEqual(["b (NEUTRAL)"]);
  });
});

// ADDED (zheref/nen#249): the declared-exclusion matcher. `*` is the only
// wildcard; every other character -- the brackets, quotes and commas an Actions
// matrix name carries -- is itself.
describe("checkExclusionMatches -- declared checks.excluded", () => {
  const glob = (name: string) =>
    ({ name, match: "glob", reason: "r", ruled: "2026-01-01", until: "u", untilDate: null }) as const;
  const exact = (name: string) => ({ ...glob(name), match: "exact" }) as const;
  const WINDOWS = 'check (Windows, ["self-hosted","Windows","X64"])';

  it("exact compares the whole label", () => {
    expect(checkExclusionMatches(exact(WINDOWS), WINDOWS)).toBe(true);
    expect(checkExclusionMatches(exact("check"), WINDOWS)).toBe(false);
    expect(checkExclusionMatches(exact("a*b"), "a*b")).toBe(true);
    expect(checkExclusionMatches(exact("a*b"), "axb")).toBe(false);
  });

  it("glob: '*' is any run, and brackets, '?' and quotes are literal", () => {
    expect(checkExclusionMatches(glob("check (Windows*"), WINDOWS)).toBe(true);
    expect(checkExclusionMatches(glob("*Windows*"), WINDOWS)).toBe(true);
    expect(checkExclusionMatches(glob('*["self-hosted"*'), WINDOWS)).toBe(true);
    expect(checkExclusionMatches(glob("check (Linux*"), WINDOWS)).toBe(false);
    expect(checkExclusionMatches(glob("[ab]"), "a")).toBe(false);
    expect(checkExclusionMatches(glob("[ab]"), "[ab]")).toBe(true);
    expect(checkExclusionMatches(glob("a?c"), "abc")).toBe(false);
    expect(checkExclusionMatches(glob("a*c"), "ac")).toBe(true);
    expect(checkExclusionMatches(glob("a*b*c"), "aXbYbZc")).toBe(true);
    expect(checkExclusionMatches(glob("a*b*c"), "aXbYbZ")).toBe(false);
  });

  it("a long adversarial label cannot hang the matcher", () => {
    const started = Date.now();
    expect(checkExclusionMatches(glob("*a*a*a*a*a*b"), "a".repeat(5000))).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("utcDay reads an ISO instant's UTC day and refuses an unreadable one", () => {
    expect(utcDay("2026-10-02T23:30:00-05:00")).toBe("2026-10-03");
    expect(utcDay("nope")).toBeNull();
  });
});

// ADDED (zheref/nen#361, ruling 2026-10-04 and its clarification): a met quorum
// excuses an UNAVAILABLE member's owed round, never one still in flight.
describe("quorumExcusedRounds", () => {
  const member = (
    reviewer: string,
    state: "absent" | "pending" | "unsuccessful" | "skipped" | null,
  ): QuorumMember => ({
    reviewer,
    round: null,
    reading: "any-head" as const,
    requested: false,
    roundCheck:
      state === null
        ? null
        : { pattern: "^x$", name: state === "absent" ? null : "x", state, conclusion: null, from: "head" as const, sha: null },
  });
  const quorum = (met: boolean, members: QuorumMember[]): QuorumResult => ({
    anyOf: members.map((m): string => m.reviewer),
    minimum: 1,
    count: met ? 1 : 0,
    met,
    members,
  });
  const owed = [
    { reviewer: "copilot", reason: "review-requested-not-yet-posted" as const },
    { reviewer: "bugbot", reason: "no-round-at-head" as const },
    { reviewer: "sasuke", reason: "no-round-at-head" as const },
  ];

  it("no quorum or an unmet one excuses nothing", () => {
    expect(quorumExcusedRounds(owed, null)).toEqual({ owed, excused: [] });
    expect(quorumExcusedRounds(owed, quorum(false, [member("copilot", null), member("bugbot", "absent")]))).toEqual({
      owed,
      excused: [],
    });
  });

  it("a met quorum excuses unavailable members (no run, or one completed without a round), never a non-member", () => {
    for (const state of ["absent", "unsuccessful", "skipped"] as const) {
      const split = quorumExcusedRounds(owed, quorum(true, [member("copilot", null), member("bugbot", state)]));
      expect(split.excused.map((r): string => r.reviewer), state).toEqual(["copilot", "bugbot"]);
      expect(split.owed.map((r): string => r.reviewer), state).toEqual(["sasuke"]);
    }
  });

  it("a member whose run at head is still IN FLIGHT stays owed", () => {
    const split = quorumExcusedRounds(owed, quorum(true, [member("copilot", null), member("bugbot", "pending")]));
    expect(split.excused.map((r): string => r.reviewer)).toEqual(["copilot"]);
    expect(split.owed.map((r): string => r.reviewer)).toEqual(["bugbot", "sasuke"]);
  });
});

// --- waitingCheckEntries (zheref/nen#224) ------------------------------------

describe("waitingCheckEntries -- the latest checks still waiting for a runner", () => {
  const run = (name: string, fields: Partial<CheckRun>): CheckRun => ({
    kind: "check_run",
    name,
    status: null,
    conclusion: null,
    startedAt: null,
    completedAt: null,
    detailsUrl: null,
    ...fields,
  });
  const status = (context: string, state: StatusContext["state"]): StatusContext => ({
    kind: "status_context",
    context,
    state,
    startedAt: null,
    completedAt: null,
    targetUrl: null,
  });

  it("keeps a waiting run and a pending status; drops a running run and every verdict", () => {
    const entries: RollupEntry[] = [
      run("queued", { status: "QUEUED" }),
      run("waiting", { status: "WAITING" }),
      run("pending", { status: "PENDING" }),
      run("requested", { status: "REQUESTED" }),
      run("running", { status: "IN_PROGRESS", startedAt: "2026-10-11T00:00:00Z" }),
      run("no-status", {}),
      run("green", { status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-10-11T00:00:00Z" }),
      status("external", "PENDING"),
      status("external-done", "SUCCESS"),
    ];
    expect(waitingCheckEntries(entries).map((entry) => rollupEntryLabel(entry))).toEqual([
      "external",
      "pending",
      "queued",
      "requested",
      "waiting",
    ]);
  });

  it("N1: selects on STATUS -- a QUEUED run GitHub stamped with a real startedAt is still waiting", () => {
    // GitHub sets `startedAt` on a queued Actions check run with no runner
    // (NN-PR-#217's job 105994605680; pytorch job 114520521176).
    const entries: RollupEntry[] = [
      run("check (Windows)", { status: "QUEUED", startedAt: "2026-09-19T21:04:11Z" }),
    ];
    expect(waitingCheckEntries(entries)).toHaveLength(1);
  });

  it("reads the LATEST run per name: a queued re-run of a green check is waiting (zheref/nen#317)", () => {
    const entries: RollupEntry[] = [
      run("build", { status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-10-11T00:00:00Z" }),
      run("build", { status: "QUEUED" }),
    ];
    expect(waitingCheckEntries(entries)).toHaveLength(1);
  });
});


describe("event lanes (#440)", () => {
  const identities = loadGateIdentities(EVENT_REPO);
  const laneReview = (lane: string, commitId = "headsha"): Review => review({ author: `${lane}[bot]`, commitId });
  const laneRun = (status: CheckRun["status"], conclusion: CheckRun["conclusion"] = null): CheckRun =>
    checkRun({ name: "lane-c / review", status, conclusion, startedAt: "2026-01-01T00:00:00Z" });
  const input = (checks: readonly RollupEntry[], reviews: readonly Review[] = []): RoundInputs => ({ checks, reviews, reviewRequests: [] });
  it.each(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING"] as const)("%s supersedes historical review and remains owed even with a met quorum", (status) => {
    const inputs = input([laneRun(status)], [laneReview("lane-a"), laneReview("lane-b"), laneReview("lane-c", "old")]);
    const quorum = roundQuorum(identities, inputs, "headsha", "bounded")!;
    expect(quorum).toMatchObject({ met: true, count: 2 });
    expect(quorum.members[2]).toMatchObject({ round: null, eventRun: { state: "in-flight" }, roundCheck: null });
    // Event quorum lanes bind without an entry in base_reviewers or --reviewers.
    const owed = pendingRounds(identities, inputs, "headsha", [], "bounded");
    expect(quorumExcusedRounds(owed, quorum)).toEqual({ owed: [{ reviewer: "lane-c", reason: "no-round-at-head", state: "in-flight" }], excused: [] });
  });
  it("SUCCESS alone is completed-without-review and only a met quorum excuses it", () => {
    const inputs = input([laneRun("COMPLETED", "SUCCESS")], [laneReview("lane-a")]);
    const owed = pendingRounds(identities, inputs, "headsha", [], "bounded");
    const quorum = roundQuorum(identities, inputs, "headsha", "bounded")!;
    expect(quorum).toMatchObject({ met: false, count: 1, minimum: 2 });
    expect(quorumExcusedRounds(owed, quorum).excused).toEqual([]);
    expect(owed).toContainEqual({ reviewer: "lane-c", reason: "no-round-at-head", state: "completed-without-review" });
    const metInputs = input(inputs.checks, [...inputs.reviews, laneReview("lane-b")]);
    const met = roundQuorum(identities, metInputs, "headsha", "bounded")!;
    expect(quorumExcusedRounds(pendingRounds(identities, metInputs, "headsha", [], "bounded"), met).excused).toHaveLength(1);
  });
  it("a submitted formal review is the round; PENDING and previous-head strict reviews are not", () => {
    for (const reviews of [[{ ...laneReview("lane-c"), state: "PENDING" as const }], [laneReview("lane-c", "old")]]) {
      expect(roundQuorum(identities, input([laneRun("COMPLETED", "SUCCESS")], reviews), "headsha", "strict")?.members[2]?.eventRun?.state).toBe("completed-without-review");
    }
    expect(roundQuorum(identities, input([laneRun("COMPLETED", "SUCCESS")], [laneReview("lane-c")]), "headsha", "strict")?.members[2]?.round).toBe("review");
  });
  it("uses the latest run and refuses a StatusContext as event-run evidence", () => {
    const checks = [laneRun("COMPLETED", "SUCCESS"), checkRun({ name: "lane-c / review", status: "QUEUED" }), statusContext({ context: "lane-b / review", state: "SUCCESS" })];
    const quorum = roundQuorum(identities, input(checks), "headsha", "bounded")!;
    expect(quorum.members[2]?.eventRun?.state).toBe("in-flight");
    expect(quorum.members[1]?.eventRun?.state).toBe("no-run");
  });
});

describe("event delivery holistic rounds (F440-1)", () => {
  const raw = JSON.parse(readFileSync(join(EVENT_REPO, "nen/gates.json"), "utf8")) as { reviewers: Record<string, unknown>[] };
  const identities = parseGateIdentities("event-delivery/nen/gates.json", {
    ...raw,
    reviewers: raw.reviewers.map((identity) => identity.name === "lane-c" ? { ...identity, delivery_holistic_pass: true } : identity),
  });
  const historical = rounds({ reviews: [review({ author: "lane-a[bot]" }), review({ author: "lane-c[bot]", commitId: "opensha" })] });

  it("F440-1: an old holistic review without a current check remains owed and cannot meet the quorum", () => {
    expect.soft(pendingRounds(identities, historical, "headsha", [], "bounded", true)).toContainEqual({
      reviewer: "lane-c", reason: "delivery-no-definitive-success-review-check", state: "no-run",
    });
    expect.soft(reviewerRoundFacts(identities, historical, "headsha", ["lane-c"], "bounded", true)[0]).toMatchObject({ posted: 1, round: null });
    const quorum = roundQuorum(identities, historical, "headsha", "bounded", true)!;
    expect.soft(quorum).toMatchObject({ count: 1, minimum: 2, met: false });
    expect.soft(quorum.members[2]).toMatchObject({ round: null, reading: "current-head", eventRun: { state: "no-run" } });
  });
  it.each(["NEUTRAL", "SKIPPED", "FAILURE"] as const)("a terminal %s cannot substitute for the delivery SUCCESS", (conclusion) => {
    const inputs = { ...historical, checks: [checkRun({ name: "lane-c / review", status: "COMPLETED", conclusion })] };
    expect(pendingRounds(identities, inputs, "headsha", [], "bounded", true)).toContainEqual({ reviewer: "lane-c", reason: "delivery-no-definitive-success-review-check", state: "completed-without-review" });
    expect(roundQuorum(identities, inputs, "headsha", "bounded", true)).toMatchObject({ count: 1, met: false });
  });
  it.each(["bounded", "strict"] as const)("%s accepts a current formal review or the historical holistic pass plus current SUCCESS, with truthful via", (policy) => {
    const atHead = { ...historical, reviews: [...historical.reviews, review({ author: "lane-c[bot]" })] };
    expect(roundQuorum(identities, atHead, "headsha", policy, true)?.members[2]).toMatchObject({ round: "review", eventRun: { state: "posted" } });
    const abstain = { ...historical, checks: [checkRun({ name: "lane-c / review", status: "COMPLETED", conclusion: "SUCCESS" })] };
    expect(pendingRounds(identities, abstain, "headsha", [], policy, true).some((entry) => entry.reviewer === "lane-c")).toBe(false);
    expect(reviewerRoundFacts(identities, abstain, "headsha", ["lane-c"], policy, true)[0]).toMatchObject({ posted: 1, round: "delivery-holistic-pass" });
    expect(roundQuorum(identities, abstain, "headsha", policy, true)?.members[2]).toMatchObject({ round: "delivery-holistic-pass", reading: "current-head", eventRun: { state: "posted" } });
  });
  it.each([{ reviews: [] }, { reviews: [review({ author: "lane-c[bot]", state: "PENDING", commitId: "opensha" })] }, { reviews: [review({ author: "lane-c[bot]", state: "PENDING" })] }])("SUCCESS without a submitted holistic review never creates a round (%j)", ({ reviews }) => {
    const inputs = rounds({ reviews, checks: [checkRun({ name: "lane-c / review", status: "COMPLETED", conclusion: "SUCCESS" })] });
    expect(pendingRounds(identities, inputs, "headsha", [], "bounded", true)).toContainEqual({ reviewer: "lane-c", reason: "delivery-holistic-pass-never-posted", state: "completed-without-review" });
    expect(reviewerRoundFacts(identities, inputs, "headsha", ["lane-c"], "bounded", true)[0]).toMatchObject({ posted: 0, round: null });
    expect(roundQuorum(identities, inputs, "headsha", "bounded", true)?.members[2]).toMatchObject({ round: null, eventRun: { state: "completed-without-review" } });
  });
  it("keeps ordinary bounded any-head leniency off a delivery PR, and strict still requires the current head", () => {
    expect(pendingRounds(identities, historical, "headsha", [], "bounded", false).some((entry) => entry.reviewer === "lane-c")).toBe(false);
    expect(roundQuorum(identities, historical, "headsha", "bounded", false)?.members[2]).toMatchObject({ round: "review", reading: "any-head", eventRun: { state: "posted" } });
    expect(pendingRounds(identities, historical, "headsha", [], "strict", false)).toContainEqual({ reviewer: "lane-c", reason: "no-round-at-head", state: "no-run" });
    expect(roundQuorum(identities, historical, "headsha", "strict", false)?.members[2]).toMatchObject({ round: null, reading: "current-head", eventRun: { state: "no-run" } });
  });
});


it("#440: a fresh event run at the same head supersedes that head's earlier posted review", () => {
  const identities = loadGateIdentities(EVENT_REPO);
  const inputs: RoundInputs = {
    checks: [checkRun({ name: "lane-a / review", status: "IN_PROGRESS" })],
    reviews: [review({ author: "lane-a[bot]", commitId: "headsha" })], reviewRequests: [],
  };
  expect(roundQuorum(identities, inputs, "headsha", "bounded")?.members[0]).toMatchObject({ round: null, eventRun: { state: "in-flight" } });
});


describe("readiness placeholder admission (#532)", () => {
  const title = "readiness undetermined — the verdict step did not report";
  it.each(["SUCCESS", "NEUTRAL", "SKIPPED"] as const)("never admits a %s placeholder beside a real success", (conclusion) => {
    const placeholder = checkRun({ name: "readiness", title, conclusion });
    expect(checkAdmissible(placeholder)).toBe(false);
    expect(checksAllGreen([checkRun({ name: "build", conclusion: "SUCCESS" }), placeholder])).toBe(false);
  });
  it("recognises the observed message carried as a check name in an older blob", () => {
    expect(checksAllGreen([checkRun({ name: title, conclusion: "SUCCESS" })])).toBe(false);
  });
  it("lets a later genuine verdict supersede an earlier placeholder of the same name", () => {
    expect(checksAllGreen([
      checkRun({ name: "readiness", title, conclusion: "SUCCESS", startedAt: "2026-10-25T01:00:00Z" }),
      checkRun({ name: "readiness", title: "ready", conclusion: "SUCCESS", startedAt: "2026-10-25T02:00:00Z" }),
    ])).toBe(true);
  });
});

// --- zheref/nen#546: the round check's PRODUCER, not only its name ----------
//
// The four documented fixtures of AC-6, each proving acceptance or refusal:
// CORRECT producer (a round), WRONG producer (owed, mismatch explained),
// MISSING evidence (owed, unverified), and SAME-NAME IMPERSONATION (a pull
// request's own workflow job named like the reviewer's check: owed). Plus
// the earlier-head and in-flight limbs (AC-4), the run binding of hanten
// round 1 (F1 jobs, F2 pull request), the producer-scoped reduction (N2) and
// the unconstrained file's unchanged reading (AC-5).
describe("round_check_producer -- a name alone is never identity (zheref/nen#546)", () => {
  const RAW = JSON.parse(
    readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"),
  ) as { reviewers: Record<string, unknown>[] } & Record<string, unknown>;
  const withProducer = (producer: unknown, extra: Record<string, unknown> = {}): GateIdentities =>
    parseGateIdentities("/fixture/nen/gates.json", {
      ...RAW,
      ...extra,
      reviewers: RAW.reviewers.map((reviewer): Record<string, unknown> =>
        reviewer["name"] === "bugbot" ? { ...reviewer, round_check_producer: producer } : reviewer,
      ),
    });
  const APP = withProducer({ app: { slug: "cursor", id: 1210556 } });
  const APP_QUORUM = withProducer({ app: { slug: "cursor", id: 1210556 } }, { round_quorum: { any_of: ["copilot", "bugbot"], minimum: 1 } });
  const WORKFLOW = withProducer({
    workflow: { path: ".github/workflows/bugbot.yml", repository: "zheref/nen", events: ["workflow_run"] },
  });
  const success = (fields: Partial<Omit<CheckRun, "kind">> = {}): CheckRun =>
    checkRun({ name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS", ...fields });
  const cursorRun = success({ appSlug: "cursor", appId: 1210556, checkSuiteId: 11 });
  const impostor = success({ appSlug: "github-actions", appId: 15368, checkSuiteId: 22, databaseId: 2201 });
  const PR = { number: 7, baseRef: "main" };
  const trustedWorkflow: WorkflowRunEvidence = {
    checkSuiteId: 33,
    runId: 3300,
    path: ".github/workflows/bugbot.yml",
    repository: "zheref/nen",
    event: "workflow_run",
    pullRequests: [PR],
    jobIds: [3301],
  };
  const trusted = success({ appSlug: "github-actions", appId: 15368, checkSuiteId: 33, databaseId: 3301 });
  const wf = (overrides: Partial<RoundInputs>): RoundInputs => rounds({ pullRequest: PR, workflowRuns: [trustedWorkflow], ...overrides });

  it("CORRECT producer: a SUCCESS from the declared App at head is the round (AC-2)", () => {
    expect(pendingRounds(APP, rounds({ checks: [cursorRun] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
    expect(pendingRounds(APP, rounds({ checks: [cursorRun] }), "headsha", ["bugbot"], "strict")).toEqual([]);
  });

  it("WRONG producer: the same name from another App does not satisfy the round, and says why (AC-1)", () => {
    const owed = pendingRounds(APP, rounds({ checks: [impostor] }), "headsha", ["bugbot"], "bounded");
    expect(owed).toEqual([
      {
        reviewer: "bugbot",
        reason: "round-check-producer-mismatch",
        producer: "'Cursor Bugbot' at head produced by app 'github-actions', not app 'cursor' (id 1210556)",
      },
    ]);
  });

  it("WRONG producer: the right slug with a different App id is a mismatch too", () => {
    const owed = pendingRounds(APP, rounds({ checks: [success({ appSlug: "cursor", appId: 7 })] }), "headsha", ["bugbot"], "bounded");
    expect(owed[0]).toMatchObject({ reason: "round-check-producer-mismatch" });
    expect(owed[0]?.producer).toContain("with id 7");
  });

  it("MISSING evidence: a SUCCESS whose App was not read stays owed, unverified -- never accepted by name (AC-3)", () => {
    for (const run of [success(), success({ appSlug: "cursor" })]) {
      const owed = pendingRounds(APP, rounds({ checks: [run] }), "headsha", ["bugbot"], "bounded");
      expect(owed).toHaveLength(1);
      expect(owed[0]).toMatchObject({ reviewer: "bugbot", reason: "round-check-producer-unverified" });
    }
  });

  it("SAME-NAME IMPERSONATION: a pull request's own workflow job named like the check is not the workflow producer", () => {
    // The pull request adds a job called `Cursor Bugbot` to a workflow it
    // controls: GitHub Actions made it, from the pull request's own event.
    const prWorkflow: WorkflowRunEvidence = { ...trustedWorkflow, checkSuiteId: 22, runId: 2200, event: "pull_request", jobIds: [2201] };
    const owed = pendingRounds(WORKFLOW, wf({ checks: [impostor], workflowRuns: [prWorkflow] }), "headsha", ["bugbot"], "bounded");
    expect(owed).toEqual([
      {
        reviewer: "bugbot",
        reason: "round-check-producer-mismatch",
        producer:
          "'Cursor Bugbot' at head produced by zheref/nen/.github/workflows/bugbot.yml on 'pull_request', not workflow zheref/nen/.github/workflows/bugbot.yml on workflow_run",
      },
    ]);
    const otherFile = { ...prWorkflow, path: ".github/workflows/evil.yml", event: "workflow_run" };
    expect(pendingRounds(WORKFLOW, wf({ checks: [impostor], workflowRuns: [otherFile] }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-mismatch",
    });
    // A third-party App's check of that name is not a workflow run at all.
    expect(pendingRounds(WORKFLOW, wf({ checks: [cursorRun] }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-mismatch",
    });
  });

  it("CORRECT workflow producer: the declared file, repository, event, pull request and job at head is the round; an unread run is unverified", () => {
    expect(pendingRounds(WORKFLOW, wf({ checks: [trusted] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
    expect(pendingRounds(WORKFLOW, rounds({ checks: [trusted], pullRequest: PR }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-unverified",
    });
    expect(pendingRounds(WORKFLOW, wf({ checks: [success({ appSlug: "github-actions" })] }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-unverified",
    });
  });

  it("F1: a check a token wrote into the trusted run's suite is no job of that run -- a mismatch, not the round", () => {
    const written = success({ appSlug: "github-actions", appId: 15368, checkSuiteId: 33, databaseId: 9999 });
    const owed = pendingRounds(WORKFLOW, wf({ checks: [written] }), "headsha", ["bugbot"], "bounded");
    expect(owed).toHaveLength(1);
    // The jobs were read in full and exclude it: a known other producer (N9).
    expect(owed[0]).toMatchObject({ reason: "round-check-producer-mismatch" });
    expect(owed[0]?.producer).toContain("check run 9999 is not a job of run 3300");
    // Jobs unread is unverified too.
    expect(pendingRounds(WORKFLOW, wf({ checks: [trusted], workflowRuns: [{ ...trustedWorkflow, jobIds: null }] }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-unverified",
    });
  });

  it("F2: a trusted-file run of ANOTHER pull request on the same head (a scratch base) is not this pull request's round", () => {
    const scratch: WorkflowRunEvidence = { ...trustedWorkflow, pullRequests: [{ number: 8, baseRef: "scratch" }] };
    const owed = pendingRounds(WORKFLOW, wf({ checks: [trusted], workflowRuns: [scratch] }), "headsha", ["bugbot"], "bounded");
    expect(owed[0]).toMatchObject({ reason: "round-check-producer-unverified" });
    expect(owed[0]?.producer).toContain("does not name pull request #7 onto 'main'");
    // Same number, another base (a retargeted twin): still not this one.
    const otherBase: WorkflowRunEvidence = { ...trustedWorkflow, pullRequests: [{ number: 7, baseRef: "scratch" }] };
    expect(pendingRounds(WORKFLOW, wf({ checks: [trusted], workflowRuns: [otherBase] }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
    // A fork's run names no pull request: fails closed.
    expect(pendingRounds(WORKFLOW, wf({ checks: [trusted], workflowRuns: [{ ...trustedWorkflow, pullRequests: [] }] }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
    // The judged pull request unknown: unverified.
    expect(pendingRounds(WORKFLOW, wf({ checks: [trusted], pullRequest: null }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
  });

  it("UNCONSTRAINED (AC-5): a file with no producer reads exactly as before -- the name and SUCCESS alone", () => {
    for (const run of [impostor, cursorRun, success()]) {
      expect(pendingRounds(BANKAI, rounds({ checks: [run] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
    }
    expect(BANKAI.reviewer("bugbot")?.roundCheckProducer).toBeNull();
  });

  it("EARLIER HEAD (AC-4): bounded counts the declared producer's earlier run, never another's, never an unread one", () => {
    const earlier = (fields: Partial<EarlierHeadCheck> = {}): EarlierHeadCheck => ({
      sha: "earliersha",
      name: "Cursor Bugbot",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      ...fields,
    });
    const right = earlier({ appSlug: "cursor", appId: 1210556 });
    expect(pendingRounds(APP, rounds({ earlierChecks: [right] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
    expect(pendingRounds(APP, rounds({ earlierChecks: [earlier({ appSlug: "github-actions" })] }), "headsha", ["bugbot"], "bounded")).toEqual([
      {
        reviewer: "bugbot",
        reason: "round-check-producer-mismatch",
        producer: "'Cursor Bugbot' at earlier head earlier produced by app 'github-actions', not app 'cursor' (id 1210556)",
      },
    ]);
    expect(pendingRounds(APP, rounds({ earlierChecks: [earlier()] }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-unverified",
    });
    // An impersonating run listed FIRST cannot hide the reviewer's own.
    expect(
      pendingRounds(APP, rounds({ earlierChecks: [earlier({ sha: "newer", appSlug: "github-actions" }), right] }), "headsha", ["bugbot"], "bounded"),
    ).toEqual([]);
    // STRICT is untouched: no earlier run counts, whatever its producer.
    expect(pendingRounds(APP, rounds({ earlierChecks: [right] }), "headsha", ["bugbot"], "strict")).toEqual([
      { reviewer: "bugbot", reason: "no-round-at-head" },
    ]);
    // A workflow producer's earlier run needs its run, its pull request and its job.
    const wfEarlier = earlier({ appSlug: "github-actions", checkSuiteId: 33, checkRunId: 3301 });
    expect(pendingRounds(WORKFLOW, wf({ earlierChecks: [wfEarlier] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
    expect(pendingRounds(WORKFLOW, rounds({ earlierChecks: [wfEarlier], pullRequest: PR }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-unverified",
    });
    expect(pendingRounds(WORKFLOW, wf({ earlierChecks: [{ ...wfEarlier, checkRunId: 9999 }] }), "headsha", ["bugbot"], "bounded")[0]).toMatchObject({
      reason: "round-check-producer-mismatch",
    });
  });

  it("IN FLIGHT (AC-4): the declared producer's run in flight still supersedes history; a known impostor's does not", () => {
    const right: EarlierHeadCheck = { sha: "earliersha", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS", appSlug: "cursor", appId: 1210556 };
    const inFlight = (fields: Partial<Omit<CheckRun, "kind">>): CheckRun =>
      checkRun({ name: "Cursor Bugbot", status: "IN_PROGRESS", conclusion: null, startedAt: "2026-10-26T00:00:00Z", ...fields });
    // The reviewer's own run is in flight: owed, exactly as before.
    expect(pendingRounds(APP, rounds({ checks: [inFlight({ appSlug: "cursor", appId: 1210556 })], earlierChecks: [right] }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
    // A run whose producer is unread may be the reviewer's: still owed.
    expect(pendingRounds(APP, rounds({ checks: [inFlight({})], earlierChecks: [right] }), "headsha", ["bugbot"], "bounded")).toHaveLength(1);
    // A run KNOWN to be another producer's is not the reviewer's work.
    expect(pendingRounds(APP, rounds({ checks: [inFlight({ appSlug: "github-actions" })], earlierChecks: [right] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
  });

  it("N2 probe A: an impostor's LATER success cannot hide the reviewer's run still in flight (bounded -> owed)", () => {
    const right: EarlierHeadCheck = { sha: "earliersha", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS", appSlug: "cursor", appId: 1210556 };
    const reviewerInFlight = checkRun({ name: "Cursor Bugbot", status: "IN_PROGRESS", conclusion: null, startedAt: "2026-10-26T00:00:00Z", appSlug: "cursor", appId: 1210556 });
    const laterImpostor = success({ appSlug: "github-actions", appId: 15368, startedAt: "2026-10-26T00:05:00Z", completedAt: "2026-10-26T00:06:00Z" });
    const owed = pendingRounds(APP, rounds({ checks: [reviewerInFlight, laterImpostor], earlierChecks: [right] }), "headsha", ["bugbot"], "bounded");
    expect(owed).toEqual([{ reviewer: "bugbot", reason: "no-round-at-head" }]);
    const quorum = roundQuorum(APP_QUORUM, rounds({ checks: [reviewerInFlight, laterImpostor], earlierChecks: [right] }), "headsha", "bounded");
    expect(quorum?.members[1]?.roundCheck?.state).toBe("pending");
  });

  it("N2 probe B: an impostor's LATER success cannot hide the reviewer's own success (strict -> not owed)", () => {
    const reviewerSuccess = success({ appSlug: "cursor", appId: 1210556, startedAt: "2026-10-26T00:00:00Z", completedAt: "2026-10-26T00:01:00Z" });
    const laterImpostor = success({ appSlug: "github-actions", appId: 15368, startedAt: "2026-10-26T00:05:00Z", completedAt: "2026-10-26T00:06:00Z" });
    expect(pendingRounds(APP, rounds({ checks: [reviewerSuccess, laterImpostor] }), "headsha", ["bugbot"], "strict")).toEqual([]);
    expect(roundsAtHead(APP, rounds({ checks: [reviewerSuccess, laterImpostor] }), "headsha", ["bugbot"])).toEqual([
      { reviewer: "bugbot", via: "round-check" },
    ]);
    expect(reviewerRoundFacts(APP, rounds({ checks: [reviewerSuccess, laterImpostor] }), "headsha", ["bugbot"], "strict")[0]?.round).toBe("round-check");
  });

  it("N9 probe A, WORKFLOW form: a token-written later SUCCESS in the trusted suite cannot hide the reviewer's job in flight (bounded -> owed)", () => {
    const right: EarlierHeadCheck = {
      sha: "earliersha", name: "Cursor Bugbot", status: "COMPLETED", conclusion: "SUCCESS",
      appSlug: "github-actions", checkSuiteId: 33, checkRunId: 3301,
    };
    const ownJobInFlight = checkRun({
      name: "Cursor Bugbot", status: "IN_PROGRESS", conclusion: null, startedAt: "2026-10-26T00:00:00Z",
      appSlug: "github-actions", appId: 15368, checkSuiteId: 33, databaseId: 3301,
    });
    const tokenWritten = success({
      appSlug: "github-actions", appId: 15368, checkSuiteId: 33, databaseId: 9999,
      startedAt: "2026-10-26T00:05:00Z", completedAt: "2026-10-26T00:06:00Z",
    });
    expect(pendingRounds(WORKFLOW, wf({ checks: [ownJobInFlight, tokenWritten], earlierChecks: [right] }), "headsha", ["bugbot"], "bounded")).toEqual([
      { reviewer: "bugbot", reason: "no-round-at-head" },
    ]);
  });

  it("N9 probe B, WORKFLOW form: a token-written later SUCCESS cannot hide the reviewer's own job's SUCCESS (strict -> not owed)", () => {
    const ownJob = success({
      appSlug: "github-actions", appId: 15368, checkSuiteId: 33, databaseId: 3301,
      startedAt: "2026-10-26T00:00:00Z", completedAt: "2026-10-26T00:01:00Z",
    });
    const tokenWritten = success({
      appSlug: "github-actions", appId: 15368, checkSuiteId: 33, databaseId: 9999,
      startedAt: "2026-10-26T00:05:00Z", completedAt: "2026-10-26T00:06:00Z",
    });
    expect(pendingRounds(WORKFLOW, wf({ checks: [ownJob, tokenWritten] }), "headsha", ["bugbot"], "strict")).toEqual([]);
    // N10's shape: the reviewer's run in suite 33, a later same-name job of a
    // PR workflow in suite 22. Both suites read, 22 drops, 33 is the round.
    const prJob = success({
      appSlug: "github-actions", appId: 15368, checkSuiteId: 22, databaseId: 2201,
      startedAt: "2026-10-26T00:05:00Z", completedAt: "2026-10-26T00:06:00Z",
    });
    const prRun: WorkflowRunEvidence = { ...trustedWorkflow, checkSuiteId: 22, runId: 2200, path: ".github/workflows/pr.yml", jobIds: [2201] };
    expect(pendingRounds(WORKFLOW, wf({ checks: [ownJob, prJob], workflowRuns: [trustedWorkflow, prRun] }), "headsha", ["bugbot"], "strict")).toEqual([]);
  });

  it("F7: a pull_request_target run of #8 that also lists #7 cannot be declared a producer without the opt-in -- and with it, the run counts and the read warns", () => {
    const declare = (extra: Record<string, unknown>): GateIdentities =>
      withProducer({ workflow: { path: ".github/workflows/bugbot.yml", repository: "zheref/nen", events: ["pull_request_target"], ...extra } });
    // Settled at load: pull_request_target is outside the allowlist.
    expect(() => declare({})).toThrow(/events\[0\], is 'pull_request_target'.*any branch writer can produce this round/);
    // GitHub fills pull_requests[] from the HEAD: #8's run onto a scratch base lists #7 too.
    const twin: WorkflowRunEvidence = {
      ...trustedWorkflow,
      event: "pull_request_target",
      pullRequests: [{ number: 7, baseRef: "main" }, { number: 8, baseRef: "scratch" }],
    };
    const optedIn = declare({ trusts_pull_request_revision: true });
    // Which is exactly why the binding is the allowlist, not pull_requests[]:
    // behind the opt-in the run counts, and the opt-in is what warns.
    expect(pendingRounds(optedIn, wf({ checks: [trusted], workflowRuns: [twin] }), "headsha", ["bugbot"], "bounded")).toEqual([]);
  });

  it("QUORUM: an impostor's SUCCESS is not a member's round, and the member's report says why", () => {
    const result = roundQuorum(APP_QUORUM, rounds({ checks: [impostor] }), "headsha", "bounded");
    expect(result?.met).toBe(false);
    expect(result?.members[1]?.round).toBeNull();
    // The impostor is a KNOWN mismatch, dropped before the reduction (N2),
    // and still named as a SUCCESS not counted (AC-1).
    expect(result?.members[1]?.roundCheck).toMatchObject({
      name: "Cursor Bugbot",
      state: "unsuccessful",
      conclusion: "SUCCESS",
      producer: "produced by app 'github-actions', not app 'cursor' (id 1210556)",
    });
    // An UNREAD producer is kept and reported as not counted.
    const unread = roundQuorum(APP_QUORUM, rounds({ checks: [success()] }), "headsha", "bounded");
    expect(unread?.members[1]?.roundCheck).toMatchObject({
      name: "Cursor Bugbot",
      state: "unsuccessful",
      conclusion: "SUCCESS",
      producer: "no producing App was read for the check, so it cannot be shown to be app 'cursor' (id 1210556)",
    });
    const met = roundQuorum(APP_QUORUM, rounds({ checks: [cursorRun] }), "headsha", "bounded");
    expect(met?.met).toBe(true);
    expect(met?.members[1]?.roundCheck).toMatchObject({ state: "completed" });
    expect(met?.members[1]?.roundCheck).not.toHaveProperty("producer");
  });

  it("reviewerRoundFacts reads the same producer rule", () => {
    expect(reviewerRoundFacts(APP, rounds({ checks: [impostor] }), "headsha", ["bugbot"], "bounded")[0]?.round).toBeNull();
    expect(reviewerRoundFacts(APP, rounds({ checks: [cursorRun] }), "headsha", ["bugbot"], "bounded")[0]?.round).toBe("round-check");
  });
});

// --- isDeliveryPr under nen's own nen/gates.json (zheref/nen#657) -----------
// Every {model} fill of nen/workflow.json's branch template is a delivery
// prefix; CON-40's author and default-branch conjuncts are unchanged.

describe("isDeliveryPr under nen's committed nen/gates.json (zheref/nen#657)", () => {
  const OWN = loadGateIdentities(process.cwd());
  const evidence = (headRef: string, overrides: Partial<{ author: string; baseRef: string }> = {}): Parameters<typeof isDeliveryPr>[1] => ({
    author: "zheref",
    baseRef: "main",
    defaultBranch: "main",
    headRef,
    labels: [] as string[],
    ...overrides,
  });

  it.each(["fable/kurapika/x", "opus/kurapika/x", "claude/kurapika/x", "astra/kurapika/x", "codex/kurapika/x"])(
    "%s by zheref into main is a delivery PR",
    (headRef) => {
      expect(isDeliveryPr(OWN, evidence(headRef))).toBe(true);
    },
  );

  it("a wrong author or a non-default base still is not", () => {
    expect(isDeliveryPr(OWN, evidence("fable/kurapika/x", { author: "someone-else" }))).toBe(false);
    expect(isDeliveryPr(OWN, evidence("fable/kurapika/x", { baseRef: "integration/x" }))).toBe(false);
  });

  it("a head ref outside the list, or a prefix in another case, is not", () => {
    expect(isDeliveryPr(OWN, evidence("feature/x"))).toBe(false);
    expect(isDeliveryPr(OWN, evidence("Fable/kurapika/x"))).toBe(false);
  });
});
