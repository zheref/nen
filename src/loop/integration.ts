// Read-only proof for an effort completed locally, without a delivery PR.
import type { Seams } from "../seam/exec.js";
import { scrubbedGitEnv } from "../wc/worktree.js";

export type LocalMergeRead = { readonly ok: true; readonly merged: boolean; readonly facts: string } | { readonly ok: false; readonly reason: string };
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export function readLocalMerge(seams: Seams, root: string, branch: string, fork: string, integration: string): LocalMergeRead {
  if (branch === integration) return { ok: false, reason: "claim branch is the integration branch" };
  if (!COMMIT.test(fork)) return { ok: false, reason: "recorded fork is not a full commit id" };
  const gitOptions = {
    cwd: root,
    env: { ...scrubbedGitEnv(seams.env), GIT_GRAFT_FILE: undefined, GIT_SHALLOW_FILE: undefined },
  };
  const gitFlags = ["--no-replace-objects", "--no-lazy-fetch"];
  const refs = [`refs/heads/${branch}`, fork, `refs/heads/${integration}`];
  const commits: string[] = [];
  for (const ref of refs) {
    const read = seams.run("git", [...gitFlags, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], gitOptions);
    if (read.spawnFailed || read.signal != null || read.code !== 0 || !COMMIT.test(read.stdout.trim())) return { ok: false, reason: `git could not resolve commit ${ref}` };
    commits.push(read.stdout.trim().toLowerCase());
  }
  const [tip, recordedFork, integrated] = commits as [string, string, string];
  if (recordedFork !== fork.toLowerCase()) return { ok: false, reason: "recorded fork resolved to a different commit" };
  if (tip === recordedFork) return { ok: true, merged: false, facts: `tip equals fork ${recordedFork}; no authored commits proved` };
  for (const [ancestor, descendant, description] of [[recordedFork, tip, "fork ancestor of tip"], [tip, integrated, "tip ancestor of integration"]] as const) {
    const read = seams.run("git", [...gitFlags, "merge-base", "--is-ancestor", ancestor, descendant], gitOptions);
    if (read.spawnFailed || read.signal != null || (read.code !== 0 && read.code !== 1)) return { ok: false, reason: `git ancestry unread: ${description}` };
    if (read.code === 1) {
      const shallow = seams.run("git", [...gitFlags, "rev-parse", "--is-shallow-repository"], gitOptions);
      const depth = shallow.stdout.trim();
      if (shallow.spawnFailed || shallow.signal != null || shallow.code !== 0 || (depth !== "true" && depth !== "false")) {
        return { ok: false, reason: `git ancestry unread: could not determine whether the repository is shallow (${description})` };
      }
      if (depth === "true") {
        return { ok: false, reason: `git ancestry unread: repository history is shallow (${description})` };
      }
      return { ok: true, merged: false, facts: `not proved: ${description} (${ancestor} -> ${descendant})` };
    }
  }
  return { ok: true, merged: true, facts: `local integration proved: fork ${recordedFork}; changed tip ${tip} ancestor of ${integration} at ${integrated}` };
}
