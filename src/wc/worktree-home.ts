// src/wc/worktree-home.ts -- WHERE a managed worktree stands.
//
// THE DEFAULT is outside the parent repository:
//   $HOME/.nen/worktrees/<repo-key>/<name>
// A checkout nested in the parent's gitignored `.nen/` is a valid git
// worktree (`git rev-parse --show-toplevel` succeeds) and still looks like
// "not a repository" to Cursor / Grok Build, whose Git extension skips
// ignored folders. `$HOME/.nen` is not inside any project tree, so opening
// the worktree folder is opening a repository of its own.
//
// THE LEGACY PATH, `<core>/.nen/worktrees/<name>`, stays readable: an
// already-created worktree keeps being listed, reused, moved and cleaned
// up at the path it already occupies. New names go to the default.
//
// HOME is the same absolute-home rule the rest of nen uses: HOME when it
// is absolute, otherwise USERPROFILE (Windows). A relative or missing
// home is a refusal, never a silent fall-back into the repository.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, join, posix, resolve, sep, win32 } from "node:path";

/** Historical location, relative to core. Still honoured when already present. */
export const LEGACY_WORKTREES_DIR = ".nen/worktrees";

/** User-level worktree root, relative to the home directory. */
export const USER_WORKTREES_DIR = ".nen/worktrees";

function absoluteHome(value: string | undefined): value is string {
  return value !== undefined && value !== "" && (posix.isAbsolute(value) || win32.isAbsolute(value));
}

export function userHomeDir(
  env: Readonly<Record<string, string | undefined>>,
): { path: string | null; reason: string | null } {
  const home = env["HOME"];
  if (absoluteHome(home)) return { path: home, reason: null };
  const profile = env["USERPROFILE"];
  if (absoluteHome(profile)) return { path: profile, reason: null };
  return {
    path: null,
    reason: "no absolute HOME (or USERPROFILE) is set, so there is no user directory to keep worktrees outside the repository",
  };
}

/** A filesystem-safe, collision-resistant key for one core checkout. */
export function repoWorktreeKey(core: string): string {
  const raw = basename(core);
  const safe = raw.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").replace(/\.+$/, "") || "repo";
  const hash = createHash("sha256").update(core).digest("hex").slice(0, 12);
  return `${safe.slice(0, 40)}-${hash}`;
}

export function defaultWorktreesRoot(home: string): string {
  return join(home, ".nen", "worktrees");
}

export function defaultWorktreeParent(home: string, core: string): string {
  return join(defaultWorktreesRoot(home), repoWorktreeKey(core));
}

export function defaultWorktreePath(home: string, core: string, name: string): string {
  return join(defaultWorktreeParent(home, core), name);
}

export function legacyWorktreeParent(core: string): string {
  return join(core, ".nen", "worktrees");
}

export function legacyWorktreePath(core: string, name: string): string {
  return join(legacyWorktreeParent(core), name);
}

/**
 * True when `worktree` sits under a git checkout's `.nen/` directory -- the
 * layout Cursor / Grok Build often refuse to treat as a repository. The
 * user-level `$HOME/.nen/worktrees/` tree is excluded: that `.nen` is not
 * inside a project.
 */
export function isLegacyIgnoredWorktree(
  worktree: string,
  env: Readonly<Record<string, string | undefined>> = {},
): boolean {
  const resolved = resolve(worktree);
  const home = userHomeDir(env).path;
  const userRoot = home === null ? null : resolve(defaultWorktreesRoot(home));
  if (userRoot !== null && (resolved === userRoot || resolved.startsWith(userRoot + sep))) return false;

  let current = resolved;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return false;
    if (basename(current) === ".nen" && existsSync(join(parent, ".git"))) return true;
    current = parent;
  }
}

export const LEGACY_IDE_WARNING =
  "this worktree sits under a parent repository's .nen/ directory. Cursor / Grok Build often report that folder as not a git repository because .nen/ is gitignored. Recreate it with 'nen wc worktree' so it lands under $HOME/.nen/worktrees/, or keep using this path from a terminal.";
