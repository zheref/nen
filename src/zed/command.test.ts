// src/zed/command.test.ts -- `nen zed worktree` through the real runFamily.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../cli/registry.js";
import { runFamily, type Io } from "../index.js";
import { ScriptedSeams } from "../seam/scripted.js";
import { makeTempDir } from "../testing/tempdir.js";
import { zedCommand } from "./command.js";

function dummyBin(): string {
  const dir = makeTempDir("nen-zed-cli-");
  const bin = join(dir, "zed");
  writeFileSync(bin, "#!/bin/sh\nexit 0\n");
  return bin;
}

function trees(): { core: string; worktree: string } {
  const root = makeTempDir("nen-zed-trees-");
  const core = join(root, "core");
  const worktree = join(root, "worktree");
  mkdirSync(core);
  mkdirSync(worktree);
  // macOS spells the temp dir `/tmp`, a symlink to `/private/tmp`. The verb
  // canonicalises with realpath, so the scripted Zed argv must use that spelling.
  return { core: realpathSync(core), worktree: realpathSync(worktree) };
}

async function capture(
  argv: readonly string[],
  seams: ScriptedSeams,
  json = false,
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (line): void => {
      out.push(line);
    },
    err: (line): void => {
      err.push(line);
    },
  };
  const code = await runFamily(zedCommand, argv, null, json, io, seams);
  return { code, out, err };
}

function debugState(windows: unknown): string {
  return JSON.stringify({ windows });
}

describe("nen zed -- registration and dispatch", () => {
  it("is registered after wc, with the worktree subcommand", () => {
    const names = COMMANDS.map((command): string => command.name);
    expect(names.indexOf("zed")).toBe(names.indexOf("wc") + 1);
    expect(zedCommand.subcommands).toEqual(["worktree"]);
  });

  it("refuses a bare family, an unknown subcommand, and --help on one it lacks, at exit 2", async () => {
    const seams = new ScriptedSeams([]);
    expect((await capture(["zed"], seams)).code).toBe(2);
    const unknown = await capture(["zed", "bogus"], seams);
    expect(unknown.code).toBe(2);
    expect(unknown.err.join("\n")).toMatch(/unknown 'zed' subcommand 'bogus'/);
    expect((await capture(["zed", "bogus", "--help"], seams)).code).toBe(2);
  });

  it("names the verb and every flag in --help", async () => {
    const result = await capture(["zed", "--help"], new ScriptedSeams([]));
    expect(result.code).toBe(0);
    const text = result.out.join("\n");
    expect(text).toContain("nen zed worktree");
    for (const flag of ["zed-bin", "dry-run", "json", "repo"]) {
      expect(text, `usage does not name --${flag}`).toContain(`--${flag}`);
    }
  });
});

