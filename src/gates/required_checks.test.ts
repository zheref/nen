import { describe, expect, it } from "vitest";
import { parseCheckRollup } from "../github/parse.js";
import type { RollupEntry } from "../github/types.js";
import { requiredChecks } from "./required_checks.js";

const HEAD = "deadbeef";
const BRANCH = "feature/x";
const NAME = "ci / build";
const RUN_START = "2025-06-01T11:00:00Z";
const CONTEXTS = [{ name: NAME, appId: null }];
const RUN = {
  head_sha: HEAD,
  head_branch: BRANCH,
  id: 7,
  workflow_id: 50,
  check_suite_id: 22,
  name: NAME,
  run_started_at: RUN_START,
  conclusion: "cancelled",
};

function rollup(raw: unknown): RollupEntry[] {
  const parsed = parseCheckRollup(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

describe("requiredChecks", () => {
  it.each([
    { label: "the history is not an array", raw: { workflow_runs: [RUN] } },
    { label: "a run has a malformed head SHA", raw: [{ ...RUN, head_sha: 42 }] },
    { label: "a run has a malformed ID", raw: [{ ...RUN, id: "7" }] },
    { label: "a run has a malformed workflow ID", raw: [{ ...RUN, workflow_id: "50" }] },
    { label: "a run has a malformed suite ID", raw: [{ ...RUN, check_suite_id: "22" }] },
    { label: "a run has a malformed name", raw: [{ ...RUN, name: null }] },
    { label: "a run has an invalid start time", raw: [{ ...RUN, run_started_at: "yesterday" }] },
    { label: "a run has a malformed conclusion", raw: [{ ...RUN, conclusion: true }] },
  ])("reports unread workflow history when $label", ({ raw }) => {
    expect(requiredChecks({ required_check_contexts: CONTEXTS, required_workflow_runs: raw }, [], HEAD, ""))
      .toEqual({
        failures: [{ name: NAME, conclusion: "MISSING" }],
        unlinkedWorkflows: [],
        unread: "GitHub Actions workflow runs on the judged head could not be read",
      });
  });

  it.each([
    { label: "the contexts are not an array", contexts: { name: NAME, appId: null } },
    { label: "a context has a malformed name", contexts: [{ name: 7, appId: null }] },
    { label: "a context has a malformed app ID", contexts: [{ name: NAME, appId: "42" }] },
  ])("reports unread required contexts when $label", ({ contexts }) => {
    expect(requiredChecks({ required_check_contexts: contexts }, [], HEAD, "")).toEqual({
      failures: [],
      unread: "GitHub's required check contexts for the base branch could not be read",
    });
  });

  it("ignores other heads and branches and uses creation time when the run never started", () => {
    expect(requiredChecks({
      head_ref: BRANCH,
      required_check_contexts: CONTEXTS,
      required_workflow_runs: [
        { ...RUN, id: 8, head_sha: "other-head", run_started_at: "2025-06-01T11:30:00Z" },
        { ...RUN, id: 9, head_branch: "other-branch", run_started_at: "2025-06-01T11:45:00Z" },
        { ...RUN, conclusion: "success" },
        { ...RUN, id: 10, run_started_at: null, created_at: "2025-06-01T11:15:00Z" },
      ],
    }, [], HEAD, "")).toEqual({
      failures: [{ name: NAME, conclusion: "CANCELLED", runId: 10 }],
      unlinkedWorkflows: [],
    });
  });

  it.each([
    { completedAt: RUN_START, failures: [] },
    { completedAt: null, failures: [{ name: NAME, conclusion: "CANCELLED", runId: 7 }] },
  ])("judges a same-suite job with no start time using completion time $completedAt", ({ completedAt, failures }) => {
    const checks = rollup([{
      name: NAME, status: "COMPLETED", conclusion: "SUCCESS", completedAt,
      checkSuite: { databaseId: RUN.check_suite_id },
    }]);

    expect(requiredChecks({ required_check_contexts: CONTEXTS, required_workflow_runs: [RUN] }, checks, HEAD, "").failures)
      .toEqual(failures);
  });

  it("reports the same failed conclusion once when both a check run and a legacy status report it", () => {
    const checks = rollup([
      { name: NAME, status: "COMPLETED", conclusion: "FAILURE" },
      { context: NAME, state: "FAILURE" },
    ]);

    expect(requiredChecks({ required_check_contexts: CONTEXTS }, checks, HEAD, "")).toEqual({
      failures: [{ name: NAME, conclusion: "FAILURE" }],
      unlinkedWorkflows: [],
    });
  });

  it.each([null, "cancelled"])("keeps a successful legacy status distinct from a same-name %s run", (conclusion) => {
    const state = { required_check_contexts: CONTEXTS, required_workflow_runs: [{ ...RUN, conclusion }] };
    const checks = rollup([{ context: NAME, state: "SUCCESS" }]);
    expect(requiredChecks(state, checks, HEAD, "").failures).toEqual([]);
    expect(requiredChecks(state, [], HEAD, "").failures).toEqual([
      { name: NAME, conclusion: conclusion === null ? "PENDING" : "CANCELLED", runId: RUN.id },
    ]);
    const failed = rollup([{ context: NAME, state: "FAILURE" }]);
    expect(requiredChecks(state, failed, HEAD, "").failures).toEqual([{ name: NAME, conclusion: "FAILURE" }]);
  });

  it("reports a required job without a conclusion as pending", () => {
    const checks = rollup([{ name: NAME, status: "IN_PROGRESS", conclusion: null }]);

    expect(requiredChecks({ required_check_contexts: CONTEXTS }, checks, HEAD, "").failures)
      .toEqual([{ name: NAME, conclusion: "PENDING" }]);
  });
});
