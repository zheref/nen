import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { defaultSeams, type CommandResult } from "../seam/exec.js";
import { ScriptedSeams } from "../seam/scripted.js";
import { REAL_PROCESS_SUITE_OPTIONS } from "../testing/suite-budget.js";
import { scrubbedGitEnv } from "../wc/worktree.js";
import { readLocalMerge, type LocalMergeRead } from "./integration.js";

const fork = "a".repeat(40), tip = "b".repeat(40), integrated = "c".repeat(40);
const git = "git --no-replace-objects --no-lazy-fetch";
function reader(overrides: Record<number, Partial<CommandResult>> = {}): ScriptedSeams {
  return new ScriptedSeams([
    { match: `${git} rev-parse --verify --end-of-options refs/heads/effort^{commit}`, result: { stdout: tip + "\n", ...overrides[0] } },
    { match: `${git} rev-parse --verify --end-of-options ${fork}^{commit}`, result: { stdout: fork + "\n", ...overrides[1] } },
    { match: `${git} rev-parse --verify --end-of-options refs/heads/integration/run^{commit}`, result: { stdout: integrated + "\n", ...overrides[2] } },
    { match: `${git} merge-base --is-ancestor ${fork} ${tip}`, result: { code: 0, ...overrides[3] } },
    { match: `${git} merge-base --is-ancestor ${tip} ${integrated}`, result: { code: 0, ...overrides[4] } },
    { match: `${git} rev-parse --is-shallow-repository`, result: { stdout: "false\n", ...overrides[5] } },
    { match: `${git} rev-list --first-parent ${fork}..${integrated}`, result: { stdout: integrated + "\n", ...overrides[6] } },
  ]);
}
const read = (seams: ScriptedSeams): LocalMergeRead => readLocalMerge(seams, "/effort-root", "effort", fork, "integration/run");

describe("local integration Git proof", () => {
  it("AC-1: proves the nontrivial ancestry chain using pinned commits in the selected repository", () => {
    const seams = reader();
    expect(read(seams)).toEqual({ ok: true, merged: true, facts: `local integration proved: fork ${fork}; changed tip ${tip} ancestor of integration/run at ${integrated} via a side branch` });
    expect(seams.calls).toHaveLength(7);
    for (const call of seams.calls) {
      expect(call.cwd).toBe("/effort-root");
      expect(call.timeoutMs).toBe(5_000);
      expect(call.env).toMatchObject({
        GIT_DIR: undefined,
        GIT_COMMON_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_OBJECT_DIRECTORY: undefined,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
        GIT_GRAFT_FILE: undefined,
        GIT_SHALLOW_FILE: undefined,
      });
    }
  });
  it("AC-2: never checks ancestry for a branch still at its fork", () => {
    const seams = reader({ 0: { stdout: fork } });
    expect(read(seams)).toMatchObject({ ok: true, merged: false });
    expect(seams.calls).toHaveLength(3);
  });
  it.each([3, 4])("holds a known non-ancestor at step %s", (step) => {
    expect(read(reader({ [step]: { code: 1 } }))).toMatchObject({ ok: true, merged: false });
  });
  it.each([3, 4])("AC-3: keeps a negative ancestry result unread in a shallow repository at step %s", (step) => {
    expect(read(reader({ [step]: { code: 1 }, 5: { stdout: "true\n" } }))).toMatchObject({
      ok: false,
      reason: expect.stringContaining("repository history is shallow"),
    });
  });
  it.each([{ code: 128 }, { signal: "SIGTERM" }, { spawnFailed: true }, { stdout: "unexpected" }])(
    "AC-3: keeps ancestry unread when Git cannot tell whether history is shallow (%j)",
    (result) => {
      expect(read(reader({ 3: { code: 1 }, 5: result }))).toMatchObject({
        ok: false,
        reason: expect.stringContaining("could not determine whether the repository is shallow"),
      });
    },
  );
  it.each([0, 1, 2, 3, 4])("AC-3: refuses a Git error at step %s", (step) => {
    expect(read(reader({ [step]: { code: 128 } }))).toMatchObject({ ok: false });
  });
  it.each([0, 3, 4])("AC-3: refuses a spawn failure at step %s", (step) => {
    expect(read(reader({ [step]: { spawnFailed: true, code: 1 } }))).toMatchObject({ ok: false });
  });
  it.each([3, 4])("AC-3: treats an interrupted ancestry check at step %s as unread", (step) => {
    expect(read(reader({ [step]: { code: 1, signal: "SIGTERM" } }))).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^git ancestry unread:/),
    });
  });
  it("AC-3: a timed-out first-parent read is unread", () => {
    // The captured runner reports a timeout as spawnFailed, with no usable output.
    const seams = reader({ 6: { spawnFailed: true, code: -1, stdout: "", stderr: "spawnSync git ETIMEDOUT" } });
    expect(read(seams)).toEqual({ ok: false, reason: "git ancestry unread: integration first-parent history" });
    expect(seams.calls.at(-1)?.timeoutMs).toBe(5_000);
  });
  it("AC-3: an incomplete first-parent read is unread", () => {
    expect(read(reader({ 6: { stdout: `${integrated}\ntruncated` } }))).toMatchObject({ ok: false });
  });
  it("AC-3: a shallow walk cannot prove that a tip is off the first-parent chain", () => {
    expect(read(reader({ 5: { stdout: "true\n" } }))).toEqual({
      ok: false,
      reason: "git ancestry unread: repository history is shallow (integration first-parent history)",
    });
  });
  it("refuses malformed Git output and a fork that resolves elsewhere", () => {
    expect(read(reader({ 0: { stdout: "not-a-commit" } }))).toMatchObject({ ok: false });
    expect(read(reader({ 1: { stdout: tip } }))).toMatchObject({ ok: false });
  });
  it("refuses a shared branch identity and revision-expression fork without invoking Git", () => {
    const seams = new ScriptedSeams([]);
    expect(readLocalMerge(seams, "/root", "same", fork, "same").ok).toBe(false);
    expect(readLocalMerge(seams, "/root", "effort", "HEAD~1", "integration/run").ok).toBe(false);
    expect(seams.calls).toEqual([]);
  });
});

