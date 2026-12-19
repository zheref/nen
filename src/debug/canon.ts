// src/debug/canon.ts -- the IDE Canon: which desktop IDE a stack opens in,
// and how that IDE is asked to open a folder in editor mode.
//
// THE TABLE IS THE WHOLE RULE. A stack id (from `nen/contract.json`'s lane,
// from a marker, or from `--stack`) maps to one IDE. `--ide` overrides the
// table. An unknown stack falls through to Zed. Nothing here spawns; the
// launch planner reads this table and the command layer is what runs it.
//
// GROK BUILD OPENS IN IDE MODE. The desktop CLI is `grok-build` (legacy
// `cursor` still accepted). Plain `grok-build <folder>` restores whichever
// window was last active, which is often the Agents Window. `--classic`
// forces the classic editor. `-n` is the fallback when a remote CLI ignores
// `--classic`. The agent TUI (`grok`) is never the launch binary: that is
// Agent mode, and this verb does not open Agent mode.

/** Closed set of IDE ids `--ide` may name. */
export const IDE_IDS = [
  "grok-build",
  "xcode",
  "android-studio",
  "idea",
  "pycharm",
  "goland",
  "rustrover",
  "clion",
  "phpstorm",
  "rubymine",
  "datagrip",
  "visual-studio",
  "rider",
  "zed",
] as const;
export type IdeId = (typeof IDE_IDS)[number];

/** Apple platforms Xcode covers. Every one of them maps to Xcode. */
export const APPLE_PLATFORMS = ["ios", "ipados", "macos", "watchos", "tvos", "visionos"] as const;
export type ApplePlatform = (typeof APPLE_PLATFORMS)[number];

export interface IdeResolution {
  readonly ide: IdeId;
  readonly displayName: string;
  /** Why this IDE was chosen: stack mapping, platform, host, override, or fallback. */
  readonly reason: string;
  /** True when Grok Build must be opened with `--classic` (IDE mode, never Agent). */
  readonly ideMode: boolean;
  /** Argv that opens `worktree` in this IDE. First element is the binary. */
  readonly openArgv: readonly string[];
  /** Config files this IDE reads for run/debug, relative to the worktree. */
  readonly configFiles: readonly string[];
  /** True when this IDE can start a debug session from the CLI with no click. */
  readonly autoDebug: boolean;
}

const DISPLAY: Readonly<Record<IdeId, string>> = {
  "grok-build": "Grok Build",
  xcode: "Xcode",
  "android-studio": "Android Studio",
  idea: "IntelliJ IDEA",
  pycharm: "PyCharm",
  goland: "GoLand",
  rustrover: "RustRover",
  clion: "CLion",
  phpstorm: "PhpStorm",
  rubymine: "RubyMine",
  datagrip: "DataGrip",
  "visual-studio": "Visual Studio",
  rider: "JetBrains Rider",
  zed: "Zed",
};

const CONFIG: Readonly<Record<IdeId, readonly string[]>> = {
  "grok-build": [".vscode/launch.json", ".vscode/tasks.json"],
  xcode: [],
  "android-studio": [".idea/runConfigurations/nen_debug.xml"],
  idea: [".idea/runConfigurations/nen_debug.xml"],
  pycharm: [".idea/runConfigurations/nen_debug.xml"],
  goland: [".idea/runConfigurations/nen_debug.xml"],
  rustrover: [".idea/runConfigurations/nen_debug.xml"],
  clion: [".idea/runConfigurations/nen_debug.xml"],
  phpstorm: [".idea/runConfigurations/nen_debug.xml"],
  rubymine: [".idea/runConfigurations/nen_debug.xml"],
  datagrip: [".idea/runConfigurations/nen_debug.xml"],
  "visual-studio": [],
  rider: [".idea/runConfigurations/nen_debug.xml"],
  zed: [".zed/debug.json", ".zed/tasks.json"],
};

