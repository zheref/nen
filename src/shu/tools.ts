// src/shu/tools.ts -- the REPORT side of `nen shu tools`: what the declaration
// requires, what the catalogue was tested against, and how the two read as one
// table. It spawns nothing, and it is the only module of this verb that may
// read the profiles pack.
//
// THIS IS THE ONE NARROWING OF DECISION (e2), AND IT IS WHY THIS VERB IS TWO
// MODULES. The pack is a catalogue, not an authority: nothing that spawns a
// process may read it, so that "the pack never contributes a version, a URL or
// an argument to a command nen runs" is a property of the program rather than a
// sentence in a header (../profiles/pack.ts, ../profiles/inertness.test.ts).
// This verb wants ONE thing from the catalogue -- an advisory `packMinimum`
// column, the version nen has been TESTED against -- and wants it beside a
// probe it ran. So:
//
//   * THIS module reads the pack. It imports no seam, imports ./probe.ts
//     never, and every value it takes from the pack is a STRING that lands in a
//     report column. There is no parameter on any function here through which a
//     pack value could reach an argv.
//   * ./probe.ts spawns. It cannot see the pack, and it cannot see this file.
//   * ./command.ts joins them, and imports no seam of its own -- exactly as it
//     already joins ./detect.ts (which reads the pack) with ./run.ts (which
//     spawns), which is the shape ../profiles/inertness.test.ts was written
//     around and holds green today.
//
// THE ADVISORY COLUMN NEVER MOVES THE EXIT CODE. A pin below the catalogue's
// tested minimum is a fact worth printing and never a failure: the pack is a
// catalogue, and a catalogue that failed a build would be an authority.
// ./tools.test.ts pins that from the mutation side -- a row whose packMinimum
// is far above everything still exits 0 when the declaration's own pin is met.
//
// NO TOOLCHAIN NAME LIVES HERE. ./purity.test.ts sweeps this file with the rest
// of the execution path; the reviewed installer vocabulary lives in
// ./install.ts alone, which that sweep excludes by name and then holds to
// its closed list of installer, preflight and supported-tool names.

import { VerbUsageError } from "../cli/command.js";
import type { DependencyPin } from "../schema/schema-id.js";
import { loadProfilesPack, profileById } from "../profiles/pack.js";
import type { Installer, ProjectBlock, RepositoryContract, VersionFrom } from "../schema/contract.js";
import { PROGRAM, VERSION } from "../version.js";
import {
  isRunnable,
  readManifestPin,
  resolveInstall,
  type InstallOutcome,
  type InstallPlan,
  type InstallStepReport,
} from "./install.js";
import { EXIT_BEHIND_PINNED_REF, EXIT_TOOL_NOT_INSTALLED } from "./exit.js";
import { renderArgv, type RenderedStep } from "./render.js";
import {
  behindPinnedRef,
  minimumBelowFloor,
  parseMinimum,
  parsePin,
  renderFloor,
  renderMinimum,
  renderPin,
  satisfiesMinimum,
  satisfiesPin,
  thisBuild,
  truncate,
  type Assessment,
  type ToolState,
} from "./toolchain.js";

/** `nen.shu.tools/v1` -- this verb's own versioned contract string. */
export const TOOLS_CONTRACT = "nen.shu.tools/v1";

/**
 * Which of the three things this invocation is doing.
 *
 * `dry-run` WINS OVER `install`, because it is the stronger statement: it says
 * nothing ran, and a caller reading `"install"` would reasonably believe
 * something did.
 */
export type ToolsMode = "check" | "install" | "dry-run";

/**
 * What `--install` did for one row, as the report carries it.
 *
 * `outcome` DESCRIBES THE INSTALLER, NEVER THE HOST. `installed` means every
 * step nen ran exited 0 -- it does NOT mean the tool is now there at the pinned
 * version, because an installer that exited 0 has not said that, which is why
 * this verb re-probes. The VERDICT is `state` and `satisfied` on the same row,
 * and the two can disagree: `installed` beside `missing` is precisely the
 * finding "it installed somewhere that is not on this PATH".
 *
 * THERE IS NO `refused` OUTCOME, because no report can carry one: a refused
 * plan stops the whole run before the first install (./command.ts), and this
 * CLI answers a refusal with a stderr line and exit 2 rather than a document.
 * A value the program cannot produce would be a contract promising a state.
 */
export interface RowInstall {
  readonly steps: readonly InstallStepReport[];
  readonly outcome: "installed" | "failed" | "skipped";
  /** Why the run stopped short, or null when it did not. */
  readonly failure: string | null;
}

/**
 * One row of the report.
 *
 * KEY ORDER IS PART OF THE CONTRACT and ./tools.test.ts pins it, so a field
 * inserted in the middle is a visible decision rather than a silent reshuffle
 * of somebody's golden file.
 *
 * EVERY FIELD THE TEXT PRINTS IS A FIELD THIS ROW CARRIES, and that is the rule
 * the shape is built to. `--json` shipped strictly weaker than the table it
 * comes from: the pinned version, each row's way out, what the probe printed
 * and what an install ran were all in the text and in none of the object, so a
 * machine reader could not tell a REFUSED corepack row from a verify-only one,
 * and a row nen had just fixed was byte-identical to one that was always fine.
 * `renderToolsReport` now derives the table FROM this value, so the two cannot
 * come apart again.
 *
 * `required` IS TRUE ON EVERY ROW IN THIS RELEASE, and the field is here rather
 * than omitted because the schema has no optionality to report yet: every
 * `project.toolchain` entry is a tool the repository says it needs, and the
 * `dependency` block is what it needs FROM nen. A future optional entry then
 * changes a value rather than the shape.
 *
 * `found` IS NEVER A PROBE'S WHOLE OUTPUT. It is the version that was read, or
 * null; the only member that can put arbitrary text here is `whole-line-stdout`
 * -- which is the declaration asking for exactly that -- and it is capped.
 *
 * `installCommand` IS NON-NULL ONLY FOR AN INSTALLER NEN RUNS in this release,
 * and only when there is something to do: a row that already passes has no way
 * out to print. `remedy` is the OTHER half of that -- the prose way out, for
 * every row whose installer nen does not run here -- and exactly one of the two
 * is non-null on a row that needs a way out.
 */
