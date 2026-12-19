// src/zed/command.ts -- `nen zed worktree <core-checkout> <worktree> [files...]`.

import {
  emit,
  requireSubcommand,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { openWorktreeInZed, renderWorktree } from "./worktree.js";

const USAGE = `nen zed worktree <core-checkout> <worktree> [files...] [--zed-bin <path>] [--dry-run] [--json]

Open <worktree> in the Zed project window that already has <core-checkout>
as a workspace root. Reviewers use this so a linked worktree joins the
matching project window instead of landing in whichever Zed window happens
to be focused.

  <core-checkout>   The project's core checkout. Resolved to a real path
                    (symlinks and trailing slashes included). Must exist.
  <worktree>        The git worktree to add. Same path rules. Must exist.
  [files...]        Optional paths to open, including Zed's path:line:column
                    specs. Passed through unchanged.

Zed CLI: --zed-bin <path>, else NEN_ZED_BIN, else 'zed' on PATH, else on
macOS /Applications/Zed.app/Contents/MacOS/cli. Missing binary or missing
checkout/worktree is exit 2.

Routing: 'zed --debug-state' is read for open windows. When a window already
holds <core-checkout>, that window is focused on macOS (AppleScript / System
Events; an Accessibility refusal is noted and 'zed -e' is used instead) and
'zed -a <worktree> [files...]' attaches the worktree. When no window holds
it, 'zed -n <core-checkout> <worktree> [files...]' opens a new multi-root
workspace.

  --zed-bin <path>  Use this Zed CLI instead of searching PATH.
  --dry-run         Read --debug-state and print the commands; do not focus
                    or open anything.
  --json            Print nen.zed.worktree/v1: { contract, zedBin,
                    zedBinSource, core, worktree, files, action, dryRun,
                    matchedWindow, commands, notes }.
  --repo <path>     Accepted as the global flag; this verb reads the two
                    positional paths, not a taxonomy under --repo.`;

export const zedCommand: Command = {
  name: "zed",
  subcommands: ["worktree"],
  summary: "Open a git worktree in the Zed window that already holds its core checkout.",
  usage: USAGE,
  flags: { values: ["zed-bin"], booleans: ["dry-run"] },
  run(context: CommandContext): number {
    requireSubcommand("zed", context.args, ["worktree"]);
    const core = context.args.positionals[2];
    const worktree = context.args.positionals[3];
    if (core === undefined || core === "") {
      throw new VerbUsageError("nen zed worktree needs <core-checkout> and <worktree>.");
    }
    if (worktree === undefined || worktree === "") {
      throw new VerbUsageError("nen zed worktree needs <worktree> after <core-checkout>.");
    }
    const files = [...context.args.positionals.slice(4), ...context.args.passthrough];
    const report = openWorktreeInZed(
      {
        core,
        worktree,
        files,
        zedBin: context.args.values["zed-bin"] ?? null,
        dryRun: context.args.booleans.has("dry-run"),
      },
      context.seams,
    );
    for (const note of report.notes) {
      if (!context.json) context.io.err(`nen zed: ${note}`);
    }
    emit(context.io, context.json, report, renderWorktree(report));
    return 0;
  },
};
