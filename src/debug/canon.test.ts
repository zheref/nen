// src/debug/canon.test.ts -- the IDE Canon: every mapped stack, every Apple
// platform, Windows vs other-host .NET, Grok Build IDE mode, and the Zed fallback.

import { describe, expect, it } from "vitest";
import { APPLE_PLATFORMS, canonTable, resolveIde } from "./canon.js";

const WORKTREE = "/tmp/worktree";

describe("IDE Canon -- stack mapping", () => {
  it.each([
    ["nextjs", "grok-build"],
    ["expo", "grok-build"],
    ["gatsby", "grok-build"],
    ["bun-cli", "grok-build"],
    ["typescript", "grok-build"],
    ["node", "grok-build"],
    ["ts-node", "grok-build"],
  ] as const)("opens TypeScript/Node stack %s in Grok Build IDE mode", (stack, ide) => {
    const resolved = resolveIde({ stack, platform: "linux", worktree: WORKTREE });
    expect(resolved.ide).toBe(ide);
    expect(resolved.ideMode).toBe(true);
    expect(resolved.openArgv).toEqual(["grok-build", "--classic", WORKTREE]);
    expect(resolved.openArgv).not.toContain("grok");
    expect(resolved.configFiles).toEqual([".vscode/launch.json", ".vscode/tasks.json"]);
    expect(resolved.autoDebug).toBe(false);
  });

  it.each([
    "xcode-ios",
    "xcode-macos",
    "xcode-ipados",
    "xcode-watchos",
    "xcode-tvos",
    "xcode-visionos",
    "swift",
    "swiftpm",
    "ios",
    "ipados",
    "macos",
    "watchos",
    "tvos",
    "visionos",
  ])("opens Apple/Swift stack %s in Xcode", (stack) => {
    const resolved = resolveIde({ stack, platform: "darwin", worktree: WORKTREE });
    expect(resolved.ide).toBe("xcode");
    expect(resolved.autoDebug).toBe(true);
    expect(resolved.openArgv[0]).toBe("open");
  });

  it.each(APPLE_PLATFORMS)("opens Apple platform %s in Xcode even when the stack id is generic", (platform) => {
    const resolved = resolveIde({ stack: "generic", platform: "darwin", worktree: WORKTREE, applePlatform: platform });
    expect(resolved.ide).toBe("xcode");
    expect(resolved.reason).toContain(platform);
  });

  it.each([
    ["gradle-android", "android-studio"],
    ["android", "android-studio"],
    ["compose-desktop", "idea"],
    ["kotlin", "idea"],
    ["jvm", "idea"],
    ["java", "idea"],
    ["python", "pycharm"],
    ["go", "goland"],
    ["rust", "rustrover"],
    ["c", "clion"],
    ["cpp", "clion"],
    ["c-cpp", "clion"],
    ["php", "phpstorm"],
    ["ruby", "rubymine"],
    ["sql", "datagrip"],
  ] as const)("maps JetBrains stack %s to %s", (stack, ide) => {
    expect(resolveIde({ stack, platform: "linux", worktree: WORKTREE }).ide).toBe(ide);
  });

  it.each(["dotnet-winui", "csharp", "c-sharp", "fsharp", "f-sharp", "aspnet", "maui", "dotnet"])(
    "opens .NET stack %s in Visual Studio on Windows and Rider elsewhere",
    (stack) => {
      expect(resolveIde({ stack, platform: "win32", worktree: WORKTREE }).ide).toBe("visual-studio");
      expect(resolveIde({ stack, platform: "darwin", worktree: WORKTREE }).ide).toBe("rider");
      expect(resolveIde({ stack, platform: "linux", worktree: WORKTREE }).ide).toBe("rider");
    },
  );

  it.each(["prose", "generic", "docs", "unknown-stack"])("falls back to Zed for %s", (stack) => {
    const resolved = resolveIde({ stack, platform: "linux", worktree: WORKTREE });
    expect(resolved.ide).toBe("zed");
    expect(resolved.configFiles).toEqual([".zed/debug.json", ".zed/tasks.json"]);
  });

  it("lets --ide override the canon, including away from Grok Build", () => {
    const resolved = resolveIde({ stack: "nextjs", platform: "linux", worktree: WORKTREE, override: "zed" });
    expect(resolved.ide).toBe("zed");
    expect(resolved.ideMode).toBe(false);
    expect(resolved.reason).toContain("--ide zed");
  });

  it("refuses an unknown --ide", () => {
    expect(() => resolveIde({ stack: "nextjs", platform: "linux", worktree: WORKTREE, override: "emacs" })).toThrow(/not one of/);
  });

  it("lists every mapped stack in the canon table", () => {
    const rows = canonTable("win32");
    expect(rows.find((row) => row.stack === "nextjs")?.ide).toBe("grok-build");
    expect(rows.find((row) => row.stack === "dotnet-winui")?.ide).toBe("visual-studio");
    expect(rows.find((row) => row.stack === "prose")?.ide).toBe("zed");
    expect(canonTable("darwin").find((row) => row.stack === "dotnet-winui")?.ide).toBe("rider");
  });
});
