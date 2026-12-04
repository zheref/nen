import { plainLine } from "../cli/plain.js";
import { lstatSync, realpathSync, type Stats } from "node:fs";
import { relative, resolve, isAbsolute, sep } from "node:path";
import { emit, requireRepoFlag, VerbUsageError, type CommandContext } from "../cli/command.js";
import { assertRepoRoot } from "../repo/root.js";
import { GIT } from "../seam/exec.js";

/** The `--json` contract of `nen wc stage` (Nobunaga r1 on #617). */
export const STAGE_CONTRACT = "nen.wc.stage/v0.1";

/**
 * Exit for "nothing to stage": every named path was absent and untracked. The
 * same code, for the same fact, as `nen stage list`'s empty add list
 * (`EXIT_EMPTY` in ../stage/command.ts) -- never a success that staged nothing.
 */
export const EXIT_NOTHING_STAGED = 3;

/**
 * The directory entry at `path`, or `undefined` when there is none. ENOTDIR is
 * "none" too: `file/sub` where `file` is a regular file names no entry, the
 * same as a missing path, and is then judged by the tracked-deletion read.
 */
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** Stage literal repository paths, including tracked paths deleted from disk. */
export function stage(context: CommandContext): number {
  const root = assertRepoRoot({ repoFlag: requireRepoFlag(context, "It is the index being staged.") });
  const top = context.seams.run(GIT, ["rev-parse", "--show-toplevel"], { cwd: root });
  const topPath = top.stdout.replace(/\r?\n$/, "");
  if (top.code !== 0 || top.spawnFailed || !topPath) throw new VerbUsageError("wc stage requires a Git working-tree root.");
  if (realpathSync(topPath) !== realpathSync(root)) throw new VerbUsageError(`--repo must name the working-tree root: ${plainLine(topPath)}`);
  for (const flag of Object.keys(context.args.lists)) throw new VerbUsageError(`--${flag} is not read by wc stage.`);
  if (context.args.passthrough.length && context.args.positionals.length > 2) throw new VerbUsageError("wc stage accepts paths before or after --, not both.");
  for (const flag of Object.keys(context.args.values)) if (flag !== "repo") throw new VerbUsageError(`--${flag} is not read by wc stage.`);
  for (const flag of context.args.booleans) if (!["dry-run", "json"].includes(flag)) throw new VerbUsageError(`--${flag} is not read by wc stage.`);
  const paths = context.args.passthrough.length ? context.args.passthrough : context.args.positionals.slice(2);
  if (!paths.length) throw new VerbUsageError("wc stage requires repository-relative paths after --.");
  for (const path of paths) {
    const rel = relative(root, resolve(root, path));
    // AN EMPTY PATH IS REFUSED (Nobunaga r2 on #617): ':(top,literal)' with no
    // name is the repository top, so `git add -A` would stage the whole tree.
    if (path === "") throw new VerbUsageError("wc stage refuses an empty path: ':(top,literal)' with no name is the whole repository.");
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(path) || path.includes("\0")) throw new VerbUsageError(`wc stage refuses a path outside --repo: ${plainLine(path)}`);
  }
  const selected: string[] = [];
  const skipped: string[] = [];
  for (const path of paths) {
    if (entryAt(resolve(root, path))) { selected.push(path); continue; }
    const tracked = context.seams.run(GIT, ["ls-files", "--cached", "-z", "--", `:(top,literal)${path}`], { cwd: root });
    if (tracked.code !== 0 || tracked.spawnFailed) { context.io.err("wc stage could not read tracked deletions; nothing staged."); return 1; }
    (tracked.stdout.length ? selected : skipped).push(path);
  }
  // A GITIGNORED PATH IS REFUSED BEFORE ANYTHING IS STAGED (Nobunaga r1 on
  // #617). `git add -A` stages every other path and THEN exits 1 on an ignored
  // one, so the index would already have moved under a failure that never says
  // what landed. `check-ignore` consults the index, so a tracked path under an
  // ignore rule is not reported and stages as usual.
  if (selected.length) {
    const ignoredRead = context.seams.run(GIT, ["check-ignore", "-z", "--stdin"], { cwd: root, stdin: selected.map(path => `${path}\0`).join("") });
    if (ignoredRead.spawnFailed || (ignoredRead.code !== 0 && ignoredRead.code !== 1)) {
      context.io.err(`wc stage could not read which paths are gitignored; nothing staged: ${plainLine(ignoredRead.stderr)}`);
      return 1;
    }
    const ignored = ignoredRead.stdout.split("\0").filter(Boolean);
    if (ignored.length) throw new VerbUsageError(`wc stage refuses gitignored path(s), and staged nothing: ${ignored.map(plainLine).join(", ")}. Drop them, or stage them deliberately with 'git add -f'.`);
  }
  const verdict = (staged: string): string => selected.length ? staged : "nothing-to-stage";
  const code = selected.length ? 0 : EXIT_NOTHING_STAGED;
  const skippedLines = skipped.map(path => `skipped (absent and untracked): ${plainLine(path)}`);
  const emptyLine = selected.length ? [] : ["nothing staged: every named path is absent and untracked"];
  if (context.args.booleans.has("dry-run")) {
    emit(context.io, context.json, { contract: STAGE_CONTRACT, verdict: verdict("dry-run"), paths: selected, skipped }, [...selected.map(path => `would stage: ${plainLine(path)}`), ...skippedLines, ...emptyLine]);
    return code;
  }
  if (selected.length) {
    const result = context.seams.run(GIT, ["add", "-A", "--", ...selected.map(path => `:(top,literal)${path}`)], { cwd: root });
    if (result.code !== 0 || result.spawnFailed) { context.io.err(`wc stage failed: ${plainLine(result.stderr)}`); return 1; }
  }
  emit(context.io, context.json, { contract: STAGE_CONTRACT, verdict: verdict("staged"), paths: selected, skipped }, [...selected.map(path => `staged: ${plainLine(path)}`), ...skippedLines, ...emptyLine]);
  return code;
}
