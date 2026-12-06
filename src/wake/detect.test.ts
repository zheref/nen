import { describe, expect, it } from "vitest";
import {
  alreadyFlagged,
  alreadyRedriven,
  decideActions,
  hasActiveRun,
  isRedrivableConclusion,
  isRedrivableEvent,
  isSwallowed,
  pickSwallowedRuns,
  type WorkflowRun,
} from "./detect.js";

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "1",
    conclusion: "action_required",
    htmlUrl: "https://example.invalid/runs/1",
    event: "pull_request",
    createdAt: "2026-01-01T00:00:00Z",
    workflowId: "10",
    status: "completed",
    ...overrides,
  };
}

describe("isSwallowed / isRedrivableConclusion", () => {
  it("recognizes both swallowed conclusions, and only those", () => {
    expect(isSwallowed("action_required")).toBe(true);
    expect(isSwallowed("startup_failure")).toBe(true);
    expect(isSwallowed("failure")).toBe(false);
    expect(isSwallowed("success")).toBe(false);
  });

  it("only action_required is redrivable -- startup_failure reproduces 4-for-4", () => {
    expect(isRedrivableConclusion("action_required")).toBe(true);
    expect(isRedrivableConclusion("startup_failure")).toBe(false);
  });
});

describe("isRedrivableEvent", () => {
  it("accepts the finite self-heal/review whitelist", () => {
    expect(isRedrivableEvent("pull_request")).toBe(true);
    expect(isRedrivableEvent("check_suite")).toBe(true);
  });

  it("excludes 'issues' (a fresh build, out of scope) and anything unknown", () => {
    expect(isRedrivableEvent("issues")).toBe(false);
    expect(isRedrivableEvent("workflow_dispatch")).toBe(false);
  });
});

describe("pickSwallowedRuns", () => {
  it("filters to swallowed conclusions, newest first", () => {
    const runs = [
      run({ id: "1", createdAt: "2026-01-01T00:00:00Z" }),
      run({ id: "2", conclusion: "success" }),
      run({ id: "3", createdAt: "2026-01-02T00:00:00Z", conclusion: "startup_failure" }),
    ];
    expect(pickSwallowedRuns(runs).map((r): string => r.id)).toEqual(["3", "1"]);
  });
});

describe("hasActiveRun", () => {
  it.each(["queued", "in_progress", "pending", "requested", "waiting"])(
    "treats a %s run of the same workflow as an active sibling",
    (status) => {
      const sibling = run({ id: "2", conclusion: null, status });
      expect(hasActiveRun([sibling], "1", "10")).toBe(true);
      expect(hasActiveRun([sibling], "2", "10")).toBe(false);
      expect(hasActiveRun([sibling], "1", "99")).toBe(false);
    },
  );

  it("is true only for a DIFFERENT run of the SAME workflow that is in_progress/queued", () => {
    const runs = [
      run({ id: "1", workflowId: "10", status: "action_required" }),
      run({ id: "2", workflowId: "10", status: "in_progress" }),
      run({ id: "3", workflowId: "99", status: "queued" }),
    ];
    expect(hasActiveRun(runs, "1", "10")).toBe(true); // run 2, same workflow, active
    expect(hasActiveRun(runs, "3", "99")).toBe(false); // no OTHER active run of wf 99
    expect(hasActiveRun(runs, "2", "10")).toBe(false); // run 1 is not active
  });
});

describe("alreadyFlagged / alreadyRedriven", () => {
  it("matches the stamp for its own run id and not a numeric superstring", () => {
    const comments = [{ body: "<!-- nen-wake-guard run_id=12 at=2026-01-01T00:00:00Z -->" }];
    expect(alreadyFlagged(comments, "nen-wake-guard", "12")).toBe(true);
    expect(alreadyFlagged(comments, "nen-wake-guard", "1")).toBe(false);
  });

  it("uses TWO FULL, DISTINCT marker phrases -- a flag stamp is never mistaken for a redrive stamp (review finding)", () => {
    // At default markers a flag comment's stamp is `nen-wake-guard run_id=N`
    // and a redrive comment's is `nen-wake-redrive run_id=N`; the two share no
    // prefix, unlike the earlier "one marker plus an appended kind word"
    // scheme this replaces.
    const flagComment = [{ body: "<!-- nen-wake-guard run_id=12 at=2026-01-01T00:00:00Z -->" }];
    expect(alreadyRedriven(flagComment, "nen-wake-redrive", "12")).toBe(false);
    const redriveComment = [{ body: "<!-- nen-wake-redrive run_id=12 at=2026-01-01T00:00:00Z -->" }];
    expect(alreadyFlagged(redriveComment, "nen-wake-guard", "12")).toBe(false);
    expect(alreadyRedriven(redriveComment, "nen-wake-redrive", "12")).toBe(true);
  });

  it("a caller can point both markers at bankai-core's own source phrases for interop during migration", () => {
    const comments = [{ body: "<!-- bankai swallowed-wake-guard pr=7 run_id=12 at=2026-01-01T00:00:00Z -->" }];
    expect(alreadyFlagged(comments, "bankai swallowed-wake-guard", "12")).toBe(true);
  });
});

