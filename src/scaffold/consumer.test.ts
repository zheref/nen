import { makeTempDir } from "../testing/tempdir.js";
import { describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { runFamily } from "../index.js";
import { defaultSeams, type Seams } from "../seam/exec.js";
import { checkTaxonomy } from "../schema/taxonomy.js";
import { loadContract } from "../schema/contract.js";
import { detect } from "../shu/detect.js";
import { scaffoldCommand } from "./command.js";
import { scaffoldMigrate } from "./migrate.js";
import { scaffoldHookOnly, scaffoldInit } from "./init.js";
import { executeNative, GENERATOR_TIMEOUT_MS, PROBE_TIMEOUT_MS, resolveNativeTool, stderrTail } from "./native-exec.js";
import { scaffoldNew } from "./new.js";

const hook = { agentTrailer: "Fixture-Agent", runTrailer: null, markerEnvVar: "FIXTURE_AUTOMATED" };
const temp = (): string => makeTempDir("nen-consumer-");
const noSpawn = (): Seams => ({ ...defaultSeams(), run: (): never => { throw new Error("unexpected spawn"); }, platform: "linux", env: {} });
/** A file standing for an installed tool on an absolute PATH entry; Windows-shaped (`.exe`) so the same fixture holds on every CI host. */
function fakeTool(tool: string, suffix = ".exe"): { path: string; seams: Pick<Seams, "env" | "platform"> } {
  const bin = temp(); const path = join(bin, tool + suffix); writeFileSync(path, ""); chmodSync(path, 0o755);
  return { path, seams: { platform: "win32", env: { PATH: bin } } };
}
const policy = (root: string): void => { mkdirSync(join(root, "nen")); writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ $schema: "nen.workflow/v0.1", commits: { allowedAttributionTrailers: ["Fixture-Agent"] } })); };

describe("confirmed documentation scaffolding", () => {
  it("proposes a Markdown-only tree, but init still requires confirmation", () => {
    const root = temp(); writeFileSync(join(root, "README.md"), "# Notes\n");
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "labels.json"), JSON.stringify({ labels: [{ name: "fixture", color: "aabbcc", description: "Synthetic fixture" }] }));
    writeFileSync(join(root, "nen", "repos.json"), JSON.stringify({ consumers: [], product_codes: { FX: "example/fixture" } }));
    scaffoldMigrate({ root, dryRun: false });
    expect(detect(root, "linux").lanes.map(lane => lane.stack)).toEqual(["prose"]);
    expect(() => scaffoldInit({ root, platform: "linux", directories: [], hook })).toThrow(/stack/);
    const result = scaffoldInit({ root, platform: "linux", directories: [], hook, stack: "prose" });
    expect(result.exitCode).toBe(0);
    const contract = JSON.parse(readFileSync(join(root, "nen", "contract.json"), "utf8"));
    expect(contract.project.kind).toBeUndefined();
    const verbs = Object.values(contract.project.verbs)[0] as Record<string, { unsupported?: string }>;
    expect(Object.values(verbs).every(row => typeof row.unsupported === "string")).toBe(true);
    expect(loadContract(root).project).not.toBeNull();
    expect(checkTaxonomy({ repoFlag: root }).checks.filter(row => !row.ok)).toEqual([]);
    const ci = readFileSync(join(root, ".github", "workflows", "nen-shu.yml"), "utf8");
    expect(ci).toContain("pull_request:"); expect(ci).toContain("for verb in lint;"); expect(ci).not.toContain("for verb in build test lint;");
  });
  it("uses only the caller's explicit lint argv", () => {
    const root = temp(); writeFileSync(join(root, "README.md"), "# Notes\n");
    scaffoldInit({ root, platform: "linux", directories: [], hook, stack: "prose", lintArgv: ["node", "lint.mjs"] });
    const contract = loadContract(root);
    const raw = JSON.parse(readFileSync(join(root, "nen", "contract.json"), "utf8"));
    expect(Object.values(raw.project.verbs).map((verbs) => (verbs as Record<string, unknown>).lint)).toEqual([{ exe: "node", argv: ["lint.mjs"] }]);
    expect(contract.project).not.toBeNull();
  });
  it("does not propose documentation when a build marker or non-Markdown file exists", () => {
    const root = temp(); writeFileSync(join(root, "README.md"), "# Notes\n"); writeFileSync(join(root, "payload.txt"), "data");
    expect(detect(root, "linux").lanes).toEqual([]);
    mkdirSync(join(root, "handbooks")); writeFileSync(join(root, "handbooks", "INDEX.md"), "# Index\n");
    expect(detect(root, "linux").lanes.map(lane => lane.stack)).toEqual(["prose"]);
    writeFileSync(join(root, "build.gradle.kts"), "plugins { id(\"com.android.application\") }\n");
    expect(detect(root, "linux").lanes.some(lane => lane.stack === "prose")).toBe(false);
  });
});

