// src/debug/command.ts -- `nen debug launch|canon|lifecycle`.
//
// THREE VERBS, ONE FAMILY. `launch` opens the worktree in the canonical IDE
// with a debug configuration ready. `canon` prints the stack-to-IDE table.
// `lifecycle` prints `nen/workflow.json`'s `lifecycle.mode` (default
// `production`). The family follows `<family> <subcommand>` like every other
// registered family.

import { emit, refuseExtraPositionals, requireSubcommand, VerbUsageError, type Command, type CommandContext } from "../cli/command.js";
import { resolveRepoRoot, assertRepoRoot } from "../repo/root.js";
import { SchemaError } from "../schema/errors.js";
import { loadWorkflow } from "../schema/workflow.js";
import { isIdeId, IDE_IDS, canonTable, resolveIde } from "./canon.js";
import {
  buildLaunchPlan,
  DEBUG_CANON_CONTRACT,
  DEBUG_LAUNCH_CONTRACT,
  DEBUG_LIFECYCLE_CONTRACT,
  renderLaunchPlan,
  xcodeDebugScript,
} from "./plan.js";

const SUBCOMMANDS = ["launch", "canon", "lifecycle"] as const;

const USAGE = `nen debug launch [worktree] [--repo <path>] [--target <name>] [--ide <id>] [--stack <id>] [--lane <name>] [--platform <apple-os>] [--dry-run] [--json]
nen debug canon [--stack <id>] [--ide <id>] [--platform <apple-os>] [--json]
nen debug lifecycle [--repo <path>] [--json]

Open a worktree in the canonical IDE for its stack, with a debug/run
configuration ready, or inspect the IDE Canon and lifecycle mode.

  launch     Resolve the stack, pick the IDE, refuse an Amaterasu session
             collision, write IDE configs without clobbering user files, and
             open the IDE. Grok Build is opened with --classic (IDE editor,
             never Agent mode). Xcode on macOS is asked to debug once the
             workspace document is loaded; other IDEs print a one-line
             handoff command for the integrated terminal.
  canon      Print the stack-to-IDE table, or one stack's resolution.
  lifecycle  Print nen/workflow.json lifecycle.mode (default production).

  --target     project.launch key; default workflow launch.default when set.
  --ide        Override the canon (${IDE_IDS.join(", ")}).
  --stack      Override the detected/declared stack id.
  --lane       Contract lane whose stack is read.
  --platform   Apple OS name (ios, ipados, macos, watchos, tvos, visionos).
  --dry-run    Plan only: write nothing, spawn nothing.
  --json       launch: ${DEBUG_LAUNCH_CONTRACT}; canon: ${DEBUG_CANON_CONTRACT};
               lifecycle: ${DEBUG_LIFECYCLE_CONTRACT}.

A positional worktree and --repo together are refused. --repo defaults to
the current directory. Exit 0 planned/opened, 1 a conflict or a spawn
failure, 2 usage.`;

function worktreeOf(context: CommandContext): string {
  const positional = context.args.positionals[2];
  if (positional !== undefined && context.repoFlag !== null) {
    throw new VerbUsageError("pass the worktree as a positional OR as --repo, not both.");
  }
  if (positional !== undefined) {
    return assertRepoRoot({ repoFlag: positional, cwd: undefined });
  }
  return assertRepoRoot({ repoFlag: context.repoFlag });
}

function runLaunch(context: CommandContext): number {
  refuseExtraPositionals(context.args, context.args.positionals[2] === undefined ? 2 : 3);
  const worktree = worktreeOf(context);
  const ideFlag = context.args.values["ide"] ?? null;
  if (ideFlag !== null && !isIdeId(ideFlag)) {
    throw new VerbUsageError(`--ide '${ideFlag}' is not one of: ${IDE_IDS.join(", ")}`);
  }
  refuseUnread(context, "launch", ["target", "ide", "stack", "lane", "platform"]);
  let plan;
  try {
    plan = buildLaunchPlan({
      worktree,
      target: context.args.values["target"] ?? null,
      ide: ideFlag,
      stack: context.args.values["stack"] ?? null,
      lane: context.args.values["lane"] ?? null,
      applePlatform: context.args.values["platform"] ?? null,
      platform: context.seams.platform,
      dryRun: context.args.booleans.has("dry-run"),
    });
  } catch (error) {
    if (error instanceof VerbUsageError) throw error;
    if (error instanceof Error && error.message.startsWith("--target ")) {
      throw new VerbUsageError(error.message);
    }
    if (error instanceof SchemaError || error instanceof Error) {
      context.io.err(`nen: ${error.message}`);
      return 1;
    }
    throw error;
  }

  if (plan.amaterasu.conflicts.length > 0) {
    emit(context.io, context.json, plan, renderLaunchPlan(plan));
    return 1;
  }

  if (context.args.booleans.has("dry-run")) {
    emit(context.io, context.json, { ...plan, dryRun: true, opened: false }, [...renderLaunchPlan(plan), "dry-run: wrote nothing, spawned nothing"]);
    return 0;
  }

  const warnings: string[] = [];
  const openedOk = (result: { spawnFailed: boolean; code: number }): boolean => !result.spawnFailed && result.code === 0;
  const open = context.seams.run(plan.ide.openArgv[0]!, plan.ide.openArgv.slice(1), { cwd: worktree });
  let opened = openedOk(open);
  if (!opened && plan.ide.ide === "grok-build") {
    if (!open.spawnFailed) {
      const retry = context.seams.run("grok-build", ["--classic", "-n", worktree], { cwd: worktree });
      opened = openedOk(retry);
    }
    if (!opened && open.spawnFailed) {
      const legacy = context.seams.run("cursor", ["--classic", worktree], { cwd: worktree });
      if (openedOk(legacy)) {
        opened = true;
        const warning = "warning: grok-build was not found on PATH; opened with cursor --classic. The cursor CLI may be deprecated in future versions.";
        warnings.push(warning);
        context.io.err(warning);
      }
    }
  }
  if (!opened) {
    emit(context.io, context.json, { ...plan, dryRun: false, opened: false, warnings, openError: open.stderr || "could not start the IDE" }, [
      ...renderLaunchPlan(plan),
      ...warnings,
      `note: could not open ${plan.ide.displayName}; run: ${plan.ide.openArgv.join(" ")}`,
      `handoff: ${plan.handoff}`,
    ]);
    return 1;
  }

  let autoDebug: "started" | "skipped" | "permission" = "skipped";
  if (plan.ide.autoDebug && plan.xcodeProject !== null && context.seams.platform === "darwin") {
    const scripted = context.seams.run("osascript", ["-e", xcodeDebugScript(plan.xcodeProject)], { cwd: worktree });
    if (scripted.spawnFailed || scripted.code !== 0) {
      autoDebug = "permission";
      emit(context.io, context.json, { ...plan, dryRun: false, opened: true, autoDebug, warnings, handoff: plan.handoff }, [
        ...renderLaunchPlan(plan),
        ...warnings,
        "note: Xcode opened, but AppleScript debug did not run (macOS Automation permission may be missing). Start debug from Xcode, or grant Automation for Terminal/osascript.",
      ]);
      return 0;
    }
    autoDebug = "started";
  }

  emit(context.io, context.json, { ...plan, dryRun: false, opened: true, autoDebug, warnings }, [
    ...renderLaunchPlan(plan),
    ...warnings,
    autoDebug === "started" ? "debug: Xcode debug started" : `handoff: ${plan.handoff}`,
  ]);
  return 0;
}