/** Stack ids the canon maps, including planned stacks the pack does not yet ship. */
const STACK_IDE: Readonly<Record<string, IdeId | "dotnet">> = {
  nextjs: "grok-build",
  expo: "grok-build",
  gatsby: "grok-build",
  "bun-cli": "grok-build",
  typescript: "grok-build",
  node: "grok-build",
  "ts-node": "grok-build",
  "xcode-ios": "xcode",
  "xcode-macos": "xcode",
  "xcode-ipados": "xcode",
  "xcode-watchos": "xcode",
  "xcode-tvos": "xcode",
  "xcode-visionos": "xcode",
  swift: "xcode",
  swiftpm: "xcode",
  ios: "xcode",
  ipados: "xcode",
  macos: "xcode",
  watchos: "xcode",
  tvos: "xcode",
  visionos: "xcode",
  "gradle-android": "android-studio",
  android: "android-studio",
  "compose-desktop": "idea",
  kotlin: "idea",
  jvm: "idea",
  java: "idea",
  python: "pycharm",
  go: "goland",
  rust: "rustrover",
  c: "clion",
  cpp: "clion",
  "c-cpp": "clion",
  php: "phpstorm",
  ruby: "rubymine",
  sql: "datagrip",
  "dotnet-winui": "dotnet",
  csharp: "dotnet",
  "c-sharp": "dotnet",
  fsharp: "dotnet",
  "f-sharp": "dotnet",
  aspnet: "dotnet",
  maui: "dotnet",
  dotnet: "dotnet",
  prose: "zed",
};

export function isIdeId(value: string): value is IdeId {
  return (IDE_IDS as readonly string[]).includes(value);
}

export function isApplePlatform(value: string): value is ApplePlatform {
  return (APPLE_PLATFORMS as readonly string[]).includes(value.toLowerCase());
}

function dotnetIde(platform: NodeJS.Platform): IdeId {
  return platform === "win32" ? "visual-studio" : "rider";
}

function grokBuildArgv(worktree: string): readonly string[] {
  // `--classic` is the documented desktop flag that forces the editor window.
  // The planner records it; a live launch that finds `--classic` unsupported
  // retries with `-n` (new window), which also bypasses Agents-Window routing.
  return ["grok-build", "--classic", worktree];
}

function openArgvFor(ide: IdeId, worktree: string, platform: NodeJS.Platform): readonly string[] {
  if (ide === "grok-build") return grokBuildArgv(worktree);
  if (ide === "xcode") {
    return platform === "darwin" ? ["open", "-a", "Xcode", worktree] : ["xed", worktree];
  }
  if (ide === "android-studio") return ["studio", worktree];
  if (ide === "visual-studio") return ["devenv", worktree];
  if (ide === "zed") return ["zed", worktree];
  return [ide === "idea" ? "idea" : ide, worktree];
}

function resolution(ide: IdeId, reason: string, worktree: string, platform: NodeJS.Platform): IdeResolution {
  return {
    ide,
    displayName: DISPLAY[ide],
    reason,
    ideMode: ide === "grok-build",
    openArgv: openArgvFor(ide, worktree, platform),
    configFiles: CONFIG[ide],
    autoDebug: ide === "xcode" && platform === "darwin",
  };
}

/**
 * Resolve the canonical IDE for a stack on a host.
 *
 * `override` is `--ide`. `applePlatform` is an optional Apple OS name
 * (`ios`, `visionos`, …) that forces Xcode even when the stack id is generic.
 */
export function resolveIde(options: {
  readonly stack: string;
  readonly platform: NodeJS.Platform;
  readonly worktree: string;
  readonly override?: string | null;
  readonly applePlatform?: string | null;
}): IdeResolution {
  const { stack, platform, worktree } = options;
  if (options.override !== undefined && options.override !== null && options.override !== "") {
    if (!isIdeId(options.override)) {
      throw new Error(`--ide '${options.override}' is not one of: ${IDE_IDS.join(", ")}`);
    }
    return resolution(options.override, `override --ide ${options.override}`, worktree, platform);
  }
  if (options.applePlatform !== undefined && options.applePlatform !== null && isApplePlatform(options.applePlatform)) {
    return resolution("xcode", `Apple platform ${options.applePlatform.toLowerCase()} opens in Xcode`, worktree, platform);
  }
  const key = stack.trim().toLowerCase();
  const mapped = STACK_IDE[key];
  if (mapped === "dotnet") {
    const ide = dotnetIde(platform);
    return resolution(ide, `.NET stack '${stack}' opens in ${DISPLAY[ide]} on ${platform === "win32" ? "Windows" : "this host"}`, worktree, platform);
  }
  if (mapped !== undefined) {
    return resolution(mapped, `stack '${stack}' maps to ${DISPLAY[mapped]}`, worktree, platform);
  }
  return resolution("zed", `stack '${stack}' has no dedicated IDE; Zed is the fallback`, worktree, platform);
}

/** Every canon row, for `nen debug canon` with no `--stack`. */
export function canonTable(platform: NodeJS.Platform): readonly { readonly stack: string; readonly ide: IdeId; readonly displayName: string }[] {
  return Object.keys(STACK_IDE)
    .sort()
    .map((stack) => {
      const resolved = resolveIde({ stack, platform, worktree: "." });
      return { stack, ide: resolved.ide, displayName: resolved.displayName };
    });
}
