// src/zed/worktree.ts -- open a git worktree in the Zed window that already
// holds its core checkout, or a new multi-root workspace when none does.

import { existsSync, statSync } from "node:fs";
import { VerbUsageError } from "../cli/command.js";
import type { Seams } from "../seam/exec.js";
import { canonicalPath, findCoreWindow, parseDebugState, type ZedWindow } from "./debug-state.js";
import { focusZedWindow } from "./focus.js";
import { resolveZedBin } from "./resolve.js";

export const WORKTREE_CONTRACT = "nen.zed.worktree/v1";

export interface WorktreeRequest {
  readonly core: string;
  readonly worktree: string;
  readonly files: readonly string[];
  readonly zedBin: string | null;
  readonly dryRun: boolean;
}

export interface WorktreeReport {
  readonly contract: typeof WORKTREE_CONTRACT;
  readonly zedBin: string;
  readonly zedBinSource: string;
  readonly core: string;
  readonly worktree: string;
  readonly files: readonly string[];
  readonly action: "attach" | "open";
  readonly dryRun: boolean;
  readonly matchedWindow: { readonly id: number | null; readonly title: string | null } | null;
  readonly commands: readonly (readonly string[])[];
  readonly notes: readonly string[];
}

function requireDirectory(path: string, label: string): string {
  if (!existsSync(path)) {
    throw new VerbUsageError(`${label} '${path}' does not exist.`);
  }
  try {
    if (!statSync(path).isDirectory()) {
      throw new VerbUsageError(`${label} '${path}' is not a directory.`);
    }
  } catch (error) {
    if (error instanceof VerbUsageError) throw error;
    throw new VerbUsageError(`${label} '${path}' cannot be read.`);
  }
  return canonicalPath(path);
}

function runZed(seams: Seams, bin: string, args: readonly string[]): void {
  const result = seams.run(bin, args);
  if (result.spawnFailed) {
    throw new Error(`could not start Zed CLI '${bin}'.`);
  }
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${String(result.code)}`;
    throw new Error(`Zed CLI '${bin} ${args.join(" ")}' failed: ${detail}`);
  }
}

function readWindows(seams: Seams, bin: string, notes: string[]): readonly ZedWindow[] {
  const result = seams.run(bin, ["--debug-state"]);
  if (result.spawnFailed) {
    notes.push(`'${bin} --debug-state' could not be started; treating Zed as having no matching window.`);
    return [];
  }
  if (result.code !== 0) {
    notes.push(`'${bin} --debug-state' exited ${String(result.code)}; treating Zed as having no matching window.`);
    return [];
  }
  const parsed = parseDebugState(result.stdout);
  if (!parsed.ok) {
    notes.push(`${parsed.reason}; treating Zed as having no matching window.`);
    return [];
  }
  return parsed.windows;
}

export function renderWorktree(report: WorktreeReport): string[] {
  const lines = [
    `${report.dryRun ? "would " : ""}${report.action} ${report.worktree} in Zed (${report.zedBin})`,
    `core: ${report.core}`,
  ];
  if (report.matchedWindow !== null) {
    lines.push(`window: ${report.matchedWindow.title ?? "(untitled)"}${report.matchedWindow.id === null ? "" : ` #${String(report.matchedWindow.id)}`}`);
  }
  for (const command of report.commands) {
    lines.push(`${report.dryRun ? "would run" : "ran"}: ${command.join(" ")}`);
  }
  for (const note of report.notes) lines.push(`note: ${note}`);
  return lines;
}

/** Plan and, unless dry-run, open the worktree in Zed. */
export function openWorktreeInZed(request: WorktreeRequest, seams: Seams): WorktreeReport {
  const resolved = resolveZedBin({
    override: request.zedBin,
    env: seams.env,
    platform: seams.platform,
  });
  if (!resolved.ok) throw new VerbUsageError(resolved.reason);

  const core = requireDirectory(request.core, "<core-checkout>");
  const worktree = requireDirectory(request.worktree, "<worktree>");
  const notes: string[] = [];
  const windows = readWindows(seams, resolved.path, notes);
  const matched = findCoreWindow(windows, core);
  const commands: string[][] = [];

  if (matched !== null) {
    const focus = request.dryRun
      ? { attempted: false, focused: false, note: seams.platform === "darwin" ? `would focus Zed window '${matched.title ?? ""}'` : null }
      : focusZedWindow(seams, matched.title);
    if (focus.note !== null) notes.push(focus.note);
    if (!focus.focused) {
      commands.push([resolved.path, "-e", core]);
      if (!request.dryRun) runZed(seams, resolved.path, ["-e", core]);
    }
    const attach = [resolved.path, "-a", worktree, ...request.files];
    commands.push(attach);
    if (!request.dryRun) runZed(seams, resolved.path, attach.slice(1));
    return {
      contract: WORKTREE_CONTRACT,
      zedBin: resolved.path,
      zedBinSource: resolved.source,
      core,
      worktree,
      files: request.files,
      action: "attach",
      dryRun: request.dryRun,
      matchedWindow: { id: matched.id, title: matched.title },
      commands,
      notes,
    };
  }

  // `-n` forces a new window. Without it Zed 1.33.0 reuses the frontmost
  // window and mutates that project's folders instead of opening a fresh
  // multi-root workspace.
  const open = [resolved.path, "-n", core, worktree, ...request.files];
  commands.push(open);
  if (!request.dryRun) runZed(seams, resolved.path, open.slice(1));
  return {
    contract: WORKTREE_CONTRACT,
    zedBin: resolved.path,
    zedBinSource: resolved.source,
    core,
    worktree,
    files: request.files,
    action: "open",
    dryRun: request.dryRun,
    matchedWindow: null,
    commands,
    notes,
  };
}
