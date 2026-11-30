import { describe, it, expect } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { makeTempDir } from "../testing/tempdir.js";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { runFamily } from "../index.js";
import { defaultSeams } from "../seam/exec.js";
import { performSquash } from "./squash.js";
import { renderCommand } from "./mechanical.js";
import { wcCommand } from "./command.js";

const git = (root: string, ...argv: string[]): string => execFileSync("git", ["-C", root, ...argv], { encoding: "utf8" });
// The bounded win32 margin the other real-git wc suites carry (zheref/nen#712).
const REAL_GIT_SUITE_OPTIONS = process.platform === "win32" ? { timeout: 15_000 } : {};
const quiet = { out: (): void => {}, err: (): void => {} };

/** Fresh temp directories, every one removed after `body` whatever it does. */
async function withDirs(prefixes: readonly string[], body: (...dirs: string[]) => Promise<void> | void): Promise<void> {
  const dirs = prefixes.map(prefix => makeTempDir(prefix));
  try { await body(...dirs); }
  finally { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); }
}

function initRepo(root: string): void {
  git(root, "init", "-b", "main"); git(root, "config", "user.name", "Tester"); git(root, "config", "user.email", "test@example.test");
}

describe("wc squash: single-commit reword and safe recovery (NN#469, NN#609)", REAL_GIT_SUITE_OPTIONS, () => {
  it("rewrites a single unpublished commit and refuses it once published", () => withDirs(["nen-wc-reword-", "nen-wc-message-"], async (root, messages) => {
    initRepo(root);
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ commits: { allowedAttributionTrailers: ["Hatsu-Agent"] } }));
    writeFileSync(join(root, "file"), "base"); git(root, "add", "-A"); git(root, "commit", "-m", "test: base");
    git(root, "switch", "-c", "effort"); writeFileSync(join(root, "file"), "change"); git(root, "add", "-A"); git(root, "commit", "-m", "test: old message");
    const file = join(messages, "message"); writeFileSync(file, "test: corrected message\n");
    const invoke = async (): Promise<number> => runFamily(wcCommand, ["wc", "squash", "--onto", "main", "--message-file", file], root, false, quiet, defaultSeams());
    const original = git(root, "rev-parse", "HEAD");
    expect(await invoke()).toBe(2);
    expect(git(root, "rev-parse", "HEAD")).toBe(original);
    writeFileSync(file, "test: corrected message\n\nHatsu-Agent: tester\n");
    expect(await invoke()).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toContain("test: corrected message");
    expect(git(root, "rev-list", "--count", "main..HEAD").trim()).toBe("1");
    git(root, "remote", "add", "origin", root); git(root, "push", "-u", "origin", "effort");
    const before = git(root, "rev-parse", "HEAD");
    expect(await invoke()).toBe(2);
    expect(git(root, "rev-parse", "HEAD")).toBe(before);
  }));

  it("failed squash recovery restores commits without changing later working edits", () => withDirs(["nen-wc-recover-"], root => {
    initRepo(root);
    writeFileSync(join(root, "file"), "base"); git(root, "add", "-A"); git(root, "commit", "-m", "test: base");
    const base = git(root, "rev-parse", "HEAD").trim();
    writeFileSync(join(root, "file"), "change"); git(root, "add", "-A"); git(root, "commit", "-m", "test: change");
    const before = git(root, "rev-parse", "HEAD");
    expect(() => performSquash(defaultSeams(), root, base, join(root, "missing-message"))).toThrow(renderCommand(["git", "-C", root, "reset", "--soft", "ORIG_HEAD"]));
    writeFileSync(join(root, "file"), "later uncommitted edit");
    git(root, "reset", "--soft", "ORIG_HEAD");
    expect(git(root, "rev-parse", "HEAD")).toBe(before);
    expect(git(root, "diff")).toContain("later uncommitted edit");
  }));

  it("keeps the reworded commit's author and author date; only the committer is the runner (Nobunaga r2 on #617)", () => withDirs(["nen-wc-author-", "nen-wc-author-message-"], async (root, messages) => {
    initRepo(root);
    writeFileSync(join(root, "file"), "base"); git(root, "add", "-A"); git(root, "commit", "-m", "test: base");
    git(root, "switch", "-c", "effort"); writeFileSync(join(root, "file"), "change"); git(root, "add", "-A");
    git(root, "-c", "user.name=Original Author", "-c", "user.email=original@example.test", "commit", "--date=1500000000 +0200", "-m", "test: old");
    const file = join(messages, "message"); writeFileSync(file, "test: reworded\n\nHatsu-Agent: tester\n");
    expect(await runFamily(wcCommand, ["wc", "squash", "--onto", "main", "--message-file", file], root, false, quiet, defaultSeams())).toBe(0);
    expect(git(root, "log", "-1", "--format=%s%n%an%n%ae%n%ad%n%cn", "--date=raw").trim().split("\n")).toEqual(["test: reworded", "Original Author", "original@example.test", "1500000000 +0200", "Tester"]);
  }));

  it("rewords an empty unpublished commit without dropping it", () => withDirs(["nen-wc-empty-", "nen-wc-empty-message-"], async (root, messages) => {
    initRepo(root);
    git(root, "commit", "--allow-empty", "-m", "test: base"); git(root, "switch", "-c", "effort");
    git(root, "commit", "--allow-empty", "-m", "test: old");
    const file = join(messages, "message"); writeFileSync(file, "test: new message\n\nHatsu-Agent: tester\n");
    expect(await runFamily(wcCommand, ["wc", "squash", "--onto", "main", "--message-file", file], root, false, quiet, defaultSeams())).toBe(0);
    expect(git(root, "rev-list", "--count", "main..HEAD").trim()).toBe("1");
    expect(git(root, "log", "-1", "--format=%s").trim()).toBe("test: new message");
  }));
});

describe("wc catch-up: merge identity (NN#445)", () => {
  it.each(["Hatsu-Agent:   ", "Hatsu-Agent: \t"])("refuses empty identity %j before Git", trailer => withDirs(["nen-wc-identity-"], async root => {
    const seams = { ...defaultSeams(), run: (): never => { throw new Error("Git must not run"); } };
    expect(await runFamily(wcCommand, ["wc", "catch-up", "--base", "main", "--trailer", trailer], root, false, quiet, seams)).toBe(2);
  }));
});