describe("hook-only existing policy", () => {
  it("requires existing policy, creates no lane and refuses a missing declared trailer", () => {
    const root = temp(); expect(() => scaffoldHookOnly({ root, hook })).toThrow(/existing/); policy(root);
    expect(scaffoldHookOnly({ root, hook }).exitCode).toBe(0);
    expect(readdirSync(join(root, "nen"))).toEqual(["workflow.json"]);
    expect(existsSync(join(root, ".github"))).toBe(false);
    if (process.platform !== "win32") {
      const message = join(root, "message"); writeFileSync(message, "fix: fixture\n");
      const result = defaultSeams().run("sh", [join(root, ".git", "hooks", "commit-msg"), message], { cwd: root, env: { FIXTURE_AUTOMATED: "1" } });
      expect(result.code).not.toBe(0);
      writeFileSync(message, "fix: fixture\n\nFixture-Agent: synthetic\n");
      expect(defaultSeams().run("sh", [join(root, ".git", "hooks", "commit-msg"), message], { cwd: root, env: { FIXTURE_AUTOMATED: "1" } }).code).toBe(0);
    }
  });
  it.skipIf(process.platform === "win32")("refuses hook, parent and backup symlinks without outside writes", () => {
    for (const kind of ["hook", "parent", "backup"]) {
      const root = temp(); policy(root); const outside = temp(); const target = join(outside, "commit-msg"); writeFileSync(target, "outside sentinel\n");
      if (kind === "parent") symlinkSync(outside, join(root, "redirect"));
      else symlinkSync(target, join(root, kind === "hook" ? "commit-msg" : "commit-msg.bak"));
      expect(() => scaffoldHookOnly({ root, hook, hookPath: kind === "parent" ? "redirect/commit-msg" : "commit-msg", force: true })).toThrow(/redirected|symlink/);
      expect(readFileSync(target, "utf8")).toBe("outside sentinel\n");
    }
  });
  it("preserves non-UTF-8 bytes in a forced foreign hook backup", () => {
    const root = temp(); policy(root); const path = join(root, "hooks", "commit-msg"); mkdirSync(join(root, "hooks"));
    const original = Buffer.from([35, 33, 255, 254, 13, 10, 0]); writeFileSync(path, original);
    expect(scaffoldHookOnly({ root, hook, hookPath: "hooks/commit-msg", force: true }).exitCode).toBe(0);
    expect(readFileSync(path + ".bak")).toEqual(original);
  });
  it("backs up only with force, and dry-run creates nothing", () => {
    const root = temp(); policy(root); const path = join(root, "hooks", "commit-msg"); mkdirSync(join(root, "hooks")); writeFileSync(path, "foreign\n");
    expect(scaffoldHookOnly({ root, hook, hookPath: "hooks/commit-msg" })).toMatchObject({ exitCode: 1, writes: [{ action: "refused" }] });
    expect(readFileSync(path, "utf8")).toBe("foreign\n");
    expect(scaffoldHookOnly({ root, hook, hookPath: "hooks/commit-msg", force: true, dryRun: true }).writes[0]?.action).toBe("would-create");
    expect(existsSync(path + ".bak")).toBe(false);
    expect(scaffoldHookOnly({ root, hook, hookPath: "hooks/commit-msg", force: true }).exitCode).toBe(0);
    expect(readFileSync(path + ".bak", "utf8")).toBe("foreign\n");
  });
  it("never overwrites an existing backup, and refuses a destination not named commit-msg", () => {
    const root = temp(); policy(root); mkdirSync(join(root, "hooks")); const path = join(root, "hooks", "commit-msg");
    writeFileSync(path, "foreign\n"); writeFileSync(path + ".bak", "older foreign\n");
    expect(scaffoldHookOnly({ root, hook, hookPath: "hooks/commit-msg", force: true })).toMatchObject({ exitCode: 1, writes: [{ action: "refused" }] });
    expect(readFileSync(path + ".bak", "utf8")).toBe("older foreign\n"); expect(readFileSync(path, "utf8")).toBe("foreign\n");
    const workflow = readFileSync(join(root, "nen", "workflow.json"));
    expect(() => scaffoldHookOnly({ root, hook, hookPath: "nen/workflow.json", force: true })).toThrow(/commit-msg/);
    expect(readFileSync(join(root, "nen", "workflow.json"))).toEqual(workflow);
  });
  it("names a --run-trailer the existing policy overrides, as full init does", () => {
    const root = temp(); policy(root);
    const result = scaffoldHookOnly({ root, hook: { ...hook, runTrailer: "Fixture-Run" } });
    expect(result.exitCode).toBe(0);
    expect(result.notes.join("\n")).toMatch(/--run-trailer 'Fixture-Run' is (not required|ignored)/);
  });
});