describe("nen zed worktree -- routing", () => {
  it("focuses the matching window on macOS and attaches the worktree with -a", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const recording = new RecordingSeams({ platform: "darwin" });
    recording.when(`${bin} --debug-state`, {
      stdout: debugState([
        { id: 1, title: "other", roots: ["/tmp/other-project"] },
        { id: 7, title: "core — README.md", roots: [core], platform: { window_number: 11 } },
      ]),
    });
    recording.whenPrefix("osascript", { stdout: "" });
    recording.when(`${bin} -a ${worktree}`, { stdout: "" });
    const result = await capture(["zed", "worktree", "--zed-bin", bin, core, worktree], recording.asSeams());
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(recording.commands()).toContain(`${bin} --debug-state`);
    expect(recording.commands().some((line) => line.startsWith("osascript "))).toBe(true);
    expect(recording.commands()).toContain(`${bin} -a ${worktree}`);
    expect(recording.commands().some((line) => line.startsWith(`${bin} -e `))).toBe(false);
    expect(recording.commands().some((line) => line.includes(`${bin} ${core}`))).toBe(false);
  });

  it("opens a new multi-root workspace when no window has the core checkout", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const recording = new RecordingSeams({ platform: "linux" });
    recording.when(`${bin} --debug-state`, {
      stdout: debugState([{ id: 1, title: "other", roots: ["/tmp/other-project"] }]),
    });
    recording.when(`${bin} -n ${core} ${worktree}`, { stdout: "" });
    const result = await capture(["zed", "worktree", "--zed-bin", bin, core, worktree], recording.asSeams());
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(recording.commands()).toEqual([`${bin} --debug-state`, `${bin} -n ${core} ${worktree}`]);
  });

  it("attaches when --debug-state names the core only inside a multi-root window title", async () => {
    const bin = dummyBin();
    const root = makeTempDir("nen-zed-multiroot-");
    mkdirSync(join(root, "nen"));
    mkdirSync(join(root, "worktree"));
    const core = realpathSync(join(root, "nen"));
    const worktree = realpathSync(join(root, "worktree"));
    const recording = new RecordingSeams({ platform: "linux" });
    recording.when(`${bin} --debug-state`, {
      stdout: debugState([
        {
          id: 8,
          title: "hatsu, nen, akatsuki-ai, WebStorm, bankai-site, watchman — worktree.ts",
          platform: { window_number: 11 },
        },
      ]),
    });
    recording.when(`${bin} -e ${core}`, { stdout: "" });
    recording.when(`${bin} -a ${worktree}`, { stdout: "" });
    const result = await capture(["zed", "worktree", "--zed-bin", bin, core, worktree], recording.asSeams());
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(recording.commands()).toContain(`${bin} -e ${core}`);
    expect(recording.commands()).toContain(`${bin} -a ${worktree}`);
    expect(recording.commands().some((line) => line.includes(" -n "))).toBe(false);
  });

  it("passes path:line:column files through on both the attach and the open path", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const file = join(worktree, "src.ts:12:4");
    const attach = new RecordingSeams({ platform: "linux" });
    attach.when(`${bin} --debug-state`, { stdout: debugState([{ id: 1, title: "core", roots: [core] }]) });
    attach.whenPrefix("osascript", { stdout: "" });
    attach.when(`${bin} -e ${core}`, { stdout: "" });
    attach.when(`${bin} -a ${worktree} ${file}`, { stdout: "" });
    const attached = await capture(["zed", "worktree", "--zed-bin", bin, core, worktree, file], attach.asSeams());
    expect(attached.code, attached.err.join("\n")).toBe(0);
    expect(attach.commands()).toContain(`${bin} -e ${core}`);
    expect(attach.commands()).toContain(`${bin} -a ${worktree} ${file}`);

    const open = new RecordingSeams({ platform: "linux" });
    open.when(`${bin} --debug-state`, { stdout: debugState([]) });
    open.when(`${bin} -n ${core} ${worktree} ${file}`, { stdout: "" });
    const opened = await capture(["zed", "worktree", "--zed-bin", bin, core, worktree, file], open.asSeams());
    expect(opened.code, opened.err.join("\n")).toBe(0);
    expect(open.commands()).toContain(`${bin} -n ${core} ${worktree} ${file}`);
  });

  it("matches a core checkout reached through a symlink", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const link = join(makeTempDir("nen-zed-link-"), "core-link");
    symlinkSync(core, link);
    const recording = new RecordingSeams({ platform: "linux" });
    recording.when(`${bin} --debug-state`, { stdout: debugState([{ id: 3, title: "core", roots: [core] }]) });
    recording.when(`${bin} -e ${core}`, { stdout: "" });
    recording.when(`${bin} -a ${worktree}`, { stdout: "" });
    const result = await capture(["zed", "worktree", "--zed-bin", bin, link, worktree], recording.asSeams());
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(recording.commands()).toContain(`${bin} -e ${core}`);
    expect(recording.commands()).toContain(`${bin} -a ${worktree}`);
  });
});