export interface ToolRow {
  readonly name: string;
  readonly required: boolean;
  readonly packMinimum: string | null;
  /** The declaration's pin, normalised: an exact version or a rendered range. */
  readonly pinned: string;
  readonly versionFrom: VersionFrom;
  /** The declared probe, rendered exactly as the text prints it. */
  readonly probe: string;
  readonly found: string | null;
  /** The first line the probe printed, when no version could be read of it. */
  readonly probeOutput: string | null;
  /** `null` only when nothing was observed -- a dry run. */
  readonly satisfied: boolean | null;
  readonly state: ToolState;
  readonly installer: Installer;
  /** The exact commands, in order, each rendered as one line. */
  readonly installCommand: readonly string[] | null;
  /** This row's way out in words, when it has no command. Never nen's excuse. */
  readonly remedy: string | null;
  /** What `--install` ran for this row. `null` in every other mode. */
  readonly install: RowInstall | null;
  /** The declaration's own reason for the pin. Never nen's. */
  readonly why: string | null;
  /**
   * `dependency.pinned_ref`, verbatim, on the `dependency` row -- the ref that
   * repository's bootstrap installs. `null` on every `project.toolchain` row,
   * which pins a version rather than a ref (zheref/nen#327).
   */
  readonly pinnedRef: string | null;
  /**
   * The host's version against `pinnedRef`: `true` behind it, `false` at or
   * above it, `null` when NO COMPARISON WAS MADE -- no ref on this row, nothing
   * observed or no version read, or a `pinned_ref` that is not a release tag
   * (a branch, a SHA, a bare year). Null is never "not behind".
   */
  readonly behindPinnedRef: boolean | null;
  /** Installer-owned prerequisites, separate from the declaration's reason. */
  readonly installPreconditions: string | null;
}

/**
 * The whole report in numbers, so a caller does not have to count rows to learn
 * what happened.
 *
 * THE FIVE STATE COUNTS SUM TO `checked`, always (`satisfied`, `behind`,
 * `missing`, `wrong`, `notProbed` -- `behind` appended last, zheref/nen#327) -- which is what makes them
 * readable as a whole rather than as five unrelated numbers, and is why
 * `notProbed` is here even though it is only ever non-zero under `--dry-run`.
 *
 * `notInstallable` IS THE ONE THAT EXPLAINS AN EXIT CODE. Under `--install` the
 * run is 0 when everything nen COULD install now passes, even with tools still
 * absent that nen will never install -- and a green exit beside a host that is
 * not ready is exactly the thing a summary has to say out loud rather than
 * leave a reader to derive from the rows.
 */
export interface ToolsSummary {
  readonly checked: number;
  readonly satisfied: number;
  readonly missing: number;
  readonly wrong: number;
  readonly notProbed: number;
  /** Rows whose install steps all exited 0 in this run. */
  readonly installed: number;
  /** Rows carrying a pin this release will not act on. */
  readonly refused: number;
  /** Rows that do not pass and that nen has no installer for. */
  readonly notInstallable: number;
  /**
   * Rows that satisfy their minimum and are behind `dependency.pinned_ref`
   * (`present-but-behind-pin`). NOT counted in `satisfied`, which counts
   * `present-and-matching` alone, so the five state counts still sum.
   */
  readonly behind: number;
}

/** The one value both renderings come from (../cli/command.ts's `emit`). */
export interface ToolsReport {
  readonly contract: string;
  /** `null` when the declaration has no default lane and none was named. */
  readonly lane: string | null;
  readonly stack: string | null;
  readonly mode: ToolsMode;
  /**
   * THE LOWEST `dependency.minimum` PIN THIS BUILD SATISFIES, as `MAJOR.MINOR`.
   *
   * A fact about the BINARY and not about this run, which is why it is here
   * rather than on the `nen` row and why it is present even in a report with no
   * `dependency` block at all: a consumer deciding whether it owes a repin is
   * asking about the binary, and asking it should not require a declaration
   * that happens to carry the block. The row's own `pinned` range is derived
   * from this and from `../version.ts`'s `VERSION`, so the two can never
   * disagree.
   */
  readonly compatibleMinorFloor: string;
  readonly summary: ToolsSummary;
  readonly tools: readonly ToolRow[];
  readonly exitCode: number;
}

/**
 * Everything about one tool BEFORE the host was looked at.
 *
 * `satisfiedBy` IS A CLOSURE so the two kinds of requirement in a contract --
 * a `project.toolchain` pin and the `dependency` block's `MAJOR.MINOR` floor
 * with its zero-major caveat -- can share every other part of a row without
 * either rule leaking into the other's comparison.
 */
