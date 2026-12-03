import { describe, it, expect } from "vitest";
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { makeTempDir } from "../testing/tempdir.js";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { runFamily } from "../index.js";
import { defaultSeams } from "../seam/exec.js";
import { wcCommand } from "./command.js";
import { EXIT_NOTHING_STAGED, STAGE_CONTRACT } from "./stage.js";

const git = (root: string, ...argv: string[]): string => execFileSync("git", ["-C", root, ...argv], { encoding: "utf8" });
// The same bounded win32 margin the catch-up and worktree real-git suites carry
// (zheref/nen#712): a shared Windows runner can spend most of the default 5 s on
// process start-up alone; every other platform keeps vitest's own default.
const REAL_GIT_SUITE_OPTIONS = process.platform === "win32" ? { timeout: 15_000 } : {};

/** A fresh repository with an identity, removed after `body` whatever it does. */
async function inRepo(prefix: string, body: (root: string) => Promise<void>): Promise<void> {
  const root = makeTempDir(prefix);
  try {
    git(root, "init", "-b", "main"); git(root, "config", "user.name", "Tester"); git(root, "config", "user.email", "test@example.test");
    await body(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function stage(root: string, argv: readonly string[], json = false): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [], err: string[] = [];
  const code = await runFamily(wcCommand, ["wc", "stage", ...argv], root, json, { out: line => out.push(line), err: line => err.push(line) }, defaultSeams());
  return { code, out, err };
}

describe("nen wc stage, against the real git", REAL_GIT_SUITE_OPTIONS, () => {
  it("stages tracked deletion and other changes despite an absent untracked directory", () => inRepo("nen-wc-stage-", async root => {
    mkdirSync(join(root, "deleted")); writeFileSync(join(root, "deleted/file"), "old"); git(root, "add", "-A"); git(root, "commit", "-m", "test: initial");
    rmSync(join(root, "deleted"), { recursive: true }); writeFileSync(join(root, "other"), "new");
    const literalName = process.platform === "win32" ? "literal name" : "line\nbreak";
    writeFileSync(join(root, literalName), "raw"); writeFileSync(join(root, "linebreak"), "lookalike");
    const result = await stage(root, ["--", "deleted", "vanished", "other", literalName], true);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join(""))).toEqual({ contract: STAGE_CONTRACT, verdict: "staged", paths: ["deleted", "other", literalName], skipped: ["vanished"] });
    expect(git(root, "diff", "--cached", "--name-status")).toContain("D\tdeleted/file");
    expect(git(root, "diff", "--cached", "--name-status")).toContain("A\tother");
    expect(git(root, "diff", "--cached", "--name-only", "-z").split("\0")).toContain(literalName);
    expect(git(root, "diff", "--cached", "--name-only", "-z").split("\0")).not.toContain("linebreak");
  }));

  it("refuses subdirectory roots and foreign list flags without staging", () => inRepo("nen-wc-stage-root-", async root => {
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "file"), "root");
    writeFileSync(join(root, "sub/file"), "sub");
    expect((await stage(join(root, "sub"), ["--", "file"])).code).toBe(2);
    expect((await stage(root, ["--copy-from-core", "file", "--", "file"])).code).toBe(2);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  }));

  it("refuses an EMPTY path at exit 2 -- ':(top,literal)' with no name would stage the whole tree (Nobunaga r2 on #617)", () => inRepo("nen-wc-stage-emptypath-", async root => {
    writeFileSync(join(root, "a"), "a"); writeFileSync(join(root, "b"), "b");
    const result = await stage(root, ["--", "a", ""]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("empty path");
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  }));

  it("dry-run names only selected paths and leaves the index unchanged", () => inRepo("nen-wc-stage-dry-", async root => {
    writeFileSync(join(root, "file"), "new");
    const result = await stage(root, ["--dry-run", "--", "file", "missing"]);
    expect(result.code).toBe(0);
    expect(result.out).toEqual(["would stage: file", "skipped (absent and untracked): missing"]);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  }));

  it.skipIf(process.platform === "win32")("stages a dangling symlink", () => inRepo("nen-wc-stage-link-", async root => {
    symlinkSync("missing", join(root, "link"));
    expect((await stage(root, ["--", "link"])).code).toBe(0);
    expect(git(root, "ls-files", "--stage")).toContain("120000");
  }));

  it("refuses a gitignored path at exit 2 BEFORE the add: the other paths are not staged either", () => inRepo("nen-wc-stage-ignored-", async root => {
    writeFileSync(join(root, ".gitignore"), "build/\n"); git(root, "add", ".gitignore"); git(root, "commit", "-m", "test: ignore");
    mkdirSync(join(root, "build")); writeFileSync(join(root, "build/out"), "x"); writeFileSync(join(root, "kept"), "y");
    const result = await stage(root, ["--", "kept", "build"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/gitignored path\(s\), and staged nothing: build/);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  }));

  it("stages a TRACKED file under an ignore rule: check-ignore consults the index", () => inRepo("nen-wc-stage-tracked-ignored-", async root => {
    writeFileSync(join(root, "app.log"), "a"); git(root, "add", "app.log"); git(root, "commit", "-m", "test: tracked log");
    writeFileSync(join(root, ".gitignore"), "*.log\n"); writeFileSync(join(root, "app.log"), "b");
    expect((await stage(root, ["--", "app.log"])).code).toBe(0);
    expect(git(root, "diff", "--cached", "--name-only").trim()).toBe("app.log");
  }));

  it(`answers exit ${EXIT_NOTHING_STAGED}, verdict nothing-to-stage, when every path is absent and untracked -- real and dry-run`, () => inRepo("nen-wc-stage-empty-", async root => {
    for (const dry of [[], ["--dry-run"]]) {
      const result = await stage(root, [...dry, "--", "gone", "also-gone"], true);
      expect(result.code).toBe(EXIT_NOTHING_STAGED);
      expect(JSON.parse(result.out.join(""))).toEqual({ contract: STAGE_CONTRACT, verdict: "nothing-to-stage", paths: [], skipped: ["gone", "also-gone"] });
    }
    const plain = await stage(root, ["--", "gone"]);
    expect(plain.out).toContain("nothing staged: every named path is absent and untracked");
  }));

  it("treats a path under a regular file (ENOTDIR) as absent, never as an unexplained exit 1", () => inRepo("nen-wc-stage-enotdir-", async root => {
    writeFileSync(join(root, "file"), "x");
    const result = await stage(root, ["--", "file", "file/sub"], true);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join(""))).toMatchObject({ paths: ["file"], skipped: ["file/sub"] });
  }));
});
