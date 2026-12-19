// src/zed/focus.ts -- raise one Zed project window on macOS.
//
// `--debug-state` names a window by title (and, on macOS, AppKit's
// window_number). System Events can raise a window by title when Accessibility
// is granted. A failure is reported, never fatal: the caller still asks Zed
// itself to reuse the existing project (`-e`) and then attaches with `-a`.

import type { CommandResult, Seams } from "../seam/exec.js";

export interface FocusResult {
  readonly attempted: boolean;
  readonly focused: boolean;
  readonly note: string | null;
}

function appleString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

function ranOk(result: CommandResult): boolean {
  return !result.spawnFailed && result.code === 0;
}

/** Focus the Zed window whose title matches, on macOS only. */
export function focusZedWindow(seams: Seams, title: string | null): FocusResult {
  if (seams.platform !== "darwin") {
    return { attempted: false, focused: false, note: null };
  }
  if (title === null || title === "") {
    return {
      attempted: false,
      focused: false,
      note: "the matching Zed window has no title in --debug-state, so macOS focus falls back to 'zed -e <core-checkout>'",
    };
  }

  const activate = seams.run("osascript", ["-e", 'tell application "Zed" to activate']);
  const raise = seams.run("osascript", [
    "-e",
    `tell application "System Events" to tell process "Zed"
  set frontmost to true
  set matches to (every window whose name is ${appleString(title)})
  if (count of matches) is 0 then error "no Zed window titled " & ${appleString(title)}
  perform action "AXRaise" of item 1 of matches
end tell`,
  ]);

  if (ranOk(activate) && ranOk(raise)) {
    return { attempted: true, focused: true, note: null };
  }

  const detail = [activate, raise]
    .map((result) => (result.spawnFailed ? "osascript could not be started" : result.stderr.trim() || `exit ${String(result.code)}`))
    .filter((line) => line !== "")
    .join("; ");
  return {
    attempted: true,
    focused: false,
    note: `could not focus the Zed window titled '${title}' via Accessibility (${detail}). Grant Accessibility to the terminal if you want the exact window raised; continuing with 'zed -e' so the worktree still joins the matching project.`,
  };
}
