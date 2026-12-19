// src/debug/plan.ts -- assemble a debug launch plan from the worktree's
// declarations, the IDE Canon, and any live Amaterasu sessions.
//
// THE PLAN IS DATA. `--dry-run` prints it and stops. A live launch writes
// configs, opens the IDE, and (for Xcode on macOS) asks AppleScript to
// debug. Everything the plan needs is read here so the command layer stays
// a dispatcher.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadContract, type LaunchTarget, type ProjectBlock } from "../schema/contract.js";
import { loadWorkflow, type LifecycleMode } from "../schema/workflow.js";
import { resolveSchemaFile, CONTRACT_FILE } from "../schema/source.js";
import { SchemaError } from "../schema/errors.js";
import { resolveIde, type IdeResolution } from "./canon.js";
import { readAmaterasuSessions, sessionConflicts, type SessionConflict } from "./amaterasu.js";
import { resolveStack, type StackGuess } from "./stack.js";
import { ensureDebugConfigs, type ConfigWrite } from "./config.js";
import { isLegacyIgnoredWorktree, LEGACY_IDE_WARNING } from "../wc/worktree-home.js";

export const DEBUG_LAUNCH_CONTRACT = "nen.debug.launch/v1";
export const DEBUG_CANON_CONTRACT = "nen.debug.canon/v1";
export const DEBUG_LIFECYCLE_CONTRACT = "nen.debug.lifecycle/v1";

export interface LaunchPlan {
  readonly contract: typeof DEBUG_LAUNCH_CONTRACT;
  readonly worktree: string;
  readonly lifecycle: LifecycleMode;
  readonly stack: StackGuess;
  readonly target: string | null;
  readonly launch: {
    readonly verb: string | null;
    readonly lane: string | null;
    readonly device: string | null;
    readonly deviceKind: string | null;
    readonly port: number | null;
  };
  readonly ide: IdeResolution;
  readonly handoff: string;
  readonly configs: readonly ConfigWrite[];
  readonly amaterasu: {
    readonly path: string;
    readonly present: boolean;
    readonly conflicts: readonly SessionConflict[];
  };
  readonly xcodeProject: string | null;
  readonly notes: readonly string[];
}

function portFromArgs(args: readonly string[]): number | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--port" || arg === "-p") {
      const next = args[i + 1];
      if (next !== undefined && /^\d+$/.test(next)) return Number.parseInt(next, 10);
    }
    const matched = /^--port=(\d+)$/.exec(arg);
    if (matched !== null) return Number.parseInt(matched[1]!, 10);
  }
  return null;
}

function findXcodeProject(worktree: string): string | null {
  try {
    const entries = readdirSync(worktree);
    const workspace = entries.find((entry) => entry.endsWith(".xcworkspace"));
    if (workspace !== undefined) return join(worktree, workspace);
    const project = entries.find((entry) => entry.endsWith(".xcodeproj"));
    if (project !== undefined) return join(worktree, project);
  } catch {
    return null;
  }
  return existsSync(join(worktree, "Package.swift")) ? worktree : null;
}

function declaredProject(worktree: string): ProjectBlock | null {
  const resolved = resolveSchemaFile(worktree, CONTRACT_FILE);
  if (!resolved.canonical.present) return null;
  return loadContract(worktree).project;
}

function pickTarget(project: ProjectBlock | null, requested: string | null, workflowDefault: string | null): { name: string | null; target: LaunchTarget | null } {
  if (project === null) return { name: requested, target: null };
  const names = Object.keys(project.launch);
  if (requested !== null) {
    const target = project.launch[requested];
    if (target === undefined) {
      throw new Error(`--target '${requested}' is not a key of project.launch (${names.join(", ") || "none declared"})`);
    }
    return { name: requested, target };
  }
  if (workflowDefault !== null && project.launch[workflowDefault] !== undefined) {
    return { name: workflowDefault, target: project.launch[workflowDefault]! };
  }
  return { name: null, target: null };
}

function handoffCommand(target: string | null, verb: string | null, lane: string | null): string {
  if (target !== null) {
    const which = verb === "run" ? "run" : "dev";
    return `nen shu ${which} --target ${target}`;
  }
  if (lane !== null) return `nen shu dev --lane ${lane}`;
  return "nen shu dev";
}

