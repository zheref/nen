// CON-41's marker/release split, read only at the immutable target commit.
import { GH, GIT, outputLines, redactRemoteCredentials, type CommandResult, type Seams } from "../seam/exec.js";
import { scrubbedGitEnv } from "../wc/worktree.js";
import { GIT_ENV } from "../schema/canonmirror.js";
import { parseRemoteUrl } from "../github/target.js";
import { remoteHost } from "../canon/checkout.js";
import { resolveHoldState } from "../release/hold.js";
import { postCutTagCheck } from "../release/postcut.js";
import { reconcileChangelog } from "../changelog/reconcile.js";
import { versionHeading } from "../changelog/completeness.js";
export interface TagPreconditions { readonly mode: "marker" | "release"; readonly previousTag: string; readonly trunk?: string; readonly changelog?: string; readonly fragmentDir?: string; readonly push?: boolean }
export type TagProof = { ok: true; sha: string; mode: "marker" | "release"; fragmentCount: number } | { ok: false; exit: 1 | 2; reason: string };
class Unreadable extends Error {}

function sectionEnd(lines: readonly string[], start: number, depth: number): number {
  const next = lines.findIndex((line, index) =>
    index > start && (versionHeading(line) !== null || (/^#{1,6}(?=[ \t]|$)/.exec(line)?.[0].length ?? 7) <= depth),
  );
  return next === -1 ? lines.length : next;
}

export function checkTagPreconditions(seams: Seams, cwd: string, at: string, name: string, options: TagPreconditions): TagProof {
  const env = { ...scrubbedGitEnv(seams.env), ...GIT_ENV, GIT_NO_LAZY_FETCH: "1" };
  const git = (args: string[]): string => {
    const result = seams.run(GIT, ["--no-replace-objects", "--no-lazy-fetch", ...args], { cwd, env });
    if (result.code !== 0 || result.spawnFailed) throw new Unreadable(`git ${args[0]}: ${redactRemoteCredentials(result.stderr.trim()) || `exit ${result.code}`}`);
    return result.stdout;
  };
  try {
    const trunk = options.trunk ?? "main";
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(trunk) || trunk.includes("..") || trunk.endsWith("/")) throw new Unreadable("--trunk must name one exact branch");
    if (at.startsWith("-") || /[\0\r\n]/.test(at)) throw new Unreadable("--at must name a commit without options");
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(options.previousTag) || options.previousTag.includes("..")) throw new Unreadable("--previous-tag must name a release tag");
    const remote = git(["remote", "get-url", "origin"]).trim(); const target = parseRemoteUrl(remote); const host = remoteHost(remote);
    if (target === null || host === null) throw new Unreadable("origin is not a readable GitHub repository identity");
    const gh = (args: string[]): CommandResult => seams.run(GH, args, { cwd, env: { GH_HOST: host } });
    if (options.push === true) {
      const destinations = outputLines(git(["remote", "get-url", "--push", "--all", "origin"]));
      const destination = destinations[0] ?? "";
      if (destinations.length !== 1 || remoteHost(destination) !== host || parseRemoteUrl(destination)?.slug.toLowerCase() !== target.slug.toLowerCase()) {
        throw new Unreadable("origin must have one push destination on the same GitHub host and repository as its fetch URL");
      }
    }
    const holdResult = gh(["variable", "get", "RELEASE_HOLD", "--repo", target.slug]);
    const hold = resolveHoldState(holdResult, "RELEASE_HOLD");
    if (hold.kind === "unreadable") throw new Unreadable(`RELEASE_HOLD could not be read: ${hold.detail}`);
    if (hold.kind === "held") return { ok: false, exit: 1, reason: `RELEASE_HOLD is active: ${hold.value}` };
    if (hold.kind === "unset" && holdResult.code !== 0) {
      const accessible = gh(["variable", "list", "--repo", target.slug, "--json", "name"]);
      if (accessible.spawnFailed || accessible.code !== 0) throw new Unreadable("RELEASE_HOLD could not be read and repository variable access could not be verified");
      const variables: unknown = JSON.parse(accessible.stdout);
      if (!Array.isArray(variables) || variables.some((entry) => typeof entry?.name !== "string" || entry.name === "RELEASE_HOLD")) {
        throw new Unreadable("repository variables did not confirm that RELEASE_HOLD is absent");
      }
    }
    const defaultBranch = gh(["repo", "view", target.slug, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]);
    if (defaultBranch.spawnFailed || defaultBranch.code !== 0 || defaultBranch.stdout.trim() === "") throw new Unreadable("could not read origin's default branch");
    if (defaultBranch.stdout.trim() !== trunk) return { ok: false, exit: 1, reason: "--trunk must identify origin's default branch" };
    const previousRef = `refs/tags/${options.previousTag}`;
    const previous = seams.run(GIT, ["--no-replace-objects", "--no-lazy-fetch", "rev-parse", "--verify", "--quiet", `${previousRef}^{commit}`], { cwd, env });
    if (previous.code === 1 && !previous.spawnFailed) return { ok: false, exit: 1, reason: `previous release tag '${options.previousTag}' is missing` };
    if (previous.code !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(previous.stdout.trim())) throw new Unreadable(`previous release tag '${options.previousTag}' could not be read`);
    const previousSha = previous.stdout.trim();
    const listingAtOrigin = git(["ls-remote", "--tags", "origin", previousRef, `${previousRef}^{}`]);
    const published = postCutTagCheck(options.previousTag, { listing: listingAtOrigin, expectedCommit: previousSha, expectedIsCommit: true });
    if (!published.ok && published.detail.startsWith("remote tag evidence is unreadable")) throw new Unreadable(published.detail);
    if (!published.ok) return { ok: false, exit: 1, reason: published.detail };
    const sha = git(["rev-parse", "--verify", "--end-of-options", `${at}^{commit}`]).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)) throw new Unreadable("target commit could not be resolved to an immutable SHA");
    const fragmentDir = options.fragmentDir ?? "changelog.d"; const changelog = options.changelog ?? "CHANGELOG.md";
    for (const path of [fragmentDir, changelog]) if (path === "" || path.startsWith("/") || path.split(/[\\/]/).some((part) => part === ".." || part === ".") || /[\0\r\n:]/.test(path)) throw new Unreadable("changelog and fragment paths must stay inside the target tree");
    const fragmentPaths = [...new Set(["changelog.d", fragmentDir])].map((path) => `:(literal)${path}`);
    const listing = git(["ls-tree", "-r", "--name-only", "-z", sha, "--", ...fragmentPaths]);
    const fragments = listing.split("\0").filter((path) => path !== "" && !path.endsWith("/.gitkeep"));
    if (options.mode === "release") {
      if (fragments.length > 0) return { ok: false, exit: 1, reason: `changelog fragments are not empty at ${sha}: ${fragments.length} uncollated fragment(s)` };
      if (changelog !== "CHANGELOG.md" && git(["ls-tree", "-z", sha, "--", "CHANGELOG.md"]) !== "") {
        return { ok: false, exit: 1, reason: "the target has CHANGELOG.md, which must be used for release reconciliation" };
      }
      const lines = git(["show", `${sha}:${changelog}`]).split(/\r\n?|\n/);
      const start = lines.findIndex((line) => versionHeading(line) !== null);
      const openingLine = lines[start] ?? "";
      const opening = versionHeading(openingLine);
      if (opening?.version !== name || !opening.dated || !opening.hasReleaseLabel) return { ok: false, exit: 1, reason: `${name} has no current CHANGELOG section with a release date or theme` };
      for (const [index, line] of lines.entries()) {
        const heading = /^(#{2,3})[ \t]+Unreleased(?:[ \t]+#+)?[ \t]*$/i.exec(line);
        if (heading?.[1] === undefined) continue;
        const contents = lines.slice(index + 1, sectionEnd(lines, index, heading[1].length)).join("\n").trim();
        if (contents !== "" && contents !== "_(nothing awaiting release.)_") return { ok: false, exit: 1, reason: "CHANGELOG Unreleased is not empty after collation" };
      }
      const shallow = git(["rev-parse", "--is-shallow-repository"]).trim();
      if (shallow === "true") throw new Unreadable("release reconciliation requires full Git history; this checkout is shallow");
      if (shallow !== "false") throw new Unreadable("could not determine whether release history is shallow");
      const predecessor = seams.run(GIT, ["--no-replace-objects", "--no-lazy-fetch", "merge-base", "--is-ancestor", previousSha, sha], { cwd, env });
      if (predecessor.spawnFailed || (predecessor.code !== 0 && predecessor.code !== 1)) throw new Unreadable("could not verify ancestry from the previous release tag");
      if (predecessor.code === 1 || previousSha === sha) return { ok: false, exit: 1, reason: "the previous release tag must identify an earlier ancestor of the release target" };
      const range = `${previousSha}..${sha}`;
      const section = lines.slice(start, sectionEnd(lines, start, opening.level)).join("\n");
      const fenced: Seams = { ...seams, run: (command, args, runOptions) => seams.run(command, command === GIT ? ["--no-replace-objects", "--no-lazy-fetch", ...args] : args, { ...runOptions, ...(command === GIT ? { env: { ...env, GIT_LITERAL_PATHSPECS: "1" } } : {}) }) };
      const reconciliation = reconcileChangelog(fenced, cwd, { range, changelogPath: changelog, changelogPathKind: "target-tree", changelogText: section, ownerRepo: target.slug, host, requireReleaseLabel: true, fragmentNames: [] });
      if (reconciliation.releasePrAllowance?.verdict === "terminal-unreadable" || reconciliation.releasePrAllowance?.verdict === "history-unreadable") throw new Unreadable(reconciliation.releasePrAllowance.detail);
      if (!reconciliation.ok) return { ok: false, exit: 1, reason: `CON-33 range is not reconciled: missing PRs ${reconciliation.missing.join(", ")}` };
    }
    const trackingRef = `refs/remotes/origin/${trunk}`;
    git(["fetch", "--no-tags", "--refmap=", "origin", `refs/heads/${trunk}:${trackingRef}`]);
    const ancestor = seams.run(GIT, ["--no-replace-objects", "--no-lazy-fetch", "merge-base", "--is-ancestor", sha, trackingRef], { cwd, env });
    if (ancestor.spawnFailed || ancestor.code > 1 || ancestor.code < 0) throw new Unreadable(`could not test reachability against origin/${trunk}`);
    if (ancestor.code === 1) return { ok: false, exit: 1, reason: `${sha} is not an ancestor of origin/${trunk}` };
    return { ok: true, sha, mode: options.mode, fragmentCount: fragments.length };
  } catch (error) { return { ok: false, exit: 2, reason: error instanceof Error ? error.message : String(error) }; }
}
