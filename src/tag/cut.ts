// src/tag/cut.ts -- `nen tag cut --at <sha>`, getsuga §4: "pin the commit
// explicitly -- 'cut from main' is not an instruction a script can follow".
//
// THE SHA IS THE CALLER'S, ALWAYS -- never HEAD, never re-resolved here. The
// skill's own incident is exactly this class of bug: main advances between a
// release PR merging and the cut running, and a script that tags "the current
// HEAD" tags a LATER commit than the one that was verified. This module
// refuses to default; --at is required, and it is checked for reachability
// and non-existence before a single write.
//
// NEVER AUTO-PUSHED. Pushing a tag is a separate, explicit step
// (--push) -- the same discipline every other mutating verb in this
// repository already applies (--dry-run everywhere else): a tag that exists
// only locally can be inspected and discarded; one already pushed to a shared
// remote cannot be un-cut. "Never re-tag, never move a tag, never force a
// tag" -- this module creates a local tag once and stops there unless the
// caller explicitly asked for the push too.

import { scrubbedGitEnv } from "../wc/worktree.js";
import { GIT_ENV } from "../schema/canonmirror.js";
import { checkTagPreconditions } from "./preconditions.js";
import { GIT, outputLines, type Seams } from "../seam/exec.js";

export interface CutTagOptions {
  readonly mode?: "marker" | "release";
  readonly previousTag?: string;
  readonly changelog?: string;
  readonly fragmentDir?: string;
  readonly name: string;
  readonly at: string;
  readonly message?: string;
  readonly trunk?: string;
  readonly push?: boolean;
}

export interface CutTagResult {
  readonly exit?: 1 | 2;
  readonly mode?: "marker" | "release";
  readonly fragmentCount?: number;
  readonly ok: boolean;
  readonly pushed: boolean;
  readonly log: readonly string[];
  readonly error: string | null;
}

function run(
  seams: Seams,
  args: readonly string[],
  cwd: string,
): { code: number; stdout: string; stderr: string; spawnFailed: boolean } {
  const result = seams.run(GIT, ["--no-replace-objects", "--no-lazy-fetch", ...args], { cwd, env: { ...scrubbedGitEnv(seams.env), ...GIT_ENV } });
  return { code: result.code, stdout: result.stdout, stderr: result.stderr, spawnFailed: result.spawnFailed };
}

export function cutTag(seams: Seams, cwd: string, options: CutTagOptions): CutTagResult {
  const log: string[] = [];
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(options.name) || options.name.includes("..") || options.name.endsWith("/")) return {ok:false,pushed:false,exit:2,log,error:"--name must name one exact tag"};
  const trunk = options.trunk ?? "main";

  // "Does not exist" is a claim that must be VERIFIED, never assumed from a
  // failed check. An unreachable remote, an expired credential, a flaky
  // proxy -- any of these makes `ls-remote`/`tag -l` fail without answering
  // the question, and treating that failure as "not found" is exactly the
  // "found nothing" vs "could not look" confusion this module exists to
  // avoid (../issue/search.ts:205-208 draws the same line). A tag is never
  // cut on a name whose existence was never actually checked.
  const existsRemote = run(seams, ["ls-remote", "--tags", "origin", options.name], cwd);
  if (existsRemote.code !== 0) {
    return {
      ok: false,
      pushed: false,
      log,
      exit: 2,
      error: `could not determine whether '${options.name}' already exists on origin (${outputLines(existsRemote.stderr).join(" ") || `exit ${existsRemote.code}`}) -- a tag is never cut on an unverified name`,
    };
  }
  if (existsRemote.stdout.trim() !== "") {
    return {
      ok: false,
      pushed: false,
      log,
      error: `tag '${options.name}' already exists on origin -- re-tagging is never the fix; cut a new name if this was a mistake`,
    };
  }
  const existsLocal = run(seams, ["tag", "-l", options.name], cwd);
  if (existsLocal.code !== 0) {
    return {
      ok: false,
      pushed: false,
      log,
      exit: 2,
      error: `could not determine whether '${options.name}' already exists locally (${outputLines(existsLocal.stderr).join(" ") || `exit ${existsLocal.code}`}) -- a tag is never cut on an unverified name`,
    };
  }
  if (existsLocal.stdout.trim() !== "") {
    return { ok: false, pushed: false, log, error: `tag '${options.name}' already exists locally -- never re-tagged` };
  }
  log.push(`'${options.name}' does not exist locally or on origin`);

  // ALWAYS ANNOTATED, never lightweight. bankai-core's own tag_cut.sh cuts an
  // annotated tag, and bankai-core's own releases are annotated tag objects
  // (`git cat-file -t v0.11.3` -> `tag`, not `commit`) -- a lightweight tag
  // from an omitted --message would differ in KIND from every release this
  // system has made, and any tooling that resolves `v*^{}` or reads a tagger
  // date would see it. When no --message is given the tag name itself is the
  // message, rather than making the flag required.
  if (options.previousTag === undefined) return { ok: false, pushed: false, log, error: "--previous-tag is required to verify CON-41", exit: 2 };
  const proof = checkTagPreconditions(seams, cwd, options.at, options.name, { mode: options.mode ?? "release", trunk, previousTag: options.previousTag, ...(options.changelog === undefined ? {} : { changelog: options.changelog }), ...(options.fragmentDir === undefined ? {} : { fragmentDir: options.fragmentDir }), push: options.push });
  if (!proof.ok) return { ok: false, pushed: false, log, error: proof.reason, exit: proof.exit };
  const annotation = `${options.message ?? options.name}\n\nmode: ${proof.mode}\nuncollated fragments: ${proof.fragmentCount}`;
  const tagArgs = ["tag", "-a", "-m", annotation, options.name, proof.sha];
  const tag = run(seams, tagArgs, cwd);
  if (tag.code !== 0) {
    return {
      ok: false,
      pushed: false,
      log,
      error: `git tag failed: ${outputLines(tag.stderr).join(" ") || `exit ${tag.code}`}`,
    };
  }
  log.push(`created local tag '${options.name}' at ${proof.sha}`);

  if (options.push !== true) {
    log.push("NOT pushed -- pass --push to push this tag; it is never automatic");
    return { ok: true, pushed: false, log, error: null, mode: proof.mode, fragmentCount: proof.fragmentCount };
  }

  const tagRef = `refs/tags/${options.name}`;
  const push = run(seams, ["push", "origin", `${tagRef}:${tagRef}`], cwd);
  if (push.code !== 0) {
    return {
      ok: false,
      pushed: false,
      log,
      error: `tag created locally but the push failed: ${outputLines(push.stderr).join(" ") || `exit ${push.code}`}`,
    };
  }
  log.push(`pushed '${options.name}' to origin`);
  return { ok: true, pushed: true, log, error: null, mode: proof.mode, fragmentCount: proof.fragmentCount };
}
