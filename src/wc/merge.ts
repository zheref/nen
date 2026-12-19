// src/wc/merge.ts -- `nen wc merge`: merge a local feature branch into a
// named local integration branch with `git merge --no-ff`.
//
// NEVER THE TRUNK UNLESS `--allow-main`, AND `--allow-main` ONLY IN
// `mvp-local`. The trunk is `branch.base` from `nen/workflow.json` (default
// `main`). `mvp-vibe` and `production` refuse `--allow-main` even when it is
// named. A dirty tree is refused. `--dry-run` prints the plan and runs no
// merge. Conflicts stop with the merge in progress, the same way `wc catch-up`
// stops: resolving is a judgement.

import { emit, refuseExtraPositionals, requireRepoFlag, requireValue, VerbUsageError, type CommandContext } from "../cli/command.js";
import { assertRepoRoot } from "../repo/root.js";
import { GIT, type Seams } from "../seam/exec.js";
import { loadWorkflow } from "../schema/workflow.js";
import { SchemaError } from "../schema/errors.js";
import { refuseBranchName } from "./publish.js";

export const MERGE_CONTRACT = "nen.wc.merge/v1";

export interface MergeReport {
  readonly contract: typeof MERGE_CONTRACT;
  readonly verdict: "merged" | "planned" | "refused" | "conflict" | "failed";
  readonly into: string;
  readonly from: string;
  readonly trunk: string;
  readonly dryRun: boolean;
  readonly sha: string | null;
  readonly reason: string | null;
}

function git(seams: Seams, cwd: string, args: readonly string[]): { code: number; stdout: string; stderr: string; spawnFailed: boolean } {
  const result = seams.run(GIT, ["-C", cwd, ...args]);
  return { code: result.code, stdout: result.stdout, stderr: result.stderr, spawnFailed: result.spawnFailed };
}

function currentBranch(seams: Seams, cwd: string): string | null {
  const result = git(seams, cwd, ["symbolic-ref", "--short", "HEAD"]);
  if (result.code !== 0) return null;
  const name = result.stdout.trim();
  return name === "" ? null : name;
}

function isDirty(seams: Seams, cwd: string): boolean {
  const result = git(seams, cwd, ["status", "--porcelain"]);
  return result.code !== 0 || result.stdout.trim() !== "";
}

function revParse(seams: Seams, cwd: string, ref: string): string | null {
  const result = git(seams, cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
  return result.code === 0 ? result.stdout.trim() : null;
}

export function runMerge(context: CommandContext): number {
  refuseExtraPositionals(context.args, 2);
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It names the working tree whose branches are merged."),
  });
  const into = requireValue(context.args, "into", "It names the local integration branch that receives the merge.");
  const fromFlag = context.args.values["from"];
  const dryRun = context.args.booleans.has("dry-run");
  const allowMain = context.args.booleans.has("allow-main");

  const intoBad = refuseBranchName(context.seams, root, into, "--into");
  if (intoBad !== null) throw new VerbUsageError(intoBad);

  let trunk = "main";
  let lifecycleMode = "production";
  try {
    const workflow = loadWorkflow(root).workflow;
    trunk = workflow.branch.base;
    lifecycleMode = workflow.lifecycle.mode;
  } catch (error) {
    if (error instanceof SchemaError) {
      context.io.err(`nen: ${error.message}`);
      return 1;
    }
    throw error;
  }

  const head = currentBranch(context.seams, root);
  const from = fromFlag ?? head;
  if (from === null || from === "") {
    throw new VerbUsageError("--from <branch> is required when HEAD is detached.");
  }
  const fromBad = refuseBranchName(context.seams, root, from, "--from");
  if (fromBad !== null) throw new VerbUsageError(fromBad);

  const report = (verdict: MergeReport["verdict"], sha: string | null, reason: string | null): MergeReport => ({
    contract: MERGE_CONTRACT,
    verdict,
    into,
    from,
    trunk,
    dryRun,
    sha,
    reason,
  });

  const finish = (code: number, body: MergeReport, lines: readonly string[]): number => {
    emit(context.io, context.json, body, lines);
    return code;
  };

  if (allowMain && lifecycleMode !== "mvp-local") {
    return finish(2, report("refused", null, `--allow-main is only valid when lifecycle.mode is mvp-local; this repository is '${lifecycleMode}'`), [
      `refused: --allow-main requires lifecycle.mode mvp-local; this repository is '${lifecycleMode}'`,
    ]);
  }
  if ((into === trunk || into === "main") && !allowMain) {
    return finish(2, report("refused", null, `refusing to merge into '${into}': that is the trunk. Pass --allow-main only in mvp-local when a verified local trunk merge is intended.`), [
      `refused: '${into}' is the trunk; pass --allow-main to merge into it`,
    ]);
  }
  if (from === into) {
    throw new VerbUsageError(`--from and --into are both '${into}'; a branch cannot merge into itself.`);
  }
  if (isDirty(context.seams, root)) {
    return finish(2, report("refused", null, "the working tree is dirty; commit or stash before merging"), [
      "refused: dirty tree; nothing merged",
    ]);
  }
  if (revParse(context.seams, root, from) === null) {
    return finish(2, report("refused", null, `--from '${from}' is not a local commit`), [`refused: --from '${from}' does not resolve`]);
  }
  if (revParse(context.seams, root, into) === null) {
    return finish(2, report("refused", null, `--into '${into}' is not a local commit`), [`refused: --into '${into}' does not resolve`]);
  }

  if (dryRun) {
    return finish(0, report("planned", null, null), [
      `planned: git checkout ${into} && git merge --no-ff ${from}`,
      `from: ${from}`,
      `into: ${into}`,
    ]);
  }

  if (head !== into) {
    const switched = git(context.seams, root, ["checkout", "--quiet", into]);
    if (switched.code !== 0) {
      return finish(1, report("failed", null, switched.stderr.trim() || "checkout failed"), [`failed: could not checkout '${into}'`]);
    }
  }

  const merged = git(context.seams, root, ["merge", "--quiet", "--no-ff", "--no-edit", from]);
  if (merged.code !== 0) {
    const conflicted = git(context.seams, root, ["diff", "--name-only", "--diff-filter=U"]);
    if (conflicted.stdout.trim() !== "") {
      return finish(1, report("conflict", null, "merge stopped on a conflict; resolve, or git merge --abort"), [
        `conflict: merging '${from}' into '${into}'`,
        ...conflicted.stdout.trim().split("\n").map((path) => `  ${path}`),
        "abort: git merge --abort",
      ]);
    }
    return finish(1, report("failed", null, merged.stderr.trim() || "merge failed"), [`failed: ${merged.stderr.trim() || "merge failed"}`]);
  }
  const sha = revParse(context.seams, root, "HEAD");
  return finish(0, report("merged", sha, null), [`merged: ${from} into ${into}${sha === null ? "" : ` at ${sha}`}`]);
}