describe("local integration proof with real Git", REAL_PROCESS_SUITE_OPTIONS, () => {
  function fixture(): { run: (...args: string[]) => string; prove: () => LocalMergeRead } {
    const root = mkdtempSync(join(tmpdir(), "nen-local-integration-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const seams = defaultSeams();
    const env = {
      ...scrubbedGitEnv(seams.env),
      GIT_CONFIG_GLOBAL: join(root, "fixture.gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const run = (...args: string[]): string => {
      const result = seams.run("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: root, env });
      expect(result.code, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    run("init", "--quiet", "--initial-branch=integration/run");
    run("commit", "--quiet", "--allow-empty", "-m", "Recorded fork");
    const fork = run("rev-parse", "HEAD");
    run("branch", "effort");
    run("commit", "--quiet", "--allow-empty", "-m", "Integration advances");
    return { run, prove: (): LocalMergeRead => readLocalMerge(seams, root, "effort", fork, "integration/run") };
  }

  it("distinguishes a catch-up with no effort commits from local integration", () => {
    const { run, prove } = fixture();
    run("switch", "--quiet", "effort");
    run("merge", "--quiet", "--ff-only", "integration/run");
    expect(prove()).toMatchObject({ ok: true, merged: false });
    run("switch", "--quiet", "integration/run");
    run("commit", "--quiet", "--allow-empty", "-m", "Integration advances again");
    expect(prove()).toMatchObject({ ok: true, merged: false, facts: expect.stringContaining("first-parent history") });
  });

  it("proves a changed effort tip merged with --no-ff", () => {
    const { run, prove } = fixture();
    run("switch", "--quiet", "effort");
    run("commit", "--quiet", "--allow-empty", "-m", "Effort changes");
    run("switch", "--quiet", "integration/run");
    run("merge", "--quiet", "--no-ff", "-m", "Integrate effort", "effort");
    expect(prove()).toMatchObject({ ok: true, merged: true });
  });
});
