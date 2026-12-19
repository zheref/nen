// src/debug/command.test.ts -- registration, canon/lifecycle inspect, launch
// dry-run/--json, Grok Build IDE mode, and Amaterasu conflict refusal.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runFamily, type Io } from "../index.js";
import { COMMANDS } from "../cli/registry.js";
import { ScriptedSeams } from "../seam/scripted.js";
import { makeTempDir } from "../testing/tempdir.js";
import { debugCommand } from "./command.js";
import { DEBUG_CANON_CONTRACT, DEBUG_LAUNCH_CONTRACT, DEBUG_LIFECYCLE_CONTRACT, xcodeDebugScript } from "./plan.js";

async function capture(
  argv: readonly string[],
  repo: string,
  json = false,
  seams = new ScriptedSeams([]),
): Promise<{ code: number; out: string[]; err: string[]; seams: ScriptedSeams }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (line): void => { out.push(line); }, err: (line): void => { err.push(line); } };
  const code = await runFamily(debugCommand, argv, repo, json, io, seams);
  return { code, out, err, seams };
}

function worktree(stackFile?: string): string {
  const root = makeTempDir("nen-debug-");
  if (stackFile !== undefined) writeFileSync(join(root, stackFile), "{}\n");
  return root;
}

describe("nen debug -- registration and dispatch", () => {
  it("is registered between commit and decisions, with its three subcommands", () => {
    const names = COMMANDS.map((command): string => command.name);
    expect(names.indexOf("debug")).toBe(names.indexOf("commit") + 1);
    expect(names.indexOf("debug")).toBe(names.indexOf("decisions") - 1);
    expect(debugCommand.subcommands).toEqual(["launch", "canon", "lifecycle"]);
  });

  it("refuses a bare family and an unknown subcommand at exit 2", async () => {
    const root = worktree();
    expect((await capture(["debug"], root)).code).toBe(2);
    const unknown = await capture(["debug", "bogus"], root);
    expect(unknown.code).toBe(2);
    expect(unknown.err.join("\n")).toMatch(/unknown 'debug' subcommand 'bogus'/);
  });
});

describe("nen debug canon", () => {
  it("prints one stack's resolution, including Grok Build --classic IDE mode", async () => {
    const result = await capture(["debug", "canon", "--stack", "nextjs", "--json"], worktree(), true);
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n")) as { contract: string; ide: string; ideMode: boolean; openArgv: string[] };
    expect(report.contract).toBe(DEBUG_CANON_CONTRACT);
    expect(report.ide).toBe("grok-build");
    expect(report.ideMode).toBe(true);
    expect(report.openArgv).toContain("--classic");
  });

  it("maps every Apple platform to Xcode", async () => {
    for (const platform of ["ios", "ipados", "macos", "watchos", "tvos", "visionos"]) {
      const result = await capture(["debug", "canon", "--stack", "generic", "--platform", platform, "--json"], worktree(), true);
      expect(JSON.parse(result.out.join("\n")).ide).toBe("xcode");
    }
  });

  it("prints the full table when no --stack is given", async () => {
    const result = await capture(["debug", "canon"], worktree());
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/nextjs: Grok Build/);
    expect(result.out.join("\n")).toMatch(/python: PyCharm/);
    expect(result.out.join("\n")).toMatch(/prose: Zed/);
  });
});

describe("nen debug lifecycle", () => {
  it("defaults to production when the policy file is absent", async () => {
    const result = await capture(["debug", "lifecycle", "--json"], worktree(), true);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n"))).toMatchObject({
      contract: DEBUG_LIFECYCLE_CONTRACT,
      present: false,
      mode: "production",
      declared: false,
    });
  });

  it("reads a declared mvp-local mode", async () => {
    const root = worktree();
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ lifecycle: { mode: "mvp-local" } }));
    const result = await capture(["debug", "lifecycle"], root);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("lifecycle: mvp-local");
  });

  it("refuses an unknown mode at exit 1", async () => {
    const root = worktree();
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ lifecycle: { mode: "yolo" } }));
    const result = await capture(["debug", "lifecycle"], root);
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toMatch(/lifecycle\.mode/);
  });
});

