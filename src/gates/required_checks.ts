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

function headRuns(raw: unknown, head: string, headRef: unknown): WorkflowRun[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const runs: WorkflowRun[] = [];
  for (const value of raw) {
    const sha = digPath(value, "head_sha");
    if (typeof sha !== "string") return null;
    if (sha !== head || (typeof headRef === "string" && digPath(value, "head_branch") !== headRef)) continue;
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
  readonly unlinkedWorkflows?: readonly RequiredCheckFailure[];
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
  const runs = headRuns(state["required_workflow_runs"], head, state["head_ref"]);
  const latestRuns = new Map<number, WorkflowRun>();
  for (const run of runs ?? []) {
    if (!latestRuns.has(run.workflowId)) latestRuns.set(run.workflowId, run);
  }
  const failures: RequiredCheckFailure[] = [];
  const linkedRuns = new Set<number>();
  const incomplete = (run: WorkflowRun): boolean =>
    run.conclusion === "cancelled" || run.conclusion === "action_required" || run.conclusion === "startup_failure";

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
    // A legacy status has no suite link. A name alone cannot turn a
    // running or cancelled workflow into evidence against that status.
    // Keep jobless startup and approval failures visible (#718).
    const legacyOnly = matches.length > 0 && matches.every((check) => check.kind === "status_context");
    const blockingRuns = [...latestRuns.values()].filter((run) =>
      (matchingWorkflows.has(run.workflowId) || (appId === null && run.name === name &&
        (matches.length === 0 || (legacyOnly && (run.conclusion === "action_required" || run.conclusion === "startup_failure"))))) &&
      (incomplete(run) || run.conclusion === null) &&
      !matches.some((check) => check.kind === "check_run" && check.checkSuiteId === run.suiteId &&
        Date.parse(check.startedAt ?? check.completedAt ?? "") >= run.time));
    const blockingRun = blockingRuns.find((run) => String(run.id) !== excludedRun);
    if (blockingRun !== undefined) {
      linkedRuns.add(blockingRun.id);
      failures.push({ name, conclusion: blockingRun.conclusion?.toUpperCase() ?? "PENDING", runId: blockingRun.id });
      continue;
    }
    // Required statuses and check runs can share a name. A green result
    // from a different producer cannot stand in for an incomplete run.
    const byProducer = new Map<string, RollupEntry[]>();
    for (const check of excludeCheckRun(matches, excludedRun)) {
      const producer = check.kind === "check_run" ? `app:${check.appId ?? "unknown"}` : "status";
      const group = byProducer.get(producer) ?? [];
      group.push(check);
      byProducer.set(producer, group);
    }
    if (matches.length === 0 && blockingRuns.length === 0) failures.push({ name, conclusion: "MISSING" });
    for (const group of byProducer.values()) {
      const latest = latestChecks(group, "judge-latest")[0];
      if (latest !== undefined && !checkAdmissible(latest)) {
        const conclusion = rollupEntryStatus(latest) ?? "PENDING";
        if (!failures.some((failure) => failure.name === name && failure.conclusion === conclusion)) {
          failures.push({ name, conclusion });
        }
      }
    }
  }
  const unlinkedWorkflows = [...latestRuns.values()]
    .filter((run) => incomplete(run) && !linkedRuns.has(run.id) && String(run.id) !== excludedRun)
    .map((run) => ({ name: run.name, conclusion: run.conclusion?.toUpperCase() ?? "MISSING", runId: run.id }));
  return {
    failures,
    unlinkedWorkflows,
    ...(runs === null ? { unread: "GitHub Actions workflow runs on the judged head could not be read" } : {}),
  };
}