export interface ToolPlan {
  readonly name: string;
  readonly required: boolean;
  readonly probe: RenderedStep;
  readonly versionFrom: VersionFrom;
  readonly installer: Installer;
  /** How the requirement reads to a human. */
  readonly pinned: string;
  readonly satisfiedBy: (found: string) => boolean;
  readonly install: InstallPlan;
  readonly why: string | null;
  /** `dependency.pinned_ref` on the dependency row; null on a toolchain row. */
  readonly pinnedRef: string | null;
  /** Behind `pinnedRef`? null when not compared -- see `behindPinnedRef`. */
  readonly behindBy: (found: string) => boolean | null;
  /** The way out of a row behind its pinned ref, in words; null without a ref. */
  readonly behindRemedy: string | null;
}

/** One plan, once the host has (or has not) been looked at. */
export interface AssessedTool {
  readonly plan: ToolPlan;
  readonly assessment: Assessment;
  readonly packMinimum: string | null;
  /** What `--install` actually ran for this row, or null when it ran nothing. */
  readonly install: InstallOutcome | null;
}

/**
 * The version nen has been TESTED against, per tool, for one stack.
 *
 * A STACK THE PACK DOES NOT CARRY IS AN EMPTY COLUMN, NOT A REFUSAL. A
 * declaration may name any stack id it likes -- the id is the repository's
 * word, and `project.lanes.<lane>.stack` is not validated against the
 * catalogue anywhere else either. Refusing here would make an advisory column
 * able to stop a check, which is precisely the authority the pack must not
 * have.
 */
export function packMinimums(stack: string | null): Readonly<Record<string, string | null>> {
  if (stack === null) return {};
  const pack = loadProfilesPack();
  if (!pack.ids.includes(stack)) return {};
  const profile = profileById(pack, stack);
  const minimums: Record<string, string | null> = {};
  for (const [tool, entry] of Object.entries(profile.toolchain)) minimums[tool] = entry.minimum;
  return minimums;
}

/**
 * Every row this invocation is about, in the order a reader wants them.
 *
 * THE `nen` ROW COMES FIRST, and it comes from the `dependency` block rather
 * than from `project.toolchain`: nen is itself a required tool of a nen-using
 * project, and the block that states which version is the one the repository
 * already writes for its own warm-up. It is `verify-only` by construction --
 * re-pinning nen is the bootstrap's job and the consuming repository's
 * decision, never this verb's.
 *
 * A `project.toolchain` ENTRY OF THE SAME NAME WINS, and the dependency row is
 * then not synthesised: an explicit entry is the repository saying it wants
 * this tool checked its own way, and two rows with one name would be a report
 * that contradicts itself.
 *
 * "THE SAME NAME" IS THE NAME THIS ROW WOULD ACTUALLY CARRY, read once into
 * `dependencyName` and used for both the collision test and the row. The block
 * may rename itself (`dependency.name`), and testing one name while naming the
 * row another produced two failures in one line: `dependency.name: "foo"` beside
 * a `toolchain.foo` entry emitted TWO rows called foo (and `--only foo` returned
 * both), while `dependency.name: "nenx"` beside a `toolchain.nen` entry
 * suppressed the nenx row entirely -- so the version the dependency block exists
 * to check was never checked, silently, which is the failure mode this whole
 * verb is written against.
 */
export function buildPlans(
  contract: RepositoryContract,
  project: ProjectBlock,
  laneDirectory: string,
  host: NodeJS.Platform,
): readonly ToolPlan[] {
  const plans: ToolPlan[] = [];
  const dependency = contract.dependency;
  const declared = project.toolchain;
  const dependencyName = dependency?.name ?? PROGRAM;
  if (dependency !== null && !Object.prototype.hasOwnProperty.call(declared, dependencyName)) {
    const floor = parseMinimum(dependency.minimum, "dependency.minimum");
    // READ ONCE, AND USED FOR BOTH THE RENDERED RANGE AND THE COMPARISON, so
    // the column and the verdict cannot be computed against two readings of the
    // same two literals.
    const build = thisBuild();
    const belowFloor = minimumBelowFloor(floor, build);
    plans.push({
      name: dependencyName,
      required: true,
      probe: {
        exe: dependency.versionProbe[0] ?? dependencyName,
        argv: dependency.versionProbe.slice(1),
        // A PROBE NEVER REDIRECTS: nen reads its stdout to find a version.
        stdoutTo: null,
      },
      // The block states the shape of its own answer -- a bare version on
      // stdout -- rather than carrying a `versionFrom` field, so this is the
      // member that reads it, not a default nen fell back to.
      versionFrom: "first-semver-on-stdout",
      installer: "verify-only",
      pinned: renderMinimum(floor, build),
      satisfiedBy: (found): boolean => satisfiesMinimum(floor, found, build),
      install: {
        kind: "by-hand",
        // A refused declaration needs a repin even if the operator retries the bootstrap.
        why: `the bootstrap this repository pins installs ${dependency.pinnedRef}. Re-pinning ${dependencyName} is the bootstrap's job and this repository's decision; this verb reports the version and never changes it.${belowFloor === null ? "" : ` ${belowFloor}`}`,
      },
      why: dependency.raw["minimum_semantics"] === undefined ? null : String(dependency.raw["minimum_semantics"]),
      // THE PIN IS A SECOND FACT BESIDE THE RANGE, NOT A NARROWING OF IT
      // (zheref/nen#327). `minimum` keeps every meaning it had and still
      // decides `satisfied`; `pinned_ref` only decides whether a satisfied
      // host is BEHIND the ref this repository's bootstrap installs.
      pinnedRef: dependency.pinnedRef,
      behindBy: (found): boolean | null => behindPinnedRef(dependency.pinnedRef, found),
      behindRemedy: `verify-only: behind the pin -- inside minimum '${dependency.minimum}', and older than pinned_ref ${dependency.pinnedRef}, the ref this repository's bootstrap installs, so a fix that ref ships has not reached this host. Install the pin: '${PROGRAM} bootstrap --ref ${dependency.pinnedRef}${dependency.source === null ? "" : ` --source ${dependency.source}`} --script <the bootstrap, fetched to a file>' (with no ${dependencyName} on PATH, fetch the bootstrap to a file and run that file with --ref ${dependency.pinnedRef}). This verb reports the version and never changes it.`,
    });
  }

  // The manifest is read ONCE per invocation, not once per row: it is a fact
  // about the lane, and re-reading it per tool would let two rows of one report
  // disagree about what it says.
  const manifest = readManifestPin(laneDirectory);
  for (const entry of Object.values(declared)) {
    const pointer = `project.toolchain.${entry.tool}.version`;
    const pin = parsePin(entry.version, pointer);
    const install = resolveInstall(entry, manifest, host);
    plans.push({
      name: entry.tool,
      required: true,
      probe: { exe: entry.probe[0] ?? "", argv: entry.probe.slice(1), stdoutTo: null },
      versionFrom: entry.versionFrom,
      installer: entry.installer,
      pinned: renderPin(pin),
      satisfiedBy: (found): boolean => satisfiesPin(pin, found),
      install,
      why: entry.why,
      // A toolchain entry pins a VERSION, never a ref: there is nothing to be
      // behind, and `null` says the comparison does not apply.
      pinnedRef: null,
      behindBy: (): null => null,
      behindRemedy: null,
    });
  }
  return plans;
}

