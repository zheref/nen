// Native project ownership stays with the profile's explicitly named first-party generator.
import { VerbUsageError } from "../cli/command.js";
import { nativeSeat } from "./templates.js";
import type { HookSpec } from "./hook.js";
import type { NativeExecution } from "./native-types.js";
import { PROGRAM } from "../version.js";

export interface NativePlan {
  readonly nativeExecution?: NativeExecution;
  readonly path: "native-handoff" | "refused" | "native-failed";
  readonly postSteps: readonly string[];
  readonly notes: readonly string[];
  readonly exitCode: number;
}

/** POSIX single-quoted, so a printed step survives a name or path with spaces. */
export function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Printed steps are POSIX single-quoted. A Windows shell does not read that
 * escape (`'\''`), so a `'` in the destination could end the quoted string
 * when the step is pasted there. Plans printed for Windows refuse it instead
 * of quoting it wrongly (Feitan F1).
 */
export function refuseUnprintableDir(dir: string, platform: NodeJS.Platform, windowsOnlySeat = false): void {
  if (dir.includes("'") && (platform === "win32" || windowsOnlySeat)) {
    throw new VerbUsageError(`--dir '${dir}' contains a single quote. This plan is printed for a Windows shell, where nen's POSIX quoting does not hold; choose a destination without "'".`);
  }
}

/** The follow-up `scaffold init` every non-template plan ends with, in one spelling. */
export function initStep(options: { stack: string; dir: string; hook?: HookSpec; nenRef?: string }): string {
  const hookFlags = options.hook === undefined ? "--marker-env <YOUR_DECLARED_MARKER_VARIABLE>" : `--marker-env ${quote(options.hook.markerEnvVar)} --agent-trailer ${quote(options.hook.agentTrailer)}${options.hook.runTrailer === null ? "" : ` --run-trailer ${quote(options.hook.runTrailer)}`}`;
  return `${PROGRAM} scaffold init --repo ${quote(options.dir)} --stack ${quote(options.stack)} ${hookFlags}${options.nenRef === undefined ? "" : ` --nen-ref ${quote(options.nenRef)}`}`;
}

export function nativePlan(options: {
  stack: string; name: string; dir: string; platform: NodeJS.Platform;
  runNative?: boolean; dryRun?: boolean; hook?: HookSpec; nenRef?: string;
}): NativePlan | null {
  const raw = nativeSeat(options.stack);
  if (raw === undefined) return null;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new VerbUsageError("nativeScaffolder must be a declared object.");
  const seat = raw as Record<string, unknown>;
  const strings = (key: string): string[] => {
    const value = seat[key];
    if (!Array.isArray(value) || value.some(entry => typeof entry !== "string" || /[\x00-\x1f\x7f]/.test(entry))) throw new VerbUsageError(`nativeScaffolder.${key} must be an array of argument strings.`);
    return value as string[];
  };
  if (typeof seat.handoff !== "string" || typeof seat.source !== "string" || !["manual", "generator"].includes(String(seat.mode))) throw new VerbUsageError("nativeScaffolder needs mode, handoff and source.");
  const declaredHosts = Array.isArray(seat.hosts) ? seat.hosts : [];
  refuseUnprintableDir(options.dir, options.platform, declaredHosts.length > 0 && declaredHosts.every(host => host === "win32"));
  const postSteps = [String(seat.handoff).replaceAll("<name>", quote(options.name)).replaceAll("<dir>", quote(options.dir)) + ` Project name: ${quote(options.name)}; destination: ${quote(options.dir)}.`, initStep(options)];
  const notes = [`First-party instructions: ${seat.source}`, "No native marker, wrapper, IDE project, dependency or hook is fabricated. Post-steps require separate invocation."];
  if (!options.runNative) return { path: "native-handoff", postSteps, notes, exitCode: 0 };
  // Every refusal below is decided without a process, so it holds under
  // --dry-run too (R2-6); a dry run only stops short of probing the tool.
  // A refused plan is still a plan (NN#470/AC-4): the caller reads the path,
  // the reason and the manual steps as data instead of parsing a usage error.
  if (seat.mode === "manual") return { path: "refused", postSteps, notes: [...notes, `--run-native is unavailable for '${options.stack}': this declared seat requires the manual IDE wizard; follow post-step 1 by hand.`], exitCode: 2 };
  const hosts = strings("hosts");
  if (!hosts.includes(options.platform)) return { path: "refused", postSteps, notes: [...notes, `Native generator requires one of: ${hosts.join(", ")}; this host is ${options.platform}.`], exitCode: 3 };
  if (typeof seat.tool !== "string" || !/^[A-Za-z0-9._-]+$/.test(seat.tool)) throw new VerbUsageError("nativeScaffolder.tool must name one executable.");
  const argv = strings("argv").map(arg => arg.replaceAll("{{name}}", options.name).replaceAll("{{dir}}", options.dir));
  const execution = { tool: seat.tool, probe: strings("probe"), requiredHelp: strings("requiredHelp"), argv, dir: options.dir };
  if (options.dryRun) return { path: "native-handoff", postSteps, notes: [...notes, `Dry run: --run-native would probe '${seat.tool}' for ${execution.requiredHelp.join(", ")} and then run it; nothing was started.`], exitCode: 0 };
  return { path: "native-handoff", postSteps, notes, exitCode: 0, nativeExecution: execution };
}
