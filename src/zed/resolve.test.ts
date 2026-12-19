// src/zed/resolve.test.ts -- Zed CLI discovery: PATH first, then the macOS
// app-bundle fallback, with --zed-bin / NEN_ZED_BIN winning when named.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../testing/tempdir.js";
import { MACOS_ZED_CLI, resolveZedBin } from "./resolve.js";

function touchExe(dir: string, name: string): string {
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

describe("resolveZedBin", () => {
  it("prefers --zed-bin over PATH and the macOS fallback", () => {
    const dir = makeTempDir("nen-zed-bin-");
    const override = touchExe(dir, "custom-zed");
    const pathDir = makeTempDir("nen-zed-path-");
    touchExe(pathDir, "zed");
    const resolved = resolveZedBin({
      override,
      env: { PATH: pathDir },
      platform: "darwin",
      exists: (): boolean => true,
    });
    expect(resolved).toEqual({ ok: true, path: override, source: "flag" });
  });

  it("uses NEN_ZED_BIN when --zed-bin is absent", () => {
    const dir = makeTempDir("nen-zed-env-");
    const fromEnv = touchExe(dir, "env-zed");
    const resolved = resolveZedBin({
      override: null,
      env: { NEN_ZED_BIN: fromEnv, PATH: "" },
      platform: "linux",
      exists: (path): boolean => path === fromEnv,
    });
    expect(resolved).toEqual({ ok: true, path: fromEnv, source: "env" });
  });

  it("finds zed on PATH before the macOS app bundle", () => {
    const pathDir = makeTempDir("nen-zed-on-path-");
    const onPath = touchExe(pathDir, "zed");
    const resolved = resolveZedBin({
      override: null,
      env: { PATH: pathDir },
      platform: "darwin",
      exists: (path): boolean => path === onPath || path === MACOS_ZED_CLI,
    });
    expect(resolved).toEqual({ ok: true, path: onPath, source: "path" });
  });

  it("falls back to the macOS app-bundle CLI when zed is not on PATH", () => {
    const resolved = resolveZedBin({
      override: null,
      env: { PATH: "/usr/bin" },
      platform: "darwin",
      exists: (path): boolean => path === MACOS_ZED_CLI,
      isFile: (path): boolean => path === MACOS_ZED_CLI,
    });
    expect(resolved).toEqual({ ok: true, path: MACOS_ZED_CLI, source: "macos-app" });
  });

  it("does not use the macOS fallback on linux", () => {
    const resolved = resolveZedBin({
      override: null,
      env: { PATH: "/usr/bin" },
      platform: "linux",
      exists: (path): boolean => path === MACOS_ZED_CLI,
    });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toMatch(/zed/);
    expect(resolved.reason).toMatch(/PATH/);
  });

  it("refuses a --zed-bin that does not exist, naming the path", () => {
    const missing = join(makeTempDir("nen-zed-missing-"), "no-such-zed");
    const resolved = resolveZedBin({
      override: missing,
      env: { PATH: "" },
      platform: "linux",
      exists: (): boolean => false,
    });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toContain(missing);
  });

  it("walks every PATH entry and skips a directory named zed", () => {
    const first = makeTempDir("nen-zed-path-a-");
    mkdirSync(join(first, "zed"));
    const second = makeTempDir("nen-zed-path-b-");
    const onPath = touchExe(second, "zed");
    const resolved = resolveZedBin({
      override: null,
      env: { PATH: `${first}${delimiter}${second}` },
      platform: "linux",
      exists: (path): boolean => path === join(first, "zed") || path === onPath,
      isFile: (path): boolean => path === onPath,
    });
    expect(resolved).toEqual({ ok: true, path: onPath, source: "path" });
  });
});