/**
 * Narrow the rows to the ones `--only` names, or refuse listing what there is.
 *
 * A NAME THE DECLARATION DOES NOT CARRY IS EXIT 2, not an empty report. `nen
 * shu tools --only pnmp` should say so rather than exit 0 having checked
 * nothing, which is the same class of silent success `--target` is refused for.
 */
export function narrowTo(
  plans: readonly ToolPlan[],
  only: readonly string[],
): readonly ToolPlan[] {
  if (only.length === 0) return plans;
  const declared = plans.map((plan): string => plan.name);
  const unknown = only.filter((name): boolean => !declared.includes(name));
  if (unknown.length > 0) {
    throw new VerbUsageError(
      `--only names ${unknown.map((name): string => `'${name}'`).join(", ")}, which this repository does not declare. It declares: ${declared.length === 0 ? "(no tools at all)" : declared.join(", ")}.`,
    );
  }
  return plans.filter((plan): boolean => only.includes(plan.name));
}

/**
 * `--install --only <tools nen installs none of>`: refused, not a no-op.
 *
 * A CALLER WHO NAMES THE TOOLS AND ASKS FOR AN INSTALL HAS MADE A CLAIM, and
 * the claim is wrong: this run would probe those rows, install nothing, and
 * exit 0 with `satisfied: false` sitting in the report -- a green exit for a
 * line that did exactly nothing it was asked to do. `--only` is what makes this
 * a refusal rather than the general rule: a full `--install` legitimately exits
 * 0 while verify-only tools are absent, because it installed everything it
 * could and the CHECK is what answers "is this host ready". A NARROWED install
 * that can install nothing has no such half to succeed at.
 *
 * IT FIRES BEFORE THE FIRST PROBE, because nothing about it depends on the
 * host: it is a property of the declaration and of the flags on the line. And
 * it CARRIES EACH ROW'S OWN REASON, because a refusal that only says "nen
 * cannot" sends a reader back to run a second command to find out why -- the
 * reasons are already written, one per plan kind, and this is the one place a
 * caller sees no table.
 */
export function refuseUnactionableNarrowing(
  plans: readonly ToolPlan[],
  only: readonly string[],
): void {
  if (only.length === 0 || plans.some((plan): boolean => isRunnable(plan.install))) return;
  const reasons = plans
    .map((plan): string =>
      `${plan.name} (${plan.installer}): ${plan.install.kind === "runnable" ? "" : plan.install.why}`,
    )
    .join("  |  ");
  throw new VerbUsageError(
    `--install --only ${only.join(", ")} narrows this run to ${plans.length === 1 ? "a tool" : "tools"} ${PROGRAM} installs none of, so it would exit 0 having done nothing it was asked to do. Each row, with its own way out -- ${reasons}. The CHECK is what answers "is this host ready": run the same line without --install, which exits 5 when anything is missing or outside its pin or minimum, exits ${EXIT_BEHIND_PINNED_REF} when everything passes but ${PROGRAM} is inside its minimum and behind the dependency block's pinned_ref (BEHIND: install that ref), and prints what to do about every row.`,
  );
}

/** The rows `--install` would act on: not satisfied, and nen runs the installer. */
export function actionable(assessed: readonly AssessedTool[]): readonly AssessedTool[] {
  return assessed.filter(
    (entry): boolean => entry.assessment.satisfied !== true && isRunnable(entry.plan.install),
  );
}

