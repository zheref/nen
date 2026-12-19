// src/wc/merge.integration.test.ts -- `nen wc merge` against real throwaway
// repositories: --no-ff into an integration branch, trunk refusal, dirty tree,
// --dry-run and --json.

import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFamily, type Io } from "../index.js";
import { defaultSeams } from "../seam/exec.js";
import { makeTempDir } from "../testing/tempdir.js";
import { wcCommand } from "./command.js";
import { MERGE_CONTRACT } from "./merge.js";

const git = (root: string, ...argv: string[]): string => execFileSync("git", ["-C", root, ...argv], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const REAL_GIT_SUITE_OPTIONS = process.platform === "win32" ? { timeout: 15_000 } : {};

function repo(): string {
  const root = makeTempDir("nen-wc-merge-");
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "seed.txt"), "seed\n");
  git(root, "add", "seed.txt");
  git(root, "commit", "-m", "seed");
  git(root, "switch", "-c", "integrate");
  git(root, "switch", "-c", "feat");
  writeFileSync(join(root, "feat.txt"), "feat\n");
  git(root, "add", "feat.txt");
  git(root, "commit", "-m", "feat");
  return root;
}

async function merge(root: string, argv: readonly string[], json = true): Promise<{ code: number; out: string[]; err: string[]; report: Record<string, unknown> | null }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (line): void => { out.push(line); }, err: (line): void => { err.push(line); } };
  const code = await runFamily(wcCommand, ["wc", "merge", "--repo", root, ...(json ? ["--json"] : []), ...argv], root, json, io, defaultSeams());
  return { code, out, err, report: json && out.length > 0 ? JSON.parse(out.join("\n")) as Record<string, unknown> : null };
}

describe("nen wc merge", REAL_GIT_SUITE_OPTIONS, () => {
  it("merges a feature branch into a local integration branch with --no-ff", async () => {
    const root = repo();
    const result = await merge(root, ["--into", "integrate", "--from", "feat"]);
    expect(result.code).toBe(0);
    expect(result.report).toMatchObject({ contract: MERGE_CONTRACT, verdict: "merged", into: "integrate", from: "feat", dryRun: false });
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("integrate");
    expect(git(root, "log", "-1", "--pretty=%P").split(" ")).toHaveLength(2);
    expect(git(root, "show", "integrate:feat.txt")).toBe("feat");
  });

  it("refuses the trunk unless --allow-main", async () => {
    const root = repo();
    const refused = await merge(root, ["--into", "main", "--from", "feat"]);
    expect(refused.code).toBe(2);
    expect(refused.report).toMatchObject({ verdict: "refused", into: "main" });
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("feat");
  });

  it("permits --allow-main only when lifecycle.mode is mvp-local", async () => {
    const local = repo();
    mkdirSync(join(local, "nen"));
    writeFileSync(join(local, "nen", "workflow.json"), JSON.stringify({ lifecycle: { mode: "mvp-local" } }));
    git(local, "add", "nen/workflow.json");
    git(local, "commit", "-m", "lifecycle mvp-local");
    const allowed = await merge(local, ["--into", "main", "--from", "feat", "--allow-main"]);
    expect(allowed.code).toBe(0);
    expect(git(local, "show", "main:feat.txt")).toBe("feat");
  });

  it.each(["mvp-vibe", "production"] as const)("rejects --allow-main when lifecycle.mode is %s", async (mode) => {
    const root = repo();
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ lifecycle: { mode } }));
    git(root, "add", "nen/workflow.json");
    git(root, "commit", "-m", `lifecycle ${mode}`);
    const refused = await merge(root, ["--into", "main", "--from", "feat", "--allow-main"]);
    expect(refused.code).toBe(2);
    expect(refused.report).toMatchObject({ verdict: "refused" });
    expect(String(refused.report?.["reason"])).toMatch(/mvp-local/);
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("feat");
    expect(git(root, "ls-tree", "--name-only", "main")).not.toContain("feat.txt");
  });

  it("rejects --allow-main when lifecycle.mode is omitted (production default)", async () => {
    const root = repo();
    const refused = await merge(root, ["--into", "main", "--from", "feat", "--allow-main"]);
    expect(refused.code).toBe(2);
    expect(refused.report).toMatchObject({ verdict: "refused" });
    expect(String(refused.report?.["reason"])).toMatch(/production/);
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("feat");
  });

  it("refuses a dirty tree and writes nothing", async () => {
    const root = repo();
    writeFileSync(join(root, "dirt.txt"), "dirt\n");
    const result = await merge(root, ["--into", "integrate", "--from", "feat"]);
    expect(result.code).toBe(2);
    expect(result.report).toMatchObject({ verdict: "refused" });
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("feat");
  });

  it("plans under --dry-run and leaves HEAD on the feature branch", async () => {
    const root = repo();
    const result = await merge(root, ["--into", "integrate", "--from", "feat", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.report).toMatchObject({ verdict: "planned", dryRun: true, sha: null });
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("feat");
    expect(git(root, "ls-tree", "--name-only", "integrate")).not.toContain("feat.txt");
  });

  it("refuses --into on another wc verb", async () => {
    const root = repo();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runFamily(wcCommand, ["wc", "classify", "--repo", root, "--into", "integrate"], root, false, {
      out: (line): void => { out.push(line); },
      err: (line): void => { err.push(line); },
    }, defaultSeams());
    expect(code).toBe(2);
    expect(err.join("\n")).toMatch(/only read by wc merge/);
  });
});
