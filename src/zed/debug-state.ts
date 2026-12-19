// src/zed/debug-state.ts -- read `zed --debug-state` without trusting its schema.
//
// Zed 1.30.2 added `--debug-state` as a GPUI diagnostic snapshot: windows with
// titles, bounds, and platform numbers. The layout is documented as unstable.
// Later 1.33.x snapshots may also name workspace roots. This parser therefore
// walks the JSON for path-shaped roots under a closed set of keys, keeps the
// window title for a fallback match, and never throws on a missing field.

import { realpathSync } from "node:fs";
import { basename } from "node:path";

export interface ZedWindow {
  readonly id: number | null;
  readonly title: string | null;
  readonly roots: readonly string[];
  readonly windowNumber: number | null;
  readonly bounds: readonly number[] | null;
}

export type DebugStateParse =
  | { readonly ok: true; readonly windows: readonly ZedWindow[] }
  | { readonly ok: false; readonly reason: string };

const ROOT_KEY = /^(roots?|worktrees?|worktree_roots|workspace_roots|folders|paths|abs_path|path|root)$/i;
const NEST_KEY = /^(windows|workspaces?|projects?|project|workspace|worktree)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function looksLikeAbsPath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

function collectRoots(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    if (looksLikeAbsPath(value) && !into.includes(value)) into.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectRoots(entry, into);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (ROOT_KEY.test(key) || NEST_KEY.test(key)) collectRoots(child, into);
  }
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asTitle(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function windowNumberOf(window: Record<string, unknown>): number | null {
  const direct = asNumber(window["window_number"]);
  if (direct !== null) return direct;
  const platform = window["platform"];
  if (isRecord(platform)) return asNumber(platform["window_number"]);
  return null;
}

function boundsOf(window: Record<string, unknown>): readonly number[] | null {
  const platform = window["platform"];
  const frame = isRecord(platform) ? platform["frame"] : window["bounds"];
  if (!Array.isArray(frame) || frame.length < 4) return null;
  const nums = frame.slice(0, 4).map((entry): number | null => asNumber(entry));
  if (nums.some((entry) => entry === null)) return null;
  return nums as number[];
}

function parseWindow(value: unknown): ZedWindow | null {
  if (!isRecord(value)) return null;
  const roots: string[] = [];
  collectRoots(value, roots);
  return {
    id: asNumber(value["id"]),
    title: asTitle(value["title"]) ?? asTitle(value["name"]),
    roots,
    windowNumber: windowNumberOf(value),
    bounds: boundsOf(value),
  };
}

/** Parse a `--debug-state` stdout blob. Invalid JSON is a failed parse, not a throw. */
export function parseDebugState(stdout: string): DebugStateParse {
  const trimmed = stdout.trim();
  if (trimmed === "") return { ok: false, reason: "zed --debug-state printed nothing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return { ok: false, reason: "zed --debug-state did not print JSON" };
  }
  if (!isRecord(parsed)) return { ok: false, reason: "zed --debug-state JSON is not an object" };
  const rawWindows = parsed["windows"];
  if (rawWindows === undefined) return { ok: true, windows: [] };
  if (!Array.isArray(rawWindows)) return { ok: true, windows: [] };
  const windows: ZedWindow[] = [];
  for (const entry of rawWindows) {
    const window = parseWindow(entry);
    if (window !== null) windows.push(window);
  }
  return { ok: true, windows };
}

/** Canonical real path when the path exists; otherwise the slash-stripped spelling. */
export function canonicalPath(path: string): string {
  const stripped = path.replace(/[\\/]+$/, "") || path;
  try {
    return realpathSync(stripped);
  } catch {
    return stripped;
  }
}

/** Workspace part of a Zed title: drop ` — file`, ` – file`, or ` - file`. */
function workspaceTitle(title: string): string {
  const cut = title.search(/\s+[—–-]\s+|[—–]/);
  return (cut === -1 ? title : title.slice(0, cut)).trim();
}

function titleSegments(title: string): string[] {
  return workspaceTitle(title)
    .split(",")
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "");
}

function titleMatchesCore(title: string, core: string, foldCase: boolean): boolean {
  const base = basename(canonicalPath(core));
  if (base === "") return false;
  const want = foldCase ? base.toLowerCase() : base;
  for (const segment of titleSegments(title)) {
    const got = foldCase ? segment.toLowerCase() : segment;
    if (got === want) return true;
  }
  return false;
}

/**
 * The open window whose workspace already holds `core`, or null.
 *
 * Roots win when any window exposed them: a same-named folder elsewhere is
 * not a match. Title matching is the fallback only when the snapshot named
 * no roots at all, which is the GPUI 1.33.0 diagnostic shape. Multi-root
 * titles are comma-separated folder names, optionally followed by the
 * active file.
 */
export function findCoreWindow(windows: readonly ZedWindow[], core: string): ZedWindow | null {
  const want = canonicalPath(core);
  const anyRoots = windows.some((window) => window.roots.length > 0);
  if (anyRoots) {
    for (const window of windows) {
      if (window.roots.some((root) => canonicalPath(root) === want)) return window;
    }
    return null;
  }
  for (const window of windows) {
    if (window.title !== null && titleMatchesCore(window.title, core, false)) return window;
  }
  // macOS default volumes are case-insensitive, so a second pass folds case
  // only after every window has been tried with the exact basename.
  for (const window of windows) {
    if (window.title !== null && titleMatchesCore(window.title, core, true)) return window;
  }
  return null;
}
