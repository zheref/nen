// src/zed/resolve.ts -- find the Zed CLI this host can actually run.
//
// PATH FIRST, then the macOS app-bundle binary. A GUI install of Zed on macOS
// does not put `zed` on PATH until the user runs `cli: install cli binary`;
// the bundle still ships a CLI at `/Applications/Zed.app/Contents/MacOS/cli`
// (verified against Zed 1.33.0). `--zed-bin` and `NEN_ZED_BIN` name a binary
// explicitly and never fall through: a typo'd override is a refusal, not a
// silent search.

import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The CLI inside a default macOS Zed.app install. */
export const MACOS_ZED_CLI = "/Applications/Zed.app/Contents/MacOS/cli";

export type ZedBinResolution =
  | { readonly ok: true; readonly path: string; readonly source: "flag" | "env" | "path" | "macos-app" }
  | { readonly ok: false; readonly reason: string };

export interface ResolveZedBinOptions {
  readonly override: string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
  readonly isFile?: (path: string) => boolean;
}

function defaultExists(path: string): boolean {
  return existsSync(path);
}

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function usable(path: string, exists: (path: string) => boolean, isFile: (path: string) => boolean): boolean {
  return exists(path) && isFile(path);
}

function findOnPath(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
  isFile: (path: string) => boolean,
): string | null {
  const pathEnv = env["PATH"] ?? env["Path"] ?? "";
  if (pathEnv === "") return null;
  const names = platform === "win32" ? ["zed.exe", "zed"] : ["zed"];
  for (const dir of pathEnv.split(delimiter)) {
    if (dir === "") continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (usable(candidate, exists, isFile)) return candidate;
    }
  }
  return null;
}

/** Resolve the Zed CLI, or a reason naming every place that was tried. */
export function resolveZedBin(options: ResolveZedBinOptions): ZedBinResolution {
  const exists = options.exists ?? defaultExists;
  const isFile = options.isFile ?? defaultIsFile;

  if (options.override !== null && options.override !== "") {
    if (!usable(options.override, exists, isFile)) {
      return {
        ok: false,
        reason: `--zed-bin '${options.override}' is not an executable file. Pass the Zed CLI path, or omit --zed-bin to search PATH.`,
      };
    }
    return { ok: true, path: options.override, source: "flag" };
  }

  const fromEnv = options.env["NEN_ZED_BIN"];
  if (fromEnv !== undefined && fromEnv !== "") {
    if (!usable(fromEnv, exists, isFile)) {
      return {
        ok: false,
        reason: `NEN_ZED_BIN='${fromEnv}' is not an executable file. Point it at the Zed CLI, or unset it to search PATH.`,
      };
    }
    return { ok: true, path: fromEnv, source: "env" };
  }

  const onPath = findOnPath(options.env, options.platform, exists, isFile);
  if (onPath !== null) return { ok: true, path: onPath, source: "path" };

  if (options.platform === "darwin" && usable(MACOS_ZED_CLI, exists, isFile)) {
    return { ok: true, path: MACOS_ZED_CLI, source: "macos-app" };
  }

  const fallback =
    options.platform === "darwin"
      ? ` On macOS, also tried ${MACOS_ZED_CLI} (the CLI inside Zed.app). Install the CLI from Zed's command palette ('cli: install cli binary'), or pass --zed-bin.`
      : " Install the Zed CLI and put 'zed' on PATH, or pass --zed-bin <path>.";
  return {
    ok: false,
    reason: `no Zed CLI found on PATH.${fallback}`,
  };
}
