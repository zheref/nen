// src/loop/fromrun.test.ts -- `nen loop slots --from-run`: the efforts
// document built from the manifest and live reads, no field caller-typed.

import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFamily, type Io } from "../index.js";
import type { CommandResult, Seams } from "../seam/exec.js";
import { noPortProbe } from "../seam/scripted.js";
import { RUN_CONTRACT, type RunManifest, type RunPr } from "../run/manifest.js";
import type { LiveRead } from "../run/verify.js";
import { loopCommand } from "./command.js";
import { computeSlots } from "./slots.js";
import { effortsFromRun, sameIssue, markerForBranch, readinessInProcess, type FromRunDeps, type MarkerRead, type ReadinessRead } from "./fromrun.js";

const NOW = "2026-10-22T00:00:00.000Z";
const row = (pr: number, kind: RunPr["kind"] = "delivery"): RunPr => ({ issue: `NN#${pr - 400}`, pr, base: "integration/x", branch: `branch-${pr}`, kind, head: "abcdef1", effort: null, recordedAt: NOW });
const manifest = (prs: readonly RunPr[]): RunManifest => ({ contract: RUN_CONTRACT, id: "r1", repo: "o/n", startedAt: NOW, idleAnswers: null, prs, parked: [] });
const open = (base: string, headRef: string): LiveRead => ({ ok: true, pr: { state: "open", base, headRef, head: "abcdef1", createdAt: NOW } });

function deps(live: Record<number, LiveRead>, ready: Record<number, ReadinessRead>, markers: Record<string, MarkerRead>): FromRunDeps {
  return {
    readPr: (pr) => live[pr] ?? { ok: false, reason: "unscripted" },
    readiness: async (pr) => ready[pr] ?? { ok: false, reason: "unscripted" },
    marker: (branch) => markers[branch] ?? { ok: true, present: false, where: null },
  };
}

describe("effortsFromRun", () => {
  it("computes every field from the reads and leaves integration and release PRs out", async () => {
    const report = await effortsFromRun(
      manifest([row(480), row(481), row(482, "integration"), row(483, "release")]),
      deps(
        { 480: open("integration/x", "b480"), 481: open("b480", "b481"), 482: open("main", "integration/x"), 483: open("main", "rel") },
        { 480: { ok: true, ready: true }, 481: { ok: true, ready: false } },
        { b480: { ok: true, present: true, where: "/wt/.nen/last-stop.json" } },
      ),
    );
    expect(report.notEfforts).toEqual([482, 483]);
    expect(report.efforts.map((e) => [e.pr, e.prOpen, e.ready, e.prompted, e.merged, e.stacked])).toEqual([
      [480, true, true, true, false, false],
      [481, true, false, false, false, true],
    ]);
    expect(report.efforts[1]?.facts).toBe("open, not-ready, no prompt receipt, stacked on b480");
    expect(report.unread).toEqual([]);
  });

  it("requires readiness for the same head as the prompt receipt", async () => {
    const depsForOldHead = deps({ 480: open("main", "b480") }, {}, {
      b480: { ok: true, present: true, where: "/wt/receipt.json" },
    });
    const report = await effortsFromRun(manifest([row(480)]), {
      ...depsForOldHead,
      readiness: async (pr, head) => {
        expect([pr, head]).toEqual([480, "abcdef1"]);
        return { ok: false, reason: "head moved from abcdef1 to fedcba1" };
      },
    });
    expect(report.unread).toEqual([{ pr: 480, reason: "readiness unevaluated: head moved from abcdef1 to fedcba1" }]);
    expect(computeSlots(report.efforts, { local: 2, ci: 2 }, "ready+prompted").local.occupied).toBe(1);
  });

  it("frees a merged PR, drops a closed-unmerged one, and holds what it could not read", async () => {
    const report = await effortsFromRun(
      manifest([row(480), row(481), row(482), row(483)]),
      deps(
        {
          480: { ok: true, pr: { state: "merged", base: "integration/x", headRef: "b480", head: "x", createdAt: NOW } },
          481: { ok: true, pr: { state: "closed-unmerged", base: "integration/x", headRef: "b481", head: "x", createdAt: NOW } },
          482: { ok: false, reason: "gh exit 1" },
          483: open("integration/x", "b483"),
        },
        { 483: { ok: false, reason: "pr ready verdict \"unevaluated\"" } },
        { b483: { ok: false, reason: "marker is not JSON" } },
      ),
    );
    expect(report.closedUnmerged).toEqual([481]);
    expect(report.efforts.find((e) => e.pr === 480)).toMatchObject({ merged: true, ready: true, prompted: true });
    expect(report.efforts.find((e) => e.pr === 482)).toMatchObject({ prOpen: true, ready: false, prompted: false, facts: "unread -- held" });
    expect(report.efforts.find((e) => e.pr === 483)).toMatchObject({ ready: false, prompted: false });
    expect(report.unread.map((u) => u.pr)).toEqual([482, 483, 483]);
  });
});