describe("nen debug launch --dry-run / --json", () => {
  it("plans a Grok Build IDE-mode launch and writes nothing", async () => {
    const root = worktree("package.json");
    const seams = new ScriptedSeams([]);
    const result = await capture(["debug", "launch", "--stack", "nextjs", "--dry-run", "--json"], root, true, seams);
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n")) as {
      contract: string;
      dryRun: boolean;
      opened: boolean;
      ide: { ide: string; ideMode: boolean; openArgv: string[] };
      handoff: string;
      configs: { path: string; action: string }[];
    };
    expect(report.contract).toBe(DEBUG_LAUNCH_CONTRACT);
    expect(report.dryRun).toBe(true);
    expect(report.opened).toBe(false);
    expect(report.ide.ide).toBe("grok-build");
    expect(report.ide.ideMode).toBe(true);
    expect(report.ide.openArgv).toEqual(["grok-build", "--classic", root]);
    expect(report.handoff).toBe("nen shu dev");
    expect(report.configs.map((row) => row.action)).toEqual(["wrote", "wrote"]);
    expect(existsSync(join(root, ".vscode", "launch.json"))).toBe(false);
    expect(seams.calls).toEqual([]);
  });

  it("refuses a live Amaterasu session that holds the same target", async () => {
    const root = worktree("package.json");
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "contract.json"), JSON.stringify({
      project: {
        lanes: { web: { stack: "nextjs", cwd: "." } },
        defaultLane: "web",
        verbs: { web: { build: { exe: "placeholder-build-tool", argv: ["build"] } } },
        launch: { web: { verb: "dev", lane: "web", args: ["--port", "3000"] } },
      },
    }));
    mkdirSync(join(root, ".nen", "amaterasu"), { recursive: true });
    writeFileSync(join(root, ".nen", "amaterasu", "sessions.json"), JSON.stringify({
      sessions: [{ id: "live-1", status: "running", target: "web", port: 3000 }],
    }));
    const seams = new ScriptedSeams([]);
    const result = await capture(["debug", "launch", "--target", "web", "--dry-run", "--json"], root, true, seams);
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n")) as { amaterasu: { conflicts: { field: string }[] } };
    expect(report.amaterasu.conflicts.map((row) => row.field).sort()).toEqual(["port", "target"]);
    expect(existsSync(join(root, ".vscode", "launch.json"))).toBe(false);
    expect(seams.calls).toEqual([]);
  });

  it("opens Grok Build with --classic on a live launch and prints the handoff", async () => {
    const root = worktree("package.json");
    const seams = new ScriptedSeams([
      { match: `grok-build --classic ${root}`, result: { code: 0 } },
    ]);
    const result = await capture(["debug", "launch", "--stack", "node"], root, false, seams);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("handoff: nen shu dev");
    expect(existsSync(join(root, ".vscode", "launch.json"))).toBe(true);
    expect(seams.calls.map((call) => [call.command, ...call.args].join(" "))).toEqual([`grok-build --classic ${root}`]);
  });

  it("keeps a user-authored launch.json and appends nen-debug when configurations exist", async () => {
    const root = worktree("package.json");
    mkdirSync(join(root, ".vscode"));
    writeFileSync(join(root, ".vscode", "launch.json"), JSON.stringify({
      version: "0.2.0",
      configurations: [{ name: "mine", type: "node", request: "launch" }],
    }, null, 2));
    const result = await capture(["debug", "launch", "--stack", "node", "--dry-run", "--json"], root, true);
    const report = JSON.parse(result.out.join("\n")) as { configs: { path: string; action: string }[] };
    expect(report.configs.find((row) => row.path.endsWith("launch.json"))?.action).toBe("merged");
  });

  it("retries Grok Build with --classic -n so the fallback stays in IDE mode", async () => {
    const root = worktree("package.json");
    const seams = new ScriptedSeams([
      { match: `grok-build --classic ${root}`, result: { code: 1, stderr: "unknown flag --classic" } },
      { match: `grok-build --classic -n ${root}`, result: { code: 0 } },
    ]);
    const result = await capture(["debug", "launch", "--stack", "node"], root, false, seams);
    expect(result.code).toBe(0);
    expect(seams.calls.map((call) => [call.command, ...call.args].join(" "))).toEqual([
      `grok-build --classic ${root}`,
      `grok-build --classic -n ${root}`,
    ]);
    expect(result.out.join("\n")).toContain("handoff: nen shu dev");
  });

  it("opens Xcode on macOS and starts debug once the workspace is loaded", async () => {
    const root = worktree();
    mkdirSync(join(root, "App.xcworkspace"));
    const project = join(root, "App.xcworkspace");
    const seams = new ScriptedSeams([
      { match: `open -a Xcode ${project}`, result: { code: 0 } },
      { match: `osascript -e ${xcodeDebugScript(project)}`, result: { code: 0 } },
    ], { platform: "darwin" });
    const result = await capture(["debug", "launch", "--stack", "xcode-ios"], root, false, seams);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("debug: Xcode debug started");
    expect(seams.calls.map((call) => call.command)).toEqual(["open", "osascript"]);
  });

  it("falls back to cursor --classic when grok-build is missing and warns about deprecation", async () => {
    const root = worktree("package.json");
    const seams = new ScriptedSeams([
      { match: `grok-build --classic ${root}`, result: { code: -1, spawnFailed: true, stderr: "spawn grok-build ENOENT" } },
      { match: `cursor --classic ${root}`, result: { code: 0 } },
    ]);
    const text = await capture(["debug", "launch", "--stack", "node"], root, false, seams);
    expect(text.code).toBe(0);
    expect(text.err.join("\n")).toMatch(/grok-build was not found on PATH/);
    expect(text.err.join("\n")).toMatch(/cursor CLI may be deprecated/);
    expect(text.out.join("\n")).toMatch(/grok-build was not found on PATH/);
    expect(seams.calls.map((call) => [call.command, ...call.args].join(" "))).toEqual([
      `grok-build --classic ${root}`,
      `cursor --classic ${root}`,
    ]);

    const jsonRoot = worktree("package.json");
    const jsonSeams = new ScriptedSeams([
      { match: `grok-build --classic ${jsonRoot}`, result: { code: -1, spawnFailed: true, stderr: "spawn grok-build ENOENT" } },
      { match: `cursor --classic ${jsonRoot}`, result: { code: 0 } },
    ]);
    const json = await capture(["debug", "launch", "--stack", "node", "--json"], jsonRoot, true, jsonSeams);
    expect(json.code).toBe(0);
    const report = JSON.parse(json.out.join("\n")) as { opened: boolean; warnings: string[] };
    expect(report.opened).toBe(true);
    expect(report.warnings).toEqual([
      "warning: grok-build was not found on PATH; opened with cursor --classic. The cursor CLI may be deprecated in future versions.",
    ]);
    expect(json.err.join("\n")).toMatch(/grok-build was not found on PATH/);
  });

  it("opens Xcode and notes a missing Automation permission when AppleScript debug fails", async () => {
    const root = worktree();
    mkdirSync(join(root, "App.xcworkspace"));
    const project = join(root, "App.xcworkspace");
    const seams = new ScriptedSeams([
      { match: `open -a Xcode ${project}`, result: { code: 0 } },
      { match: `osascript -e ${xcodeDebugScript(project)}`, result: { code: 1, stderr: "Not authorized to send Apple events" } },
    ], { platform: "darwin" });
    const result = await capture(["debug", "launch", "--stack", "xcode-ios"], root, false, seams);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/Automation permission/);
  });
});
