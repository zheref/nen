// src/zed/debug-state.test.ts -- defensive parsing of `zed --debug-state`.
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../testing/tempdir.js";
import { findCoreWindow, parseDebugState } from "./debug-state.js";

describe("parseDebugState", () => {
  it("reads window titles and workspace roots from the GPUI snapshot shape", () => {
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [
          {
            id: 1,
            title: "other — main.rs",
            workspaces: [{ worktrees: [{ path: "/tmp/other" }] }],
          },
          {
            id: 2,
            title: "nen — command.ts",
            workspaces: [{ worktrees: [{ abs_path: "/tmp/nen" }, { root: "/tmp/nen/.nen/worktrees/review" }] }],
            platform: { window_number: 42 },
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.windows).toHaveLength(2);
    expect(parsed.windows[1]?.title).toBe("nen — command.ts");
    expect(parsed.windows[1]?.roots).toEqual(["/tmp/nen", "/tmp/nen/.nen/worktrees/review"]);
    expect(parsed.windows[1]?.windowNumber).toBe(42);
  });

  it("survives a window listed by id only, a missing windows array, and unknown keys", () => {
    const updating = parseDebugState(JSON.stringify({ windows: [{ id: 9, updating: true }] }));
    expect(updating.ok).toBe(true);
    if (updating.ok) {
      expect(updating.windows).toEqual([{ id: 9, title: null, roots: [], windowNumber: null, bounds: null }]);
    }
    const noWindows = parseDebugState(JSON.stringify({ compositor: "metal" }));
    expect(noWindows.ok).toBe(true);
    if (noWindows.ok) expect(noWindows.windows).toEqual([]);
  });

  it("refuses non-JSON without throwing", () => {
    const parsed = parseDebugState("Zed is not running");
    expect(parsed.ok).toBe(false);
  });
});

describe("findCoreWindow", () => {
  it("matches a core checkout after canonicalising a symlink and a trailing slash", () => {
    const root = makeTempDir("nen-zed-canon-");
    const core = join(root, "core");
    mkdirSync(core);
    const link = join(root, "core-link");
    symlinkSync(core, link);
    const real = realpathSync(core);
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [
          { id: 1, title: "other", roots: [join(root, "other")] },
          { id: 2, title: "core", roots: [`${real}/`] },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const match = findCoreWindow(parsed.windows, `${link}/`);
    expect(match?.id).toBe(2);
  });

  it("does not treat a different project with the same folder name as a match when roots are present", () => {
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [{ id: 1, title: "nen", roots: ["/Users/a/nen"] }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(findCoreWindow(parsed.windows, "/Users/b/nen")).toBeNull();
  });

  it("falls back to the window title only when no window exposed any workspace root", () => {
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [
          { id: 1, title: "docs — README.md" },
          { id: 2, title: "nen — src/index.ts" },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(findCoreWindow(parsed.windows, "/Users/me/src/nen")?.id).toBe(2);
  });

  it("matches the core basename anywhere in a comma-separated multi-root title", () => {
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [
          { id: 1, title: "docs, other — README.md", platform: { window_number: 3 } },
          {
            id: 2,
            title: "hatsu, nen, akatsuki-ai, WebStorm, bankai-site, watchman — worktree.ts",
            platform: { window_number: 11 },
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(findCoreWindow(parsed.windows, "/Users/me/src/nen")?.id).toBe(2);
  });

  it("strips em-dash, en-dash, and spaced-hyphen active-file suffixes before splitting roots", () => {
    for (const title of [
      "hatsu, nen — worktree.ts",
      "hatsu, nen – worktree.ts",
      "hatsu, nen - worktree.ts",
    ]) {
      const parsed = parseDebugState(JSON.stringify({ windows: [{ id: 4, title }] }));
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(findCoreWindow(parsed.windows, "/Users/me/src/nen")?.id, title).toBe(4);
    }
  });

  it("does not treat a core basename that appears only in the active-file suffix as a match", () => {
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [{ id: 1, title: "docs, other — nen.ts" }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(findCoreWindow(parsed.windows, "/Users/me/src/nen")).toBeNull();
  });

  it("does not match a longer folder name that merely contains the core basename", () => {
    const parsed = parseDebugState(
      JSON.stringify({
        windows: [{ id: 1, title: "hatsu, nen-tools, watchman — worktree.ts" }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(findCoreWindow(parsed.windows, "/Users/me/src/nen")).toBeNull();
  });

  it("prefers a case-sensitive title segment, then falls back to macOS case-insensitive equality", () => {
    const mixed = parseDebugState(
      JSON.stringify({
        windows: [
          { id: 1, title: "hatsu, Nen, watchman — worktree.ts" },
          { id: 2, title: "hatsu, nen, watchman — command.ts" },
        ],
      }),
    );
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(findCoreWindow(mixed.windows, "/Users/me/src/nen")?.id).toBe(2);

    const folded = parseDebugState(
      JSON.stringify({
        windows: [{ id: 3, title: "hatsu, Nen, watchman — worktree.ts" }],
      }),
    );
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    expect(findCoreWindow(folded.windows, "/Users/me/src/nen")?.id).toBe(3);
  });
});