function refuseUnread(context: CommandContext, subcommand: string, allowed: readonly string[]): void {
  for (const flag of ["target", "ide", "stack", "lane", "platform"] as const) {
    if (context.args.values[flag] !== undefined && !allowed.includes(flag)) {
      throw new VerbUsageError(`--${flag} is not read by 'debug ${subcommand}'. A flag accepted and ignored is worse than one refused.`);
    }
  }
  if (context.args.booleans.has("dry-run") && subcommand !== "launch") {
    throw new VerbUsageError(`--dry-run is not read by 'debug ${subcommand}'. A flag accepted and ignored is worse than one refused.`);
  }
}

function runCanon(context: CommandContext): number {
  refuseExtraPositionals(context.args, 2);
  refuseUnread(context, "canon", ["ide", "stack", "platform"]);
  const platform = context.seams.platform;
  const stack = context.args.values["stack"] ?? null;
  const ide = context.args.values["ide"] ?? null;
  const apple = context.args.values["platform"] ?? null;
  if (ide !== null && !isIdeId(ide)) {
    throw new VerbUsageError(`--ide '${ide}' is not one of: ${IDE_IDS.join(", ")}`);
  }
  if (stack !== null) {
    let resolved;
    try {
      resolved = resolveIde({ stack, platform, worktree: ".", override: ide, applePlatform: apple });
    } catch (error) {
      throw new VerbUsageError(error instanceof Error ? error.message : String(error));
    }
    const report = { contract: DEBUG_CANON_CONTRACT, platform, stack, applePlatform: apple, ...resolved };
    emit(context.io, context.json, report, [
      `stack: ${stack}`,
      `ide: ${resolved.displayName} (${resolved.ide})`,
      `reason: ${resolved.reason}`,
      resolved.ideMode ? "mode: IDE (--classic), never Agent" : `mode: ${resolved.displayName}`,
    ]);
    return 0;
  }
  const rows = canonTable(platform);
  const report = { contract: DEBUG_CANON_CONTRACT, platform, rows };
  emit(context.io, context.json, report, rows.map((row) => `${row.stack}: ${row.displayName} (${row.ide})`));
  return 0;
}

function runLifecycle(context: CommandContext): number {
  refuseExtraPositionals(context.args, 2);
  refuseUnread(context, "lifecycle", []);
  const root = resolveRepoRoot({ repoFlag: context.repoFlag });
  try {
    const loaded = loadWorkflow(root);
    const report = {
      contract: DEBUG_LIFECYCLE_CONTRACT,
      path: loaded.path,
      present: loaded.present,
      mode: loaded.workflow.lifecycle.mode,
      declared: loaded.workflow.lifecycle.declared,
    };
    emit(context.io, context.json, report, [
      `lifecycle: ${report.mode}${report.declared ? "" : " (default)"}`,
      `path: ${report.path}`,
    ]);
    return 0;
  } catch (error) {
    if (error instanceof SchemaError) {
      context.io.err(`nen: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

export const debugCommand: Command = {
  name: "debug",
  subcommands: SUBCOMMANDS,
  summary: "Open a worktree in the canonical IDE for interactive debug, or inspect the IDE Canon and lifecycle mode.",
  usage: USAGE,
  flags: {
    values: ["target", "ide", "stack", "lane", "platform"],
    booleans: ["dry-run"],
  },
  run(context: CommandContext): number {
    const subcommand = requireSubcommand("debug", context.args, SUBCOMMANDS);
    if (subcommand === "launch") return runLaunch(context);
    if (subcommand === "canon") return runCanon(context);
    return runLifecycle(context);
  },
};
