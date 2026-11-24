import { describe, it, expect } from "vitest";
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { makeTempDir } from "../testing/tempdir.js";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { runFamily } from "../index.js";
import { defaultSeams } from "../seam/exec.js";
import { performSquash } from "./squash.js";
import { renderCommand } from "./mechanical.js";
import { wcCommand } from "./command.js";

const git = (root: string, ...argv: string[]): string => execFileSync("git", ["-C", root, ...argv], { encoding: "utf8" });
describe("wc deletion staging and single-commit reword", () => {
  it("stages tracked deletion and other changes despite an absent untracked directory", async () => {
    const root = makeTempDir("nen-wc-stage-");
    try {
      git(root, "init", "-b", "main"); git(root, "config", "user.name", "Tester"); git(root, "config", "user.email", "test@example.test");
      mkdirSync(join(root, "deleted")); writeFileSync(join(root, "deleted/file"), "old"); git(root, "add", "-A"); git(root, "commit", "-m", "test: initial");
      rmSync(join(root, "deleted"), { recursive: true }); writeFileSync(join(root, "other"), "new");
      const literalName = process.platform === "win32" ? "literal name" : "line\nbreak";
      writeFileSync(join(root, literalName), "raw"); writeFileSync(join(root, "linebreak"), "lookalike");
      const out: string[] = [];
      const code = await runFamily(wcCommand, ["wc", "stage", "--", "deleted", "vanished", "other", literalName], root, true, { out: line => out.push(line), err: () => {} }, defaultSeams());
      expect(code).toBe(0);
      expect(JSON.parse(out.join(""))).toMatchObject({ paths: ["deleted", "other", literalName], skipped: ["vanished"] });
      expect(git(root, "diff", "--cached", "--name-status")).toContain("D\tdeleted/file");
      expect(git(root, "diff", "--cached", "--name-status")).toContain("A\tother");
      expect(git(root, "diff", "--cached", "--name-only", "-z").split("\0")).toContain(literalName);
      expect(git(root, "diff", "--cached", "--name-only", "-z").split("\0")).not.toContain("linebreak");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("rewrites a single unpublished commit and refuses it once published", async () => {
    const root = makeTempDir("nen-wc-reword-");
    const messages = makeTempDir("nen-wc-message-");
    try {
      git(root, "init", "-b", "main"); git(root, "config", "user.name", "Tester"); git(root, "config", "user.email", "test@example.test");
      mkdirSync(join(root, "nen"));
      writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ commits: { allowedAttributionTrailers: ["Hatsu-Agent"] } }));
      writeFileSync(join(root, "file"), "base"); git(root, "add", "-A"); git(root, "commit", "-m", "test: base");
      git(root, "switch", "-c", "effort"); writeFileSync(join(root, "file"), "change"); git(root, "add", "-A"); git(root, "commit", "-m", "test: old message");
      const file = join(messages, "message"); writeFileSync(file, "test: corrected message\n");
      const invoke = async (): Promise<number> => runFamily(wcCommand, ["wc", "squash", "--onto", "main", "--message-file", file], root, false, { out: () => {}, err: () => {} }, defaultSeams());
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
    } finally { rmSync(root, { recursive: true, force: true }); rmSync(messages, { recursive: true, force: true }); }
  });
  it("failed squash recovery restores commits without changing later working edits", () => {
    const root = makeTempDir("nen-wc-recover-");
    try {
      git(root, "init", "-b", "main"); git(root, "config", "user.name", "Tester"); git(root, "config", "user.email", "test@example.test");
      writeFileSync(join(root, "file"), "base"); git(root, "add", "-A"); git(root, "commit", "-m", "test: base");
      const base = git(root, "rev-parse", "HEAD").trim();
      writeFileSync(join(root, "file"), "change"); git(root, "add", "-A"); git(root, "commit", "-m", "test: change");
      const before = git(root, "rev-parse", "HEAD");
      expect(() => performSquash(defaultSeams(), root, base, join(root, "missing-message"))).toThrow(renderCommand(["git", "-C", root, "reset", "--soft", "ORIG_HEAD"]));
      writeFileSync(join(root, "file"), "later uncommitted edit");
      git(root, "reset", "--soft", "ORIG_HEAD");
      expect(git(root, "rev-parse", "HEAD")).toBe(before);
      expect(git(root, "diff")).toContain("later uncommitted edit");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("refuses subdirectory roots and foreign list flags without staging", async () => {
    const root = makeTempDir("nen-wc-stage-root-");
    git(root, "init", "-b", "main");
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "file"), "root");
    writeFileSync(join(root, "sub/file"), "sub");
    const io = { out: (): void => {}, err: (): void => {} };
    expect(await runFamily(wcCommand, ["wc", "stage", "--", "file"], join(root, "sub"), false, io, defaultSeams())).toBe(2);
    expect(await runFamily(wcCommand, ["wc", "stage", "--copy-from-core", "file", "--", "file"], root, false, io, defaultSeams())).toBe(2);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  });
  it("dry-run names only selected paths and leaves the index unchanged", async () => {
    const root = makeTempDir("nen-wc-stage-dry-");
    git(root, "init", "-b", "main"); writeFileSync(join(root, "file"), "new");
    const out: string[] = [];
    expect(await runFamily(wcCommand, ["wc", "stage", "--dry-run", "--", "file", "missing"], root, false, { out: line => out.push(line), err: () => {} }, defaultSeams())).toBe(0);
    expect(out).toEqual(["would stage: file", "skipped (absent and untracked): missing"]);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  });
  it.skipIf(process.platform === "win32")("stages a dangling symlink", async () => {
    const root = makeTempDir("nen-wc-stage-link-");
    git(root, "init", "-b", "main"); symlinkSync("missing", join(root, "link"));
    expect(await runFamily(wcCommand, ["wc", "stage", "--", "link"], root, false, { out: () => {}, err: () => {} }, defaultSeams())).toBe(0);
    expect(git(root, "ls-files", "--stage")).toContain("120000");
  });
  it("rewords an empty unpublished commit without dropping it", async () => {
    const root = makeTempDir("nen-wc-empty-");
    const messages = makeTempDir("nen-wc-empty-message-");
    git(root, "init", "-b", "main"); git(root, "config", "user.name", "Tester"); git(root, "config", "user.email", "test@example.test");
    git(root, "commit", "--allow-empty", "-m", "test: base"); git(root, "switch", "-c", "effort");
    git(root, "commit", "--allow-empty", "-m", "test: old");
    const file = join(messages, "message"); writeFileSync(file, "test: new message\n\nHatsu-Agent: tester\n");
    expect(await runFamily(wcCommand, ["wc", "squash", "--onto", "main", "--message-file", file], root, false, { out: () => {}, err: () => {} }, defaultSeams())).toBe(0);
    expect(git(root, "rev-list", "--count", "main..HEAD").trim()).toBe("1");
    expect(git(root, "log", "-1", "--format=%s").trim()).toBe("test: new message");
  });
  it.each(["Hatsu-Agent:   ", "Hatsu-Agent: \t"])("refuses empty identity %j before Git", async trailer => {
    const root = makeTempDir("nen-wc-identity-");
    const seams = { ...defaultSeams(), run: (): never => { throw new Error("Git must not run"); } };
    expect(await runFamily(wcCommand, ["wc", "catch-up", "--base", "main", "--trailer", trailer], root, false, { out: () => {}, err: () => {} }, seams)).toBe(2);
  });

});