describe("declared native handoffs", () => {
  it.each(["gradle-android", "xcode-ios", "compose-desktop", "dotnet-winui"])("plans %s without a marker or process", (stack) => {
    const dir = join(temp(), "new-project");
    const result = scaffoldNew({ stack, name: "Fixture", dir, platform: "linux", dryRun: true });
    expect(result.path).toBe("native-handoff"); expect(result.writes).toEqual([]); expect(result.postSteps).toHaveLength(2);
    expect(result.postSteps[1]).toContain("scaffold init");
    expect(result.postSteps[0]).toContain(dir); expect(existsSync(dir)).toBe(false);
  });
  it("prints the WinUI command the official template accepts, and says what it does after generating", () => {
    const dir = join(temp(), "project space");
    const result = scaffoldNew({ stack: "dotnet-winui", name: "Fixture", dir, platform: "win32", dryRun: true });
    expect(result.postSteps[0]).toContain(`dotnet new winui -n 'Fixture' -o '${dir}'. That template offers no --no-restore`);
    expect(result.postSteps[0]).not.toMatch(/-o '[^']*' --no-restore/);
    expect(result.postSteps[0]).toMatch(/restores packages and pins package versions/);
  });
  it("probes capabilities then runs only explicitly selected Android generator", () => {
    const calls: string[][] = []; const dir = join(temp(), "project"); const tool = fakeTool("android");
    const seams: Seams = { ...noSpawn(), ...tool.seams, run: (exe, args) => { calls.push([exe, ...args]); return { code: 0, stdout: "--name --output", stderr: "", spawnFailed: false }; } };
    const result = scaffoldNew({ stack: "gradle-android", name: "Fixture", dir, platform: "linux", runNative: true });
    expect(result.nativeExecution).toBeDefined();
    expect(executeNative(result.nativeExecution!, seams).exitCode).toBe(0); expect(calls).toEqual([[tool.path, "create", "--help"], [tool.path, "create", "--name=Fixture", `--output=${dir}`, "empty-activity-compose"]]);
    expect(existsSync(join(dir, "nen"))).toBe(false);
  });
  it("refuses missing tools, incompatible hosts and manual execution", () => {
    const dir = join(temp(), "project");
    const seams: Seams = { ...noSpawn(), env: { PATH: "" } };
    expect(executeNative(scaffoldNew({ stack: "gradle-android", name: "Fixture", dir, platform: "linux", runNative: true }).nativeExecution!, seams)).toMatchObject({ exitCode: 5, generatorExitCode: null });
    expect(scaffoldNew({ stack: "dotnet-winui", name: "Fixture", dir, platform: "linux", runNative: true }).exitCode).toBe(3);
    const manual = scaffoldNew({ stack: "xcode-ios", name: "Fixture", dir, platform: "darwin", runNative: true });
    expect(manual).toMatchObject({ path: "refused", exitCode: 2, writes: [] }); expect(manual.nativeExecution).toBeUndefined();
    expect(manual.notes.join("\n")).toMatch(/manual IDE wizard/); expect(manual.postSteps[0]).toContain("Xcode");
  });
  it.each([
    ["xcode-ios", ["--run-native"], /manual IDE wizard/, /Xcode/],
    ["compose-desktop", ["--run-native"], /manual IDE wizard/, /IntelliJ/],
    ["prose", [], /no fresh-tree form for 'prose'/, /Create the tree yourself/],
    ["expo", ["--run-native"], /declares none/, /without --run-native/],
  ])("reports %s %j as a structured refused plan with its manual step and init", async (stack, extra, reason, manual) => {
    const out: string[] = []; const err: string[] = []; const dir = join(temp(), "project");
    const code = await runFamily(scaffoldCommand, ["scaffold", "new", "--stack", stack, "--name", "Fixture", "--dir", dir, ...extra, "--json"], null, true, { out: line => out.push(line), err: line => err.push(line) }, noSpawn());
    expect(code).toBe(2);
    const report = JSON.parse(out.join("\n")) as { path: string; postSteps: string[]; notes: string[]; writes: unknown[]; exitCode: number };
    expect(report).toMatchObject({ path: "refused", writes: [], exitCode: 2 });
    expect(report.notes.join("\n")).toMatch(reason);
    expect(report.postSteps).toHaveLength(2); expect(report.postSteps[0]).toMatch(manual);
    expect(report.postSteps[1]).toContain(`scaffold init --repo '${dir}' --stack '${stack}'`);
    expect(existsSync(dir)).toBe(false);
  });
  it("exposes native path and ordered steps through the public JSON command", async () => {
    const out: string[] = []; const err: string[] = []; const dir = join(temp(), "project");
    const code = await runFamily(scaffoldCommand, ["scaffold", "new", "--stack", "compose-desktop", "--name", "Fixture", "--dir", dir, "--dry-run", "--json"], null, true, { out: line => out.push(line), err: line => err.push(line) }, noSpawn());
    expect(code, err.join("\n")).toBe(0); expect(JSON.parse(out.join("\n"))).toMatchObject({ path: "native-handoff", writes: [], postSteps: expect.any(Array) });
  });
});