describe("effortsFromRun: claimed efforts with no PR yet (zheref/nen#521)", () => {
  const withClaims = (prs: readonly RunPr[], claims: unknown, parked: RunManifest["parked"] = []): RunManifest => ({ ...manifest(prs), parked, claims });

  it("AC-1: a claimed effort with no pull request occupies a slot; one with a delivery PR is that PR's, counted once", async () => {
    const report = await effortsFromRun(
      withClaims([row(480)], [{ issue: "NN#80", branch: "b480", at: NOW }, { issue: "NN#90", branch: "opus/x/nn-90", at: NOW }]),
      deps({ 480: open("integration/x", "b480") }, { 480: { ok: true, ready: false } }, {}),
    );
    expect(report.claims).toBe("read");
    expect(report.efforts.map((e) => [e.id, e.pr, e.prOpen])).toEqual([["NN#80 #480", 480, true], ["NN#90 (claimed)", null, false]]);
    const slots = computeSlots(report.efforts, { ci: 2, local: 2 }, "ready+prompted");
    expect(slots.local).toMatchObject({ occupied: 2, free: 0, binding: true });
    expect(slots.local.holding[1]).toEqual({ id: "NN#90 (claimed)", why: "authored locally, no PR yet" });
  });

  it("AC-2: a claim the run parked frees its slot; a re-claim after the park holds again", async () => {
    const later = "2026-10-23T00:00:00.000Z";
    const report = await effortsFromRun(
      withClaims([], [{ issue: "NN#90", branch: null, at: NOW }, { issue: "NN#91", branch: null, at: NOW }, { issue: "NN#91", branch: null, at: later }], [
        { issue: "NN#90", row: "direct-mismatch", at: later },
        { issue: "NN#91", row: "direct-mismatch", at: NOW },
      ]),
      deps({}, {}, {}),
    );
    expect(report.parkedClaims).toEqual(["NN#90"]);
    expect(report.efforts.map((e) => e.id)).toEqual(["NN#91 (claimed)"]);
    expect(computeSlots(report.efforts, { ci: 2, local: 2 }).local.occupied).toBe(1);
  });

  it("AC-3: claim rows that will not read are claimsUnread, and no claim is freed by a park", async () => {
    for (const claims of ["none", null, [{ issue: "twelve", at: NOW }], [{ issue: "NN#9", at: "yesterday" }], [{ issue: "NN#9", at: "1" }], [{ issue: "NN#9", branch: 7, at: NOW }], [3]]) {
      const report = await effortsFromRun(withClaims([], claims, [{ issue: "NN#9", row: "r", at: NOW }]), deps({}, {}, {}));
      expect(report.claims).toBe("unread");
      expect(report.claimsUnread).toMatch(/claims/);
      expect(report.parkedClaims).toEqual([]);
    }
  });

  it("never matches by number alone: NN#5 and HA#5 are two efforts, and a PR for NN#80 does not absorb HA#80", async () => {
    const report = await effortsFromRun(
      withClaims([row(480)], [{ issue: "NN#5", branch: null, at: NOW }, { issue: "HA#5", branch: null, at: NOW }, { issue: "HA#80", branch: null, at: NOW }]),
      deps({ 480: open("integration/x", "b480") }, { 480: { ok: true, ready: false } }, {}),
    );
    expect(report.efforts.map((e) => e.id)).toEqual(["NN#80 #480", "NN#5 (claimed)", "HA#5 (claimed)", "HA#80 (claimed)"]);
  });

  it("matches a claim to its PR by branch alone, when the issue spellings differ", async () => {
    const report = await effortsFromRun(
      withClaims([row(480)], [{ issue: "HA#7", branch: "branch-480", at: NOW }]),
      deps({ 480: open("integration/x", "b480") }, { 480: { ok: true, ready: false } }, {}),
    );
    expect(report.efforts.map((e) => e.id)).toEqual(["NN#80 #480"]);
  });

  it("matches owner/name refs case-insensitively, and a code to owner/name only through the run repository's code", async () => {
    expect(sameIssue("Zheref/Nen#5", "zheref/nen#5", "zheref/nen", null)).toBe(true);
    expect(sameIssue("nn#5", "NN#5", "zheref/nen", null)).toBe(true);
    expect(sameIssue("zheref/nen#5", "zheref/hatsu#5", "zheref/nen", "NN")).toBe(false);
    expect(sameIssue("NN#5", "zheref/nen#5", "zheref/nen", "NN")).toBe(true);
    expect(sameIssue("zheref/nen#5", "nn#5", "Zheref/Nen", "NN")).toBe(true);
    // No code known for the run's repository: two efforts, the over-count.
    expect(sameIssue("NN#5", "zheref/nen#5", "zheref/nen", null)).toBe(false);
    // The slug is not the run's repository, or the code is not its code.
    expect(sameIssue("NN#5", "zheref/hatsu#5", "zheref/nen", "NN")).toBe(false);
    expect(sameIssue("HA#5", "zheref/nen#5", "zheref/nen", "NN")).toBe(false);
    expect(sameIssue("NN#5", "NN#6", "zheref/nen", "NN")).toBe(false);
    const counted = await effortsFromRun(
      { ...withClaims([], [{ issue: "NN#5", branch: null, at: NOW }, { issue: "zheref/nen#5", branch: null, at: NOW }]), repo: "zheref/nen" },
      { ...deps({}, {}, {}), repoCode: "NN" },
    );
    expect(counted.efforts.map((e) => e.id)).toEqual(["zheref/nen#5 (claimed)"]);
  });

  it("breaks an equal-at tie toward the later row, and a park at the same instant as the claim frees it", async () => {
    const report = await effortsFromRun(
      withClaims([], [{ issue: "NN#5", branch: "first", at: NOW }, { issue: "NN#5", branch: "second", at: NOW }, { issue: "NN#6", branch: null, at: NOW }], [{ issue: "NN#6", row: "r", at: NOW }]),
      deps({}, {}, {}),
    );
    expect(report.efforts.map((e) => e.facts)).toEqual([`claimed ${NOW}, no PR yet (branch second); unread: claim has no recorded fork commit`]);
    expect(report.parkedClaims).toEqual(["NN#6"]);
  });

  it("says a manifest with no claims key recorded none, rather than reading it as nothing claimed", async () => {
    const report = await effortsFromRun(manifest([]), deps({}, {}, {}));
    expect(report).toMatchObject({ claims: "not-recorded", claimsUnread: null, efforts: [] });
  });
});

