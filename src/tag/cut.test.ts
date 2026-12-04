import { describe, expect, it } from "vitest";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import { proofCalls } from "./fixtures.js";
import { cutTag } from "./cut.js";

function baseScript(overrides: { ancestorCode?: number; push?: boolean } = {}): readonly ScriptedCall[] {
  return [
    { match: "git ls-remote --tags origin v1.0.0", result: { stdout: "" } },
    { match: "git tag -l v1.0.0", result: { stdout: "" } },
    ...proofCalls(overrides.ancestorCode, overrides.push),
  ];
}

describe("cutTag -- the commit is ALWAYS the caller's, never HEAD", () => {
  it("creates a local tag and does NOT push without --push", () => {
    const seams = fixture([
      ...baseScript(),
      { match: "git tag -a -m v1.0.0\n\nmode: marker\nuncollated fragments: 0 v1.0.0 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", result: {} },
    ]);
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.log.some((l): boolean => l.includes("NOT pushed"))).toBe(true);
    expect(seams.calls.some((c): boolean => c.args.includes("push"))).toBe(false);
  });

  it("pushes only when --push (push:true) is given", () => {
    const seams = fixture([
      ...baseScript({ push: true }),
      { match: "git tag -a -m v1.0.0\n\nmode: marker\nuncollated fragments: 0 v1.0.0 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", result: {} },
      { match: "git push origin refs/tags/v1.0.0:refs/tags/v1.0.0", result: {} },
    ]);
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker", push: true });
    expect(result.pushed).toBe(true);
  });

  it("carries a --message through to git tag -a -m", () => {
    const seams = fixture([
      ...baseScript(),
      { match: "git tag -a -m a release\n\nmode: marker\nuncollated fragments: 0 v1.0.0 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", result: {} },
    ]);
    expect(cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker", message: "a release" }).ok).toBe(true);
  });

  it("refuses when the tag already exists on origin -- never re-tags", () => {
    const seams = fixture([
      { match: "git ls-remote --tags origin v1.0.0", result: { stdout: "sha refs/tags/v1.0.0\n" } },
    ]);
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already exists on origin/);
  });

  it("refuses when the tag already exists locally", () => {
    const seams = fixture([
      { match: "git ls-remote --tags origin v1.0.0", result: { stdout: "" } },
      { match: "git tag -l v1.0.0", result: { stdout: "v1.0.0\n" } },
    ]);
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already exists locally/);
  });

  // Review finding #4: a failed (not merely empty) existence check must
  // refuse, never be read as "does not exist".
  it("refuses when the remote existence check itself fails, rather than reading the failure as 'does not exist'", () => {
    const seams = fixture([
      { match: "git ls-remote --tags origin v1.0.0", result: { code: 128, stderr: "fatal: Could not read from remote repository.\n" } },
    ]);
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not determine whether/);
    expect(result.error).toMatch(/on origin/);
    // Never cut the tag on an unverified name.
    expect(seams.calls.some((c): boolean => c.args[0] === "tag" && c.args[1] !== "-l")).toBe(false);
  });

  it("refuses when the local existence check itself fails", () => {
    const seams = fixture([
      { match: "git ls-remote --tags origin v1.0.0", result: { stdout: "" } },
      { match: "git tag -l v1.0.0", result: { code: 1, stderr: "fatal: not a git repository\n" } },
    ]);
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not determine whether/);
    expect(result.error).toMatch(/locally/);
  });

  it("refuses when --at is not an ancestor of the trunk", () => {
    const seams = fixture(baseScript({ ancestorCode: 1 }));
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not an ancestor/);
  });

  it("distinguishes a genuine reachability-test failure from 'not an ancestor'", () => {
    const seams = fixture(baseScript({ ancestorCode: 128 }));
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not test reachability/);
  });

  it("refuses with 'could not test reachability', not 'is not an ancestor', when git itself never starts (spawnFailed, code -1)", () => {
    // The exact CommandResult src/seam/exec.ts's spawnRunner returns for an
    // ENOENT: `{ code: -1, spawnFailed: true }`. -1 is NOT > 1, so
    // `if (ancestor.code > 1)` alone falls through to
    // `if (ancestor.code !== 0)`, which is also true for -1 -- reporting
    // "'abc123' is not an ancestor of origin/main -- a tag is a promise the
    // code is on the trunk" for a git that could not even be started,
    // instead of "could not test reachability".
    const calls = baseScript();
    const seams = fixture(calls.map(call => call.match.includes("merge-base") ? { ...call, result: {code:-1,spawnFailed:true,stderr:"spawn git ENOENT"} } : call));
    const result = cutTag(seams, "/repo", { name: "v1.0.0", at: "abc123", previousTag: "v0.9.0", mode: "marker" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not test reachability/);
    expect(result.error).not.toMatch(/is not an ancestor/);
  });
});

function fixture(calls: readonly ScriptedCall[]): ScriptedSeams { return new ScriptedSeams(calls.map(call => ({...call,match:call.match.startsWith("git ") ? call.match.replace("git ","git --no-replace-objects --no-lazy-fetch ") : call.match}))); }

it("refuses option-shaped tag names before any process",()=>{const seams=new ScriptedSeams([]);expect(cutTag(seams,"/repo",{name:"--force",at:"abc123",previousTag:"v0.9.0"})).toMatchObject({ok:false,exit:2});expect(seams.calls).toHaveLength(0);});
