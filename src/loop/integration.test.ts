import { describe, expect, it } from "vitest";
import type { CommandResult } from "../seam/exec.js";
import { ScriptedSeams } from "../seam/scripted.js";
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
  ]);
}
const read = (seams: ScriptedSeams): LocalMergeRead => readLocalMerge(seams, "/effort-root", "effort", fork, "integration/run");

describe("local integration Git proof", () => {
  it("AC-1: proves the nontrivial ancestry chain using pinned commits in the selected repository", () => {
    const seams = reader();
    expect(read(seams)).toEqual({ ok: true, merged: true, facts: `local integration proved: fork ${fork}; changed tip ${tip} ancestor of integration/run at ${integrated}` });
    expect(seams.calls).toHaveLength(5);
    for (const call of seams.calls) {
      expect(call.cwd).toBe("/effort-root");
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