export function buildLaunchPlan(options: {
  readonly worktree: string;
  readonly target: string | null;
  readonly ide: string | null;
  readonly stack: string | null;
  readonly lane: string | null;
  readonly applePlatform: string | null;
  readonly platform: NodeJS.Platform;
  readonly dryRun: boolean;
}): LaunchPlan {
  const notes: string[] = [];
  let lifecycle: LifecycleMode = "production";
  let workflowDefault: string | null = null;
  try {
    const workflow = loadWorkflow(options.worktree);
    lifecycle = workflow.workflow.lifecycle.mode;
    workflowDefault = workflow.workflow.launch.default;
  } catch (error) {
    if (error instanceof SchemaError) throw error;
    throw error;
  }

  const stack = resolveStack({ worktree: options.worktree, stackFlag: options.stack, laneFlag: options.lane });
  let project: ProjectBlock | null = null;
  try {
    project = declaredProject(options.worktree);
  } catch (error) {
    if (error instanceof SchemaError) throw error;
  }

  const picked = pickTarget(project, options.target, workflowDefault);
  const verb = picked.target?.verb ?? (project !== null ? "dev" : null);
  const lane = picked.target?.lane ?? stack.lane;
  const device = picked.target?.device?.name ?? null;
  const deviceKind = picked.target?.device?.kind ?? null;
  const port = picked.target === null ? null : portFromArgs(picked.target.args);

  const ide = resolveIde({
    stack: stack.stack,
    platform: options.platform,
    worktree: options.worktree,
    override: options.ide,
    applePlatform: options.applePlatform,
  });

  const sessions = readAmaterasuSessions(options.worktree);
  const conflicts = sessionConflicts(sessions.sessions, {
    target: picked.name,
    port,
    device,
    simulator: deviceKind === "simulator" ? device : null,
  });

  const handoff = handoffCommand(picked.name, verb, lane);
  const configs = conflicts.length > 0
    ? []
    : ensureDebugConfigs({ worktree: options.worktree, ide: ide.ide, command: handoff, dryRun: options.dryRun });

  const xcodeProject = ide.ide === "xcode" ? findXcodeProject(options.worktree) : null;
  if (ide.ide === "xcode" && xcodeProject === null) {
    notes.push("no .xcworkspace, .xcodeproj or Package.swift at the worktree root; Xcode will open the folder");
  }
  if (ide.ideMode) {
    notes.push("Grok Build opens with --classic so the folder lands in the IDE editor, never the Agents Window");
  }
  if (isLegacyIgnoredWorktree(options.worktree)) {
    notes.push(LEGACY_IDE_WARNING);
  }
  if (!ide.autoDebug) {
    notes.push(`copy-paste into the IDE terminal: ${handoff}`);
  }
  if (conflicts.length > 0) {
    notes.push("refusing to launch: a live Amaterasu session already holds this target, port, device or simulator");
  }

  return {
    contract: DEBUG_LAUNCH_CONTRACT,
    worktree: options.worktree,
    lifecycle,
    stack,
    target: picked.name,
    launch: { verb, lane, device, deviceKind, port },
    ide: ide.ide === "xcode" && xcodeProject !== null
      ? { ...ide, openArgv: options.platform === "darwin" ? ["open", "-a", "Xcode", xcodeProject] : ide.openArgv }
      : ide,
    handoff,
    configs,
    amaterasu: { path: sessions.path, present: sessions.present, conflicts },
    xcodeProject,
    notes,
  };
}

export function renderLaunchPlan(plan: LaunchPlan): readonly string[] {
  const lines = [
    `worktree: ${plan.worktree}`,
    `lifecycle: ${plan.lifecycle}`,
    `stack: ${plan.stack.stack} (${plan.stack.source})`,
    `ide: ${plan.ide.displayName} (${plan.ide.ide}) -- ${plan.ide.reason}`,
    `open: ${plan.ide.openArgv.join(" ")}`,
    `handoff: ${plan.handoff}`,
  ];
  if (plan.target !== null) lines.push(`target: ${plan.target}`);
  if (plan.launch.device !== null) lines.push(`device: ${plan.launch.device}`);
  for (const config of plan.configs) lines.push(`config: ${config.action} ${config.path}`);
  for (const conflict of plan.amaterasu.conflicts) {
    lines.push(`conflict: Amaterasu session ${conflict.session.id ?? "(unnamed)"} holds ${conflict.field} ${conflict.value}`);
  }
  for (const note of plan.notes) lines.push(`note: ${note}`);
  return lines;
}

/** AppleScript that waits until the workspace document is loaded, then debugs. */
export function xcodeDebugScript(projectPath: string): string {
  const escaped = projectPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    'tell application "Xcode"',
    "  activate",
    `  open POSIX file "${escaped}"`,
    "  set waited to 0",
    "  repeat until waited > 60",
    "    try",
    "      if (count of workspace documents) > 0 then",
    "        if loaded of workspace document 1 is true then exit repeat",
    "      end if",
    "    end try",
    "    delay 0.5",
    "    set waited to waited + 0.5",
    "  end repeat",
    "  try",
    "    if (count of workspace documents) is 0 then error \"Xcode opened no workspace document\"",
    "    if loaded of workspace document 1 is not true then error \"Xcode workspace document is not loaded\"",
    "    debug workspace document 1",
    "  on error errMsg",
    "    error errMsg",
    "  end try",
    "end tell",
  ].join("\n");
}