/**
 * The rows `--install` was asked to act on and cannot build a command for.
 *
 * SEPARATE FROM `actionable` AND CHECKED BEFORE ANYTHING RUNS, so a declaration
 * whose pin nen will not act on stops the whole install rather than half of it.
 * A row that already PASSES is not here: there is nothing to install, so its
 * unusable pin is a finding to print, not a reason to refuse a run that would
 * have touched nothing.
 */
export function refusedInstalls(assessed: readonly AssessedTool[]): readonly AssessedTool[] {
  return assessed.filter(
    (entry): boolean => entry.assessment.satisfied !== true && entry.plan.install.kind === "refused",
  );
}

/**
 * nen's own exit code for this report.
 *
 * A CHECK IS 5 THE MOMENT ANYTHING IS MISSING OR WRONG -- the code v3 reserved
 * for "tool not installed", never 1: a missing tool is not a failed build, and
 * a caller that retried a 1 would retry forever on a machine that is simply not
 * set up.
 *
 * `--install` IS 0 WHEN EVERYTHING NEN COULD INSTALL NOW PASSES, even when
 * tools nen may never install are still absent. The alternative -- exiting 5
 * because a 10-gigabyte vendor IDE is not there -- makes the install form
 * permanently red on a machine nen can never fix, and a red that can never go
 * green is a red nobody reads. The caller who wants "is this host ready" asks
 * the CHECK, which is the whole reason exit 5 exists. The still-missing rows
 * stay in the report with their instructions either way.
 *
 * A DRY RUN IS 0 BECAUSE A RENDERING SUCCEEDED. It observed nothing, so it has
 * nothing to fail about; every row reads `not-probed`, which is what says so.
 *
 * A CHECK IS 7 WHEN EVERY ROW IS SATISFIED AND ONE IS BEHIND ITS PINNED REF
 * (zheref/nen#327) -- distinct from 0, because the host is not where the
 * repository's pin says it should be, and from 5, because nothing is missing
 * or out of range: a consumer routes 7 to an install of the pin, and 5 to
 * whatever the row's own way out says. 5 WINS when both apply, because a row
 * outside its requirement is the stronger finding and the behind row's way out
 * is still printed beside it. `--install` never exits 7: the behind row is
 * `verify-only` and nen installs nothing for it, and the install form's code
 * reports only what nen could install -- the CHECK is what answers "is this
 * host at the pin".
 */
export function toolsExitCode(assessed: readonly AssessedTool[], mode: ToolsMode): number {
  if (mode === "dry-run") return 0;
  if (mode === "install") {
    const acted = assessed.filter((entry): boolean => entry.install !== null);
    return acted.every((entry): boolean => entry.install?.ok === true && entry.assessment.satisfied === true)
      ? 0
      : EXIT_TOOL_NOT_INSTALLED;
  }
  if (!assessed.every((entry): boolean => entry.assessment.satisfied === true)) return EXIT_TOOL_NOT_INSTALLED;
  return assessed.some((entry): boolean => entry.assessment.state === "present-but-behind-pin")
    ? EXIT_BEHIND_PINNED_REF
    : 0;
}

/** Whether this row still needs a way out printing at all. */
function needsAWayOut(assessed: AssessedTool, mode: ToolsMode): boolean {
  // A dry run has not looked at the host, so every row's way out is printed --
  // which is what "--dry-run prints every command it would run" has to mean
  // when nothing was observed to narrow the list.
  // A ROW BEHIND ITS PINNED REF IS SATISFIED AND STILL OWES AN INSTALL, so it
  // prints its way out exactly as a failing row does (zheref/nen#327).
  return (
    mode === "dry-run" ||
    assessed.assessment.satisfied !== true ||
    assessed.assessment.state === "present-but-behind-pin"
  );
}

/** Each plan's install command, rendered, or null when there is nothing to run. */
function installCommandOf(assessed: AssessedTool, mode: ToolsMode): readonly string[] | null {
  const plan = assessed.plan.install;
  if (!isRunnable(plan) || !needsAWayOut(assessed, mode)) return null;
  return plan.steps.map(renderArgv);
}

/**
 * THE WAY OUT OF ONE ROW, IN WORDS -- the half of the report `--json` did not
 * carry, and the half a reader needs most.
 *
 * Each arm names the installer and then the declaration's own reason, exactly
 * as the table prints it, so a machine reader can tell a REFUSED corepack row
 * from a verify-only one -- which is precisely what it could not do before:
 * `why` is the DECLARATION's reason for the pin and is null on most refusing
 * rows, so the two were indistinguishable.
 *
 * `null` FOR A RUNNABLE ROW, because its way out is `installCommand` and one
 * way out per row is the contract: exactly one of the two is non-null on a row
 * that needs one.
 */
function remedyOf(assessed: AssessedTool, mode: ToolsMode): string | null {
  if (!needsAWayOut(assessed, mode)) return null;
  // THE BEHIND ROW'S WAY OUT IS THE PIN, not the range: it already satisfies
  // the range, and the generic "install by hand" would not say which ref.
  if (assessed.assessment.state === "present-but-behind-pin" && assessed.plan.behindRemedy !== null) {
    return assessed.plan.behindRemedy;
  }
  const plan = assessed.plan.install;
  const installer = assessed.plan.installer;
  // EXHAUSTIVE OVER ./install.ts's PLAN KINDS, by type: a new kind added there
  // fails to compile here rather than rendering an empty way out.
  switch (plan.kind) {
    case "runnable":
      return null;
    case "refused":
      return `${installer}: REFUSED -- ${plan.why}`;
    case "not-enabled":
      return `${installer}: not enabled in this release -- ${plan.why}`;
    case "nothing-to-install":
      return `${installer}: nothing to install -- ${plan.why}`;
    case "by-hand":
      return `${installer}: install by hand -- ${plan.why}`;
  }
}

