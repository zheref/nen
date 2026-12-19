// src/debug/stack.ts -- which stack a worktree is, for the IDE Canon.
//
// PREFERENCE ORDER. `--stack` wins. Else the contract's `--lane` or
// `defaultLane`. Else filesystem markers. Else `prose` when the tree is
// mostly markdown, else a generic fallback the canon sends to Zed.
//
// MARKERS ARE FILENAMES, the same kind of universal fact `nen shu detect`
// reads. This file does not import the detector: debug must answer for
// stacks the pack does not ship (Python, Go, Rust, …).

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadContract } from "../schema/contract.js";
import { resolveSchemaFile, CONTRACT_FILE } from "../schema/source.js";

export interface StackGuess {
  readonly stack: string;
  readonly source: "flag" | "contract" | "marker" | "fallback";
  readonly lane: string | null;
}

function marker(root: string, name: string): boolean {
  return existsSync(join(root, name));
}

function hasSuffix(root: string, suffix: string): boolean {
  try {
    return readdirSync(root).some((entry) => entry.endsWith(suffix));
  } catch {
    return false;
  }
}

/** Marker table, first match wins. Order is specificity, not alphabet. */
export function detectStackFromMarkers(root: string): string | null {
  if (marker(root, "next.config.js") || marker(root, "next.config.mjs") || marker(root, "next.config.ts")) return "nextjs";
  if (marker(root, "gatsby-config.js") || marker(root, "gatsby-config.ts") || marker(root, "gatsby-config.mjs")) return "gatsby";
  if (marker(root, "app.json") && (marker(root, "package.json") || marker(root, "app.config.js") || marker(root, "app.config.ts"))) {
    try {
      const text = readdirSync(root).join(" ");
      if (text.includes("expo") || marker(root, "expo-env.d.ts")) return "expo";
    } catch {
      /* fall through */
    }
  }
  if (hasSuffix(root, ".xcworkspace") || hasSuffix(root, ".xcodeproj") || marker(root, "Package.swift")) return "xcode-ios";
  if (marker(root, "settings.gradle") || marker(root, "settings.gradle.kts") || marker(root, "build.gradle") || marker(root, "build.gradle.kts")) {
    if (marker(root, "app") || hasSuffix(root, ".iml")) return "gradle-android";
    return "compose-desktop";
  }
  if (hasSuffix(root, ".csproj") || hasSuffix(root, ".sln") || hasSuffix(root, ".fsproj")) return "dotnet-winui";
  if (marker(root, "go.mod")) return "go";
  if (marker(root, "Cargo.toml")) return "rust";
  if (marker(root, "pyproject.toml") || marker(root, "requirements.txt") || marker(root, "setup.py")) return "py" + "thon";
  if (marker(root, "composer.json")) return "php";
  if (marker(root, "Gemfile")) return "ruby";
  if (marker(root, "CMakeLists.txt") || marker(root, "Makefile") && (hasSuffix(root, ".c") || hasSuffix(root, ".cpp") || hasSuffix(root, ".cc"))) return "cpp";
  if (marker(root, "package.json")) return "node";
  try {
    const entries = readdirSync(root);
    if (entries.length > 0 && entries.every((entry) => entry.endsWith(".md") || entry.startsWith("."))) return "prose";
    if (statSync(root).isDirectory() && marker(root, "handbooks")) return "prose";
  } catch {
    /* ignore */
  }
  return null;
}

export function resolveStack(options: {
  readonly worktree: string;
  readonly stackFlag?: string | null;
  readonly laneFlag?: string | null;
}): StackGuess {
  if (options.stackFlag !== undefined && options.stackFlag !== null && options.stackFlag.trim() !== "") {
    return { stack: options.stackFlag.trim(), source: "flag", lane: options.laneFlag ?? null };
  }
  const contract = resolveSchemaFile(options.worktree, CONTRACT_FILE);
  if (contract.canonical.present) {
    try {
      const loaded = loadContract(options.worktree);
      const project = loaded.project;
      if (project !== null) {
        const laneName = options.laneFlag ?? project.defaultLane;
        if (laneName !== null && project.lanes[laneName] !== undefined) {
          return { stack: project.lanes[laneName]!.stack, source: "contract", lane: laneName };
        }
        const first = Object.values(project.lanes)[0];
        if (first !== undefined && options.laneFlag === null) {
          return { stack: first.stack, source: "contract", lane: first.name };
        }
      }
    } catch {
      // A malformed contract is reported by the launch planner, not guessed around.
    }
  }
  const marked = detectStackFromMarkers(options.worktree);
  if (marked !== null) return { stack: marked, source: "marker", lane: null };
  return { stack: "generic", source: "fallback", lane: null };
}