describe("scaffold new --run-native through the public command", () => {
  async function runNative(stack: string, seams: Seams, dir = join(temp(), "project")): Promise<{ code: number; report: Record<string, unknown>; err: string }> {
    const out: string[] = []; const err: string[] = [];
    const code = await runFamily(scaffoldCommand, ["scaffold", "new", "--stack", stack, "--name", "Fixture", "--dir", dir, "--run-native", "--json"], null, true, { out: line => out.push(line), err: line => err.push(line) }, seams);
    return { code, report: JSON.parse(out.join("\n")) as Record<string, unknown>, err: err.join("\n") };
  }
  function scripted(tool: { path: string; seams: Pick<Seams, "env" | "platform"> }, help: string, generatorCode: number, calls: string[][], generator: Partial<ReturnType<Seams["run"]>> = {}, timeouts: (number | undefined)[] = []): Seams {
    return { ...noSpawn(), ...tool.seams, run: (exe, args, options): ReturnType<Seams["run"]> => { calls.push([exe, ...args]); timeouts.push(options?.timeoutMs); return args.includes("--help") ? { code: 0, stdout: help, stderr: "", spawnFailed: false } : { code: generatorCode, stdout: "", stderr: "", spawnFailed: false, ...generator }; } };
  }
  it("runs the probed generator by absolute path, then prints only the init step", async () => {
    const calls: string[][] = []; const tool = fakeTool("android"); const dir = join(temp(), "project");
    const result = await runNative("gradle-android", scripted(tool, "--name --output", 0, calls), dir);
    expect(result.code, result.err).toBe(0);
    expect(result.report).toMatchObject({ path: "native-handoff", generatorExitCode: 0, exitCode: 0, writes: [] });
    expect(result.report["postSteps"]).toHaveLength(1); expect((result.report["postSteps"] as string[])[0]).toContain("scaffold init");
    expect(calls.map(call => call[0])).toEqual([tool.path, tool.path]);
    expect(calls[1]).toEqual([tool.path, "create", "--name=Fixture", `--output=${dir}`, "empty-activity-compose"]);
  });
  it("refuses at 5 without running the generator when installed help lacks --no-restore", async () => {
    const calls: string[][] = []; const tool = fakeTool("dotnet");
    const result = await runNative("dotnet-winui", scripted(tool, "-n -o --force", 0, calls));
    expect(result.code).toBe(5);
    expect(result.report).toMatchObject({ path: "refused", generatorExitCode: null, exitCode: 5 });
    expect((result.report["notes"] as string[]).join("\n")).toContain("--no-restore");
    expect(result.report["postSteps"]).toHaveLength(2); expect(calls).toHaveLength(1);
  });
  it("reports a generator that ran and failed as native-failed at exit 1, with its code and stderr tail", async () => {
    for (const generatorCode of [2, 4, 77]) {
      const calls: string[][] = []; const timeouts: (number | undefined)[] = [];
      const stderr = `${Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n")}\n\u001b[31mfatal: SDK component missing\u001b[0m\n`;
      const result = await runNative("gradle-android", scripted(fakeTool("android"), "--name --output", generatorCode, calls, { stderr }, timeouts));
      expect(result.code, String(generatorCode)).toBe(1);
      expect(result.report).toMatchObject({ path: "native-failed", generatorExitCode: generatorCode, generatorSignal: null, exitCode: 1 });
      const notes = (result.report["notes"] as string[]).join("\n");
      expect(notes).toContain("fatal: SDK component missing"); expect(notes).not.toContain("\u001b"); expect(notes).not.toMatch(/line 10\b/); expect(notes).toMatch(/partial tree/);
      expect(result.err).toMatch(/ran and failed/); expect(result.err).not.toMatch(/no process started/);
      expect(result.report["postSteps"]).toHaveLength(2); expect(calls).toHaveLength(2);
      expect(timeouts).toEqual([PROBE_TIMEOUT_MS, GENERATOR_TIMEOUT_MS]);
    }
  });
  it.each([
    [{ signal: "SIGTERM", code: 1 }, null, "SIGTERM", /killed by SIGTERM/],
    [{ spawnFailed: true, code: -1, stderr: "spawnSync android ETIMEDOUT" }, null, "SIGKILL", /15-minute limit/],
    [{ spawnFailed: true, code: -1, stderr: "spawnSync android ENOBUFS" }, null, null, /more output than nen captures/],
  ] as const)("tells a killed, timed-out or overflowing generator apart from one that never started (%j)", async (generator, code, signal, note) => {
    const result = await runNative("gradle-android", scripted(fakeTool("android"), "--name --output", 0, [], generator));
    expect(result.code).toBe(1);
    expect(result.report).toMatchObject({ path: "native-failed", generatorExitCode: code, generatorSignal: signal });
    expect((result.report["notes"] as string[]).join("\n")).toMatch(note);
  });
  it("reports a generator that could not be started at all as exit 5, not a failed run", async () => {
    const result = await runNative("gradle-android", scripted(fakeTool("android"), "--name --output", 0, [], { spawnFailed: true, code: -1, stderr: "spawnSync android EACCES" }));
    expect(result.code).toBe(5); expect(result.report).toMatchObject({ path: "refused", generatorExitCode: null });
  });
  it.skipIf(isAbsolute(relative(process.cwd(), makeTempDir("nen-consumer-rel-"))))("refuses a relative PATH entry even when it really holds the tool", () => {
    const tool = fakeTool("android"); const bin = dirname(tool.path); const rel = relative(process.cwd(), bin);
    expect(existsSync(join(rel, "android.exe"))).toBe(true);
    expect(resolveNativeTool("android", { platform: "win32", env: { PATH: rel } })).toHaveProperty("refusal");
    expect(resolveNativeTool("android", { platform: "win32", env: { Path: bin } })).toEqual({ path: tool.path });
  });
  it.skipIf(process.platform === "win32")("on a POSIX host splits PATH on ':' and skips a file that is not executable", () => {
    const empty = temp(); const bin = temp(); const path = join(bin, "android"); writeFileSync(path, ""); chmodSync(path, 0o644);
    const seams = { platform: "linux" as const, env: { PATH: `${empty}:${bin}` } };
    expect(resolveNativeTool("android", seams)).toHaveProperty("refusal");
    chmodSync(path, 0o755);
    expect(resolveNativeTool("android", seams)).toEqual({ path });
  });
  it.each([
    ["xcode-ios", "darwin", "refused", 2],
    ["dotnet-winui", "linux", "refused", 3],
    ["gradle-android", "linux", "native-handoff", 0],
  ] as const)("applies spawn-free --run-native refusals under --dry-run too (%s on %s)", (stack, platform, path, exitCode) => {
    const result = scaffoldNew({ stack, name: "Fixture", dir: join(temp(), "project"), platform, runNative: true, dryRun: true });
    expect(result).toMatchObject({ path, exitCode }); expect(result.nativeExecution).toBeUndefined();
  });
  it("bounds the stderr tail in lines and characters", () => {
    expect(stderrTail("")).toBeNull();
    const long = stderrTail(Array.from({ length: 50 }, () => "x".repeat(500)).join("\n"));
    expect(long?.length).toBeLessThanOrEqual(2_001); expect(long?.startsWith("…")).toBe(true);
  });
  it("refuses a Windows batch shim by name instead of starting it", async () => {
    const calls: string[][] = []; const shim = fakeTool("android", ".cmd");
    const result = await runNative("gradle-android", scripted(shim, "--name --output", 0, calls));
    expect(result.code).toBe(5); expect(calls).toEqual([]);
    expect((result.report["notes"] as string[]).join("\n")).toMatch(/script shim/);
  });
  it.each([["dotnet-winui", "linux"], ["xcode-ios", "win32"], ["prose", "win32"]] as const)("refuses a quote in --dir when the %s plan is printed for Windows (host %s)", (stack, platform) => {
    expect(() => scaffoldNew({ stack, name: "Fixture", dir: join(temp(), "it's"), platform, dryRun: true })).toThrow(/single quote/);
  });
  it("keeps POSIX quoting for a quote in --dir on a POSIX-printed plan", () => {
    const dir = join(temp(), "it's");
    expect(scaffoldNew({ stack: "xcode-ios", name: "Fixture", dir, platform: "darwin", dryRun: true }).postSteps[1]).toContain(`'${dir.replaceAll("'", "'\\''")}'`);
  });
});