describe("markerForBranch", () => {
  const seams = (porcelain: string | null): Seams => ({
    run: (): CommandResult => (porcelain === null ? { code: 128, stdout: "", stderr: "fatal", spawnFailed: false } : { code: 0, stdout: porcelain, stderr: "", spawnFailed: false }),
    now: (): Date => new Date(NOW),
    env: {},
    probePort: noPortProbe,
    runInteractive: (): never => {
      throw new Error("none");
    },
    runStreamed: (): never => {
      throw new Error("none");
    },
    platform: "linux",
  });

  it("never treats a valid attention marker as proof a prompt was shown", () => {
    const wt = mkdtempSync(join(tmpdir(), "nen-marker-"));
    mkdirSync(join(wt, ".nen"));
    writeFileSync(join(wt, ".nen", "last-stop.json"), JSON.stringify({ contract: "nen.stop.mark/v0.1", who: "kurapika", gate: "G2", notified: true, at: NOW }));
    const porcelain = `worktree /core\nHEAD 1\nbranch refs/heads/main\n\nworktree ${wt}\nHEAD 2\nbranch refs/heads/b480\n`;
    expect(markerForBranch(seams(porcelain), "/core", "b480").ok).toBe(false);
    expect(markerForBranch(seams(porcelain), "/core", "b999").ok).toBe(false);
  });

  it("is unread on a marker that is not JSON", () => {
    const wt = mkdtempSync(join(tmpdir(), "nen-marker-"));
    mkdirSync(join(wt, ".nen"));
    writeFileSync(join(wt, ".nen", "last-stop.json"), "{");
    const read = markerForBranch(seams(`worktree ${wt}\nbranch refs/heads/b1\n`), "/core", "b1");
    expect(read.ok).toBe(false);
    expect(read.ok ? "" : read.reason).toMatch(/expected --prompt-gate is missing/);
  });

  it("is unread on a marker that will not parse and on a git that will not list", () => {
    const wt = mkdtempSync(join(tmpdir(), "nen-marker-"));
    mkdirSync(join(wt, ".nen"));
    writeFileSync(join(wt, ".nen", "last-stop.json"), JSON.stringify({ contract: "nen.stop.mark/v0.1" }));
    expect(markerForBranch(seams(`worktree ${wt}\nbranch refs/heads/b1\n`), "/core", "b1").ok).toBe(false);
    expect(markerForBranch(seams(null), "/core", "b1").ok).toBe(false);
  });
});

