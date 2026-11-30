// This executor reads no profile or template. The command joins a validated plan
// and explicit --run-native consent here; init and other post-steps never run.
//
// THE TOOL IS RESOLVED TO AN ABSOLUTE PATH BEFORE ANYTHING STARTS (Feitan F2,
// CWE-427). Only absolute PATH entries are searched -- never the working
// directory, never a relative PATH entry -- so a same-named program dropped
// into the caller's directory cannot be the one that runs. The
// same rule src/tool/install.ts applies to an implicit working-directory
// executable. On Windows only a `.exe`/`.com` is started: a `.cmd`/`.bat` shim
// needs a shell, which nen does not use, so it is refused by name.
//
// ONE EXIT CODE PER OUTCOME, never the generator's own (Nobunaga 1). 5: the
// tool or its declared capability is missing (nothing ran). 1: the declared
// generator ran and failed; its own code is reported as `generatorExitCode`,
// the same split `nen shu` uses for a tool that ran and failed.
import { statSync, accessSync, constants } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import type { Seams } from "../seam/exec.js";
import type { NativeExecution } from "./native-types.js";

export interface NativeOutcome {
  readonly path: "native-handoff" | "refused";
  readonly notes: readonly string[];
  readonly exitCode: number;
  /** The generator's own exit code when it ran; null when it never started. */
  readonly generatorExitCode: number | null;
}

/** The absolute program `tool` names on PATH, or the reason none may be started. */
export function resolveNativeTool(tool: string, seams: Pick<Seams, "env" | "platform">): { path: string } | { refusal: string } {
  const windows = seams.platform === "win32";
  const pathKey = windows ? Object.keys(seams.env).find(key => key.toUpperCase() === "PATH") : "PATH";
  const raw = pathKey === undefined ? "" : seams.env[pathKey] ?? "";
  const directories = raw.split(windows ? ";" : ":").map(entry => windows ? entry.replace(/^"(.*)"$/, "$1") : entry).filter(entry => entry !== "" && isAbsolute(entry));
  const suffixes = windows ? (seams.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(ext => /^\.[a-z0-9]+$/i.test(ext)).map(ext => ext.toLowerCase()) : [""];
  for (const directory of directories) for (const suffix of suffixes) {
    const candidate = join(directory, tool + suffix);
    try {
      if (!statSync(candidate).isFile()) continue;
      if (!windows) accessSync(candidate, constants.X_OK);
    } catch { continue; }
    if (windows && ![".exe", ".com"].includes(extname(candidate).toLowerCase())) {
      return { refusal: `Native generator ${tool} resolves to '${candidate}', a script shim that needs a shell; nen starts only an .exe or .com. Run the printed command yourself.` };
    }
    return { path: candidate };
  }
  return { refusal: `Native generator unavailable: ${tool} is not on an absolute PATH entry; install the declared first-party tool/template yourself. No installation was attempted.` };
}

export function executeNative(plan: NativeExecution, seams: Seams): NativeOutcome {
  const resolved = resolveNativeTool(plan.tool, seams);
  if ("refusal" in resolved) return { path: "refused", notes: [resolved.refusal], exitCode: 5, generatorExitCode: null };
  const probe = seams.run(resolved.path, plan.probe);
  if (probe.spawnFailed || probe.code !== 0) return { path: "refused", notes: [`Native generator unavailable: ${plan.tool} could not answer '${plan.probe.join(" ")}'; install the declared first-party tool/template yourself. No installation was attempted.`], exitCode: 5, generatorExitCode: null };
  const help = probe.stdout + probe.stderr;
  const missing = plan.requiredHelp.filter(word => !help.includes(word));
  if (missing.length) return { path: "refused", notes: [`Installed ${plan.tool} lacks the declared safe generator option(s) ${missing.join(", ")}; no generator was run.`], exitCode: 5, generatorExitCode: null };
  const generated = seams.run(resolved.path, plan.argv);
  if (generated.spawnFailed) return { path: "refused", notes: [`Native generator ${plan.tool} could not be started; no init step was run.`], exitCode: 5, generatorExitCode: null };
  if (generated.code !== 0) return { path: "refused", notes: [`Native generator failed with exit ${generated.code}; inspect '${plan.dir}' before retrying. No init step was run.`], exitCode: 1, generatorExitCode: generated.code };
  return { path: "native-handoff", notes: ["The declared native generator completed. Nen init and all remaining post-steps were not run."], exitCode: 0, generatorExitCode: 0 };
}