describe("nen zed worktree -- dry-run, json, and errors", () => {
  it("prints the planned attach without focusing or opening", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const recording = new RecordingSeams({ platform: "darwin" });
    recording.when(`${bin} --debug-state`, { stdout: debugState([{ id: 1, title: "core", roots: [core] }]) });
    const result = await capture(
      ["zed", "worktree", "--zed-bin", bin, "--dry-run", core, worktree],
      recording.asSeams(),
    );
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.out.join("\n")).toMatch(/would run:/);
    // Dry-run does not attempt Accessibility focus, so the plan reuses the
    // matching project with `-e` and then attaches.
    expect(result.out.join("\n")).toContain(`${bin} -e ${core}`);
    expect(result.out.join("\n")).toContain(`${bin} -a ${worktree}`);
    expect(recording.commands()).toEqual([`${bin} --debug-state`]);
  });

  it("emits nen.zed.worktree/v1 under --json", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const recording = new RecordingSeams({ platform: "linux" });
    recording.when(`${bin} --debug-state`, { stdout: debugState([]) });
    recording.when(`${bin} -n ${core} ${worktree}`, { stdout: "" });
    const result = await capture(["zed", "worktree", "--zed-bin", bin, "--json", core, worktree], recording.asSeams(), true);
    expect(result.code, result.err.join("\n")).toBe(0);
    const body = JSON.parse(result.out.join("\n")) as {
      contract: string;
      action: string;
      core: string;
      worktree: string;
      commands: string[][];
    };
    expect(body.contract).toBe("nen.zed.worktree/v1");
    expect(body.action).toBe("open");
    expect(body.core).toBe(core);
    expect(body.worktree).toBe(worktree);
    expect(body.commands).toEqual([[bin, "-n", core, worktree]]);
  });

  it("refuses a missing core or worktree path at exit 2", async () => {
    const bin = dummyBin();
    const { core } = trees();
    const missing = join(core, "no-such-worktree");
    const result = await capture(
      ["zed", "worktree", "--zed-bin", bin, core, missing],
      new RecordingSeams({ platform: "linux" }).asSeams(),
    );
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain(missing);
  });

  it("refuses when no Zed CLI can be found, naming PATH and the macOS fallback", async () => {
    const { core, worktree } = trees();
    const seams = new ScriptedSeams([], { platform: "linux", env: { PATH: "/nonexistent-nen-zed" } });
    const result = await capture(["zed", "worktree", core, worktree], seams);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/PATH/);
    expect(result.err.join("\n")).toMatch(/zed/);
  });

  it("notes an Accessibility failure and still attaches with -a", async () => {
    const bin = dummyBin();
    const { core, worktree } = trees();
    const recording = new RecordingSeams({ platform: "darwin" });
    recording.when(`${bin} --debug-state`, {
      stdout: debugState([{ id: 1, title: "core — README.md", roots: [core] }]),
    });
    recording.whenPrefix("osascript", { code: 1, stderr: "osascript is not allowed assistive access." });
    recording.when(`${bin} -e ${core}`, { stdout: "" });
    recording.when(`${bin} -a ${worktree}`, { stdout: "" });
    const result = await capture(["zed", "worktree", "--zed-bin", bin, core, worktree], recording.asSeams());
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(result.err.join("\n") + result.out.join("\n")).toMatch(/Accessibility|assistive|focus/i);
    expect(recording.commands()).toContain(`${bin} -e ${core}`);
    expect(recording.commands()).toContain(`${bin} -a ${worktree}`);
  });

  it("opens with canonical paths when the checkouts sit under a symlinked parent", async () => {
    const bin = dummyBin();
    const real = makeTempDir("nen-zed-real-");
    const core = join(real, "core");
    const worktree = join(real, "worktree");
    mkdirSync(core);
    mkdirSync(worktree);
    const parent = join(makeTempDir("nen-zed-parent-"), "tmp-link");
    symlinkSync(real, parent);
    const linkedCore = join(parent, "core");
    const linkedWorktree = join(parent, "worktree");
    const canonicalCore = realpathSync(core);
    const canonicalWorktree = realpathSync(worktree);
    const recording = new RecordingSeams({ platform: "linux" });
    recording.when(`${bin} --debug-state`, { stdout: debugState([]) });
    recording.when(`${bin} -n ${canonicalCore} ${canonicalWorktree}`, { stdout: "" });
    const result = await capture(
      ["zed", "worktree", "--zed-bin", bin, linkedCore, linkedWorktree],
      recording.asSeams(),
    );
    expect(result.code, result.err.join("\n")).toBe(0);
    expect(recording.commands()).toEqual([
      `${bin} --debug-state`,
      `${bin} -n ${canonicalCore} ${canonicalWorktree}`,
    ]);
  });
});

/** A ScriptedSeams stand-in that can answer by exact argv or by command prefix. */
class RecordingSeams {
  private readonly exact = new Map<string, { code?: number; stdout?: string; stderr?: string; spawnFailed?: boolean }>();
  private readonly prefixes: { prefix: string; result: { code?: number; stdout?: string; stderr?: string } }[] = [];
  private readonly recorded: string[] = [];
  private readonly platform: NodeJS.Platform;

  constructor(options: { platform: NodeJS.Platform }) {
    this.platform = options.platform;
  }

  when(match: string, result: { code?: number; stdout?: string; stderr?: string }): void {
    this.exact.set(match, result);
  }

  whenPrefix(prefix: string, result: { code?: number; stdout?: string; stderr?: string }): void {
    this.prefixes.push({ prefix, result });
  }

  commands(): string[] {
    return [...this.recorded];
  }

  asSeams(): ScriptedSeams {
    const recorded = this.recorded;
    const exactResults = this.exact;
    const prefixes = this.prefixes;
    const seams = new ScriptedSeams([], { platform: this.platform, env: {} });
    seams.run = (command, args): { code: number; stdout: string; stderr: string; spawnFailed: boolean } => {
      const key = [command, ...args].join(" ");
      recorded.push(key);
      const exact = exactResults.get(key);
      const prefix = prefixes.find((entry) => command === entry.prefix || key.startsWith(`${entry.prefix} `));
      const found = exact ?? prefix?.result;
      if (found === undefined) {
        throw new Error(`unscripted subprocess: '${key}'`);
      }
      return {
        code: found.code ?? 0,
        stdout: found.stdout ?? "",
        stderr: found.stderr ?? "",
        spawnFailed: false,
      };
    };
    return seams;
  }
}
