import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../testing/tempdir.js";
import { gitEntryKind, isLinkedCheckout } from "./linked.js";

const HAVE_MKFIFO = process.platform !== "win32" && spawnSync("mkfifo", ["--help"], { encoding: "utf8" }).error === undefined;

/** A checkout whose `.git` is a gitdir file pointing at a separate directory. */
function gitdirCheckout(commondir: "file" | "fifo" | "none"): string {
  const root = makeTempDir("nen-linked-");
  const gitDir = makeTempDir("nen-linked-gitdir-");
  if (commondir === "file") writeFileSync(join(gitDir, "commondir"), "../..\n");
  if (commondir === "fifo") spawnSync("mkfifo", [join(gitDir, "commondir")]);
  writeFileSync(join(root, ".git"), `gitdir: ${gitDir}\n`);
  return root;
}

describe("gitEntryKind -- what a checkout's .git entry is (zheref/nen#533, #620)", () => {
  it("answers none, directory, linked-worktree and gitdir-file for the four layouts", () => {
    expect(gitEntryKind(makeTempDir("nen-linked-none-"))).toBe("none");
    const plain = makeTempDir("nen-linked-dir-");
    mkdirSync(join(plain, ".git"));
    expect(gitEntryKind(plain)).toBe("directory");
    expect(gitEntryKind(gitdirCheckout("file"))).toBe("linked-worktree");
    expect(isLinkedCheckout(gitdirCheckout("file"))).toBe(true);
    // A submodule or --separate-git-dir: a gitdir file with no commondir.
    expect(gitEntryKind(gitdirCheckout("none"))).toBe("gitdir-file");
    expect(isLinkedCheckout(gitdirCheckout("none"))).toBe(false);
  });

  it("reads nothing that is not a regular file: a .git that is not a gitdir line is none", () => {
    const root = makeTempDir("nen-linked-junk-");
    writeFileSync(join(root, ".git"), "not a gitdir line\n");
    expect(gitEntryKind(root)).toBe("none");
  });

  it.skipIf(process.platform === "win32")("treats a symlinked .git as the directory it resolves to", () => {
    const real = makeTempDir("nen-linked-real-");
    const root = makeTempDir("nen-linked-link-");
    symlinkSync(real, join(root, ".git"));
    expect(gitEntryKind(root)).toBe("directory");
  });

  it.skipIf(!HAVE_MKFIFO)("never opens a FIFO at .git or at commondir, so it cannot block (Feitan F5)", () => {
    const root = makeTempDir("nen-linked-fifo-");
    spawnSync("mkfifo", [join(root, ".git")]);
    expect(gitEntryKind(root)).toBe("none");
    expect(gitEntryKind(gitdirCheckout("fifo"))).toBe("gitdir-file");
  });
});
