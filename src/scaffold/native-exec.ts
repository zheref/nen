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
// generator ran and failed -- a non-zero exit, a signal, the time limit or an
// output overflow -- reported as `path: "native-failed"`, never "refused",
// because it may have left a partial tree; its own code or signal is reported
// separately and the last lines it wrote to stderr are carried in the notes.
//
// BOUNDED (R2-1). The probe has PROBE_TIMEOUT_MS and the generator
// GENERATOR_TIMEOUT_MS; on expiry only that child is killed. Both are in
// docs/USAGE.md.
import { statSync, accessSync, constants } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import type { Seams } from "../seam/exec.js";
import type { NativeExecution } from "./native-types.js";

/** The capability probe answers `--help`; a minute is ample and finite. */
export const PROBE_TIMEOUT_MS = 60_000;
/** A first-party project generator; fifteen minutes, then it is killed. */
export const GENERATOR_TIMEOUT_MS = 900_000;
/** How much of the generator's stderr a failure note carries. */
const STDERR_TAIL_LINES = 20;
const STDERR_TAIL_CHARS = 2_000;

export interface NativeOutcome {
  readonly path: "native-handoff" | "refused" | "native-failed";
  readonly notes: readonly string[];
  readonly exitCode: number;
  /** The generator's own exit code when it exited; null when it never started or was killed. */
  readonly generatorExitCode: number | null;
  /** The signal that killed the generator, or null. */
  readonly generatorSignal: string | null;
}

/** The last lines of a child's stderr, controls removed, bounded in lines and characters. */
export function stderrTail(stderr: string): string | null {
  const lines = stderr.replace(/\r\n?/g, "\n").split("\n").map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]|[\x00-\x08\x0b-\x1f\x7f]/g, "").trimEnd()).filter(line => line !== "");
  if (lines.length === 0) return null;
  const tail = lines.slice(-STDERR_TAIL_LINES).join("\n");
  return tail.length > STDERR_TAIL_CHARS ? `…${tail.slice(-STDERR_TAIL_CHARS)}` : tail;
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
  const refused = (note: string): NativeOutcome => ({ path: "refused", notes: [note], exitCode: 5, generatorExitCode: null, generatorSignal: null });
  const resolved = resolveNativeTool(plan.tool, seams);
  if ("refusal" in resolved) return refused(resolved.refusal);
  const probe = seams.run(resolved.path, plan.probe, { timeoutMs: PROBE_TIMEOUT_MS });
  if (probe.spawnFailed || probe.code !== 0) return refused(`Native generator unavailable: ${plan.tool} could not answer '${plan.probe.join(" ")}' within ${PROBE_TIMEOUT_MS / 1000} s; install the declared first-party tool/template yourself. No installation was attempted.`);
  const help = probe.stdout + probe.stderr;
  const missing = plan.requiredHelp.filter(word => !help.includes(word));
  if (missing.length) return refused(`Installed ${plan.tool} lacks the declared safe generator option(s) ${missing.join(", ")}; no generator was run.`);
  const generated = seams.run(resolved.path, plan.argv, { timeoutMs: GENERATOR_TIMEOUT_MS });
  const after = `Inspect '${plan.dir}' before retrying; it may hold a partial tree. No init step was run.`;
  const tail = stderrTail(generated.stderr);
  const withTail = (note: string): string[] => tail === null || generated.spawnFailed ? [note] : [note, `Generator stderr (last lines):\n${tail}`];
  const failed = (note: string, code: number | null, signal: string | null): NativeOutcome => ({ path: "native-failed", notes: withTail(note), exitCode: 1, generatorExitCode: code, generatorSignal: signal });
  if (generated.spawnFailed) {
    // The seam folds a post-start ETIMEDOUT or ENOBUFS into spawnFailed: the
    // generator DID run, so those are failures of a run, not a missing tool.
    if (/ETIMEDOUT/.test(generated.stderr)) return failed(`Native generator was killed after the ${GENERATOR_TIMEOUT_MS / 60_000}-minute limit. ${after}`, null, "SIGKILL");
    if (/ENOBUFS|maxBuffer/i.test(generated.stderr)) return failed(`Native generator wrote more output than nen captures and was stopped. ${after}`, null, null);
    return refused(`Native generator ${plan.tool} could not be started; no init step was run.`);
  }
  if (generated.signal !== undefined && generated.signal !== null) return failed(`Native generator was killed by ${generated.signal}. ${after}`, null, generated.signal);
  if (generated.code !== 0) return failed(`Native generator failed with exit ${generated.code}. ${after}`, generated.code, null);
  return { path: "native-handoff", notes: ["The declared native generator completed. Nen init and all remaining post-steps were not run."], exitCode: 0, generatorExitCode: 0, generatorSignal: null };
}
