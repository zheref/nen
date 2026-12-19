// src/debug/config.ts -- write the IDE's run/debug configuration into the
// worktree WITHOUT clobbering a file the user already authored.
//
// RULE. If the destination does not exist, write the nen-owned document. If
// it exists, leave it: a user-authored launch.json is the user's. The one
// exception is a JSON document that already has a `configurations` array
// and no entry named `nen-debug` -- then that one named entry is appended
// and every other key is preserved.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IdeId } from "./canon.js";

export const NEN_DEBUG_NAME = "nen-debug";

export interface ConfigWrite {
  readonly path: string;
  readonly action: "wrote" | "merged" | "kept" | "skipped";
}

function ensureDir(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}

function vscodeLaunch(command: string): Record<string, unknown> {
  return {
    version: "0.2.0",
    configurations: [
      {
        name: NEN_DEBUG_NAME,
        type: "node",
        request: "launch",
        runtimeExecutable: "bash",
        runtimeArgs: ["-lc", command],
        cwd: "${workspaceFolder}",
        console: "integratedTerminal",
      },
    ],
  };
}

function vscodeTasks(command: string): Record<string, unknown> {
  return {
    version: "2.0.0",
    tasks: [
      {
        label: NEN_DEBUG_NAME,
        type: "shell",
        command,
        problemMatcher: [],
      },
    ],
  };
}

function zedDebug(command: string): Record<string, unknown> {
  return {
    configurations: [
      {
        name: NEN_DEBUG_NAME,
        command,
      },
    ],
  };
}

function zedTasks(command: string): Record<string, unknown> {
  return {
    tasks: [
      {
        label: NEN_DEBUG_NAME,
        command,
      },
    ],
  };
}

function jetbrainsXml(command: string): string {
  const escaped = command.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  return `<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="${NEN_DEBUG_NAME}" type="ShConfigurationType" factoryName="Shell Script">
    <option name="SCRIPT_TEXT" value="${escaped}" />
    <option name="INDEPENDENT_SCRIPT_PATH" value="true" />
    <option name="SCRIPT_PATH" value="" />
    <option name="SCRIPT_OPTIONS" value="" />
    <option name="INDEPENDENT_SCRIPT_WORKING_DIRECTORY" value="true" />
    <option name="SCRIPT_WORKING_DIRECTORY" value="$PROJECT_DIR$" />
    <option name="INDEPENDENT_INTERPRETER_PATH" value="true" />
    <option name="INTERPRETER_PATH" value="/bin/bash" />
    <method v="2" />
  </configuration>
</component>
`;
}

function mergeNamedJson(path: string, key: "configurations" | "tasks", entry: Record<string, unknown>, nameField: "name" | "label"): ConfigWrite {
  const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const list = existing[key];
  if (!Array.isArray(list)) return { path, action: "kept" };
  const named = list.some((item): boolean => item !== null && typeof item === "object" && (item as Record<string, unknown>)[nameField] === NEN_DEBUG_NAME);
  if (named) return { path, action: "kept" };
  existing[key] = [...list, entry];
  writeFileSync(path, `${JSON.stringify(existing, null, 2)}\n`);
  return { path, action: "merged" };
}

function writeFresh(path: string, body: string): ConfigWrite {
  ensureDir(path);
  writeFileSync(path, body.endsWith("\n") ? body : `${body}\n`);
  return { path, action: "wrote" };
}

/**
 * Ensure the IDE's debug configs exist. `dryRun` reports the writes without
 * performing them. Existing user files are kept.
 */
export function ensureDebugConfigs(options: {
  readonly worktree: string;
  readonly ide: IdeId;
  readonly command: string;
  readonly dryRun: boolean;
}): readonly ConfigWrite[] {
  const { worktree, ide, command, dryRun } = options;
  const writes: ConfigWrite[] = [];

  const planJson = (relative: string, document: Record<string, unknown>, key: "configurations" | "tasks", entry: Record<string, unknown>, nameField: "name" | "label"): void => {
    const path = join(worktree, relative);
    if (!existsSync(path)) {
      writes.push(dryRun ? { path, action: "wrote" } : writeFresh(path, JSON.stringify(document, null, 2)));
      return;
    }
    if (dryRun) {
      try {
        const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
        const list = existing[key];
        const named = Array.isArray(list) && list.some((item): boolean => item !== null && typeof item === "object" && (item as Record<string, unknown>)[nameField] === NEN_DEBUG_NAME);
        writes.push({ path, action: Array.isArray(list) && !named ? "merged" : "kept" });
      } catch {
        writes.push({ path, action: "kept" });
      }
      return;
    }
    try {
      writes.push(mergeNamedJson(path, key, entry, nameField));
    } catch {
      writes.push({ path, action: "kept" });
    }
  };

  if (ide === "grok-build") {
    const launch = vscodeLaunch(command);
    const tasks = vscodeTasks(command);
    planJson(".vscode/launch.json", launch, "configurations", (launch["configurations"] as Record<string, unknown>[])[0]!, "name");
    planJson(".vscode/tasks.json", tasks, "tasks", (tasks["tasks"] as Record<string, unknown>[])[0]!, "label");
    return writes;
  }
  if (ide === "zed") {
    const debug = zedDebug(command);
    const tasks = zedTasks(command);
    planJson(".zed/debug.json", debug, "configurations", (debug["configurations"] as Record<string, unknown>[])[0]!, "name");
    planJson(".zed/tasks.json", tasks, "tasks", (tasks["tasks"] as Record<string, unknown>[])[0]!, "label");
    return writes;
  }
  if (ide === "xcode" || ide === "visual-studio") {
    return writes;
  }
  const xmlPath = join(worktree, ".idea/runConfigurations/nen_debug.xml");
  if (existsSync(xmlPath)) {
    writes.push({ path: xmlPath, action: "kept" });
    return writes;
  }
  writes.push(dryRun ? { path: xmlPath, action: "wrote" } : writeFresh(xmlPath, jetbrainsXml(command)));
  return writes;
}
