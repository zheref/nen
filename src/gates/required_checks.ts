import { digPath } from "../github/graphql.js";
import { rollupEntryLabel, rollupEntryStatus, type RollupEntry } from "../github/types.js";
import { checkAdmissible, excludeCheckRun, latestChecks } from "./predicates.js";

interface WorkflowRun {
  readonly id: number;
  readonly workflowId: number;
  readonly suiteId: number;
  readonly name: string;
  readonly time: number;
  readonly conclusion: string | null;
}

function headRuns(raw: unknown, head: string): WorkflowRun[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const runs: WorkflowRun[] = [];
  for (const value of raw) {
    const sha = digPath(value, "head_sha");
    if (typeof sha !== "string") return null;
    if (sha !== head) continue;
    const id = digPath(value, "id");
    const workflowId = digPath(value, "workflow_id");
    const suiteId = digPath(value, "check_suite_id");
    const name = digPath(value, "name");
    const conclusion = digPath(value, "conclusion");
    const time = Date.parse(String(digPath(value, "run_started_at") ?? digPath(value, "created_at")));
    if (typeof id !== "number" || typeof workflowId !== "number" || typeof suiteId !== "number" ||
        typeof name !== "string" || !Number.isFinite(time) || (conclusion !== null && typeof conclusion !== "string")) return null;
    runs.push({ id, workflowId, suiteId, name, time, conclusion });
  }
  return runs.sort((a, b) => b.time - a.time || b.id - a.id);
}

export interface RequiredCheckFailure {
  readonly name: string;
  readonly conclusion: string;
  readonly runId?: number;
}

export type RequiredChecks = {
  readonly failures: readonly RequiredCheckFailure[];
  readonly unread?: string;
};

/** Match a jobless run by its workflow name or a job from the same workflow on this head. */
export function requiredChecks(
  state: Record<string, unknown>,
  checks: readonly RollupEntry[],
  head: string,
  excludedRun: string,
): RequiredChecks {
  const contexts = state["required_check_contexts"];
  if (contexts === undefined) return { failures: [] };
  if (!Array.isArray(contexts)) return { failures: [], unread: "GitHub's required check contexts for the base branch could not be read" };
  if (contexts.length === 0) return { failures: [] };
  const runs = headRuns(state["required_workflow_runs"], head);
  const latestRuns = new Map<number, WorkflowRun>();
  for (const run of runs ?? []) {
    if (!latestRuns.has(run.workflowId)) latestRuns.set(run.workflowId, run);
  }
  const failures: RequiredCheckFailure[] = [];
  for (const context of contexts) {
    const name = digPath(context, "name");
    const appId = digPath(context, "appId");
    if (typeof name !== "string" || (appId !== null && typeof appId !== "number")) {
      return { failures, unread: "GitHub's required check contexts for the base branch could not be read" };
    }
    const matches = checks.filter((check) => rollupEntryLabel(check) === name &&
      (appId === null || (check.kind === "check_run" && check.appId === appId)));
    const suites = new Set(matches.flatMap((check) =>
      check.kind === "check_run" && check.checkSuiteId != null ? [check.checkSuiteId] : []));
    const matchingWorkflows = new Set((runs ?? []).filter((run) => suites.has(run.suiteId)).map((run) => run.workflowId));
    const terminalRun = [...latestRuns.values()].find((run) =>
      (matchingWorkflows.has(run.workflowId) || (matches.length === 0 && appId === null && run.name === name)) &&
      (run.conclusion === "cancelled" || run.conclusion === "action_required" || run.conclusion === "startup_failure"));
    if (terminalRun !== undefined && String(terminalRun.id) !== excludedRun) {
      failures.push({ name, conclusion: terminalRun.conclusion?.toUpperCase() ?? "MISSING", runId: terminalRun.id });
      continue;
    }
    const latest = latestChecks(excludeCheckRun(matches, excludedRun), "judge-latest")[0];
    // A required check from the caller's own run can be excluded by the
    // ordinary rollup filter. Its existence still proves the context attached.
    if (matches.length === 0 && terminalRun === undefined) failures.push({ name, conclusion: "MISSING" });
    else if (latest !== undefined && !checkAdmissible(latest)) failures.push({ name, conclusion: rollupEntryStatus(latest) ?? "PENDING" });
  }
  return {
    failures,
    ...(runs === null ? { unread: "GitHub Actions workflow runs on the judged head could not be read" } : {}),
  };
}
