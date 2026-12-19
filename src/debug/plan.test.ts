// src/debug/plan.test.ts -- launch planning: contract launch targets, stack
// markers, Xcode project discovery, and the AppleScript wait-for-loaded debug.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../testing/tempdir.js";
import { detectStackFromMarkers } from "./stack.js";
import { buildLaunchPlan, xcodeDebugScript } from "./plan.js";

describe("debug stack markers", () => {
  it.each([
    ["next.config.ts", "nextjs"],
    ["gatsby-config.js", "gatsby"],
    ["Package.swift", "xcode-ios"],
    ["go.mod", "go"],
    ["Cargo.toml", "rust"],
    ["pyproject.toml", "python"],
    ["composer.json", "php"],
    ["Gemfile", "ruby"],
  ] as const)("detects %s as %s", (file, stack) => {
    const root = makeTempDir("nen-debug-marker-");
    writeFileSync(join(root, file), "");
    expect(detectStackFromMarkers(root)).toBe(stack);
  });

  it("detects an Xcode project bundle", () => {
    const root = makeTempDir("nen-debug-marker-");
    mkdirSync(join(root, "App.xcodeproj"));
    expect(detectStackFromMarkers(root)).toBe("xcode-ios");
  });
});

describe("debug launch plan", () => {
  it("reads project.launch.<target> and hands off nen shu dev --target", () => {
    const root = makeTempDir("nen-debug-plan-");
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "contract.json"), JSON.stringify({
      project: {
        lanes: { web: { stack: "nextjs", cwd: "." } },
        defaultLane: "web",
        verbs: { web: { build: { exe: "placeholder-build-tool", argv: ["build"] } } },
        launch: { preview: { verb: "dev", lane: "web", args: ["--port", "4173"], device: { name: "iPhone 16", kind: "simulator" } } },
      },
    }));
    const plan = buildLaunchPlan({
      worktree: root,
      target: "preview",
      ide: null,
      stack: null,
      lane: null,
      applePlatform: null,
      platform: "linux",
      dryRun: true,
    });
    expect(plan.stack.stack).toBe("nextjs");
    expect(plan.target).toBe("preview");
    expect(plan.launch.port).toBe(4173);
    expect(plan.launch.device).toBe("iPhone 16");
    expect(plan.handoff).toBe("nen shu dev --target preview");
    expect(plan.ide.openArgv).toContain("--classic");
  });

  it("opens the .xcworkspace when Xcode is the canon IDE", () => {
    const root = makeTempDir("nen-debug-plan-");
    mkdirSync(join(root, "App.xcworkspace"));
    const plan = buildLaunchPlan({
      worktree: root,
      target: null,
      ide: null,
      stack: "xcode-ios",
      lane: null,
      applePlatform: "visionos",
      platform: "darwin",
      dryRun: true,
    });
    expect(plan.ide.ide).toBe("xcode");
    expect(plan.xcodeProject).toBe(join(root, "App.xcworkspace"));
    expect(plan.ide.openArgv).toEqual(["open", "-a", "Xcode", join(root, "App.xcworkspace")]);
    expect(plan.ide.autoDebug).toBe(true);
  });
});

describe("legacy .nen worktree launch warning", () => {
  it("warns when the worktree sits under a parent repository's gitignored .nen directory", () => {
    const root = makeTempDir("nen-debug-legacy-");
    mkdirSync(join(root, ".git"));
    const worktree = join(root, ".nen", "worktrees", "review");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, "package.json"), "{}\n");
    const plan = buildLaunchPlan({
      worktree,
      target: null,
      ide: null,
      stack: "nextjs",
      lane: null,
      applePlatform: null,
      platform: "linux",
      dryRun: true,
    });
    expect(plan.notes.some((note) => note.includes("not a git repository"))).toBe(true);
  });
});

describe("Xcode AppleScript", () => {
  it("waits until the workspace document is loaded, then debugs", () => {
    const script = xcodeDebugScript("/tmp/App.xcworkspace");
    expect(script).toContain('tell application "Xcode"');
    expect(script).toContain("loaded of workspace document 1");
    expect(script).toContain("debug workspace document 1");
    expect(script).toContain("/tmp/App.xcworkspace");
  });
});
