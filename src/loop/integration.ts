// Read-only proof for an effort completed locally, without a delivery PR.
import type { RunOptions, Seams } from "../seam/exec.js";
import { scrubbedGitEnv } from "../wc/worktree.js";

export type LocalMergeRead = { readonly ok: true; readonly merged: boolean; readonly facts: string } | { readonly ok: false; readonly reason: string };
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const GIT_FLAGS = ["--no-replace-objects", "--no-lazy-fetch"];
const GIT_TIMEOUT_MS = 5_000;

function shallowHistoryReason(seams: Seams, options: RunOptions, description: string): string | null {
  const shallow = seams.run("git", [...GIT_FLAGS, "rev-parse", "--is-shallow-repository"], options);
  const depth = shallow.stdout.trim();
  if (shallow.spawnFailed || shallow.signal != null || shallow.code !== 0 || (depth !== "true" && depth !== "false")) {
    return `git ancestry unread: could not determine whether the repository is shallow (${description})`;
  }
  return depth === "true" ? `git ancestry unread: repository history is shallow (${description})` : null;
}

export function readLocalMerge(seams: Seams, root: string, branch: string, fork: string, integration: string): LocalMergeRead {
  if (branch === integration) return { ok: false, reason: "claim branch is the integration branch" };
  if (!COMMIT.test(fork)) return { ok: false, reason: "recorded fork is not a full commit id" };
  const gitOptions = {
    cwd: root,
    env: { ...scrubbedGitEnv(seams.env), GIT_GRAFT_FILE: undefined, GIT_SHALLOW_FILE: undefined },
    timeoutMs: GIT_TIMEOUT_MS,
  };
  const refs = [`refs/heads/${branch}`, fork, `refs/heads/${integration}`];
  const commits: string[] = [];
  for (const ref of refs) {
    const read = seams.run("git", [...GIT_FLAGS, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], gitOptions);
    if (read.spawnFailed || read.signal != null || read.code !== 0 || !COMMIT.test(read.stdout.trim())) return { ok: false, reason: `git could not resolve commit ${ref}` };
    commits.push(read.stdout.trim().toLowerCase());
  }
  const [tip, recordedFork, integrated] = commits as [string, string, string];
  if (recordedFork !== fork.toLowerCase()) return { ok: false, reason: "recorded fork resolved to a different commit" };
  if (tip === recordedFork) return { ok: true, merged: false, facts: `tip equals fork ${recordedFork}; no authored commits proved` };
  for (const [ancestor, descendant, description] of [[recordedFork, tip, "fork ancestor of tip"], [tip, integrated, "tip ancestor of integration"]] as const) {
    const read = seams.run("git", [...GIT_FLAGS, "merge-base", "--is-ancestor", ancestor, descendant], gitOptions);
    if (read.spawnFailed || read.signal != null || (read.code !== 0 && read.code !== 1)) return { ok: false, reason: `git ancestry unread: ${description}` };
    if (read.code === 1) {
      const unread = shallowHistoryReason(seams, gitOptions, description);
      if (unread !== null) return { ok: false, reason: unread };
      return { ok: true, merged: false, facts: `not proved: ${description} (${ancestor} -> ${descendant})` };
    }
  }
  // A branch can fast-forward along integration without any effort work. Excluding
  // the fork and its ancestors cannot exclude the tip, which is a strict descendant.
  const firstParent = seams.run("git", [...GIT_FLAGS, "rev-list", "--first-parent", `${recordedFork}..${integrated}`], gitOptions);
  const chain = firstParent.stdout.trim().toLowerCase().split("\n");
  if (firstParent.spawnFailed || firstParent.signal != null || firstParent.code !== 0 || chain[0] !== integrated || chain.some((commit) => !COMMIT.test(commit))) {
    return { ok: false, reason: "git ancestry unread: integration first-parent history" };
  }
  if (chain.includes(tip)) return { ok: true, merged: false, facts: `not proved: tip ${tip} is on ${integration}'s first-parent history` };
  const unread = shallowHistoryReason(seams, gitOptions, "integration first-parent history");
  if (unread !== null) return { ok: false, reason: unread };
  return { ok: true, merged: true, facts: `local integration proved: fork ${recordedFork}; changed tip ${tip} ancestor of ${integration} at ${integrated} via a side branch` };
}
