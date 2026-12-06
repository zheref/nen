// Whole-tree comparison over immutable local Git objects; no cut-point policy.
// Needs git 2.45 or later: every call passes --no-lazy-fetch (added in 2.45),
// so a partial clone can never fetch a missing object mid-comparison.
// The closure listing also passes --verify-objects (in rev-list since long
// before 2.44), which re-hashes every reachable object's content.
import { scrubbedGitEnv } from "../wc/worktree.js";
import { GIT_ENV } from "../schema/canonmirror.js";
import { GIT, type Seams } from "../seam/exec.js";
export const COMPARE_CONTRACT = "nen.release.compare/v1";
/** The oldest git whose `--no-lazy-fetch` every comparison call relies on. */
export const COMPARE_GIT_FLOOR = "2.45";
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
interface Side { readonly input: string; readonly sha: string; readonly tree: string }
export interface CompareReport {
  readonly contract: string;
  readonly outcome: "equal" | "different" | "unreadable";
  readonly compared: "whole-git-tree";
  readonly left: Side | null;
  readonly right: Side | null;
  readonly reason: string | null;
}
/** True when the object listing names the commit and its tree and reports nothing missing. */
function closureComplete(objects: readonly string[], sha: string, tree: string): boolean {
  const hasCommit = objects.includes(sha);
  const hasTree = objects.some((line) => line.split(" ")[0] === tree);
  const anyMissing = objects.some((line) => line.startsWith("?"));
  return hasCommit && hasTree && !anyMissing;
}
export function compareTrees(seams: Seams, root: string, left: string, right: string): CompareReport {
  const read = (input: string): Side => {
    if (!SHA.test(input)) throw new Error(`'${input}' is not an immutable full commit/object SHA`);
    const git = (args: string[], silentStderr = false): string => {
      const env = { ...scrubbedGitEnv(seams.env), ...GIT_ENV, GIT_NO_LAZY_FETCH: "1" };
      const result = seams.run(GIT, ["--no-replace-objects", "--no-lazy-fetch", "-C", root, ...args], { env });
      if (result.code !== 0 && /unknown option:?\s*'?--no-lazy-fetch/.test(result.stderr)) {
        throw new Error(`git refused --no-lazy-fetch. Release comparison needs git >= ${COMPARE_GIT_FLOOR}`);
      }
      if (result.code !== 0) throw new Error(`${input}: git ${args[0]} failed: ${result.stderr.trim() || `exit ${result.code}`}`);
      // `rev-list --verify-objects` reports a hash mismatch (an object whose
      // stored content no longer hashes to its id) as `error: hash mismatch`
      // on stderr and STILL exits 0, so on that call any stderr is a failure.
      if (silentStderr && result.stderr.trim() !== "") throw new Error(`${input}: git ${args[0]} reported a corrupt or unreadable object: ${result.stderr.trim()}`);
      return result.stdout.trim();
    };
    const format = git(["rev-parse", "--show-object-format=storage"]);
    const width = format === "sha1" ? 40 : format === "sha256" ? 64 : 0;
    if (width === 0 || input.length !== width) throw new Error(`${input}: expected a full ${format} object identity`);
    const exact = git(["rev-parse", "--verify", `${input}^{object}`]);
    if (exact !== input.toLowerCase()) throw new Error(`${input}: resolved object identity differs from input`);
    const sha = git(["rev-parse", "--verify", `${exact}^{commit}`]);
    const tree = git(["rev-parse", "--verify", `${sha}^{tree}`]);
    if (!SHA.test(sha) || !SHA.test(tree) || sha.length !== width || tree.length !== width) {
      throw new Error(`${input}: Git returned an incomplete commit/tree identity`);
    }
    const objects = git(["rev-list", "--objects", "--verify-objects", "--missing=print", "--no-walk", exact], true).split("\n");
    if (!closureComplete(objects, sha, tree)) throw new Error(`${input}: object closure is missing or incomplete`);
    return { input, sha, tree };
  };
  let before: Side | null = null;
  let after: Side | null = null;
  try {
    before = read(left);
    after = read(right);
    const outcome = before.tree === after.tree ? "equal" : "different";
    return { contract: COMPARE_CONTRACT, outcome, compared: "whole-git-tree", left: before, right: after, reason: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { contract: COMPARE_CONTRACT, outcome: "unreadable", compared: "whole-git-tree", left: before, right: after, reason };
  }
}