/** What `--install` did for one row, or null in a mode that installs nothing. */
function rowInstallOf(assessed: AssessedTool, mode: ToolsMode): RowInstall | null {
  if (mode !== "install") return null;
  const outcome = assessed.install;
  // A ROW NEN DID NOT ACT ON STILL REPORTS, as `skipped` with no steps: under
  // `--install` "nothing ran here" is an answer, and null would make it look
  // like the field did not apply.
  if (outcome === null) return { steps: [], outcome: "skipped", failure: null };
  return {
    steps: outcome.steps,
    outcome: outcome.ok ? "installed" : "failed",
    failure: outcome.failure,
  };
}

/**
 * The report's own arithmetic: every count derived from the STRUCTURED data
 * behind the rows, never from a rendered string.
 *
 * `refused` READS `plan.install.kind`, NOT `row.remedy`. `remedy` is prose, and
 * prose is null on a row that already passes (`remedyOf`'s `needsAWayOut`
 * gate) -- so a row whose plan is refused AND whose host already satisfies the
 * pin would silently drop out of this count if it were parsed from `remedy`'s
 * text instead of asked of the plan directly. The comment on `ToolsSummary`
 * above is the actual rule: refused counts over every row, satisfied ones
 * included, because a refused plan is a finding about the DECLARATION and does
 * not stop being one because the host happens to be fine today.
 */
function summarise(rows: readonly ToolRow[], assessed: readonly AssessedTool[]): ToolsSummary {
  const counted = (state: ToolState): number =>
    rows.filter((row): boolean => row.state === state).length;
  return {
    checked: rows.length,
    satisfied: counted("present-and-matching"),
    missing: counted("missing"),
    wrong: counted("present-but-wrong-version"),
    notProbed: counted("not-probed"),
    installed: rows.filter((row): boolean => row.install?.outcome === "installed").length,
    // COUNTED OVER EVERY ROW, satisfied ones included: a pin this release will
    // not act on is a finding about the declaration, and it does not stop being
    // one because the host happens to satisfy it today.
    refused: assessed.filter((entry): boolean => entry.plan.install.kind === "refused").length,
    notInstallable: rows.filter(
      (row): boolean => row.satisfied !== true && row.installCommand === null,
    ).length,
    behind: counted("present-but-behind-pin"),
  };
}

/**
 * A rejected 0.x pin is diagnosed using this running binary's version.
 * No probes from the old declaration are needed, even if its schema is invalid.
 */
export function v1PinRefusal(dependency: DependencyPin, mode: ToolsMode, schemaError?: string): ToolsReport | null {
  const build = thisBuild();
  if (build.version.numbers[0] !== 1) return null;
  const floor = parseMinimum(dependency.minimum, "dependency.minimum");
  const reason = minimumBelowFloor(floor, build);
  if (reason === null) return null;
  const observed = build.version.numbers.join(".");
  const name = dependency.name ?? PROGRAM;
  const [exe = name, ...argv] = dependency.versionProbe.length === 0
    ? [name, "--version"]
    : dependency.versionProbe;
  return assembleToolsReport([{
    plan: {
      name,
      required: true,
      probe: { exe, argv, stdoutTo: null },
      versionFrom: "first-semver-on-stdout",
      pinned: renderMinimum(floor, build),
      satisfiedBy: () => false,
      installer: "verify-only",
      install: { kind: "refused", why: schemaError ?? reason },
      why: null,
      pinnedRef: dependency.pinnedRef,
      behindBy: () => null,
      behindRemedy: null,
    },
    assessment: { state: "present-but-wrong-version", satisfied: false, found: observed, behindPinnedRef: null, probeOutput: null },
    packMinimum: null,
    install: null,
  }], null, null, mode, EXIT_TOOL_NOT_INSTALLED);
}

/** The report, in the one key order this contract publishes. */
export function assembleToolsReport(
  assessed: readonly AssessedTool[],
  lane: string | null,
  stack: string | null,
  mode: ToolsMode,
  exitCode: number,
): ToolsReport {
  const tools = assessed.map((entry): ToolRow => ({
    name: entry.plan.name,
    required: entry.plan.required,
    packMinimum: entry.packMinimum,
    pinned: entry.plan.pinned,
    versionFrom: entry.plan.versionFrom,
    probe: renderArgv(entry.plan.probe),
    found: entry.assessment.found === null ? null : truncate(entry.assessment.found),
    probeOutput: entry.assessment.probeOutput,
    satisfied: entry.assessment.satisfied,
    state: entry.assessment.state,
    installer: entry.plan.installer,
    installCommand: installCommandOf(entry, mode),
    remedy: remedyOf(entry, mode),
    install: rowInstallOf(entry, mode),
    why: entry.plan.why,
    pinnedRef: entry.plan.pinnedRef,
    behindPinnedRef: entry.assessment.behindPinnedRef,
    installPreconditions: entry.plan.install.kind === "runnable" ? entry.plan.install.preconditions ?? null : null,
  }));
  return {
    contract: TOOLS_CONTRACT,
    lane,
    stack,
    mode,
    compatibleMinorFloor: renderFloor(thisBuild().floor),
    summary: summarise(tools, assessed),
    tools,
    exitCode,
  };
}

