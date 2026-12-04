import type { ScriptedCall } from "../seam/scripted.js";

export const SHA = "a".repeat(40);
export const PREVIOUS_SHA = "b".repeat(40);
export const ORIGIN = "https://github.com/zheref/example.git";

export function proofCalls(ancestorCode = 0, push = false): ScriptedCall[] {
  return [
    { match: "git remote get-url origin", result: { stdout: ORIGIN } },
    ...(push ? [{ match: "git remote get-url --push --all origin", result: { stdout: ORIGIN } }] : []),
    { match: "gh variable get RELEASE_HOLD --repo zheref/example", result: { stdout: "false" } },
    { match: "gh repo view zheref/example --json defaultBranchRef --jq .defaultBranchRef.name", result: { stdout: "main" } },
    { match: "git rev-parse --verify --quiet refs/tags/v0.9.0^{commit}", result: { stdout: PREVIOUS_SHA } },
    { match: "git ls-remote --tags origin refs/tags/v0.9.0 refs/tags/v0.9.0^{}", result: { stdout: `${PREVIOUS_SHA}\trefs/tags/v0.9.0\n` } },
    { match: "git rev-parse --verify --end-of-options abc123^{commit}", result: { stdout: SHA } },
    { match: `git ls-tree -r --name-only -z ${SHA} -- :(literal)changelog.d`, result: {} },
    { match: "git fetch --no-tags --refmap= origin refs/heads/main:refs/remotes/origin/main", result: {} },
    { match: `git merge-base --is-ancestor ${SHA} refs/remotes/origin/main`, result: { code: ancestorCode } },
  ];
}
