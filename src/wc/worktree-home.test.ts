// src/wc/worktree-home.test.ts -- where `nen wc worktree` places a checkout,
// and how a legacy `<core>/.nen/worktrees/<name>` path is recognised.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../testing/tempdir.js";
import {
  defaultWorktreePath,
  isLegacyIgnoredWorktree,
  legacyWorktreePath,
  repoWorktreeKey,
  userHomeDir,
} from "./worktree-home.js";

describe("userHomeDir", () => {
  it("prefers an absolute HOME", () => {
    expect(userHomeDir({ HOME: "/home/nen", USERPROFILE: "C:\\Users\\nen" })).toEqual({ path: "/home/nen", reason: null });
  });

  it("falls back to an absolute USERPROFILE when HOME is missing", () => {
    expect(userHomeDir({ USERPROFILE: "C:\\Users\\nen" })).toEqual({ path: "C:\\Users\\nen", reason: null });
  });

  it("refuses a relative HOME and a missing home", () => {
    expect(userHomeDir({ HOME: "relative" }).path).toBeNull();
    expect(userHomeDir({}).path).toBeNull();
  });
});

describe("repoWorktreeKey", () => {
  it("is the core basename plus a 12-hex digest of the core path", () => {
    const core = "/work/app";
    const digest = createHash("sha256").update(core).digest("hex").slice(0, 12);
    expect(repoWorktreeKey(core)).toBe(`app-${digest}`);
  });

  it("gives two cores with the same basename different keys", () => {
    expect(repoWorktreeKey("/a/app")).not.toBe(repoWorktreeKey("/b/app"));
  });
});

describe("defaultWorktreePath", () => {
  it("places the worktree under $HOME/.nen/worktrees/<repo-key>/<name>, outside core", () => {
    const home = "/home/nen";
    const core = "/work/app";
    const path = defaultWorktreePath(home, core, "kagutsuchi");
    expect(path).toBe(join(home, ".nen", "worktrees", repoWorktreeKey(core), "kagutsuchi"));
    expect(path.startsWith(core)).toBe(false);
  });
});

describe("legacyWorktreePath", () => {
  it("is the historical <core>/.nen/worktrees/<name>", () => {
    expect(legacyWorktreePath("/work/app", "kg")).toBe(join("/work/app", ".nen", "worktrees", "kg"));
  });
});

describe("isLegacyIgnoredWorktree", () => {
  it("is true when the worktree sits under a git checkout's .nen directory", () => {
    const root = makeTempDir("nen-legacy-wt-");
    mkdirSync(join(root, ".git"));
    const worktree = join(root, ".nen", "worktrees", "codex", "kazoku");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
    expect(isLegacyIgnoredWorktree(worktree, { HOME: join(root, "not-home") })).toBe(true);
  });

  it("is false for the user-level default under $HOME/.nen/worktrees", () => {
    const home = makeTempDir("nen-home-wt-");
    const worktree = join(home, ".nen", "worktrees", "app-abc", "kg");
    mkdirSync(worktree, { recursive: true });
    expect(isLegacyIgnoredWorktree(worktree, { HOME: home })).toBe(false);
  });

  it("is false for a worktree that is not under any .nen directory", () => {
    const root = makeTempDir("nen-plain-wt-");
    expect(isLegacyIgnoredWorktree(root, { HOME: "/home/nen" })).toBe(false);
  });
});