describe("nen loop slots --from-run (CLI)", () => {
  async function capture(argv: readonly string[], common: string, live: Record<number, string>, json = true, ancestry = false): Promise<{ code: number; out: string[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { out: (l): void => void out.push(l), err: (l): void => void err.push(l) };
    const seams: Seams = {
      run: (command, args): CommandResult => {
        if (command === "git" && args.includes("--git-common-dir")) return { code: 0, stdout: `${common}\n`, stderr: "", spawnFailed: false };
        if (command === "git" && args.includes("worktree")) return { code: 0, stdout: "", stderr: "", spawnFailed: false };
        if (ancestry && command === "git" && args.includes("rev-parse")) {
          const commits: Record<string, string> = { "refs/heads/effort^{commit}": "b".repeat(40), "refs/heads/integration/run^{commit}": "c".repeat(40), [`${"a".repeat(40)}^{commit}`]: "a".repeat(40), "--is-shallow-repository": "false" };
          const stdout = commits[args.at(-1) ?? ""];
          if (stdout !== undefined) return { code: 0, stdout, stderr: "", spawnFailed: false };
        }
        if (ancestry && command === "git" && args.includes("merge-base")) return { code: 0, stdout: "", stderr: "", spawnFailed: false };
        if (ancestry && command === "git" && args.includes("--first-parent")) return { code: 0, stdout: "c".repeat(40), stderr: "", spawnFailed: false };
        if (command === "gh") {
          const n = Number(args[2]);
          return { code: 0, stdout: JSON.stringify({ number: n, state: live[n], mergedAt: live[n] === "MERGED" ? NOW : null, baseRefName: "integration/x", headRefName: `b${n}`, headRefOid: "abcdef1" }), stderr: "", spawnFailed: false };
        }
        throw new Error(`unexpected ${command} ${args.join(" ")}`);
      },
      now: (): Date => new Date(NOW),
      env: {},
      probePort: noPortProbe,
      runInteractive: (): never => {
        throw new Error("none");
      },
      runStreamed: (): never => {
        throw new Error("none");
      },
      platform: "linux",
    };
    const root = join(common, "..");
    const code = await runFamily(loopCommand, argv, root, json, io, seams);
    return { code, out, err };
  }

  function seeded(prs: readonly RunPr[]): string {
    const root = mkdtempSync(join(tmpdir(), "nen-slots-run-"));
    const common = join(root, ".git");
    mkdirSync(join(common, "hatsu", "runs"), { recursive: true });
    // Seeded at the spelling an earlier build used: a counter reads it in place and never moves it (zheref/nen#522 AC-2).
    writeFileSync(join(common, "hatsu", "runs", "r1.json"), JSON.stringify({ ...manifest(prs), repo: "zheref/nen" }));
    return common;
  }

  it("NEN-565 AC-1: wires read-only local ancestry through the real CLI dispatcher", async () => {
    const common = seeded([]);
    const file = join(common, "hatsu", "runs", "r1.json");
    const data = { ...manifest([{ ...row(482, "integration"), branch: "integration/run" }]), repo: "zheref/nen", claims: [{ issue: "NN#565", branch: "effort", at: NOW, fork: "a".repeat(40) }] };
    const bytes = JSON.stringify(data);
    writeFileSync(file, bytes);
    const result = await capture(["loop", "slots", "--from-run", "r1", "--target", "zheref/nen", "--local-cap", "1"], common, { 482: "OPEN" }, true, true);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).local).toMatchObject({ occupied: 0, free: 1 });
    expect(JSON.parse(result.out.join("\n")).fromRun.efforts[0].facts).toContain("local integration proved");
    expect(readFileSync(file, "utf8")).toBe(bytes);
    expect(existsSync(join(common, ".nen", "runs", "r1.json"))).toBe(false);
  });

  it("counts from the manifest: a merged PR frees, a closed one is gone, the rule is --repo's", async () => {
    const common = seeded([row(480), row(481), row(482, "integration")]);
    const result = await capture(["loop", "slots", "--from-run", "r1", "--target", "zheref/nen", "--local-cap", "1"], common, { 480: "MERGED", 481: "CLOSED", 482: "OPEN" });
    expect(result.code).toBe(0);
    const doc = JSON.parse(result.out.join("\n"));
    expect(doc.local).toMatchObject({ occupied: 0, free: 1 });
    expect(doc.localSlotFrees.rule).toBe("ready+prompted");
    expect(doc.fromRun).toMatchObject({ run: "r1", notEfforts: [482], closedUnmerged: [481], unread: [] });
    expect(doc.done).toEqual(["NN#80 #480"]);
    expect(existsSync(join(common, ".nen", "runs", "r1.json"))).toBe(false);
    expect(existsSync(join(common, ".nen", "runs"))).toBe(false);
    expect(existsSync(join(common, "hatsu", "runs", "r1.json"))).toBe(true);
    expect(result.err.join("\n")).toMatch(/read run manifest 'r1' in place at .*hatsu.runs.r1\.json; not moved to .* -- 'nen run verify --id r1 --target zheref\/nen' moves it/);
    const other = await capture(["loop", "slots", "--from-run", "r1", "--target", "o/other", "--local-cap", "1"], common, {});
    expect(other.code).toBe(2);
  });

  it("renders an unread claim with its issue and reason in the human report", async () => {
    const common = seeded([]);
    writeFileSync(join(common, "hatsu", "runs", "r1.json"), JSON.stringify({
      ...manifest([]), repo: "zheref/nen", claims: [{ issue: "NN#565", branch: "effort", at: NOW }],
    }));
    const human = await capture(["loop", "slots", "--from-run", "r1", "--target", "zheref/nen", "--local-cap", "1"], common, {}, false);
    expect(human.out).toContain("unread NN#565: claim has no recorded fork commit -- held");
  });

  it("AC-1/AC-3 at the CLI: a claim with no PR holds; unreadable claim rows exit 1 with no local slot free", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-slots-claims-"));
    const common = join(root, ".git");
    mkdirSync(join(common, ".nen", "runs"), { recursive: true });
    const file = join(common, ".nen", "runs", "r1.json");
    const argv = ["loop", "slots", "--from-run", "r1", "--target", "zheref/nen", "--local-cap", "2"];
    writeFileSync(file, JSON.stringify({ ...manifest([]), repo: "zheref/nen", claims: [{ issue: "NN#90", branch: null, at: NOW }] }));
    const held = await capture(argv, common, {});
    expect(held.code).toBe(0);
    expect(JSON.parse(held.out.join("\n")).local).toMatchObject({ occupied: 1, free: 1 });
    writeFileSync(file, JSON.stringify({ ...manifest([]), repo: "zheref/nen", claims: "torn" }));
    const unreadable = await capture(argv, common, {});
    expect(unreadable.code).toBe(1);
    const doc = JSON.parse(unreadable.out.join("\n"));
    expect(doc.local).toMatchObject({ occupied: 0, free: 0, binding: true });
    expect(doc.fromRun).toMatchObject({ claims: "unread", claimsUnread: "claims is string, not an array" });
    expect(unreadable.err.join("\n")).toMatch(/claim rows could not be read/);
    // --repo's nen/repos.json supplies the run repository's code, so NN#90 and zheref/nen#90 are one effort.
    mkdirSync(join(root, "nen"), { recursive: true });
    writeFileSync(join(root, "nen", "repos.json"), JSON.stringify({ consumers: [], product_codes: { NN: "zheref/nen" } }));
    writeFileSync(file, JSON.stringify({ ...manifest([]), repo: "zheref/nen", claims: [{ issue: "NN#90", branch: null, at: NOW }, { issue: "zheref/nen#90", branch: null, at: NOW }] }));
    const coded = await capture(argv, common, {});
    expect(JSON.parse(coded.out.join("\n")).local).toMatchObject({ occupied: 1, free: 1 });
    writeFileSync(file, JSON.stringify({ ...manifest([]), repo: "zheref/nen", claims: "torn" }));
    const human = await capture(argv, common, {}, false);
    expect(human.out.join("\n")).toMatch(/claims unread: .* -- could not look; no local slot is reported free/);
  });

  it.skipIf(process.platform === "win32")("refuses a runs directory that is a link, at exit 1, counting nothing through it (zheref/nen#522 N8)", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-slots-run-"));
    const common = join(root, ".git");
    const elsewhere = mkdtempSync(join(tmpdir(), "nen-slots-elsewhere-"));
    writeFileSync(join(elsewhere, "r1.json"), JSON.stringify({ ...manifest([row(480)]), repo: "zheref/nen" }));
    mkdirSync(join(common, ".nen"), { recursive: true });
    symlinkSync(elsewhere, join(common, ".nen", "runs"));
    const result = await capture(["loop", "slots", "--from-run", "r1", "--target", "zheref/nen", "--local-cap", "1"], common, { 480: "OPEN" }, false);
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err.join("\n")).toMatch(/\.nen.runs' is a symbolic link; nen keeps run manifests only in a real directory/);
  });

  it.skipIf(process.platform === "win32")("refuses a .nen that is a link, at exit 1 naming it, counting nothing through it (Bugbot on NN-PR-#549)", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-slots-run-"));
    const common = join(root, ".git");
    const elsewhere = mkdtempSync(join(tmpdir(), "nen-slots-ancestor-"));
    mkdirSync(join(elsewhere, "runs"));
    writeFileSync(join(elsewhere, "runs", "r1.json"), JSON.stringify({ ...manifest([row(480)]), repo: "zheref/nen" }));
    mkdirSync(common, { recursive: true });
    symlinkSync(elsewhere, join(common, ".nen"));
    const result = await capture(["loop", "slots", "--from-run", "r1", "--target", "zheref/nen", "--local-cap", "1"], common, { 480: "OPEN" }, false);
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err.join("\n")).toContain(`'${join(common, ".nen")}' is a symbolic link; nen keeps run manifests only in a real directory`);
  });

  it("refuses --efforts beside --from-run, --target without it, and a run nobody started", async () => {
    const common = seeded([]);
    expect((await capture(["loop", "slots", "--from-run", "r1", "--efforts", "e.json", "--target", "o/n", "--local-cap", "1"], common, {})).code).toBe(2);
    expect((await capture(["loop", "slots", "--efforts", "e.json", "--target", "o/n", "--local-cap", "1"], common, {})).code).toBe(2);
    expect((await capture(["loop", "slots", "--from-run", "r1", "--local-cap", "1"], common, {})).code).toBe(2);
    expect((await capture(["loop", "iterate", "--id", "x", "--from-run", "r1", "--line", "a until b up to 2"], common, {})).code).toBe(2);
    const missing = await capture(["loop", "slots", "--from-run", "r9", "--target", "o/n", "--local-cap", "1"], common, {}, false);
    expect(missing.code).toBe(1);
    expect(missing.err.join("\n")).toMatch(/no run 'r9'/);
  });
});