// ── the human rendering ─────────────────────────────────────────────────────

const MARKS: Readonly<Record<ToolState, string>> = {
  "present-and-matching": "ok",
  "present-but-behind-pin": "BEHIND",
  "present-but-wrong-version": "WRONG",
  missing: "MISSING",
  "not-probed": "?",
};

/** Wide enough for the longest mark plus one clear space after it. */
const MARK_WIDTH = 9;
const LABEL_WIDTH = 15;

function labelled(label: string, value: string): string {
  return `${`${label}:`.padEnd(LABEL_WIDTH)}${value}`;
}

/**
 * What the `found` column says.
 *
 * FOUR ANSWERS, AND THREE OF THEM ARE NOT A VERSION. A probe that ran and
 * whose output no member could read a version out of is PRESENT and unknown --
 * not missing, and not fine -- and saying so is the difference between "install
 * this" and "look at what this printed". The `path-exists` member has no
 * version to report by construction, and a dry run looked at nothing.
 */
function foundColumn(row: ToolRow): string {
  if (row.found !== null) return row.found;
  if (row.state === "present-and-matching") return "present";
  if (row.state === "present-but-wrong-version") return "unknown";
  return "--";
}

function pinnedColumn(row: ToolRow): string {
  return row.versionFrom === "path-exists"
    ? `pinned ${row.pinned} (presence only)`
    : `pinned ${row.pinned}`;
}

/**
 * The way out of one row that does not pass, in the declaration's own terms.
 *
 * EVERY ARM NAMES A HUMAN ACTION. A row that nen can fix prints the exact
 * commands; a row nen will not fix prints why and what to do instead. The one
 * thing no arm does is stay silent: a tool a repository believes nen manages,
 * which nen quietly skips, is the failure this whole verb is written against.
 *
 * BOTH ARMS READ THE ROW, never the plan behind it -- `installCommand` and
 * `remedy` are the report's own two fields, and exactly one of them is non-null
 * on a row that needs a way out. That is what makes this table a RENDERING of
 * the `--json` document rather than a second opinion about the same run.
 */
function wayOut(row: ToolRow, mode: ToolsMode, indent: string): readonly string[] {
  if (row.installCommand !== null) {
    const head = `${indent}${mode === "dry-run" ? "would install" : "install"}: `;
    return row.installCommand.map((command, index): string =>
      index === 0 ? `${head}${command}` : `${" ".repeat(head.length)}${command}`,
    );
  }
  return row.remedy === null ? [] : [`${indent}${row.remedy}`];
}

/**
 * The human rendering, DERIVED FROM THE REPORT `--json` prints -- the same
 * object, not the same inputs.
 *
 * It used to take the assessed rows and re-derive every column, which is how
 * the two surfaces came apart: the table printed the pin, the way out, the
 * install transcript and the probe's own line, and the document carried none of
 * the four. A rendering that takes the value can only print what the value
 * says, so a field dropped from the document goes missing from the table too --
 * loudly, in a golden -- instead of quietly from one of them.
 */
export function renderToolsReport(report: ToolsReport): readonly string[] {
  const { lane, stack, mode, tools } = report;
  const lines: string[] = [];
  lines.push(
    labelled(
      "lane",
      lane === null
        ? "(none -- this declaration has no defaultLane, so no stack is named and no tested minimum is shown)"
        : `${lane}  (${stack ?? "no stack"})`,
    ),
  );
  lines.push(labelled("mode", mode));
  // THE FLOOR PRINTS BESIDE THE BINARY'S OWN VERSION, on every run: it is what
  // decides whether a `dependency.minimum` still holds, and a consumer reading
  // this table to answer "do I owe a repin" should not have to find a row to
  // learn the answer.
  lines.push(
    labelled(
      "compat floor",
      `${report.compatibleMinorFloor}  (the lowest dependency.minimum ${PROGRAM} ${VERSION} satisfies)`,
    ),
  );
  if (tools.length === 0) {
    lines.push(labelled("tools", "(none declared)"));
    return lines;
  }
  const nameWidth = tools.reduce((width, row): number => Math.max(width, row.name.length), 4);
  const foundWidth = tools.reduce((width, row): number => Math.max(width, foundColumn(row).length), 5);
  const pinWidth = tools.reduce((width, row): number => Math.max(width, pinnedColumn(row).length), 6);
  const indent = " ".repeat(2 + MARK_WIDTH + nameWidth + 2);
  for (const row of tools) {
    const pack = row.packMinimum === null ? "" : `  (tested minimum ${row.packMinimum})`;
    // THE BEHIND ROW NAMES THE REF ON ITS OWN LINE, beside the range it is
    // inside, so the one line a reader scans says both facts (zheref/nen#327).
    // GATED ON THE STATE, not on the comparison: a WRONG row that also happens
    // to be below the ref prints byte-for-byte what it printed before #327.
    const ref = row.state === "present-but-behind-pin" && row.pinnedRef !== null ? `  pinned_ref ${row.pinnedRef}` : "";
    lines.push(
      `  ${MARKS[row.state].padEnd(MARK_WIDTH)}${row.name.padEnd(nameWidth)}  ${foundColumn(row).padEnd(foundWidth)}  ${pinnedColumn(row).padEnd(pinWidth)}${ref}${pack}`.trimEnd(),
    );
    // A REF NEN COULD NOT COMPARE IS SAID, never left to read as "at the pin":
    // a branch or a SHA in `pinned_ref` is not a version, and an unperformed
    // comparison must not render as one that came back clean (#83).
    // SATISFIED ROWS ONLY: on a WRONG row the stronger finding is already
    // printed, and that row stays exactly as it read before #327.
    if (row.pinnedRef !== null && row.found !== null && row.satisfied === true && row.behindPinnedRef === null) {
      lines.push(
        `${indent}pinned_ref ${row.pinnedRef} is not a release tag ([v]X.Y.Z) ${PROGRAM} can compare, so whether this host is behind it was NOT checked.`,
      );
    }
    if (mode === "dry-run") lines.push(`${indent}would probe: ${row.probe}`);
    if (row.installPreconditions != null) lines.push(`${indent}preconditions: ${row.installPreconditions}`);
    // THE LINE THAT MAKES `unknown` ACTIONABLE. A row that says "present,
    // version unknown" and quotes nothing sends a reader to run the probe by
    // hand to see what nen saw.
    if (row.probeOutput !== null) lines.push(`${indent}printed: ${row.probeOutput}`);
    lines.push(...wayOut(row, mode, indent));
    for (const step of row.install?.steps ?? []) {
      lines.push(
        `${indent}ran: ${renderArgv(step)}  -- ${step.exitCode === null ? "did not start" : `exit ${step.exitCode} in ${step.durationMs}ms`}`,
      );
    }
    const failure = row.install?.failure ?? null;
    if (failure !== null) lines.push(`${indent}${failure}`);
  }
  lines.push(...stillMissing(report));
  return lines;
}

