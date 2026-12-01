// src/repo/linked.ts -- "what is this directory's .git entry, and is it a
// LINKED WORKTREE?", asked once for the whole CLI.
//
// Two families ask it and neither may import the other's internals:
// ../shu/detect.ts keeps a nested linked worktree out of lane discovery
// (zheref/nen#533 AC-1), and ../scaffold/init.ts decides which recourse its
// hook refusal names (zheref/nen#533 AC-3). A submodule and a
// `--separate-git-dir` repository also carry a gitdir FILE, but no
// `commondir`: they are repositories of their own, not linked worktrees.
//
// ONLY REGULAR FILES ARE READ. Both `.git` and the `commondir` it leads to
// are lstat'ed first and read only when they are regular files: a FIFO there
// would block the read forever, and a symlink is not how git lays either one
// out. Nothing here throws; an unreadable or odd layout answers "none" or
// "gitdir-file", never "linked-worktree".

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** What a directory's `.git` entry is, as far as hooks and lanes care. */
export type GitEntryKind = "none" | "directory" | "linked-worktree" | "gitdir-file";

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The kind of `.git` entry `directory` carries. A symlinked `.git` that
 * resolves to a directory is a `directory`: that layout is legitimate, and
 * the hooks inside it are the ones git reads.
 */
export function gitEntryKind(directory: string): GitEntryKind {
  const dotGit = join(directory, ".git");
  let entry;
  try {
    entry = lstatSync(dotGit);
  } catch {
    return "none";
  }
  if (entry.isDirectory()) return "directory";
  if (entry.isSymbolicLink()) {
    try {
      return statSync(dotGit).isDirectory() ? "directory" : "none";
    } catch {
      return "none";
    }
  }
  if (!entry.isFile()) return "none";
  let target: string;
  try {
    const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(readFileSync(dotGit, "utf8"));
    if (match?.[1] === undefined) return "none";
    target = resolve(directory, match[1]);
  } catch {
    return "none";
  }
  const commondir = join(target, "commondir");
  if (!isRegularFile(commondir)) return "gitdir-file";
  try {
    return readFileSync(commondir, "utf8").trim() !== "" ? "linked-worktree" : "gitdir-file";
  } catch {
    return "gitdir-file";
  }
}

/** True when `directory` is a linked worktree: a gitdir file whose target carries `commondir`. */
export function isLinkedCheckout(directory: string): boolean {
  return gitEntryKind(directory) === "linked-worktree";
}