describe("readinessInProcess", () => {
  it("is a failed read, never 'not ready', when pr ready produces no verdict", async () => {
    // A checkout with no nen/gates.json and no --reviewers: pr ready refuses
    // before any network read, so this needs no token and no GitHub.
    const root = mkdtempSync(join(tmpdir(), "nen-ready-"));
    const read = await readinessInProcess("o/r", 7, root, "a".repeat(40));
    expect(read.ok).toBe(false);
    expect(read.ok ? "" : read.reason).toMatch(/^pr ready produced no report \(exit 2\): .*no reviewer identities/);
  });
});


describe("claimed local integration proof (zheref/nen#565)", () => {
  const fork = "a".repeat(40);
  const tip = "b".repeat(40);
  const integration = { ...row(900, "integration"), branch: "integration/run" };
  const claimed = (extra: Record<string, unknown> = {}): RunManifest => ({
    ...manifest([integration]), claims: [{ issue: "NN#565", branch: "effort", at: NOW, fork, ...extra }],
  });
  const reads = (result: { ok: true; merged: boolean; facts: string } | { ok: false; reason: string }): FromRunDeps => ({
    ...deps({}, {}, {}), localMerge: () => result,
  });

  it("AC-1: frees only a proved nontrivial local integration and names its evidence", async () => {
    const report = await effortsFromRun(claimed(), reads({ ok: true, merged: true, facts: `fork ${fork}; tip ${tip} ancestor of integration/run` }));
    expect(report.efforts[0]).toMatchObject({ merged: true, pr: null });
    expect(report.efforts[0]?.facts).toContain(tip);
    expect(computeSlots(report.efforts, { ci: 7, local: 7 }, "merged").local.occupied).toBe(0);
  });

  it("AC-2: an unchanged branch still holds its slot", async () => {
    const report = await effortsFromRun(claimed(), reads({ ok: true, merged: false, facts: `tip equals fork ${fork}` }));
    expect(report.efforts[0]?.merged).toBe(false);
    expect(report.efforts[0]?.facts).toContain("tip equals fork");
  });

  it.each([undefined, null])("AC-3: an absent fork (%s) holds and is unread without consulting Git", async (value) => {
    const localMerge = vi.fn(() => ({ ok: true, merged: true, facts: "must not use" }) as const);
    const report = await effortsFromRun(claimed({ fork: value }), { ...deps({}, {}, {}), localMerge });
    expect(localMerge).not.toHaveBeenCalled();
    expect(report.efforts[0]?.merged).toBe(false);
    expect(report.unread).toContainEqual({ pr: null, issue: "NN#565", reason: expect.stringMatching(/fork/) });
  });

  it("AC-3: a failed ancestry read holds with the reason", async () => {
    const report = await effortsFromRun(claimed(), reads({ ok: false, reason: "git ancestry unavailable" }));
    expect(report.efforts[0]?.merged).toBe(false);
    expect(report.unread).toContainEqual({ pr: null, issue: "NN#565", reason: "git ancestry unavailable" });
  });

  it("holds when the integration branch is absent or ambiguous", async () => {
    for (const prs of [[], [integration, { ...integration, pr: 901, branch: "integration/other" }]]) {
      const report = await effortsFromRun({ ...claimed(), prs }, reads({ ok: true, merged: true, facts: "must not use" }));
      expect(report.efforts[0]?.merged).toBe(false);
      expect(report.unread[0]?.reason).toMatch(/integration/);
    }
  });

  it("uses the latest claim's fork, never an earlier proof", async () => {
    const report = await effortsFromRun({ ...claimed(), claims: [
      { issue: "NN#565", branch: "effort", at: NOW, fork },
      { issue: "NN#565", branch: "new-effort", at: NOW },
    ] }, reads({ ok: true, merged: true, facts: "must not use" }));
    expect(report.efforts[0]?.merged).toBe(false);
    expect(report.unread[0]?.reason).toMatch(/fork/);
  });
});