describe("decideActions", () => {
  it.each([
    { conclusion: "action_required", lead: "Swallowed wake auto-redriven" },
    { conclusion: "cancelled", lead: "Cancelled workflow run auto-redriven" },
  ])("redrives a $conclusion run on a redrivable event with no active sibling", ({ conclusion, lead }) => {
    const actions = decideActions({
      runs: [run({ conclusion })],
      comments: [],
      now: "2026-01-01T01:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions).toHaveLength(1);
    expect(actions[0]?.kind).toBe("redrive");
    expect(actions[0]?.commentBody).toMatch(new RegExp(`^${lead}`));
    expect(actions[0]?.commentBody).toContain("redrive run_id=1");
  });

  it("flags rather than redrives a startup_failure", () => {
    const actions = decideActions({
      runs: [run({ conclusion: "startup_failure" })],
      comments: [],
      now: "2026-01-01T01:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions[0]?.kind).toBe("flag-not-redrivable");
  });

  it("flags rather than redrives an out-of-scope event", () => {
    const actions = decideActions({
      runs: [run({ event: "workflow_dispatch" })],
      comments: [],
      now: "2026-01-01T01:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions[0]?.kind).toBe("flag-not-redrivable");
  });

  it("flags a cancelled run on an out-of-scope event with concurrency guidance", () => {
    const cancelled = run({ conclusion: "cancelled", event: "workflow_dispatch" });
    const actions = decideActions({
      runs: [cancelled],
      comments: [],
      now: "2026-01-01T01:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });

    expect(actions.map((action) => action.kind)).toEqual(["flag-not-redrivable"]);
    expect(actions[0]?.commentBody?.split("\n")[0]).toBe(`Cancelled workflow run detected: ${cancelled.htmlUrl}`);
    expect(actions[0]?.commentBody).toContain("Inspect the cancellation and the workflow concurrency group before re-running.");
    expect(actions[0]?.commentBody).toContain("<!-- nen-wake-guard run_id=1 at=2026-01-01T01:00:00Z -->");
  });

  it("falls back to a human flag once a run is still swallowed after one redrive", () => {
    const comments = [{ body: "<!-- nen-wake-redrive run_id=1 at=2026-01-01T00:00:00Z -->" }];
    const actions = decideActions({
      runs: [run()],
      comments,
      now: "2026-01-01T02:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions[0]?.kind).toBe("flag-already-redriven");
  });

  it("never redrives a run a second time once redriven AND flagged", () => {
    const comments = [
      { body: "<!-- nen-wake-redrive run_id=1 at=2026-01-01T00:00:00Z -->" },
      { body: "<!-- nen-wake-guard run_id=1 at=2026-01-01T02:00:00Z -->" },
    ];
    const actions = decideActions({
      runs: [run()],
      comments,
      now: "2026-01-01T03:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions[0]?.kind).toBe("skip-already-handled");
  });

  it("skips a redrive that would race a same-workflow run already redriven this tick", () => {
    const runs = [
      run({ id: "1", workflowId: "10", createdAt: "2026-01-02T00:00:00Z" }),
      run({ id: "2", workflowId: "10", createdAt: "2026-01-01T00:00:00Z" }),
    ];
    const actions = decideActions({
      runs,
      comments: [],
      now: "2026-01-01T03:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions[0]?.kind).toBe("redrive"); // run 1, newest first
    expect(actions[1]?.kind).toBe("skip-workflow-redriven-this-tick");
  });

  it("skips a redrive while another run of the same workflow is active", () => {
    const runs = [run({ id: "1", workflowId: "10" }), run({ id: "2", workflowId: "10", status: "in_progress", conclusion: "success" })];
    const actions = decideActions({
      runs,
      comments: [],
      now: "2026-01-01T03:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 3,
    });
    expect(actions[0]?.kind).toBe("skip-active-run");
  });

  it("counts only actions TAKEN toward the cap, never rows merely examined", () => {
    const comments = [
      { body: "<!-- nen-wake-redrive run_id=1 at=2026-01-01T00:00:00Z -->" },
      { body: "<!-- nen-wake-guard run_id=1 at=2026-01-01T00:00:00Z -->" },
    ];
    const runs = [
      run({ id: "1", createdAt: "2026-01-03T00:00:00Z" }), // already handled -- no-op
      run({ id: "2", createdAt: "2026-01-02T00:00:00Z" }), // genuinely actionable
    ];
    const actions = decideActions({
      runs,
      comments,
      now: "2026-01-01T03:00:00Z",
      flagMarker: "nen-wake-guard",
      redriveMarker: "nen-wake-redrive",
      maxRunsPerPr: 1,
    });
    expect(actions[0]?.kind).toBe("skip-already-handled");
    expect(actions[1]?.kind).toBe("redrive"); // not starved by the no-op ahead of it
  });
});