/**
 * THE FOOTER THAT EXPLAINS AN EXIT CODE, under `--install` and only there.
 *
 * `--install` exits 0 when everything nen COULD install now passes, even with
 * tools still absent that nen will never install -- the alternative makes the
 * install form permanently red on a machine nen can never fix. The cost of that
 * rule is a green exit beside a host that is not ready, and the answer to the
 * cost is to say so in a line rather than leave a reader to count rows: the
 * same number `summary.notInstallable` carries.
 */
function stillMissing(report: ToolsReport): readonly string[] {
  if (report.mode !== "install" || report.summary.notInstallable === 0) return [];
  const names = report.tools
    .filter((row): boolean => row.satisfied !== true && row.installCommand === null)
    .map((row): string => row.name);
  return [
    "",
    `note: ${names.length} declared tool${names.length === 1 ? " is" : "s are"} still missing or not the pinned version, and ${PROGRAM} installs ${names.length === 1 ? "it" : "none of them"} in this release (${names.join(", ")}). Each row above says what to do instead. This run's code reports only what ${PROGRAM} could install; the CHECK -- the same line without --install -- is what answers "is this host ready", and it exits 5.`,
  ];
}

/**
 * The sentence a caller reads when the check did not pass, with the two lines
 * that fix it.
 *
 * IT NAMES `--dry-run` FIRST. Everything this verb can do to a host is one flag
 * away, and the flag that shows the commands without running them is the one a
 * reader should meet first.
 */
export function renderAdvice(report: ToolsReport, invocation: string): readonly string[] {
  const failing = report.tools.filter((row): boolean => row.satisfied !== true);
  const fixable = failing.filter((row): boolean => row.installCommand !== null);
  const behind = behindAdvice(report);
  // `behindAdvice` names exit 7 only when this run's code IS 7.
  if (failing.length === 0) return behind;
  const head = `${failing.length} of ${report.tools.length} declared tool${report.tools.length === 1 ? " is" : "s are"} missing or not the pinned version.`;
  if (fixable.length === 0) {
    return [
      `${head} None of them has an installer nen runs in this release: each row above names what to do instead. nen never installs a toolchain on a repository's say-so.`,
      ...behind,
    ];
  }
  return [
    `${head} nen can install ${fixable.length} of them (${fixable.map((row): string => row.name).join(", ")}):`,
    `  ${invocation} --install --dry-run   # see the commands`,
    `  ${invocation} --install             # run them`,
    ...behind,
  ];
}

/**
 * THE ADVICE FOR EXIT 7, and the line appended to a 5 that also has one
 * (zheref/nen#327). It names each behind row, its version and its ref, and
 * sends the reader to the row's own way out -- `--install` is never offered
 * here, because nen does not install itself through this verb.
 */
function behindAdvice(report: ToolsReport): readonly string[] {
  const behind = report.tools.filter((row): boolean => row.state === "present-but-behind-pin");
  if (behind.length === 0) return [];
  const named = behind.map((row): string => `${row.name} ${row.found ?? "?"} < ${row.pinnedRef ?? "?"}`).join(", ");
  // THE CODE IS NAMED ONLY WHEN IT IS THE CODE: beside a 5, "exit 7 means
  // exactly that" would describe a code this run did not return.
  const code =
    report.exitCode === EXIT_BEHIND_PINNED_REF
      ? ` Exit ${EXIT_BEHIND_PINNED_REF} means exactly that:`
      : "";
  return [
    `${behind.length} declared tool${behind.length === 1 ? " satisfies its" : "s satisfy their"} minimum and ${behind.length === 1 ? "is" : "are"} behind the pinned ref (${named}).${code} Install the pinned ref -- the row above names the command. ${PROGRAM} shu tools never installs it.`,
  ];
}
