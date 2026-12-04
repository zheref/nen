// src/schema/contract.ts -- `nen/contract.json`: what a repository needs FROM
// nen, and what nen needs to know ABOUT the repository.
//
// ONE FILE, THREE INDEPENDENT BLOCKS, and the reason they share a file is that
// "everything nen-related lives under `nen/`" is only a rule if it is true:
//
//   * `dependency` -- the pin. Which nen version this repository requires, the
//     ref its bootstrap installs, how to probe the installed one. zheref/hatsu
//     already ships this object, near enough, at its repository root -- but
//     "near enough" is not "verbatim", and the difference is the migration:
//     hatsu's root `nen.contract.json` ALREADY HAS a top-level `dependency`
//     key, with `bootstrap`, `install_paths`, `halt`, `no_improvised_fallback`
//     and `no_jq` sitting BESIDE it rather than inside it, and writes
//     `version_probe` as the string "nen --version". Moving that file here
//     unchanged is refused at `dependency.version_probe` (argv is a list here)
//     and then at `dependency.bootstrap` (absent, because it is a sibling).
//     The move is: keep the `dependency` key, pull `bootstrap` and its fellow
//     siblings INSIDE it -- where they are preserved verbatim as unknown keys
//     -- and write the probe as ["nen", "--version"].
//   * `project` -- the stack declaration. Lanes, per-lane verbs, the host
//     toolchain, preconditions nen ASSERTS and never performs.
//   * `mechanical` -- the conflict set (zheref/nen#326): which paths are
//     version manifests, which is the changelog, which trees are generated
//     mirrors and the argv that regenerates each. Read by `nen wc catch-up`,
//     only on a conflict, to classify each conflicted path; it spawns none of
//     it, printing the regenerate argv for the caller to run.
//
// ALL THREE BLOCKS ARE OPTIONAL AND INDEPENDENT. A plugin repository carries
// `dependency` alone; a product repository that pins no nen version carries
// `project` alone; any of the three alone is a readable file. A verb that needs
// a block it does not find refuses by name -- that refusal belongs to the verb,
// not to this loader.
//
// WHO READS WHICH. `project` is read by the `shu` verbs, `repo classify` and
// `scaffold`; `mechanical` by `wc catch-up`. nen never re-pins itself from
// `dependency` (zheref/nen#108) -- it never fetches a bootstrap, never compares
// its own version against the block, never exits on it. That stays the
// consumer's warm-up job, reading the file's literal values directly.
//
// A FILE WITH NONE OF THE THREE IS REFUSED, and that is a decision rather than an
// oversight. "Every block is optional" makes an EMPTY object formally legal and
// operationally useless -- no verb can ever read it -- while the shape that
// produces one in practice is a migration typo: a consumer moving a root
// contract here and forgetting to wrap the object in `dependency`, whose every
// key then lands at the top level, gets preserved as an unknown key, and
// validates silently. Refusing costs a repository nothing (delete the file, or
// add a block) and catches the one mistake that would otherwise ship a contract
// nen reads as blank.
//
// THIS GUARD IS NOT THE ONE THAT CATCHES HATSU. A document that already carries
// a `dependency` key sails past it and is caught, loudly and by pointer, inside
// the block instead -- which is the better refusal of the two, because it names
// the field. The empty-block guard is for the shape with no `dependency` key at
// all; both refusals exist because a contract nen cannot read is worse than no
// contract, whichever way it got that way.
//
// UNKNOWN KEYS ARE PRESERVED, NEVER REJECTED. `dependency` carries prose keys
// (`authority`, `zero_major_caveat`, `install_paths`, `halt`, `no_jq`) that are
// the consumer's own contract with its own agents; `verbs` carries whatever
// verbs an ecosystem already uses (`analyze`, `publish`, `codegen`, `tokens`,
// `storybook`, ...). A loader that rejected them would make this file nen's
// rather than the repository's. Every block therefore also carries its `raw`
// record, exactly as the file states it.
//
// A `$`-PREFIXED KEY IS METADATA (`$schema`, `$comment`), read by nobody and
// preserved by `raw` -- the same convention every loader in this family follows.

import {
  describeValue,
  optionalString,
  requireArray,
  requireRecord,
  requireString,
  SchemaError,
} from "./errors.js";
import { exactPathProblem } from "../report/patterns.js";
import { matchesGlob } from "../shu/evidence/glob.js";
import { CAPTURE_DIRECTORY } from "../shu/coverage/capture.js";
import { catastrophicShape } from "./pattern.js";
import { posix } from "node:path";
import { CONTRACT_FILE, readSchemaFile, type SchemaLocation } from "./source.js";
import { refuseDuplicateKeyWithin } from "./gates.js";

// ── the closed sets ─────────────────────────────────────────────────────────

/**
 * How `nen shu tools` will read a version out of a probe's output.
 *
 * DELIBERATELY NOT A REGEX. A caller-supplied regular expression is a
 * caller-supplied program: it is a ReDoS surface (the one ../schema/pattern.ts
 * exists to guard), and this family's whole discipline is that data stays data.
 * A declaration picks one of these four; an unknown value is refused here,
 * naming all four, rather than silently reading no version at all.
 */
export const VERSION_FROM = [
  "first-semver-on-stdout",
  "first-semver-on-stderr",
  "whole-line-stdout",
  "path-exists",
] as const;

export type VersionFrom = (typeof VERSION_FROM)[number];

/**
 * The installers nen implements, plus `verify-only` for every tool nen probes
 * and reports but will not install on someone's behalf.
 *
 * CLOSED, because an unknown id is a declaration asking for an install that
 * will never happen -- and a tool a repository believes nen manages, which nen
 * silently skips, is the failure mode this whole family is written against.
 */
export const INSTALLERS = [
  "verify-only",
  "corepack",
  "gem",
  "gem-user",
  "wrapper",
  "npx",
  "sdkmanager",
  "dotnet-install",
  "winget",
] as const;

export type Installer = (typeof INSTALLERS)[number];

/**
 * How `nen shu evidence` gets a changed snapshot in front of a human once it
 * has found one, in the repository's own words -- CLOSED for the same reason
 * `VERSION_FROM` is: an unknown mechanism is a declaration nothing downstream
 * has been built to honour, and refusing it here, by name, beats a skill
 * discovering that three steps further on.
 *
 *   * `public-mirror`  -- the KroApple convention (`ci_scripts/pr_screenshots.sh`):
 *     this repository is private, so the PNGs are pushed to a public sibling
 *     and referenced by a SHA-pinned raw URL. `nen shu evidence` never pushes
 *     anything itself -- it reports the rows a mirroring step would need.
 *   * `files-changed`  -- the repository is already public (or the images are
 *     not meant to render inline at all): the changed-file list IS the
 *     evidence, with no host to push to.
 *   * `embedded`       -- the PNGs are small enough to carry as data URIs
 *     directly in a generated report, with no external host at all.
 */
export const EVIDENCE_MECHANISMS = ["public-mirror", "files-changed", "embedded"] as const;

export type EvidenceMechanism = (typeof EVIDENCE_MECHANISMS)[number];

/**
 * What a `port` precondition says about the port -- CLOSED, and REQUIRED on
 * every row of that kind.
 *
 * THERE IS NO DEFAULT DIRECTION, and that is why this is a declared field
 * rather than an inference. Both facts are preconditions of real builds: an
 * end-to-end suite needs the app's server ALREADY LISTENING, and a dev server
 * needs its port FREE or it will not bind. Guessing which one a declaration
 * meant would let nen refuse a machine that is in exactly the state the
 * repository asked for.
 */
export const PORT_EXPECTATIONS = ["listening", "free"] as const;

export type PortExpectation = (typeof PORT_EXPECTATIONS)[number];

/** The highest port number there is. A declaration outside 1..this is refused. */
const MAX_PORT = 65_535;

// ── the two blocks ──────────────────────────────────────────────────────────

export interface BootstrapPin {
  /** Where the bootstrap script is fetched from. */
  readonly url: string;
  /** Where that same script lives inside nen's own source tree. */
  readonly scriptPathInSource: string;
  /** The object exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface DependencyBlock {
  /**
   * `MAJOR.MINOR`. This loader reads the string and interprets none of it.
   *
   * WHAT RANGE IT STANDS FOR IS `../shu/toolchain.ts`'s ANSWER, and no longer
   * the declaration's prose alone: at major zero the range's top depends on
   * the reading build's own `COMPATIBLE_MINOR_FLOOR` (`docs/USAGE.md`, "The
   * `0.x` rule, and the compatibility floor"). The declaration's
   * `minimum_semantics` / `zero_major_caveat` prose is preserved verbatim and
   * printed as the row's `why`, where it belongs -- as the repository's own
   * account of its pin, never as the rule nen applies.
   */
  readonly minimum: string;
  /** The ref the bootstrap installs when the contract is unsatisfied. */
  readonly pinnedRef: string;
  /** Argv, never a string -- a string form is one `sh -c` away from a shell. */
  readonly versionProbe: readonly string[];
  readonly bootstrap: BootstrapPin;
  readonly name: string | null;
  readonly source: string | null;
  readonly repository: string | null;
  /** The block exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface Lane {
  /** Optional repository-relative changed-file selectors; absent means undeclared. */
  readonly paths?: readonly string[];
  readonly name: string;
  readonly stack: string;
  /** Repo-relative working directory for every verb in this lane. */
  readonly cwd: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * `stall` -- what nen does about a step that stops making progress, in the
 * repository's own words.
 *
 * NEN NEVER KNOWS WHAT TO KILL, AND THIS BLOCK IS WHY IT DOES NOT HAVE TO.
 * Some toolchains hang: a compiler process wedges, the build stops emitting
 * anything and never finishes, and the fix is to kill the wedged GRANDCHILD and
 * let the build respawn it. Which process that is, and how it is named, is
 * knowledge about a toolchain -- exactly the knowledge ../shu/run.ts and
 * ../shu/render.ts are forbidden to carry. So the repository declares the
 * remedy as an ordinary argv (`onStall`), nen runs it through the same seam
 * every other declared step goes through, and nen's own contribution is the two
 * numbers that decide WHEN.
 *
 * BOTH BUDGETS, NEVER ONE, and that is the whole discipline of the thing: a
 * guard that acted on silence alone would fire at a healthy build that
 * legitimately went quiet early on. `elapsedMs` is how long the step has been
 * running; `quietMs` is how long it has produced no output; the remedy runs only
 * once BOTH are past. Both are required and both are positive integers -- a
 * default for either would be nen deciding what "too long" means for somebody
 * else's build.
 *
 * `maxStrikes` IS HOW MANY TIMES THE REMEDY MAY RUN, defaulting to 2, because a
 * guard with no ceiling is a loop. Nen never kills the child it started, at any
 * strike count: see ../shu/run.ts.
 */
export interface StallGuard {
  readonly elapsedMs: number;
  readonly quietMs: number;
  /** The repository's own remedy. Argv, never a string: there is no shell. */
  readonly onStall: { readonly exe: string; readonly argv: readonly string[] };
  readonly maxStrikes: number;
  readonly raw: Readonly<Record<string, unknown>>;
}

/** One step of a `steps` invocation, with its own optional stall guard. */
export interface InvocationStep {
  readonly exe: string;
  readonly argv: readonly string[];
  /** This step's own guard, or null -- the invocation's applies otherwise. */
  readonly stall: StallGuard | null;
  /**
   * Where this step's stdout goes, or null.
   *
   * `stdoutTo` IS THE ANSWER TO A SHELL THIS FAMILY DOES NOT HAVE. There is no
   * `sh -c` anywhere on this path -- an argv is a list, always -- so a tool that
   * PRINTS the thing nen needs to read had, until this key, nowhere to put it:
   * the bundled Apple profile's own coverage row extracts a JSON report to
   * stdout, and `nen shu coverage` parses a FILE. A declaration naming
   * `stdoutTo` says "write this step's stdout there", and nen writes the bytes
   * itself. No shell, no redirection operator, no second process: the seam
   * already captures the child's stdout, and this is where those bytes land.
   *
   * `null` IS THE ORDINARY CASE and means what it always meant -- the step's
   * output is relayed to the terminal as it finishes.
   */
  readonly stdoutTo: string | null;
}

/**
 * `project.verbs.<lane>.test.select` -- the lane's ONE focused-test
 * declaration, and the argv a concrete selection expands into
 * (zheref/nen#207).
 *
 * IT IS A SECOND COMMAND, NOT A FILTER ON THE FIRST. The regression row is the
 * suite aka runs -- routinely instrumented for coverage and writing the
 * capture mukai later measures -- and a focused run that inherited its argv
 * would inherit both. So the focused form states its OWN program and base
 * argv, its own `stdoutTo`, `artifacts` and `env`, and nothing of the
 * regression row reaches it: coverage is on only where this block says so, and
 * the loader refuses a focused path that would land on the regression row's
 * own outputs or on the capture directory.
 *
 * NEN KNOWS NO RUNNER'S SELECTION SYNTAX. `each` is the repository's template
 * for ONE identifier -- `["-only-testing:{id}"]` for an xcodebuild-shaped
 * runner, `["{id}"]` for a vitest-shaped one, `["--tests", "{id}"]` for a
 * Gradle-shaped one -- and nen's only act is to substitute `{id}` and append
 * the expansions after `argv`, in the order the caller named them. `pattern` is
 * the repository's own grammar for an identifier, matched against the WHOLE
 * identifier, because what a well-formed test id looks like is knowledge about
 * a runner and nen carries none.
 */
export interface TestSelection {
  readonly exe: string;
  /** The focused base argv. `each`'s expansions are appended after it. */
  readonly argv: readonly string[];
  /** The per-identifier template; every `{id}` in it is the identifier. */
  readonly each: readonly string[];
  /** The repository's identifier grammar, as written (nen anchors it). */
  readonly pattern: string;
  /** Repo-relative file the focused run's stdout is written to, or null. */
  readonly stdoutTo: string | null;
  /**
   * The focused run's results file and its format -- REQUIRED (zheref/nen#207,
   * the maintainer's ruling on the 2026-09-27 acceptance criterion). A runner
   * that matched nothing exits 0 and prints "Executed 0 tests"; nen reads this
   * file after the run and refuses a selection that executed no test, so a
   * typed-from-memory identifier can never read as a pass.
   */
  readonly results: SelectionResults;
  readonly why: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

/** `select.results`: where the focused run's results land, in which format. */
export interface SelectionResults {
  /** Repo-relative file (or, for `junit`, a directory of XML). */
  readonly path: string;
  /** One of SELECT_RESULT_FORMATS -- the formats `nen shu test-report` reads. */
  readonly format: SelectResultFormat;
}

/**
 * The results formats a focused selection may declare: EXACTLY the ids
 * ../shu/test-report/parse.ts's FORMATS carry. Stated here rather than imported
 * so this loader does not pull every parser in; ../shu/select.test.ts pins the
 * two lists equal, so they cannot drift apart silently.
 */
export const SELECT_RESULT_FORMATS = ["junit", "assertion-results", "xcresult-summary"] as const;

export type SelectResultFormat = (typeof SELECT_RESULT_FORMATS)[number];

export type Invocation =
  | {
      readonly kind: "command";
      readonly exe: string;
      readonly argv: readonly string[];
      readonly stall: StallGuard | null;
      /** Repo-relative file this invocation's stdout is written to, or null. */
      readonly stdoutTo: string | null;
      readonly why: string | null;
      /** The focused form (`test` only), or absent. */
      readonly select?: TestSelection;
      readonly raw: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "steps";
      readonly steps: readonly InvocationStep[];
      /** The guard every step of this invocation runs under, or null. */
      readonly stall: StallGuard | null;
      readonly why: string | null;
      /** The focused form (`test` only), or absent. */
      readonly select?: TestSelection;
      readonly raw: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "unsupported";
      /** The repository's own sentence saying why. Never nen's. */
      readonly reason: string;
      readonly raw: Readonly<Record<string, unknown>>;
    };

export interface ToolchainEntry {
  readonly tool: string;
  /** The pin. Required: nen never installs "latest". */
  readonly version: string;
  readonly probe: readonly string[];
  readonly versionFrom: VersionFrom;
  readonly installer: Installer;
  readonly why: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface Precondition {
  /** The repository's own word for what is being asserted. Not a closed set. */
  readonly kind: string;
  /** A path, a port NUMBER, or an argv list -- whichever the kind means. */
  readonly value: string | number | readonly string[];
  /**
   * Which way round a `port` row is asserted, or null on every other kind.
   *
   * IT LIVES ON THE ROW RATHER THAN IN THE KIND (`port-free`, `port-listening`)
   * so that one kind reads one value: a reader asking "which port" finds
   * `value` whichever direction the row wanted, and a later kind that needs a
   * direction of its own has a field to use rather than a naming convention to
   * copy.
   */
  readonly expect: PortExpectation | null;
  readonly why: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * One DEPLOY DESTINATION, by the name `--target` takes.
 *
 * WHY THIS IS THE SMALLEST SHAPE, AND WHY IT IS NOT AN INVOCATION. The command
 * a deploy runs lives where every other verb's command lives --
 * `project.verbs.<lane>.deploy` -- and this map says WHERE that command sends
 * it. A second invocation here would be a second place a deploy argv can come
 * from, and a lane row that is silently ignored for one target and honoured for
 * another is the failure mode this family least wants: the one verb whose blast
 * radius is other people's users must have exactly one command, in one place,
 * that a reader can find.
 *
 * So a target contributes three things and nothing else:
 *
 *   * `args` -- appended to the lane's declared `deploy` argv, in order. This
 *     is the whole of what "which destination" means on a command line for the
 *     shapes the inventory found (a `--prod` flag; a branch name), and it is
 *     APPEND-ONLY because nen composes nothing it cannot print: the resolved
 *     argv is one concatenation a `--dry-run` shows in full. A row with more
 *     than one step plus a target that appends is refused at the executor
 *     rather than resolved here -- "which step reaches the destination" is a
 *     guess, and nen does not make one.
 *   * `requiresEnv` -- variable NAMES this destination needs SET. nen asserts
 *     them exactly as it asserts a `preconditions` entry of kind `env`: the
 *     name is checked, the VALUE is never read, compared, logged or printed.
 *     A credential belongs in the environment; a declaration that carried one
 *     would put it in git.
 *   * `unsupported` -- the destination that has no command line at all. Two of
 *     the seven repositories the inventory read deploy through a hosting
 *     provider's git integration or a CI action, and the honest rendering of
 *     that is a sentence, not an invented command. It refuses at exit 4 with
 *     the repository's own words, exactly as an `unsupported` verb row does.
 */
export interface DeployTarget {
  readonly name: string;
  /** Appended to the lane's declared `deploy` argv, in order. Never an exe. */
  readonly args: readonly string[];
  /** Variable NAMES that must be SET. Values are never read or printed. */
  readonly requiresEnv: readonly string[];
  /** This destination has no command line at all, in the repo's own words. */
  readonly unsupported: string | null;
  readonly why: string | null;
  /**
   * `nonProduction` -- the repository's own MACHINE-READABLE word that this
   * destination reaches no production user (zheref/nen#300, Feitan F2).
   * `false` unless stated `true`: absent is "not marked", never "probably
   * fine". Nothing in `nen shu deploy` reads it; `nen schema check` refuses a
   * `deploy.defaultTarget` naming a target without it, and `nen shu detect`
   * proposes a default only for a target that carries it. A `why` that READS
   * non-production is prose, and prose is not a gate.
   */
  readonly nonProduction: boolean;
  /** The entry exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * `project.evidence` -- what `nen shu evidence` filters a changed-file set
 * against, and how a later step gets one of the survivors in front of a human.
 *
 * A PROJECT-LEVEL BLOCK, NOT A PER-LANE ONE, on the same reasoning `targets`
 * already carries: a snapshot test suite is not scoped to a lane's own build
 * the way `verbs` and `preconditions` are, and a repository whose iOS lane and
 * Android lane both record snapshots wants one glob set matched against the
 * WHOLE diff, not two lanes each asking half the question.
 */
export interface EvidenceBlock {
  /**
   * The glob patterns a changed path is matched against (`*`, `**`, `?` --
   * ../shu/evidence/glob.ts). REQUIRED, and non-empty: a block that named no
   * glob would match nothing on every run and report an always-empty result,
   * which is a repository that meant to declare evidence and typed nothing --
   * refused rather than let stand as an evidence gate that is quietly always
   * satisfied.
   */
  readonly globs: readonly string[];
  readonly mechanism: EvidenceMechanism;
  /**
   * The template a later, mirroring step renders `{suite}` and `{scene}`
   * into to name one surviving row -- the KroApple convention's own
   * `scene_of()` returns exactly this, joined. `nen shu evidence` itself
   * reports `suite` and `scene` SEPARATELY (its `rows[]` shape), so this
   * template is read by nobody in THIS release; it is validated and carried
   * on `raw` for the mirroring step this design defers.
   */
  readonly scene: string;
  /** The suffix stripped off an ancestor directory's name to name a suite. */
  readonly suiteSuffix: string;
  /** The block exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * The two verbs a launch target may hang off. CLOSED, and the same list
 * ../shu/render.ts's `LAUNCH_VERBS` re-exports for the executor.
 *
 * A launch target says "start THIS lane's long-running verb, on THIS device,
 * and then do these things". The only two long-running verbs are `dev` and
 * `run` (../shu/run.ts's `INTERACTIVE_VERBS`), and a target naming any other
 * one is a declaration nen could honour only by inventing what "launch a lint"
 * would mean. Refused here, by pointer, naming both.
 */
export const LAUNCH_VERBS = ["dev", "run"] as const;

export type LaunchVerb = (typeof LAUNCH_VERBS)[number];

/**
 * The DEVICE a launch target puts the build on, and how nen finds its id.
 *
 * `name` IS THE WHOLE MATCH, and it is the repository's own string: the name a
 * developer reads in their own device list. Nen never guesses a device, so
 * there is no "the only one connected" fallback and no prefix matching -- a
 * name the probe's output does not carry is a refusal listing what the probe
 * DID see, which is the one answer a reader can act on.
 *
 * `resolve` IS AN ORDINARY DECLARED STEP -- `{exe, argv}`, spawned through the
 * same seam every other step goes through. Nen does not know what a device
 * probe is called on any platform, and ../shu/purity.test.ts is what keeps
 * that true: the probe is the repository's argv, never nen's.
 *
 * `kind` IS THE REPOSITORY'S OWN WORD and is not a closed set, with exactly one
 * value nen reads: `simulator`. A simulated device has no id to look up -- its
 * NAME is how the toolchain addresses it -- so `{"name": "...", "kind":
 * "simulator"}` with no probe resolves to the name itself and spawns nothing.
 * Every other kind without a probe is refused: nen will not invent an id.
 *
 * `readyWhen` IS THE DIFFERENCE BETWEEN PRESENT AND READY. See DeviceReadiness.
 */
export interface LaunchDevice {
  readonly name: string;
  /** The repository's own word. `simulator` is the one value nen reads. */
  readonly kind: string | null;
  /** The declared probe whose output carries the id, or null. */
  readonly resolve: { readonly exe: string; readonly argv: readonly string[] } | null;
  /** A declared record boundary and fields for the probe's output. */
  readonly extract: DeviceExtraction | null;
  /** Which of the probe's own states count as ready, or null for "any". */
  readonly readyWhen: DeviceReadiness | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export type DeviceExtraction =
  | {
      readonly format: "json";
      readonly records: string;
      readonly name: readonly string[];
      readonly identifier: readonly string[];
      readonly readiness: readonly string[];
      readonly raw: Readonly<Record<string, unknown>>;
    }
  | {
      readonly format: "text";
      readonly name: number;
      readonly identifier: number;
      readonly readiness: number | null;
      readonly raw: Readonly<Record<string, unknown>>;
    };

/**
 * WHICH OF A PROBE'S OWN STATES COUNT AS READY -- the one fact a name match
 * cannot carry, and the one that decides whether every later step addresses a
 * device that will answer it.
 *
 * A DEVICE LIST IS NOT A LIST OF USABLE DEVICES. The same row that says a
 * handset is attached also says whether the pairing prompt on its screen has
 * been accepted, whether it is locked, whether it is still booting. Matching the
 * NAME answers "is it plugged in"; the state beside the name answers "will it
 * take a build". Without this key nen read the first and reported it as the
 * second, so a launch resolved an id, printed exit 0 at the probe, and every
 * command after it failed against a device that was never going to answer.
 *
 * TWO SHAPES, BECAUSE A PROBE'S OUTPUT IS ONE OF TWO SHAPES (../shu/launch.ts):
 *
 *   * `{"field": <n>, "in": [...]}` for a probe that prints LINES. `field` is a
 *     whitespace-separated position on the device's own row, counted FROM ONE
 *     the way every column-oriented tool on a terminal counts them -- field 1 is
 *     the first token, which on the ordinary two-column device listing is the
 *     name itself and on a wider one is whatever the row leads with.
 *   * `{"path": "<key>", "in": [...]}` for a probe that prints JSON. `path` is
 *     read off the object whose own `name` matched, dotted for a nested one
 *     (`connection.state`), and -- exactly as the ID is -- off an enclosing
 *     object when the matched one does not carry it, because the shape the
 *     larger toolchains print puts the name in one sub-object and the state in
 *     its sibling.
 *
 * EXACTLY ONE OF THE TWO for legacy discovery, and `in` is required beside it: a rule naming both
 * positions would have nen choose which to read from a document it has not seen
 * yet, and a rule naming neither, or accepting nothing, is a key with no effect
 * dressed as a safety check. When `device.extract.readiness` names the position,
 * both selectors are absent and this object carries only `in`; either selector
 * beside extraction is refused so two authorities cannot disagree. All shape
 * refusals are at LOAD, by pointer.
 *
 * THE VALUES ARE COMPARED AS STRINGS, verbatim -- no case fold, no trimming
 * beyond the whitespace split -- for `device.name`'s reason: the state words are
 * the probe's own vocabulary, and nen deciding that two spellings mean the same
 * thing is nen guessing about somebody else's device. A JSON `true` or `3` at
 * the named path is rendered and compared as `"true"` and `"3"`, so a boolean
 * readiness flag is declarable without a second shape.
 */
export interface DeviceReadiness {
  /** A whitespace-separated position on the matched line, counted from 1. */
  readonly field: number | null;
  /** A dotted key path read off the matched JSON object. */
  readonly path: string | null;
  /** The states that count as ready. Non-empty; compared as whole strings. */
  readonly in: readonly string[];
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * One LAUNCH TARGET, by the name `nen shu dev|run --target` takes.
 *
 * WHY THIS IS A SEPARATE BLOCK FROM `targets`. A deploy target says WHERE a
 * build goes; a launch target says WHICH DEVICE a local run lands on, and what
 * has to happen once the build exists to get it there. They share neither
 * their keys nor their verbs, and folding them into one map would mean
 * `--target production` on `dev` resolving to something -- a destination on a
 * verb that sends nothing. Two blocks, two vocabularies, and a `--target` that
 * names the wrong one is refused listing the right one.
 *
 * WHAT A TARGET CONTRIBUTES, AND NOTHING ELSE:
 *
 *   * `verb` -- which of the two long-running verbs this target launches
 *     through. REQUIRED, because `dev` and `run` are different builds (debug
 *     against production) and a target that did not say which would leave nen
 *     guessing what the developer is holding.
 *   * `lane` -- which lane that verb is read from, when it is not the one the
 *     invocation already resolved. OPTIONAL, and absent means the lane
 *     `--lane` named or, with no flag, `project.defaultLane`. It exists because
 *     A DEVICE BUILD IS ROUTINELY A DIFFERENT LANE FROM THE ONE A DEVELOPER
 *     ITERATES IN: the simulator build and the device-destination build are two
 *     declared rows with two argvs and two artifact sets, and a launch target
 *     that could not say which lane it belongs to would install whatever the
 *     default lane happened to produce. Refused here when it names no declared
 *     lane, by pointer -- the same rule `project.defaultLane` gets.
 *   * `args` -- appended to that verb's declared argv, in order, exactly as a
 *     deploy target's `args` are, and refused on a multi-step row for the same
 *     reason: which step reaches the device is not nen's guess.
 *   * `artifact` -- the repo-relative path `{artifact}` stands for, INSTEAD OF
 *     the first entry of the verb's own `artifacts`. OPTIONAL, and absent
 *     leaves that rule exactly as it was. It exists because "the first
 *     artifact" is the right answer for the thing a lane BUILDS and the wrong
 *     one for the thing a device INSTALLS -- a build routinely produces both,
 *     in that order -- and the alternative is writing the path literally into
 *     every after-step, where it stops being a fact the declaration states
 *     once. It is a path, so it is refused outside the tree (../shu/run.ts's
 *     `insideRepo`, which is where a repository root exists to compare it
 *     against), and the shape refusals -- a non-string, an empty string -- are
 *     here.
 *   * `device` -- the device, and how to find its id. See LaunchDevice.
 *   * `after` -- the steps that run once the verb exits, each an ordinary
 *     `{exe, argv}` in which `{device.id}` and `{artifact}` are substituted.
 *     They are the repository's own commands: nen knows no install command and
 *     no launch command for any platform.
 *   * `unsupported` -- this target has no command line at all, in the
 *     repository's own sentence, answered at exit 4 exactly as an unsupported
 *     verb row is.
 */
export interface LaunchTarget {
  readonly name: string;
  /** Which long-running verb this target launches through. */
  readonly verb: LaunchVerb | null;
  /**
   * The lane that verb is read from, or null for "the one already resolved".
   * A declared lane, always -- `parseLaunch` refuses one that is not.
   */
  readonly lane: string | null;
  /** Appended to that verb's declared argv, in order. Never an exe. */
  readonly args: readonly string[];
  /**
   * What `{artifact}` stands for, repo-relative, or null for the verb's own
   * first `artifacts` entry.
   */
  readonly artifact: string | null;
  readonly device: LaunchDevice | null;
  /** Steps run after the verb exits. `{device.id}`/`{artifact}` substituted. */
  readonly after: readonly { readonly exe: string; readonly argv: readonly string[] }[];
  /** This target has no command line at all, in the repo's own words. */
  readonly unsupported: string | null;
  readonly why: string | null;
  /** The entry exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/** What the repository says it IS, when its stacks cannot tell (`nen repo classify`). */
export type DeclaredRepoKind = "product" | "process" | "library";
export const DECLARED_REPO_KINDS: readonly DeclaredRepoKind[] = ["product", "process", "library"];

export interface ProjectBlock {
  /** The review stack recorded for this repo, for cross-checking the registry. */
  readonly scenario: string | null;
  /**
   * `project.kind`, when declared: product, process (plugins, machinery) or
   * library (reusable code shared across repositories, any stack). Absent
   * means classify derives it from the lanes' stacks, which can never say
   * "library" -- a library is the repository's word, not its stack's.
   */
  readonly kind?: DeclaredRepoKind | null;
  readonly lanes: Readonly<Record<string, Lane>>;
  /** `null` is legal and means `--lane` is required. */
  readonly defaultLane: string | null;
  readonly verbs: Readonly<Record<string, Readonly<Record<string, Invocation>>>>;
  readonly toolchain: Readonly<Record<string, ToolchainEntry>>;
  readonly preconditions: Readonly<Record<string, readonly Precondition[]>>;
  /** Shapes nen does not yet read, preserved verbatim. */
  readonly profiles: Readonly<Record<string, unknown>>;
  /** The deploy destinations `--target` names. No default, ever. */
  readonly targets: Readonly<Record<string, DeployTarget>>;
  /**
   * The launch targets `dev`/`run`'s own `--target` names. No default, ever --
   * and, unlike `deploy`'s, no REQUIREMENT either: `nen shu dev` with no
   * `--target` runs the lane's declared `dev` exactly as it always has. An
   * empty map is the ordinary state of a repository that has not declared any.
   */
  readonly launch: Readonly<Record<string, LaunchTarget>>;
  /** Per-verb allowlist of `process.platform` values; `*` means every verb. */
  readonly hosts: Readonly<Record<string, readonly string[]>>;
  /** `nen shu evidence`'s glob/mechanism declaration. `null` when absent. */
  readonly evidence: EvidenceBlock | null;
  /** The block exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * One declared generated tree: the paths it covers and the command that
 * regenerates it, as `nen wc catch-up` prints it (zheref/nen#326).
 */
export interface MechanicalMirror {
  /** Repo-relative globs (`*`, `**`, `?`) -- every path under them is generated. */
  readonly paths: readonly string[];
  /** The argv that regenerates them. PRINTED by `wc catch-up`, never spawned by it. */
  readonly regenerate: readonly string[];
  /** The entry exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * `mechanical` -- the conflict shapes a catch-up meets on every parallel
 * release and that are never a judgement about the code: the version
 * manifests, the changelog, the generated mirrors (zheref/nen#326).
 */
export interface MechanicalBlock {
  /** Globs of the files that carry the version (plugin manifests, package.json). */
  readonly manifests: readonly string[];
  /** Globs of the changelog file(s). */
  readonly changelog: readonly string[];
  /** The generated trees, each with its regenerate command. */
  readonly mirrors: readonly MechanicalMirror[];
  /** The block exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface RepositoryContract {
  /** Absolute path of the file this was read from. */
  readonly path: string;
  /**
   * Which of `nen/` and `schemas/` answered. Always `nen` for this file: the
   * contract has no legacy location, because no released nen ever read one.
   */
  readonly location: SchemaLocation;
  readonly schema: string | null;
  readonly dependency: DependencyBlock | null;
  readonly project: ProjectBlock | null;
  /** `wc catch-up`'s mechanical conflict set, or null when the file declares none. */
  readonly mechanical: MechanicalBlock | null;
  /**
   * The repository's canon precedence (HR-1): which source wins when two
   * disagree, first wins. `null` when the file declares none. nen validates
   * the list and never applies it -- deciding which text wins is the
   * repository's, the list is only its declaration.
   */
  readonly precedence: readonly PrecedenceSource[] | null;
  /**
   * The repository files that restate `precedence` in prose (zheref/nen#474),
   * each held by `nen schema check` to the array: null when none is declared.
   */
  readonly precedenceRestatedIn: readonly string[] | null;
  /** The document exactly as the file states it, every key preserved. */
  readonly raw: Readonly<Record<string, unknown>>;
}

// ── readers ─────────────────────────────────────────────────────────────────

// An argv list, with the two ways it is usually got wrong named separately: a
// string (the shell form this family refuses) and an empty list (a probe that
// runs nothing and reports no version).
//
// EXPORTED FOR THE PROFILES PACK (zheref/nen#111), and the three readers below
// -- `requireArgv`, `requireEnum` and `parseInvocation` -- are exported for the
// same one reason: the bundled pack states the SAME shapes this file validates,
// in a different file, and a second copy of these rules is a second set of rules.
// The pack's loader imports them rather than restating them, so a shape this
// loader tightens tightens there too. Nothing else changed: the callers inside
// this file are unaffected, and the pack passes its OWN path and pointers.
export function requireArgv(path: string, pointer: string, value: unknown): readonly string[] {
  if (typeof value === "string") {
    throw new SchemaError(
      path,
      pointer,
      `expected an argv ARRAY, got the string ${JSON.stringify(value)}. Argv is a list everywhere in this family -- ["nen", "--version"], not "nen --version" -- because a string form is one 'sh -c' away from a shell`,
    );
  }
  if (!Array.isArray(value)) {
    throw new SchemaError(
      path,
      pointer,
      `expected an argv array, got ${describeValue(value)}`,
    );
  }
  if (value.length === 0) {
    throw new SchemaError(path, pointer, "expected an argv array with at least the program name, got an empty array");
  }
  return value.map((item, index): string => requireString(path, `${pointer}[${index}]`, item));
}

/**
 * A path that would be read as a GLOB by something downstream, or as a step
 * OUTSIDE the tree. `stdoutTo` is refused for either at LOAD.
 *
 * WHY AT LOAD AND NOT AT THE WRITE. A `stdoutTo` of `../../etc/hosts` or of
 * `reports/*.json` is not a run that fails; it is a declaration that can never
 * be honoured, and the run that discovers it is the run that has already
 * spawned the tool whose output was going there. The two shapes checked here
 * are the two a reader cannot see:
 *
 *   * an ESCAPE -- an absolute path, or one with a `..` segment in it. This is
 *     the lexical half of ../repo/contain.ts's question, asked where there is
 *     no repository root to resolve against; ../shu/run.ts asks the REAL half
 *     (symlinks resolved) again before it writes, because a `nen/` symlinked
 *     out of the tree makes a perfectly innocent-looking path land elsewhere.
 *   * a GLOB -- `*`, `?` or a `[...]` class. nen expands nothing: the path is
 *     used verbatim, so `reports/*.json` would create a file with a literal
 *     asterisk in its name and every later reader would look for the expansion
 *     instead. `project.evidence.globs` is where a pattern belongs.
 */
const STDOUT_TO_GLOB = /[*?[\]]/;

/** An absolute path, in either family's spelling, plus the Windows drive form. */
const ABSOLUTE_PATH = /^(?:[\\/]|[A-Za-z]:)/;

/**
 * One `stdoutTo` value, checked. Exported for the profiles pack's own loader,
 * which states the same key in a different file: a second copy of this rule
 * would be a second rule.
 */
export function requireStdoutTo(path: string, pointer: string, value: unknown): string {
  const text = requireString(path, pointer, value);
  if (text.trim() === "") {
    throw new SchemaError(
      path,
      pointer,
      "is empty. It names the repo-relative FILE this step's stdout is written to; a step that wanted its output on the terminal states no 'stdoutTo' at all",
    );
  }
  if (ABSOLUTE_PATH.test(text)) {
    throw new SchemaError(
      path,
      pointer,
      `names '${text}', which is an ABSOLUTE path. Every path a declaration states is relative to the repository root, and nen will not write outside the tree '--repo' pointed it at -- least of all on a path a repository could change without the person running the verb seeing it`,
    );
  }
  if (text.split(/[\\/]/).includes("..")) {
    throw new SchemaError(
      path,
      pointer,
      `names '${text}', which climbs out of the repository with '..'. Every path a declaration states is relative to the repository root, and nen will not write outside the tree '--repo' pointed it at`,
    );
  }
  if (STDOUT_TO_GLOB.test(text)) {
    throw new SchemaError(
      path,
      pointer,
      `names '${text}', which carries a glob character ('*', '?' or a '[...]' class). nen expands nothing here: the path is used verbatim, so this would create one file with that character literally in its name and every later reader would go looking for the expansion. State the one file this step's stdout goes to`,
    );
  }
  return text;
}

export function requireEnum<T extends string>(
  path: string,
  pointer: string,
  value: unknown,
  allowed: readonly T[],
): T {
  const text = requireString(path, pointer, value);
  if (!(allowed as readonly string[]).includes(text)) {
    throw new SchemaError(
      path,
      pointer,
      `'${text}' is not one nen implements. It is one of a CLOSED set: ${allowed.join(", ")}`,
    );
  }
  return text as T;
}

/**
 * THE SHAPE A TOOL NAME MAY TAKE, and why a KEY is validated at all.
 *
 * Every other rule in this loader is about a value; this one is about a map
 * key, because this particular key does not stay in the file. `nen shu tools
 * --install` renders `<tool>@<version>` into the one argv it is allowed to
 * spawn, and `--only <name>` matches against it. A key of `--all` therefore
 * becomes an ARGUMENT to the installer rather than a package to prepare, and a
 * key carrying whitespace or an `@` splits into something the installer reads
 * as two things. There is no shell anywhere on that path -- an argv is a list,
 * always -- so this is not an injection into a command line; it is an injection
 * into the ARGUMENT LIST, which is the one nen builds itself.
 *
 * REFUSED AT LOAD, in the loader, rather than at the point of use. The pin
 * belongs to the declaration and so does its name, and a repository whose
 * `project.toolchain` cannot be acted on should hear so when the file is read
 * -- once, by pointer -- rather than from whichever verb happens to reach it
 * first. It is also the only way a name reaches the pack's loader under the
 * same rule: `nen shu detect` copies a pack entry into a proposed declaration,
 * and a name THIS loader would refuse would make that proposal unreadable by
 * the very program that wrote it.
 *
 * THE SHAPE IS npm's, WIDENED FOR CASE and NARROWED AT THE FIRST CHARACTER: an
 * optional `@scope/`, then a name of letters, digits, `.`, `_`, `~` and `-`
 * that may not START with `-`, `.` or `_`. That refuses a flag, a path
 * traversal, a bare `@`, a space and every shell metacharacter, and accepts
 * every real toolchain name in the bundled pack (`dotnet-sdk`, `expo-cli`,
 * `visual-studio`, `placeholder-jdk`) plus the scoped form a package manager
 * pins.
 */
const TOOL_NAME = /^(?:@[A-Za-z0-9~][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~][A-Za-z0-9._~-]*$/;

/**
 * What an environment variable NAME may be, and the one place the rule lives.
 *
 * IT IS A SHELL IDENTIFIER, WHICH IS WHAT `process.env` KEYS ACTUALLY ARE: a
 * letter or `_`, then letters, digits and `_`. Two blocks in this schema name
 * variables nen then asserts are SET -- `project.preconditions.<lane>[]` of
 * kind `env`, and `project.targets.<name>.requiresEnv` -- and neither has any
 * way to be satisfied by a name a shell could not export. `path=evil`,
 * `--flag`, `A B`, `1ABC` and `lower-case` are each a row that is guaranteed to
 * report FAIL for as long as the declaration says it, which is a refusal
 * disguised as a check: nen would tell a maintainer their environment is wrong
 * about a variable no environment could ever carry.
 *
 * SHARED WITH `nen scaffold init`, whose `--marker-env` asks the same question
 * of a name a FLAG states (../scaffold/command.ts). One rule, one regex: a
 * second copy is a second rule, and the two would drift the first time either
 * is widened.
 */
export const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** One environment variable NAME a declaration states, checked. */
function requireEnvName(path: string, pointer: string, name: string): string {
  if (ENV_VAR_NAME.test(name)) return name;
  throw new SchemaError(
    path,
    pointer,
    `'${name}' is not a name an environment variable can have. nen asserts that this NAME is set -- it never reads, compares or prints the value -- and a name outside a shell identifier ([A-Za-z_][A-Za-z0-9_]*) can never be set at all, so the row could only ever report FAIL. State the variable's name alone: not 'NAME=value', not a flag, not a path`,
  );
}

/**
 * One `toolchain` key, checked. Exported for the profiles pack's own loader,
 * which states the same block in a different file: a second copy of this rule
 * would be a second rule.
 */
export function requireToolName(path: string, block: string, name: string): string {
  if (TOOL_NAME.test(name)) return name;
  throw new SchemaError(
    path,
    `${block}.${name}`,
    `'${name}' is not a tool name nen can act on. A name becomes part of the argument list an installer is given ('<tool>@<version>'), so it is held to npm's package-name shape: an optional '@scope/', then letters, digits, '.', '_', '~' or '-', not starting with '-', '.' or '_'. A leading dash would be read as a FLAG by the program nen spawns, and whitespace or a second '@' splits one argument into something else`,
  );
}

function parseBootstrap(path: string, value: unknown): BootstrapPin {
  const raw = requireRecord(path, "dependency.bootstrap", value);
  return {
    url: requireString(path, "dependency.bootstrap.url", raw["url"]),
    scriptPathInSource: requireString(
      path,
      "dependency.bootstrap.script_path_in_source",
      raw["script_path_in_source"],
    ),
    raw,
  };
}

export function parseDependencyBlock(path: string, value: unknown): DependencyBlock {
  const raw = requireRecord(path, "dependency", value);
  return {
    minimum: requireString(path, "dependency.minimum", raw["minimum"]),
    pinnedRef: requireString(path, "dependency.pinned_ref", raw["pinned_ref"]),
    versionProbe: requireArgv(path, "dependency.version_probe", raw["version_probe"]),
    bootstrap: parseBootstrap(path, raw["bootstrap"]),
    name: optionalString(path, "dependency.name", raw["name"]),
    source: optionalString(path, "dependency.source", raw["source"]),
    repository: optionalString(path, "dependency.repository", raw["repository"]),
    raw,
  };
}

function lanePaths(path: string, pointer: string, value: unknown): readonly string[] {
  return requireArray(path, pointer, value).map((entry, index) => {
    const at = `${pointer}[${index}]`; const pattern = requireString(path, at, entry);
    if (!pattern.trim() || pattern.startsWith("/") || /^[A-Za-z]:/.test(pattern) || /[\\\x00-\x1f\x7f[\]{}!]/.test(pattern) || pattern.split("/").some(part => ["", ".", ".."].includes(part)) || pattern.split("/").some(part => part.includes("**") && part !== "**")) throw new SchemaError(path, at, "lane paths must be repository-relative globs using only *, ** (whole segment), and ?; no traversal, braces, brackets, negation or controls");
    return pattern;
  });
}

function parseLanes(path: string, value: unknown): Record<string, Lane> {
  const record = requireRecord(path, "project.lanes", value);
  const lanes: Record<string, Lane> = Object.create(null) as Record<string, Lane>;
  for (const [name, entry] of Object.entries(record)) {
    if (name.startsWith("$")) continue;
    const pointer = `project.lanes.${name}`;
    const raw = requireRecord(path, pointer, entry);
    lanes[name] = {
      name,
      stack: requireString(path, `${pointer}.stack`, raw["stack"]),
      // Match stdoutTo's lexical boundary, including Windows paths on POSIX.
      cwd: requireStdoutTo(path, `${pointer}.cwd`, raw["cwd"]),
      ...(raw["paths"] === undefined ? {} : { paths: lanePaths(path, `${pointer}.paths`, raw["paths"]) }),
      raw,
    };
  }
  if (Object.keys(lanes).length === 0) {
    throw new SchemaError(
      path,
      "project.lanes",
      "declares no lane. A project block exists to say which lanes this repository has; an empty map says nothing any verb can run against",
    );
  }
  return lanes;
}

// A lane a block names must be a lane the block DECLARED. A `verbs` key or a
// `defaultLane` naming a lane that does not exist is a typo whose only symptom
// would otherwise be a verb that is silently unavailable -- the same class of
// hole as gates.json's approver naming an undeclared reviewer.
function requireDeclaredLane(
  path: string,
  pointer: string,
  lane: string,
  lanes: Readonly<Record<string, Lane>>,
): void {
  if (Object.prototype.hasOwnProperty.call(lanes, lane)) return;
  throw new SchemaError(
    path,
    pointer,
    `names lane '${lane}', which is not declared under project.lanes (declared: ${
      Object.keys(lanes).join(", ") || "(none)"
    })`,
  );
}

/** The keys a `stall` block reads. Everything else there is a near-miss risk. */
const STALL_KEYS: readonly string[] = ["elapsedMs", "quietMs", "onStall", "maxStrikes"];

/** How many times a declared remedy may run when the declaration says nothing. */
export const DEFAULT_MAX_STRIKES = 2;

/**
 * A positive whole number of milliseconds, or a refusal by pointer.
 *
 * ZERO IS REFUSED ALONG WITH THE NEGATIVES, and it is the one worth stating: a
 * `quietMs` of 0 is a guard that fires on the first tick of every build, and a
 * `elapsedMs` of 0 removes the half of the rule that tells a hung compile apart
 * from a quiet one. A budget that cannot mean what it says is a defect in the
 * declaration, not a number to round up.
 */
function requirePositiveInteger(
  path: string,
  pointer: string,
  value: unknown,
  unit: string,
  // THE SUBJECT IS THE CALLER'S, for `refuseNearMissKey`'s reason: the rule is
  // one rule, and a message about a "stall budget" read by somebody debugging a
  // device readiness rule names a block their file does not carry.
  subject = "A stall budget",
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new SchemaError(
      path,
      pointer,
      `expected a POSITIVE whole number of ${unit}, got ${describeValue(value)}. ${subject} nen could not act on -- zero, a fraction, a negative, a string -- is a declaration nen refuses rather than rounds`,
    );
  }
  return value;
}

/**
 * `stall`, wherever an invocation or one of its steps declares one.
 *
 * VALIDATED AT LOAD, BY POINTER, rather than where it is acted on: a budget
 * this loader let through is a budget nen would discover it could not read
 * halfway into somebody's build, with a child already running.
 */
export function parseStall(path: string, pointer: string, value: unknown): StallGuard | null {
  if (value === undefined || value === null) return null;
  const raw = requireRecord(path, pointer, value);
  refuseNearMissKey(
    path,
    pointer,
    raw,
    STALL_KEYS,
    "A stall guard",
    (meant): string => `the step would run with '${meant}' silently unset`,
  );
  return {
    elapsedMs: requirePositiveInteger(path, `${pointer}.elapsedMs`, raw["elapsedMs"], "milliseconds"),
    quietMs: requirePositiveInteger(path, `${pointer}.quietMs`, raw["quietMs"], "milliseconds"),
    // AN ARGV INVOCATION, EXACTLY LIKE EVERY OTHER DECLARED STEP -- `{exe,
    // argv}`, parsed by the same reader, so a remedy written as a string
    // ("pkill -9 …") is refused with the same sentence a verb's argv would get.
    // Nen has no shell to hand it to.
    onStall: parseStep(path, `${pointer}.onStall`, raw["onStall"]),
    maxStrikes:
      raw["maxStrikes"] === undefined || raw["maxStrikes"] === null
        ? DEFAULT_MAX_STRIKES
        : requirePositiveInteger(path, `${pointer}.maxStrikes`, raw["maxStrikes"], "runs"),
    raw,
  };
}

/** The one verb name a `stall` block is refused on at load: the tests row. */
export const UNTIMED_VERB = "test";

/**
 * A `stall` on the `test` row is refused at load -- tests are untimed
 * (zheref/nen#227).
 *
 * BY RULING, NOT BY MECHANISM: nen could watch a test run's output exactly as
 * it watches a build's, and the reason it will not is that a quiet test suite
 * is a suite that is thinking, and a remedy fired into it is nen deciding how
 * long somebody else's tests may take. Refused HERE, by pointer, rather than
 * at render time, so a declaration carrying one is told the moment the file
 * loads and never mid-run. Both spellings are caught -- the invocation's own
 * `stall` and one on any of its `steps[]` -- and the key is read off the raw
 * record because `parseInvocation` has not seen it yet.
 */
function refuseStallOnTests(path: string, pointer: string, verb: string, value: unknown): void {
  if (verb !== UNTIMED_VERB || typeof value !== "object" || value === null) return;
  const raw = value as Record<string, unknown>;
  const where: string[] = [];
  if (raw["stall"] !== undefined && raw["stall"] !== null) where.push(`${pointer}.stall`);
  if (Array.isArray(raw["steps"])) {
    (raw["steps"] as unknown[]).forEach((step, index): void => {
      if (typeof step === "object" && step !== null && (step as Record<string, unknown>)["stall"] !== undefined && (step as Record<string, unknown>)["stall"] !== null) {
        where.push(`${pointer}.steps[${index}].stall`);
      }
    });
  }
  const first = where[0];
  if (first === undefined) return;
  throw new SchemaError(
    path,
    first,
    `declares a stall guard on the '${UNTIMED_VERB}' row, and tests are untimed: a test suite that goes quiet is a suite that is thinking, and a remedy fired at it would be nen deciding how long somebody else's tests may take. Remove the block; a stall guard belongs on a build-shaped row (build, ui-test, lint, typecheck, archive, coverage, test-report)`,
  );
}

export function parseInvocation(path: string, pointer: string, value: unknown): Invocation {
  const raw = requireRecord(path, pointer, value);
  const hasUnsupported = raw["unsupported"] !== undefined;
  const hasSteps = raw["steps"] !== undefined;
  const hasExe = raw["exe"] !== undefined;
  const declared = [hasUnsupported, hasSteps, hasExe].filter(Boolean).length;
  if (declared === 0) {
    throw new SchemaError(
      path,
      pointer,
      `expected one of 'exe' (with 'argv'), 'steps', or 'unsupported', got ${describeValue(value)}`,
    );
  }
  if (declared > 1) {
    throw new SchemaError(
      path,
      pointer,
      "declares more than one of 'exe', 'steps' and 'unsupported'. A verb has exactly one form, and guessing which one wins is not this loader's to do",
    );
  }
  const why = optionalString(path, `${pointer}.why`, raw["why"]);
  if (hasUnsupported) {
    return {
      kind: "unsupported",
      // The SENTENCE is required, not just the flag: "unsupported" without a
      // reason is a refusal a reader cannot act on, and the reason is always
      // the repository's own, never nen's.
      reason: requireString(path, `${pointer}.unsupported`, raw["unsupported"]),
      raw,
    };
  }
  if (hasSteps) {
    const steps = raw["steps"];
    if (!Array.isArray(steps)) {
      throw new SchemaError(path, `${pointer}.steps`, `expected an array, got ${describeValue(steps)}`);
    }
    if (steps.length === 0) {
      throw new SchemaError(path, `${pointer}.steps`, "expected at least one step, got an empty array");
    }
    return {
      kind: "steps",
      steps: steps.map((step, index): InvocationStep => {
        const at = `${pointer}.steps[${index}]`;
        const record = requireRecord(path, at, step);
        return {
          exe: requireString(path, `${at}.exe`, record["exe"]),
          argv: requireArgv(path, `${at}.argv`, record["argv"]),
          // A STEP MAY CARRY ITS OWN GUARD, and the invocation's applies to the
          // ones that do not. A multi-step row is routinely one slow compile
          // and three fast bookkeeping commands, and giving the fast ones the
          // compile's budget would be declaring a guard that can never fire.
          stall: parseStall(path, `${at}.stall`, record["stall"]),
          stdoutTo: optionalStdoutTo(path, `${at}.stdoutTo`, record["stdoutTo"]),
        };
      }),
      stall: parseStall(path, `${pointer}.stall`, raw["stall"]),
      why,
      raw,
    };
  }
  return {
    kind: "command",
    exe: requireString(path, `${pointer}.exe`, raw["exe"]),
    argv: requireArgv(path, `${pointer}.argv`, raw["argv"]),
    stall: parseStall(path, `${pointer}.stall`, raw["stall"]),
    stdoutTo: optionalStdoutTo(path, `${pointer}.stdoutTo`, raw["stdoutTo"]),
    why,
    raw,
  };
}

/** `stdoutTo` where the key is optional: absent and `null` both mean "no file". */
function optionalStdoutTo(path: string, pointer: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return requireStdoutTo(path, pointer, value);
}

/** The one verb a focused selection may be declared on (zheref/nen#207). */
export const SELECTABLE_VERB = "test";

/** The one token `select.each` is substituted with: the caller's identifier. */
export const SELECTION_TOKEN = "{id}";

/** The keys `project.verbs.<lane>.test.select` is made of. Nen's, not the repo's. */
const SELECT_KEYS: readonly string[] = ["exe", "argv", "each", "pattern", "results", "stdoutTo", "artifacts", "env", "why"];

/**
 * The one directory a focused `results.path` may name something inside
 * (zheref/nen#207, the maintainer's structural ruling on PR #393). nen moves
 * the declared results path aside before every focused run; an ALLOWLIST is
 * what makes that safe by construction, where a denylist of things never to
 * touch (the root, `.git`, `nen/`, tracked files) was reproduced failing open
 * four ways -- a case variant, a symlinked ancestor, untracked work and a
 * submodule.
 */
export const FOCUSED_RESULTS_DIR = ".nen/focused";

/** Where moved-aside results live, inside FOCUSED_RESULTS_DIR. Never a results path. */
export const FOCUSED_PREVIOUS = ".previous";

/** nen's lock for one focused run at a time, inside FOCUSED_RESULTS_DIR. Never a results path. */
export const FOCUSED_LOCK = ".lock";

/**
 * The declared results path, normalised for the filesystem -- separators to
 * `/`, `posix.normalize`d, no leading `./` or trailing `/` -- when it sits
 * STRICTLY inside FOCUSED_RESULTS_DIR, spelled EXACTLY (`.NEN/focused/x` is
 * refused, not folded onto nen's directory), is already NFC (a decomposed
 * spelling is a different name on some filesystems and the same on others),
 * and does not name, in ANY case, nen's own FOCUSED_PREVIOUS area or
 * FOCUSED_LOCK; null otherwise.
 */
export function focusedResultsRelative(value: string): string | null {
  if (value !== value.normalize("NFC")) return null;
  const normalised = posix
    .normalize(value.replace(/\\/g, "/"))
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  const prefix = `${FOCUSED_RESULTS_DIR}/`;
  if (!normalised.startsWith(prefix) || normalised.length === prefix.length) return null;
  const inside = normalised.slice(prefix.length).split("/");
  if (inside.some((segment): boolean => segment === "" || segment === "." || segment === "..")) return null;
  const first = (inside[0] ?? "").toLowerCase();
  if (first === FOCUSED_PREVIOUS || first === FOCUSED_LOCK) return null;
  return normalised;
}

/** The two keys `select.results` is made of. */
const SELECT_RESULTS_KEYS: readonly string[] = ["path", "format"];

/**
 * Attach `select` to the row that declares it, or refuse it where nen would
 * never read it.
 *
 * THREE PLACES A `select` CANNOT HONESTLY SIT, each refused by pointer at load
 * rather than preserved, because preserved it would be read by nobody and the
 * repository would believe it had a focused path:
 *
 *   * on any verb but `test` -- `--select` exists on `nen shu test` alone;
 *   * on a `test` SEAT -- a row that says the lane has no test cannot also say
 *     how to run some of them;
 *   * under a near-miss of its own name (`selct`, `Select`, `selects`) on the
 *     `test` row -- the same rule `project.launch` and `project.evidence` are
 *     held to.
 */
function withSelection(path: string, pointer: string, verb: string, invocation: Invocation): Invocation {
  const raw = invocation.raw;
  if (verb === SELECTABLE_VERB) {
    refuseNearMissKey(path, pointer, raw, ["select"], `project.verbs.<lane>.${SELECTABLE_VERB}`, (): string =>
      "`nen shu test --select` would refuse this lane as declaring no focused selection",
    );
  }
  if (raw["select"] === undefined || raw["select"] === null) return invocation;
  if (verb !== SELECTABLE_VERB) {
    throw new SchemaError(
      path,
      `${pointer}.select`,
      `declares a focused selection on '${verb}', and nen reads one on '${SELECTABLE_VERB}' only: '--select' is a 'nen shu ${SELECTABLE_VERB}' flag. Move the block to project.verbs.<lane>.${SELECTABLE_VERB}.select, or drop it`,
    );
  }
  if (invocation.kind === "unsupported") {
    throw new SchemaError(
      path,
      `${pointer}.select`,
      `declares a focused selection on a '${verb}' seat. A row that says this lane has no ${verb} cannot also say how to run some of them: declare the regression row, or drop 'select'`,
    );
  }
  return { ...invocation, select: parseSelection(path, `${pointer}.select`, raw["select"]) };
}

/** True when any element of `argv` names the selection token. */
function namesSelectionToken(argv: readonly string[]): boolean {
  return argv.some((item): boolean => item.includes(SELECTION_TOKEN));
}

function parseSelection(path: string, pointer: string, value: unknown): TestSelection {
  const raw = requireRecord(path, pointer, value);
  refuseNearMissKey(path, pointer, raw, SELECT_KEYS, pointer, (meant): string =>
    `the focused run would go ahead with '${meant}' silently unset`,
  );
  if (raw["stall"] !== undefined && raw["stall"] !== null) {
    throw new SchemaError(
      path,
      `${pointer}.stall`,
      `declares a stall guard on the focused '${SELECTABLE_VERB}' form, and tests are untimed (zheref/nen#227): a quiet test run is a run that is thinking. Remove the block`,
    );
  }
  const exe = requireString(path, `${pointer}.exe`, raw["exe"]);
  const argv = requireArgv(path, `${pointer}.argv`, raw["argv"]);
  const each = requireArgv(path, `${pointer}.each`, raw["each"]);
  if (exe.includes(SELECTION_TOKEN) || namesSelectionToken(argv)) {
    throw new SchemaError(
      path,
      exe.includes(SELECTION_TOKEN) ? `${pointer}.exe` : `${pointer}.argv`,
      `names ${SELECTION_TOKEN}, and nen substitutes ${SELECTION_TOKEN} in 'each' only -- once per identifier, appended after 'argv'. Here it would reach the runner as the literal token. Move it into 'each'`,
    );
  }
  if (!namesSelectionToken(each)) {
    throw new SchemaError(
      path,
      `${pointer}.each`,
      `names no ${SELECTION_TOKEN}, so every identifier the caller selects would expand to the same arguments and select nothing. Write the runner's per-identifier form with ${SELECTION_TOKEN} where the identifier goes, e.g. ["-only-testing:${SELECTION_TOKEN}"] or ["${SELECTION_TOKEN}"]`,
    );
  }
  const pattern = requireString(path, `${pointer}.pattern`, raw["pattern"]);
  // THE PATTERN MUST COMPILE ON ITS OWN, NOT ONLY INSIDE nen's ANCHORS
  // (Nobunaga N2). `a)|(?:.*` is no regular expression by itself, yet
  // `^(?:a)|(?:.*)$` compiles -- and matches everything, because the author's
  // own `)` closed nen's group and turned the anchors into two alternatives.
  try {
    new RegExp(pattern);
  } catch (error) {
    throw new SchemaError(
      path,
      `${pointer}.pattern`,
      `is not a regular expression nen can compile on its own (${error instanceof Error ? error.message : String(error)}). nen anchors the pattern as ^(?:<pattern>)$, so a pattern that only compiles once wrapped is one whose parentheses close nen's anchoring group and match far more than it says`,
    );
  }
  const hazard = catastrophicShape(pattern);
  if (hazard !== null) {
    throw new SchemaError(
      path,
      `${pointer}.pattern`,
      `is refused: '${hazard.fragment}' is ${hazard.why}. The pattern is run against every identifier a caller passes to '--select', so a potentially exponential-backtracking shape is refused at load. Rewrite it as a character class or a single quantifier`,
    );
  }
  try {
    new RegExp(`^(?:${pattern})$`);
  } catch (error) {
    throw new SchemaError(
      path,
      `${pointer}.pattern`,
      `is not a regular expression nen can compile (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  optionalStrings(path, `${pointer}.artifacts`, raw["artifacts"]).forEach((value, index): void =>
    void requireRelativeOutput(path, `${pointer}.artifacts[${index}]`, value),
  );
  return {
    exe,
    argv,
    each,
    pattern,
    results: parseSelectionResults(path, `${pointer}.results`, raw["results"]),
    stdoutTo: focusedStdoutTo(path, `${pointer}.stdoutTo`, raw["stdoutTo"]),
    why: optionalString(path, `${pointer}.why`, raw["why"]),
    raw,
  };
}

/** The focused block's `stdoutTo`, held to every other focused output's rules. */
function focusedStdoutTo(path: string, pointer: string, value: unknown): string | null {
  const stdoutTo = optionalStdoutTo(path, pointer, value);
  if (stdoutTo !== null) requireRelativeOutput(path, pointer, stdoutTo);
  return stdoutTo;
}

/**
 * `select.results`, required: a focused block that names no results file is a
 * focused run whose "0 tests executed" nen could not see.
 */
function parseSelectionResults(path: string, pointer: string, value: unknown): SelectionResults {
  if (value === undefined || value === null) {
    throw new SchemaError(
      path,
      pointer,
      `is required. A focused run must name its results file so nen can count the tests it EXECUTED: a runner that matched none of the identifiers exits 0, and without the file that reads exactly like a pass. Declare {"path": "<repo-relative results path>", "format": "<one of ${SELECT_RESULT_FORMATS.join(", ")}>"}`,
    );
  }
  const raw = requireRecord(path, pointer, value);
  refuseNearMissKey(path, pointer, raw, SELECT_RESULTS_KEYS, pointer, (meant): string =>
    `the focused run's results would be read with '${meant}' unset`,
  );
  const resultsPath = requireStdoutTo(path, `${pointer}.path`, raw["path"]);
  requireRelativeOutput(path, `${pointer}.path`, resultsPath);
  if (resultsPath !== resultsPath.normalize("NFC")) {
    throw new SchemaError(
      path,
      `${pointer}.path`,
      `'${resultsPath}' is not NFC-normalised. A decomposed spelling names a different file on some filesystems and the same file on others, and nen will not guess which; write the path in NFC`,
    );
  }
  if (focusedResultsRelative(resultsPath) === null) {
    throw new SchemaError(
      path,
      `${pointer}.path`,
      `'${resultsPath}' is not strictly inside '${FOCUSED_RESULTS_DIR}/'. nen moves the declared results path aside before every focused run, so it may only name something inside the directory nen owns for exactly this -- '${FOCUSED_RESULTS_DIR}/<name>', never the directory itself, its '${FOCUSED_PREVIOUS}' area or its '${FOCUSED_LOCK}'. The prefix is matched exactly, after posix.normalize. Name e.g. '${FOCUSED_RESULTS_DIR}/results.xml'`,
    );
  }
  return { path: resultsPath, format: requireEnum(path, `${pointer}.format`, raw["format"], SELECT_RESULT_FORMATS) };
}

/**
 * A repo-relative path normalised for comparison (Nobunaga N4): separators
 * folded to `/`, `posix.normalize`d (so `a/./b`, `a//b` and `a/x/../b` are one
 * path), no leading `./` or trailing `/`, and CASE-FOLDED -- a case-insensitive
 * filesystem (the default on macOS and Windows) writes `Coverage/LCOV.info`
 * and `coverage/lcov.info` to one file. Lexical only: a symlink cannot be
 * judged at load, and ../shu/run.ts's real containment is the run-time half.
 */
function comparablePath(value: string): string {
  const normalised = posix.normalize(value.replace(/\\/g, "/"));
  return normalised.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "").replace(/^\.$/, "").toLowerCase();
}

/** A focused output path that climbs out of the tree, refused by pointer. */
function requireRelativeOutput(path: string, pointer: string, value: string): void {
  const normalised = posix.normalize(value.replace(/\\/g, "/"));
  if (normalised === ".." || normalised.startsWith("../") || normalised.startsWith("/") || /^[A-Za-z]:\//.test(normalised)) {
    throw new SchemaError(
      path,
      pointer,
      `'${value}' normalises to '${normalised}', which is outside the repository. A focused run's outputs are repo-relative paths inside the tree`,
    );
  }
  // GENERATED OUTPUT ONLY. `results.path` is REMOVED, recursively, before every
  // focused run (../shu/run.ts), so a focused output naming the repository
  // root, git's own directory or this contract's directory is a declaration
  // that deletes the repository, its history or its own policy on first use.
  // Refused for every focused output, not only `results.path`, so the three
  // can never be told apart by what nen does to them. Compared case-folded
  // (`.GIT` is `.git` on the default macOS and Windows filesystems).
  const folded = comparablePath(value);
  const protectedAs =
    folded === ""
      ? "the repository root"
      : folded === ".git" || folded.startsWith(".git/")
        ? "git's own directory"
        : folded === "nen" || folded.startsWith("nen/")
          ? "nen/, the directory this contract lives in"
          : null;
  if (protectedAs !== null) {
    throw new SchemaError(
      path,
      pointer,
      `'${value}' is ${protectedAs === "the repository root" ? "" : "or is inside "}${protectedAs}. A focused output must be GENERATED output -- nen clears the declared results path, file or directory, before every focused run -- so it is never the root, never under .git, never under nen/, and never anything git tracks. Name a path of its own, e.g. '.nen/focused/results.xml'`,
    );
  }
}

/** True when `a` and `b` are the same path, or one is a directory holding the other. */
function pathsOverlap(a: string, b: string): boolean {
  const left = comparablePath(a);
  const right = comparablePath(b);
  if (left === "" || right === "") return true;
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/** True when `token` IS `written`, or a path inside it. Never the other way. */
function namesWrittenPath(token: string, written: string): boolean {
  const left = comparablePath(token);
  const right = comparablePath(written);
  if (left === "" || right === "") return false;
  return left === right || left.startsWith(`${right}/`);
}

/**
 * The path-shaped pieces of one argv element: the element itself, and what is
 * left of it after cutting at `=`, `:`, `,`, `@` and quotes -- the places a
 * runner's `--flag=value` or `-flag:value` puts a path.
 */
function argvTokens(element: string): readonly string[] {
  return [element, ...element.split(/[=:,@"'\s]/)].filter((token): boolean => token !== "");
}

/** Every path a row says it writes: its `stdoutTo`(s) and its `artifacts`. */
function writtenPaths(invocation: Invocation | undefined): readonly string[] {
  if (invocation === undefined || invocation.kind === "unsupported") return [];
  const redirects =
    invocation.kind === "command"
      ? [invocation.stdoutTo]
      : invocation.steps.map((step): string | null => step.stdoutTo);
  const artifacts = Array.isArray(invocation.raw["artifacts"])
    ? (invocation.raw["artifacts"] as unknown[]).filter((item): item is string => typeof item === "string")
    : [];
  return [...redirects.filter((item): item is string => item !== null), ...artifacts];
}

/**
 * A focused run never writes where the regression run does.
 *
 * THE AKA REGRESSION CAPTURE IS EVERY LANE'S `test` ROW OUTPUTS, EVERY LANE'S
 * `coverage` ROW REPORTS AND nen's capture sidecars under CAPTURE_DIRECTORY --
 * the files mukai later measures and `--from-capture` vouches for. Gathered
 * across EVERY lane (Nobunaga N4), because two lanes routinely share one tree.
 * A focused run that wrote over any of them would leave a capture describing a
 * subset of the suite. So, at load and by pointer:
 *
 *   * the focused block's `results.path`, `stdoutTo` and every `artifacts`
 *     entry may not be, sit inside, or contain such a path;
 *   * no `argv` or `each` element may NAME one, whole or as the value of a
 *     `--flag=` / `-flag:` (Nobunaga N3) -- `--outputFile.junit=<the regression
 *     file>` is the regression capture overwritten by a flag.
 *
 * WHAT THIS DOES NOT CLAIM: nen does not interpret argv beyond that. A runner
 * that derives an output path from something else (a config file, an
 * environment variable, a default) is not seen, and a symlink cannot be judged
 * here -- both are said in USAGE rather than implied away.
 */
/**
 * Every path the aka regression run writes, across every lane: each `test` and
 * `coverage` row's `stdoutTo`(s) and `artifacts`, and CAPTURE_DIRECTORY.
 * Exported for ../shu/run.ts, which re-checks a focused results path against
 * these REAL paths before it clears it (Nobunaga N10).
 */
export function regressionOutputs(verbs: Readonly<Record<string, Readonly<Record<string, Invocation>>>>): readonly string[] {
  return [
    ...Object.values(verbs).flatMap((rows): readonly string[] => [
      ...writtenPaths(rows[SELECTABLE_VERB]),
      ...writtenPaths(rows["coverage"]),
    ]),
    CAPTURE_DIRECTORY,
  ];
}

/**
 * Does an argv token LOOK like a path (Nobunaga N11)? It names a directory
 * (`/`) or ends in an extension (`.xml`). A bare word -- `junit` in
 * `--reporter=junit`, the `test` action -- is a word, and comparing it to a
 * single-segment output of the same spelling would refuse a declaration that
 * writes nothing there.
 */
function pathShaped(token: string): boolean {
  return token.includes("/") || token.includes("\\") || /[^./\\]\.[A-Za-z0-9]+$/.test(token);
}

function refuseSelectionOverlap(path: string, verbs: Readonly<Record<string, Readonly<Record<string, Invocation>>>>): void {
  const regression = regressionOutputs(verbs);
  for (const [lane, rows] of Object.entries(verbs)) {
    const test = rows[SELECTABLE_VERB];
    if (test === undefined || test.kind === "unsupported" || test.select === undefined) continue;
    const select = test.select;
    const at = `project.verbs.${lane}.${SELECTABLE_VERB}.select`;
    const focused: { readonly value: string; readonly at: string }[] = [
      { value: select.results.path, at: `${at}.results.path` },
    ];
    if (select.stdoutTo !== null) focused.push({ value: select.stdoutTo, at: `${at}.stdoutTo` });
    optionalStrings(path, `${at}.artifacts`, select.raw["artifacts"]).forEach(
      (value, index): void => void focused.push({ value, at: `${at}.artifacts[${index}]` }),
    );
    for (const entry of focused) {
      const clash = regression.find((other): boolean => pathsOverlap(entry.value, other));
      if (clash === undefined) continue;
      throw new SchemaError(
        path,
        entry.at,
        `'${entry.value}' overlaps '${clash}', which the regression run writes (every lane's '${SELECTABLE_VERB}' and 'coverage' outputs, and nen's capture sidecars under '${CAPTURE_DIRECTORY}'; compared normalised and case-folded). A focused run writes its own results and never the aka regression capture: name a separate path`,
      );
    }
    const elements: { readonly value: string; readonly at: string }[] = [
      ...select.argv.map((value, index): { value: string; at: string } => ({ value, at: `${at}.argv[${index}]` })),
      ...select.each.map((value, index): { value: string; at: string } => ({ value, at: `${at}.each[${index}]` })),
    ];
    for (const element of elements) {
      for (const token of argvTokens(element.value)) {
        // A BARE WORD IS COMPARED ONLY TO A MULTI-SEGMENT OUTPUT, where a
        // same-spelled word cannot be an accident of vocabulary; a
        // path-shaped token is compared to every output.
        const clash = regression.find(
          (other): boolean =>
            (pathShaped(token) || comparablePath(other).includes("/")) && namesWrittenPath(token, other),
        );
        if (clash === undefined) continue;
        throw new SchemaError(
          path,
          element.at,
          `'${element.value}' names '${clash}', which the regression run writes. A focused run must not be pointed at the aka regression capture through an argument either: give the runner a separate path, and declare it under 'results', 'stdoutTo' or 'artifacts'`,
        );
      }
    }
  }
}

/** Validate the coverage tool's declared exclusions without reading its configuration. */
function checkCoverageExclusions(path: string, pointer: string, verb: string, invocation: Invocation): void {
  const value = invocation.raw["exclusions"];
  if (value === undefined) return;
  const field = `${pointer}.exclusions`;
  if (verb !== "coverage" || invocation.kind === "unsupported") {
    throw new SchemaError(path, field, "exclusions belongs only on a runnable coverage row");
  }
  for (const [index, entry] of requireArray(path, field, value).entries()) {
    const pattern = requireString(path, `${field}[${index}]`, entry);
    const relativePattern = requireRepoGlob(path, `${field}[${index}]`, pattern.startsWith("=") ? pattern.slice(1) : pattern);
    const segments = relativePattern.split("/");
    if (/[\u0000-\u001f\u007f-\u009f]/.test(relativePattern) || segments.some((segment, at): boolean =>
      segment === "." || segment === ".." || (segment === "" && at !== segments.length - 1))) {
      throw new SchemaError(path, `${field}[${index}]`, "an exclusion must be repo-relative with no control characters, empty interior, '.' or '..' segments");
    }
    const problem = exactPathProblem(pattern);
    if (pattern.trim() === "" || problem !== null) {
      throw new SchemaError(path, `${field}[${index}]`, problem ?? "an exclusion pattern must not be empty");
    }
  }
}

function parseVerbs(
  path: string,
  value: unknown,
  lanes: Readonly<Record<string, Lane>>,
): Record<string, Record<string, Invocation>> {
  const record = requireRecord(path, "project.verbs", value);
  const verbs: Record<string, Record<string, Invocation>> = {};
  for (const [lane, entry] of Object.entries(record)) {
    if (lane.startsWith("$")) continue;
    const pointer = `project.verbs.${lane}`;
    requireDeclaredLane(path, pointer, lane, lanes);
    const perLane = requireRecord(path, pointer, entry);
    const parsed: Record<string, Invocation> = {};
    for (const [verb, invocation] of Object.entries(perLane)) {
      if (verb.startsWith("$")) continue;
      // UNKNOWN VERB NAMES ARE PRESERVED, NOT REJECTED. The ecosystem already
      // uses `analyze`, `publish`, `codegen`, `tokens`, `storybook`,
      // `resume:pdf`; a closed verb list here would make this file nen's.
      refuseStallOnTests(path, `${pointer}.${verb}`, verb, invocation);
      parsed[verb] = withSelection(path, `${pointer}.${verb}`, verb, parseInvocation(path, `${pointer}.${verb}`, invocation));
      checkCoverageExclusions(path, `${pointer}.${verb}`, verb, parsed[verb]);
    }
    // EMPTY IS REFUSED AT BOTH LEVELS, exactly as `project.lanes` refuses it,
    // and for the same reason: `$`-prefixed metadata is skipped above, so a map
    // holding only a `$comment` is empty here even though the file looks
    // populated -- and `{}` after the filter is a declaration that says nothing.
    // `parseProjectBlock` already refuses an ABSENT `verbs` with a sentence
    // about a stack nothing can be run against; `{}` and `{"web": {}}` are that
    // same file with the same consequence, and were passing.
    if (Object.keys(parsed).length === 0) {
      throw new SchemaError(
        path,
        pointer,
        `declares no verb for lane '${lane}'. A lane listed under project.verbs is a lane something can be run in; state its verbs, using {"unsupported": "<why>"} for the ones it genuinely has none of, or drop the lane from project.verbs entirely`,
      );
    }
    verbs[lane] = parsed;
  }
  refuseSelectionOverlap(path, verbs);
  if (Object.keys(verbs).length === 0) {
    throw new SchemaError(
      path,
      "project.verbs",
      'declares no lane. A project block exists to say what this repository can be asked to run; an empty verb map declares a stack nothing can be run against. State the verbs per lane, using {"unsupported": "<why>"} for the ones this repository genuinely has none of',
    );
  }
  return verbs;
}

function parseToolchain(path: string, value: unknown): Record<string, ToolchainEntry> {
  const record = requireRecord(path, "project.toolchain", value);
  const toolchain: Record<string, ToolchainEntry> = {};
  for (const [tool, entry] of Object.entries(record)) {
    if (tool.startsWith("$")) continue;
    requireToolName(path, "project.toolchain", tool);
    const pointer = `project.toolchain.${tool}`;
    const raw = requireRecord(path, pointer, entry);
    // `version` IS REQUIRED, and its absence is a refusal rather than a
    // defaulted "latest": an unpinned install is how a pinned toolchain stops
    // being one, and an entry that cannot say what it wants is an entry nen
    // must not act on.
    if (raw["version"] === undefined) {
      throw new SchemaError(
        path,
        `${pointer}.version`,
        `expected a version pin, got nothing (the field is absent). Every toolchain entry states its version: nen never installs or certifies "latest", because an unpinned toolchain is the thing a pin exists to prevent. Use "verify-only" as the installer if nen should only report what is on the host`,
      );
    }
    toolchain[tool] = {
      tool,
      version: requireString(path, `${pointer}.version`, raw["version"]),
      probe: requireArgv(path, `${pointer}.probe`, raw["probe"]),
      versionFrom: requireEnum(path, `${pointer}.versionFrom`, raw["versionFrom"], VERSION_FROM),
      installer: requireEnum(path, `${pointer}.installer`, raw["installer"], INSTALLERS),
      why: optionalString(path, `${pointer}.why`, raw["why"]),
      raw,
    };
  }
  return toolchain;
}

/**
 * One `port` precondition's value: a whole number in 1..65535, as a NUMBER.
 *
 * A STRING IS REFUSED RATHER THAN COERCED, and the refusal names the fix. A
 * port is a number in every other file a developer writes it in, `"3000"` and
 * `3000` are two different JSON values, and a loader that quietly read the
 * first as the second would be guessing on behalf of a declaration that could
 * just as easily have meant a service name. `0` is refused with the rest:
 * connecting to port 0 is not a question about a port at all.
 */
function requirePort(path: string, pointer: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_PORT) {
    throw new SchemaError(
      path,
      pointer,
      `expected a port NUMBER between 1 and ${MAX_PORT}, got ${describeValue(value)}. Write it as a JSON number -- 3000, not "3000" -- because nen opens a TCP connection to 127.0.0.1 on it and a value it has to guess at is a check that could never honestly pass`,
    );
  }
  return value;
}

/** `expect` -- required on a `port` row, refused on every other kind. */
function parseExpect(
  path: string,
  at: string,
  kind: string,
  value: unknown,
): PortExpectation | null {
  if (kind !== "port") {
    if (value === undefined || value === null) return null;
    throw new SchemaError(
      path,
      `${at}.expect`,
      `is stated on a precondition of kind '${kind}', and nen reads 'expect' on 'port' rows alone (${PORT_EXPECTATIONS.join(", ")}). Preserved as an unknown key it would be read by nobody, so this row would assert something other than what it plainly says. Drop the key, or state the kind that uses it`,
    );
  }
  if (value === undefined || value === null) {
    throw new SchemaError(
      path,
      `${at}.expect`,
      `expected one of ${PORT_EXPECTATIONS.join(", ")}, got nothing (the field is absent). A port precondition says which way round it is asserted, and nen will not pick: 'listening' is satisfied when the connection is accepted, 'free' when it is refused, and both are real preconditions of real builds`,
    );
  }
  return requireEnum(path, `${at}.expect`, value, PORT_EXPECTATIONS);
}

function parsePreconditions(
  path: string,
  value: unknown,
  lanes: Readonly<Record<string, Lane>>,
): Record<string, readonly Precondition[]> {
  const record = requireRecord(path, "project.preconditions", value);
  const out: Record<string, readonly Precondition[]> = {};
  for (const [lane, entry] of Object.entries(record)) {
    if (lane.startsWith("$")) continue;
    const pointer = `project.preconditions.${lane}`;
    requireDeclaredLane(path, pointer, lane, lanes);
    if (!Array.isArray(entry)) {
      throw new SchemaError(path, pointer, `expected an array, got ${describeValue(entry)}`);
    }
    out[lane] = entry.map((item, index): Precondition => {
      const at = `${pointer}[${index}]`;
      const raw = requireRecord(path, at, item);
      const rawValue = raw["value"];
      // `kind` is the repository's own word and is NOT a closed set here: nen
      // acts on three of them and a declaration may state a fourth this release
      // reports as "cannot assert", and closing the enum would refuse a
      // repository for stating a true fact about itself. What IS checked is the
      // SHAPE of the value -- a path, a port number, or an argv list -- which
      // is read from the kind, because those are the shapes an assertion can be
      // written against.
      const kind = requireString(path, `${at}.kind`, raw["kind"]);
      const parsedValue: string | number | readonly string[] = Array.isArray(rawValue)
        ? requireArgv(path, `${at}.value`, rawValue)
        : kind === "port"
          ? requirePort(path, `${at}.value`, rawValue)
          : requireString(path, `${at}.value`, rawValue);
      // THE TWO KINDS WHOSE VALUE THIS LOADER CAN CHECK, and it checks them
      // here rather than at the assertion for the reason every other shape in
      // this file is refused at load: a `{"kind": "env", "value": "PATH=evil"}`
      // row is not a check that fails, it is a check that CANNOT pass, and a
      // repository learns that on the run that loads the file rather than on
      // the run that was about to deploy. A LIST value is left alone -- the
      // executor already reports an assertable kind given a list as "cannot
      // assert" rather than guessing which element was meant.
      if (kind === "env" && typeof parsedValue === "string") {
        requireEnvName(path, `${at}.value`, parsedValue);
      }
      return {
        kind,
        value: parsedValue,
        // `expect` IS REQUIRED ON A `port` ROW AND REFUSED ON EVERY OTHER,
        // rather than merely ignored elsewhere: a key nen reads on one kind and
        // silently drops on another is a key a maintainer will eventually write
        // on the wrong row and never hear about. A LIST-valued port row is
        // still held to it -- the executor reports that row as "cannot assert",
        // and a row that cannot say which direction it meant is a second thing
        // wrong with it rather than a reason to stop asking.
        expect: parseExpect(path, at, kind, raw["expect"]),
        why: optionalString(path, `${at}.why`, raw["why"]),
        raw,
      };
    });
  }
  return out;
}

/**
 * The platform names a `hosts` allowlist may contain: `process.platform`'s
 * values for the three targets `bun build --compile` publishes a binary for.
 *
 * CLOSED, AND THAT IS THE POINT. `hosts` is an ALLOWLIST -- a verb runs when
 * `process.platform` is in it -- so a typo does not fail loudly, it silently
 * removes the verb from every host on earth. `"macos"`, `"windows"` and
 * `"osx"` are all things a person writes and none of them is a value
 * `process.platform` ever returns. Refusing them at the seam is the only place
 * the mistake is visible; a run that "correctly" skipped a verb is not.
 */
export const HOST_PLATFORMS = ["darwin", "linux", "win32"] as const;

/**
 * Read a per-verb `hosts` allowlist. ONE IMPLEMENTATION, TWO CALLERS: the
 * declaration's `project.hosts` and the profiles pack's `hosts` (src/profiles/
 * pack.ts) state the same shape, and a second copy of these rules would be a
 * second set of rules that drift toward whichever file was edited last. The
 * pointer PREFIX is the only difference, so it is the only parameter.
 *
 * The pack wraps this to add the two refusals a CATALOGUE needs and a
 * declaration does not (an empty list, an empty map); both are stated there,
 * next to the reason they are catalogue rules.
 */
export function parseHosts(
  path: string,
  pointer: string,
  value: unknown,
): Record<string, readonly string[]> {
  const record = requireRecord(path, pointer, value);
  const hosts: Record<string, readonly string[]> = {};
  for (const [verb, entry] of Object.entries(record)) {
    if (verb.startsWith("$")) continue;
    const at = `${pointer}.${verb}`;
    if (!Array.isArray(entry)) {
      throw new SchemaError(path, at, `expected an array of platform names, got ${describeValue(entry)}`);
    }
    hosts[verb] = entry.map((item, index): string =>
      requireEnum(path, `${at}[${index}]`, item, HOST_PLATFORMS),
    );
  }
  return hosts;
}

function optionalRecord(
  path: string,
  pointer: string,
  value: unknown,
): Readonly<Record<string, unknown>> {
  if (value === undefined || value === null) return {};
  return requireRecord(path, pointer, value);
}

/** A list of strings, or an empty list when the key is absent. */
function optionalStrings(path: string, pointer: string, value: unknown): readonly string[] {
  if (value === undefined || value === null) return [];
  return requireArray(path, pointer, value).map((item, index): string =>
    requireString(path, `${pointer}[${index}]`, item),
  );
}

/** The five keys `project.targets.<name>` is made of. Nen's, not the repo's. */
const TARGET_KEYS: readonly string[] = ["args", "requiresEnv", "unsupported", "why", "nonProduction"];

/**
 * The eight keys `project.launch.<name>` is made of.
 *
 * `lane` AND `artifact` JOINING THE SET IS WHAT MAKES `lanes` AND `artifacts`
 * REFUSALS, and that is the point of adding them here rather than reading them
 * off `raw`: an English plural is exactly the misspelling `refuseNearMissKey`
 * exists for, and a `"artifacts": ["..."]` on a launch target would otherwise be
 * preserved, read by nobody, and install the verb's first artifact while the
 * file plainly names another one.
 */
const LAUNCH_KEYS: readonly string[] = [
  "verb",
  "lane",
  "args",
  "artifact",
  "device",
  "after",
  "unsupported",
  "why",
];

/** The four keys `project.launch.<name>.device` is made of. */
const DEVICE_KEYS: readonly string[] = ["name", "kind", "resolve", "extract", "readyWhen"];

/** The three keys a `readyWhen` rule is made of. Two positions and a set. */
const READY_KEYS: readonly string[] = ["field", "path", "in"];
const EXTRACT_KEYS: readonly string[] = ["format", "records", "name", "identifier", "readiness"];

/**
 * True when one insertion, deletion or substitution turns `a` into `b`.
 *
 * BOUNDED AT ONE ON PURPOSE, rather than a full edit distance with a threshold.
 * Distance 1 is the typo a human makes and a reader does not see -- a dropped
 * letter (`arg`, `requireEnv`), a doubled one, a case slip (`Args`), an
 * adjacent-key slip (`whx`) -- and it is short enough that no real, deliberate
 * key falls inside it: `host`, `region`, `branch`, `url` and every other field
 * a repository might legitimately park here are three or more edits away from
 * all four names. Widening the radius would start refusing keys somebody meant.
 *
 * EXPORTED FOR ./workflow.ts, which applies the same rule to the closed key
 * sets `nen/workflow.json`'s blocks are made of. The RULE is shared, for the
 * reason `requireArgv` and `parseHosts` are shared: a second copy is a second
 * rule the day either is widened. Each file keeps its OWN refusal SENTENCE,
 * because a message naming the wrong block is a message a reader cannot act on.
 */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let edited = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (edited) return false;
    edited = true;
    // Same length: the mismatch is a substitution, so both walk on. Different
    // lengths: it is an insertion in the longer string, so only that one does.
    if (shorter.length === longer.length) i += 1;
    j += 1;
  }
  return true;
}

/**
 * How `key` misspells `known`, IN WORDS, or null when it does not.
 *
 * IT RETURNS THE SENTENCE RATHER THAN A BOOLEAN, and that is the whole reason
 * this function is shaped the way it is. The rule catches three shapes, and a
 * refusal that described all three as "one letter away" would be WRONG about
 * two of them -- a maintainer told that `WHY` is one letter from `why`, or that
 * `launches` is one letter from `launch`, is being handed a false clue about
 * their own file while they are trying to fix it. So the phrase is decided
 * where the match is decided, and there is no way to add a fourth shape without
 * writing the words for it.
 *
 * THE THREE SHAPES, AND EACH ONE IS A TYPO A REVIEWER'S EYE SLIDES OVER:
 *
 *   * a CASE SLIP of any width -- `WHY`, `Launch`, `Device`. Checked FIRST,
 *     because it is the strongest claim: the key is the same word. Three
 *     substitutions is outside the distance radius below and is still the same
 *     word, and a JSON key is case-sensitive everywhere in this family;
 *   * distance 1 -- `arg`, `requireEnv`, `Args`, `resolver`, `verbs`. Checked
 *     SECOND, so a one-letter plural (`verbs`, `devices`) is reported as the
 *     letter it is rather than as a grammatical form nobody was thinking about;
 *   * an ENGLISH PLURAL two letters out -- `launches`. That is the one key this
 *     whole block is about and the distance rule alone let it through: a
 *     `"launches": { … }` block would be preserved verbatim, read by nobody,
 *     and `--target` would answer "this repository declares no launch targets"
 *     about a file that plainly declares four.
 */
function nearMissOf(key: string, known: string, separatorSlips = false): string | null {
  const lower = key.toLowerCase();
  const target = known.toLowerCase();
  if (lower === target) return `differs from '${known}' only in case`;
  if (withinOneEdit(key, known)) return `is one letter away from '${known}'`;
  if (lower.replace(/(?:es|s)$/, "") === target.replace(/(?:es|s)$/, "")) {
    return `is '${known}' with an English plural on it`;
  }
  // A FOURTH SHAPE, AND IT HAS ITS OWN WORDS: a word-separator slip --
  // `non_production`, `non-production`, `requires_env` -- which is the same
  // name spelled in another file format's convention. Two or more edits out,
  // so the distance rule alone let it through (zheref/nen#300). OPT-IN, and
  // today only `project.targets` opts in (Nobunaga R3): the other blocks'
  // documented misspelling rules name three shapes, and stay true.
  const unseparated = lower.replace(/[_-]/g, "");
  if (separatorSlips && unseparated !== lower && unseparated === target.replace(/[_-]/g, "")) {
    return `is '${known}' spelled with a word separator`;
  }
  return null;
}

/**
 * A key that is one typo away from a KNOWN set, refused by the name it meant.
 *
 * THIS IS THE HALF THAT WAS MISSING, and the header below promised it. Refusing
 * a wrong TYPE catches `"args": "--prod"`; it does not catch `"arg": ["--prod"]`,
 * which is a perfectly-shaped list under a key nothing reads -- so the flag was
 * accepted, the destination's arguments were not appended, and a DIFFERENT
 * command deployed while nen printed exit 0. That is the exact silence this
 * block was parsed to prevent, and a key nobody reads cannot produce it loudly.
 *
 * UNKNOWN KEYS ARE STILL PRESERVED, which is this schema's convention
 * everywhere and is not in tension with the above: `{"host": "a"}`,
 * `{"region": "eu"}` and `{"$note": "..."}` are keys a repository MEANT, kept
 * verbatim on `raw` for a later release to read. The line between the two is
 * `nearMissOf` above -- close enough that no reader would spot the difference,
 * far enough that nothing deliberate lands there.
 *
 * GENERALISED OVER THE KNOWN SET rather than hard-coded to `project.targets`'
 * four, because FOUR blocks now have keys nen acts on: a deploy target's four,
 * a launch target's six, a launch device's three, and `project.evidence`'s
 * four. One rule, four call sites; a second copy would be a second rule that
 * drifts the first time any one of them widens.
 *
 * `describeConsequence` is the one thing that legitimately differs between the
 * callers -- what a silently-dropped key actually BREAKS -- so it is the
 * caller's own sentence rather than a guess this function makes about a block
 * it does not otherwise know. It DEFAULTS to the sentence that is true of any
 * entry whose keys are read straight into an invocation, which is what both
 * launch blocks want and what this function said before it took callers that
 * break differently.
 */
function refuseNearMissKey(
  path: string,
  pointer: string,
  raw: Readonly<Record<string, unknown>>,
  knownKeys: readonly string[],
  subject: string,
  describeConsequence: (meant: string) => string = (meant): string =>
    `this entry would run with '${meant}' silently unset`,
  separatorSlips = false,
): void {
  for (const key of Object.keys(raw)) {
    if (key.startsWith("$") || knownKeys.includes(key)) continue;
    const meant = knownKeys.find((known): boolean => nearMissOf(key, known, separatorSlips) !== null);
    if (meant === undefined) continue;
    throw new SchemaError(
      path,
      `${pointer}.${key}`,
      `${nearMissOf(key, meant, separatorSlips) ?? ""}, which IS a key nen reads, and is not itself one. ${subject}'s keys are ${knownKeys.join(
        ", ",
      )}; every OTHER key is preserved verbatim for a later release, and that is exactly why this one cannot be: '${key}' would be kept, read by nobody, and ${describeConsequence(meant)}. Fix the spelling, or rename the key to something that is not a near-miss of one of ${subject}'s keys`,
    );
  }
}

/**
 * `nonProduction` -- a boolean or nothing. A string `"true"` is refused rather
 * than read as true: the key exists to be a machine-readable fact, and a value
 * that has to be interpreted is the prose it replaces.
 */
function parseNonProduction(path: string, pointer: string, value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") {
    throw new SchemaError(path, pointer, `expected a boolean (true or false), got ${describeValue(value)}`);
  }
  return value;
}

/**
 * `project.targets` -- the deploy destinations, PARSED rather than preserved.
 *
 * IT USED TO BE AN OPAQUE RECORD, and everything nen did with it was ask
 * whether a key existed. That was honest while nothing read the values; the
 * moment a target contributes arguments to a spawned argv and environment
 * NAMES to an assertion, an unparsed map means a typo reaches a deploy as
 * SILENCE -- the flag was accepted, the destination's arguments were not
 * appended, and the command that ran is a different command.
 *
 * TWO SHAPES OF TYPO, AND BOTH ARE REFUSED HERE, at load, by pointer:
 *
 *   * a wrong TYPE under a right key (`"args": "--prod"`, a string where the
 *     list belongs) -- the readers below;
 *   * a right type under a WRONG key one letter out (`"arg"`, `"requireEnv"`)
 *     -- `refuseNearMissKey` above, which names the key it was one edit from.
 *
 * `$`-prefixed keys are metadata and are skipped, as everywhere in this schema;
 * every other key -- every key that is not one of the five and not a near-miss
 * of one -- preserves its whole entry on `raw`.
 */
function parseTargets(path: string, value: unknown): Record<string, DeployTarget> {
  if (value === undefined || value === null) return {};
  const record = requireRecord(path, "project.targets", value);
  // `Object.create(null)`, NOT `{}`, AND THE REASON IS A TARGET NAMED
  // `__proto__`. Assigning that key on an ordinary object literal sets the
  // prototype instead of adding an own property: the target vanishes from the
  // map AND from `Object.keys`, so `--target __proto__` is refused as
  // undeclared and the refusal LISTS a set that does not include it -- nen
  // telling a maintainer their own file does not say what it plainly says. A
  // prototype-less map has no such key to hit, and every reader of this map
  // already goes through `Object.keys` or `hasOwnProperty`.
  const targets: Record<string, DeployTarget> = Object.create(null) as Record<string, DeployTarget>;
  for (const [name, entry] of Object.entries(record)) {
    if (name.startsWith("$")) continue;
    const pointer = `project.targets.${name}`;
    const raw = requireRecord(path, pointer, entry);
    refuseNearMissKey(
      path,
      pointer,
      raw,
      TARGET_KEYS,
      "A target",
      (meant): string => `this destination would deploy with '${meant}' silently unset`,
      // The word-separator shape (`non_production`) is refused here and only
      // here -- see `nearMissOf`.
      true,
    );
    const unsupported =
      raw["unsupported"] === undefined || raw["unsupported"] === null
        ? null
        : // THE SENTENCE IS REQUIRED, NOT JUST THE KEY -- the same rule
          // `parseInvocation` applies to an `unsupported` VERB row, in the same
          // words, because this key answers at the same exit code. `""` read as
          // a reason gave a caller `exit 4` with nothing after the colon; `""`
          // read as "not unsupported" would be worse still, running a
          // destination the declaration was trying to close.
          requireString(path, `${pointer}.unsupported`, raw["unsupported"]);
    const args = optionalStrings(path, `${pointer}.args`, raw["args"]);
    if (unsupported !== null && args.length > 0) {
      // A DESTINATION IS EITHER REACHABLE BY A COMMAND OR IT IS NOT. Both keys
      // at once says "there is no command line for this, and here are its
      // arguments" -- and whichever half this loader chose to honour would be a
      // choice about somebody else's infrastructure.
      throw new SchemaError(
        path,
        pointer,
        "declares both 'unsupported' and 'args'. A destination that has no command line has no arguments either; state one or the other",
      );
    }
    targets[name] = {
      name,
      args,
      requiresEnv: optionalStrings(path, `${pointer}.requiresEnv`, raw["requiresEnv"]).map(
        (variable, index): string =>
          requireEnvName(path, `${pointer}.requiresEnv[${index}]`, variable),
      ),
      unsupported,
      why: optionalString(path, `${pointer}.why`, raw["why"]),
      nonProduction: parseNonProduction(path, `${pointer}.nonProduction`, raw["nonProduction"]),
      raw,
    };
  }
  return targets;
}

/** The four keys `project.evidence` is made of. Nen's, not the repo's. */
const EVIDENCE_KEYS: readonly string[] = ["globs", "mechanism", "scene", "suiteSuffix"];

/** `{suite}-{scene}` -- the KroApple convention's own joined form. */
const DEFAULT_EVIDENCE_SCENE = "{suite}-{scene}";

/** The suffix `pr_screenshots.sh`'s `scene_of()` strips off a `*SnapshotTests` directory. */
const DEFAULT_EVIDENCE_SUITE_SUFFIX = "SnapshotTests";

/**
 * `project.evidence` -- parsed rather than preserved, for the same reason
 * `project.targets` is: the moment a value here decides what `nen shu
 * evidence` matches and reports, an unparsed map means a typo reaches that
 * verb as SILENCE -- a mistyped 'glob' key preserved on `raw`, read by
 * nobody, and every run reporting no evidence changed on a branch that
 * changed plenty.
 */
function parseEvidence(path: string, value: unknown): EvidenceBlock {
  const raw = requireRecord(path, "project.evidence", value);
  refuseNearMissKey(
    path,
    "project.evidence",
    raw,
    EVIDENCE_KEYS,
    "project.evidence",
    (meant): string =>
      meant === "globs"
        ? "'nen shu evidence' would match the changed-file set against nothing and report an empty result on every run, indistinguishable from a branch that genuinely changed no evidence"
        : meant === "mechanism"
          ? "a later step would not know how this repository wants a survivor put in front of a human"
          : meant === "scene"
            ? "a later mirroring step would name its destination with the default template rather than this repository's own"
            : "a suite name would be derived by stripping the default suffix rather than this repository's own",
  );
  if (raw["globs"] === undefined) {
    throw new SchemaError(
      path,
      "project.evidence.globs",
      "expected the glob list, got nothing (the field is absent). 'nen shu evidence' matches the changed-file set against these patterns ('*', '**' and '?'); a block naming none would match nothing on every run, which is the same silent always-empty result a mistyped key produces",
    );
  }
  const globs = requireArray(path, "project.evidence.globs", raw["globs"]).map(
    (item, index): string => requireString(path, `project.evidence.globs[${index}]`, item),
  );
  if (globs.length === 0) {
    throw new SchemaError(
      path,
      "project.evidence.globs",
      "is an empty array. At least one glob is required, for the same reason an absent list is refused above: a block that matches nothing is a block indistinguishable from one that was never declared",
    );
  }
  if (raw["mechanism"] === undefined) {
    throw new SchemaError(
      path,
      "project.evidence.mechanism",
      `expected one of ${EVIDENCE_MECHANISMS.join(", ")}, got nothing (the field is absent). This is how a later step gets a changed snapshot in front of a human, and nen will not guess it`,
    );
  }
  const mechanism = requireEnum(
    path,
    "project.evidence.mechanism",
    raw["mechanism"],
    EVIDENCE_MECHANISMS,
  );
  const scene =
    raw["scene"] === undefined
      ? DEFAULT_EVIDENCE_SCENE
      : requireString(path, "project.evidence.scene", raw["scene"]);
  const suiteSuffix =
    raw["suiteSuffix"] === undefined
      ? DEFAULT_EVIDENCE_SUITE_SUFFIX
      : requireString(path, "project.evidence.suiteSuffix", raw["suiteSuffix"]);
  return { globs, mechanism, scene, suiteSuffix, raw };
}

/**
 * One `{exe, argv}` pair, wherever a declaration states a bare step.
 *
 * NO `stdoutTo` HERE, DELIBERATELY. This reader serves a launch target's device
 * `resolve` probe and its `after` steps, and neither is a place a file could
 * honestly be written: a probe's stdout is the document nen SEARCHES for a
 * device id -- it is an input, not an output -- and an after-step runs once a
 * long-running verb has already had this terminal. `stdoutTo` lives on the
 * lane's own invocation, where the executor captures output at all.
 */
function parseStep(
  path: string,
  pointer: string,
  value: unknown,
): { exe: string; argv: readonly string[] } {
  const raw = requireRecord(path, pointer, value);
  return {
    exe: requireString(path, `${pointer}.exe`, raw["exe"]),
    argv: requireArgv(path, `${pointer}.argv`, raw["argv"]),
  };
}

/**
 * `project.launch.<name>.device.readyWhen`, or null when the device declares no
 * readiness rule at all -- which is every declaration written before the key
 * existed, and means exactly what it meant then: a row that carries the name is
 * taken as the device.
 *
 * REFUSED AT LOAD, BY POINTER, FOR ALL FOUR SHAPES A RULE CAN BE WRONG IN, and
 * the reason is the reason every other launch key is validated here rather than
 * at the run: a rule this loader let through is a rule nen would discover it
 * could not read with somebody's phone in their hand, at the one moment they
 * are least able to go and read a schema.
 */
function parseReadyWhen(
  path: string,
  pointer: string,
  value: unknown,
  extractionSuppliesReadiness = false,
): DeviceReadiness | null {
  if (value === undefined || value === null) return null;
  const raw = requireRecord(path, pointer, value);
  refuseNearMissKey(
    path,
    pointer,
    raw,
    READY_KEYS,
    "A readiness rule",
    (meant): string => `the device would be taken as ready with '${meant}' silently unset`,
  );
  const hasField = raw["field"] !== undefined && raw["field"] !== null;
  const hasPath = raw["path"] !== undefined && raw["path"] !== null;
  if (extractionSuppliesReadiness && (hasField || hasPath)) {
    throw new SchemaError(
      path,
      pointer,
      "declares 'field' or 'path' beside device.extract.readiness. The extraction declaration owns where the state is read; readyWhen owns only which values are accepted. Remove the selector and keep 'in'",
    );
  }
  if (!extractionSuppliesReadiness && hasField === hasPath) {
    throw new SchemaError(
      path,
      pointer,
      `states ${hasField ? "BOTH 'field' and 'path'" : "neither 'field' nor 'path'"}, and a readiness rule is exactly one of the two. 'field' reads a whitespace-separated position on the device's own LINE, counted from 1; 'path' reads a dotted key off the device's own JSON OBJECT. Which of the two applies is decided by what the probe printed, not by the declaration, so a rule naming both would leave nen choosing between them against a document it has not seen yet${hasField ? "" : " -- and a rule naming neither says where to look nowhere at all"}`,
    );
  }
  const accepted = requireArray(path, `${pointer}.in`, raw["in"]).map(
    (entry, index): string => requireString(path, `${pointer}.in[${index}]`, entry),
  );
  if (accepted.length === 0) {
    throw new SchemaError(
      path,
      `${pointer}.in`,
      "is empty, so no state this probe can report would ever count as ready and every launch through this target would refuse. A readiness rule states which of the probe's OWN words mean 'this device will take a build'; if every one of them does, drop 'readyWhen' rather than listing none",
    );
  }
  return {
    field: hasField
      ? requirePositiveInteger(
          path,
          `${pointer}.field`,
          raw["field"],
          "fields, counting the row's first token as 1",
          "A field position",
        )
      : null,
    path: hasPath ? requireString(path, `${pointer}.path`, raw["path"]) : null,
    in: accepted,
    raw,
  };
}

function stringPaths(path: string, pointer: string, value: unknown): readonly string[] {
  const values = requireArray(path, pointer, value).map((entry, index): string =>
    requireString(path, `${pointer}[${index}]`, entry),
  );
  if (values.length === 0) throw new SchemaError(path, pointer, "must name at least one field path");
  return values;
}

function textField(path: string, pointer: string, value: unknown): number {
  const raw = requireRecord(path, pointer, value);
  return requirePositiveInteger(
    path,
    `${pointer}.field`,
    raw["field"],
    "fields, counting the row's first token as 1",
    "A field position",
  );
}

function parseDeviceExtraction(path: string, pointer: string, value: unknown): DeviceExtraction | null {
  if (value === undefined || value === null) return null;
  const raw = requireRecord(path, pointer, value);
  refuseNearMissKey(path, pointer, raw, EXTRACT_KEYS, "A device extraction");
  const format = requireString(path, `${pointer}.format`, raw["format"]);
  if (format === "json") {
    return {
      format,
      records: requireString(path, `${pointer}.records`, raw["records"]),
      name: stringPaths(path, `${pointer}.name`, raw["name"]),
      identifier: stringPaths(path, `${pointer}.identifier`, raw["identifier"]),
      readiness:
        raw["readiness"] === undefined ? [] : stringPaths(path, `${pointer}.readiness`, raw["readiness"]),
      raw,
    };
  }
  if (format === "text") {
    if (raw["records"] !== undefined) {
      throw new SchemaError(
        path,
        `${pointer}.records`,
        "is only valid for format 'json'; text uses one non-empty line per record",
      );
    }
    return {
      format,
      name: textField(path, `${pointer}.name`, raw["name"]),
      identifier: textField(path, `${pointer}.identifier`, raw["identifier"]),
      readiness:
        raw["readiness"] === undefined ? null : textField(path, `${pointer}.readiness`, raw["readiness"]),
      raw,
    };
  }
  throw new SchemaError(path, `${pointer}.format`, `is '${format}', expected one of: json, text`);
}

/** `project.launch.<name>.device`, or null when the target names no device. */
function parseLaunchDevice(path: string, pointer: string, value: unknown): LaunchDevice | null {
  if (value === undefined || value === null) return null;
  const raw = requireRecord(path, pointer, value);
  refuseNearMissKey(path, pointer, raw, DEVICE_KEYS, "A device");
  const extract = parseDeviceExtraction(path, `${pointer}.extract`, raw["extract"]);
  const extractionSuppliesReadiness =
    extract !== null &&
    extract.readiness !== null &&
    (typeof extract.readiness === "number" || extract.readiness.length > 0);
  if (
    extract !== null &&
    raw["readyWhen"] !== undefined &&
    raw["readyWhen"] !== null &&
    !extractionSuppliesReadiness
  ) {
    throw new SchemaError(
      path,
      `${pointer}.readyWhen`,
      "is declared beside device.extract, but extract declares no 'readiness' field. Declared extraction owns every field location; add extract.readiness, or drop readyWhen",
    );
  }
  const readyWhen = parseReadyWhen(
    path,
    `${pointer}.readyWhen`,
    raw["readyWhen"],
    extract !== null,
  );
  if (readyWhen !== null && (raw["resolve"] === undefined || raw["resolve"] === null)) {
    // A KEY WITH NOTHING TO READ IS REFUSED, exactly as a launch target's
    // `artifact` with no `{artifact}` token is. `readyWhen` is a rule about a
    // PROBE'S OUTPUT, and a device with no probe produces none: its name is its
    // id and nothing is spawned, so the rule would sit in the file looking like
    // a safety check while never being consulted -- which is worse than absent.
    throw new SchemaError(
      path,
      `${pointer}.readyWhen`,
      "is declared on a device with no 'resolve' probe. A readiness rule reads a state out of the PROBE'S output, and a device with no probe is resolved from its own name with nothing spawned -- so this rule would never be read, while reading in the file exactly like a check that is protecting the launch. Give the device a 'resolve' probe whose output carries the state, or drop 'readyWhen'",
    );
  }
  if (extract !== null && (raw["resolve"] === undefined || raw["resolve"] === null)) {
    throw new SchemaError(
      path,
      `${pointer}.extract`,
      "is declared on a device with no 'resolve' probe, so there is no output to extract. Give the device a probe or drop 'extract'",
    );
  }
  return {
    // REQUIRED, AND IT IS THE WHOLE MATCH. A device block with no name is a
    // block that says nothing nen can look for -- there is no "the only device
    // connected" here, because "the only one" is a fact about a moment rather
    // than about the declaration.
    name: requireString(path, `${pointer}.name`, raw["name"]),
    kind: optionalString(path, `${pointer}.kind`, raw["kind"]),
    resolve:
      raw["resolve"] === undefined || raw["resolve"] === null
        ? null
        : parseStep(path, `${pointer}.resolve`, raw["resolve"]),
    extract,
    readyWhen,
    raw,
  };
}

/**
 * `project.launch` -- the launch targets, PARSED rather than preserved.
 *
 * SAME THREE REFUSALS `project.targets` GETS, for the same reasons, and one
 * more that is this block's own:
 *
 *   * a wrong TYPE under a right key (`"after": {}`) -- the readers below;
 *   * a right type under a WRONG key one spelling out (`"arg"`, `"resolver"`,
 *     `"Device"`) -- `refuseNearMissKey`, which names the key it meant;
 *   * `unsupported` beside anything that would be RUN. A target with no command
 *     line has no verb, no arguments, no device and no after-steps either, and
 *     whichever half this loader chose to honour would be a choice about
 *     somebody else's machine.
 *   * `verb` IS REQUIRED on every target that is not `unsupported`, out of a
 *     closed two-member set. `dev` and `run` are different BUILDS, and a target
 *     that did not say which one it launches through would leave nen picking
 *     between a debug binary and a production one.
 *   * `lane` NAMES A DECLARED LANE OR IT IS REFUSED, by pointer, listing the
 *     ones that are -- `project.defaultLane`'s own rule, applied here for the
 *     same reason. A lane resolved at RUN time instead would put the refusal
 *     behind `--target`, so a repository whose launch block names a lane it
 *     renamed last week would load clean and refuse only when somebody tried to
 *     launch. This block is loaded by `nen schema check`; that is where the
 *     mistake is cheap.
 *   * `artifact` IS A NON-EMPTY STRING. The containment check lives in
 *     ../shu/run.ts, which has a repository root to compare a path against;
 *     what is refused here is the shape, and an EMPTY string specifically --
 *     `""` would substitute into an after-step as nothing at all, turning
 *     `install <path>` into `install` and leaving a caller with a tool's own
 *     usage message instead of nen's.
 *
 * `$`-prefixed keys are metadata and are skipped; every other key preserves its
 * whole entry on `raw`, as everywhere in this schema.
 */
function parseLaunch(
  path: string,
  value: unknown,
  lanes: Readonly<Record<string, Lane>>,
): Record<string, LaunchTarget> {
  if (value === undefined || value === null) return {};
  const record = requireRecord(path, "project.launch", value);
  // `Object.create(null)` for `parseTargets`'s reason, verbatim: a target named
  // `__proto__` on an ordinary object literal sets the prototype instead of
  // adding an own property, so it would vanish from the map AND from the
  // listing every refusal prints.
  const launch: Record<string, LaunchTarget> = Object.create(null) as Record<string, LaunchTarget>;
  for (const [name, entry] of Object.entries(record)) {
    if (name.startsWith("$")) continue;
    const pointer = `project.launch.${name}`;
    const raw = requireRecord(path, pointer, entry);
    refuseNearMissKey(path, pointer, raw, LAUNCH_KEYS, "A launch target");
    const unsupported =
      raw["unsupported"] === undefined || raw["unsupported"] === null
        ? null
        : // THE SENTENCE IS REQUIRED, NOT JUST THE KEY -- `parseInvocation`'s
          // rule and `parseTargets`'s, in the same words, because this key
          // answers at the same exit code.
          requireString(path, `${pointer}.unsupported`, raw["unsupported"]);
    if (unsupported !== null) {
      const runnable = ["verb", "lane", "args", "artifact", "device", "after"].filter(
        (key): boolean => raw[key] !== undefined && raw[key] !== null,
      );
      if (runnable.length > 0) {
        throw new SchemaError(
          path,
          pointer,
          `declares 'unsupported' and also ${runnable.map((key): string => `'${key}'`).join(", ")}. A launch target that has no command line at all has no verb, lane, arguments, artifact, device or after-steps either; state one or the other`,
        );
      }
      launch[name] = {
        name,
        verb: null,
        lane: null,
        args: [],
        artifact: null,
        device: null,
        after: [],
        unsupported,
        why: optionalString(path, `${pointer}.why`, raw["why"]),
        raw,
      };
      continue;
    }
    const after = raw["after"];
    const lane = optionalString(path, `${pointer}.lane`, raw["lane"]);
    if (lane !== null) requireDeclaredLane(path, `${pointer}.lane`, lane, lanes);
    const artifact = optionalString(path, `${pointer}.artifact`, raw["artifact"]);
    if (artifact === "") {
      throw new SchemaError(
        path,
        `${pointer}.artifact`,
        "is an empty string. It is the repo-relative path {artifact} stands for, and an empty one would substitute into an after-step as nothing at all -- leaving the installer a shorter command line and the caller a tool's own usage message instead of a refusal from nen. Write the path, or drop the key and let {artifact} be the verb's first declared artifact",
      );
    }
    launch[name] = {
      name,
      verb: requireEnum(path, `${pointer}.verb`, raw["verb"], LAUNCH_VERBS),
      lane,
      args: optionalStrings(path, `${pointer}.args`, raw["args"]),
      artifact,
      device: parseLaunchDevice(path, `${pointer}.device`, raw["device"]),
      after:
        after === undefined || after === null
          ? []
          : requireArray(path, `${pointer}.after`, after).map(
              (step, index): { exe: string; argv: readonly string[] } =>
                parseStep(path, `${pointer}.after[${index}]`, step),
            ),
      unsupported: null,
      why: optionalString(path, `${pointer}.why`, raw["why"]),
      raw,
    };
  }
  return launch;
}

/**
 * The project-level BLOCK keys whose own name is guarded against a near-miss,
 * each with what a silently-preserved misspelling of it would cost.
 *
 * TWO OF ELEVEN, AND THAT IS A SCOPE RATHER THAN AN INCONSISTENCY. Both are
 * OPTIONAL blocks whose ABSENCE MEANS `{}` or `null`, so `"launches": { … }`,
 * `"Launch": { … }`, `"evidences": { … }` or `"Evidence": { … }` is preserved
 * verbatim, read by nobody, and the verb that wanted it answers "this
 * repository declares none" about a file that plainly declares plenty. Both are
 * also NEW enough that nothing in the field can already be relying on a
 * misspelling of them.
 *
 * `targets`, `hosts`, `toolchain` and `profiles` have the identical hole and
 * are still deliberately NOT swept: widening this to them would refuse
 * declarations already written against 0.3.0 -- a parked `"host"` or `"target"`
 * key is a near-miss of a real one -- and that is a change with its own blast
 * radius rather than a rider on this one. `targets` keeps the guard it has,
 * which is the PER-ENTRY one (`refuseNearMissKey` on each target's four keys).
 */
const GUARDED_BLOCK_KEYS: readonly { readonly key: string; readonly cost: string }[] = [
  {
    key: "launch",
    cost:
      "the block nen reads for 'nen shu dev|run --target'. Preserved as an unknown key it would be read by nobody, and every --target this repository declares would be refused as undeclared",
  },
  {
    key: "evidence",
    cost:
      "the block nen reads for 'nen shu evidence'. Preserved as an unknown key it would be read by nobody, and that verb would refuse at exit 2 saying this repository declares no evidence block -- about a file that plainly declares one",
  },
];

/** A project-level block key one typo from a guarded one, refused by name. */
function refuseNearMissBlockKey(path: string, raw: Readonly<Record<string, unknown>>): void {
  for (const key of Object.keys(raw)) {
    if (key.startsWith("$")) continue;
    for (const { key: known, cost } of GUARDED_BLOCK_KEYS) {
      if (key === known) continue;
      const how = nearMissOf(key, known);
      if (how === null) continue;
      throw new SchemaError(
        path,
        `project.${key}`,
        `${how}, ${cost}. Spell it '${known}'`,
      );
    }
  }
}

export function parseProjectBlock(path: string, value: unknown): ProjectBlock {
  const raw = requireRecord(path, "project", value);
  if (raw["lanes"] === undefined) {
    throw new SchemaError(
      path,
      "project.lanes",
      "expected the lane map, got nothing (the field is absent). A stack is a PER-LANE property in this schema -- one repository is routinely several builds -- so there is no lane-free shorthand to fall back on",
    );
  }
  if (raw["verbs"] === undefined) {
    throw new SchemaError(
      path,
      "project.verbs",
      "expected the per-lane verb map, got nothing (the field is absent). A project block with no verbs declares a stack nothing can be run against; state the verbs, using {\"unsupported\": \"<why>\"} for the ones this repository genuinely has none of",
    );
  }
  refuseNearMissBlockKey(path, raw);
  const lanes = parseLanes(path, raw["lanes"]);
  const defaultLaneRaw = raw["defaultLane"];
  const defaultLane = optionalString(path, "project.defaultLane", defaultLaneRaw);
  if (defaultLane !== null) requireDeclaredLane(path, "project.defaultLane", defaultLane, lanes);
  const kindRaw = optionalString(path, "project.kind", raw["kind"]);
  const kind = kindRaw === null ? null : DECLARED_REPO_KINDS.find((candidate): boolean => candidate === kindRaw);
  if (kind === undefined) {
    throw new SchemaError(path, "project.kind", `expected one of ${DECLARED_REPO_KINDS.join(", ")}, got '${kindRaw}'`);
  }
  return {
    scenario: optionalString(path, "project.scenario", raw["scenario"]),
    kind,
    lanes,
    defaultLane,
    verbs: parseVerbs(path, raw["verbs"], lanes),
    toolchain:
      raw["toolchain"] === undefined || raw["toolchain"] === null
        ? {}
        : parseToolchain(path, raw["toolchain"]),
    preconditions:
      raw["preconditions"] === undefined || raw["preconditions"] === null
        ? {}
        : parsePreconditions(path, raw["preconditions"], lanes),
    profiles: optionalRecord(path, "project.profiles", raw["profiles"]),
    targets: parseTargets(path, raw["targets"]),
    launch: parseLaunch(path, raw["launch"], lanes),
    hosts:
      raw["hosts"] === undefined || raw["hosts"] === null
        ? {}
        : parseHosts(path, "project.hosts", raw["hosts"]),
    evidence:
      raw["evidence"] === undefined || raw["evidence"] === null
        ? null
        : parseEvidence(path, raw["evidence"]),
    raw,
  };
}

/** The three keys `mechanical` is made of. Nen's, not the repo's. */
const MECHANICAL_KEYS: readonly string[] = ["manifests", "changelog", "mirrors"];

/** The two keys one `mechanical.mirrors[]` entry is made of. */
const MECHANICAL_MIRROR_KEYS: readonly string[] = ["paths", "regenerate"];

/**
 * One repo-relative glob. Absolute and backslashed paths are refused: git
 * reports conflicted paths repo-relative with `/`, so either shape would
 * match nothing on every run -- a declaration that silently classifies
 * nothing, which is the failure this block exists to end.
 */
function requireRepoGlob(path: string, pointer: string, value: unknown): string {
  const glob = requireString(path, pointer, value);
  if (glob === "") throw new SchemaError(path, pointer, "is an empty string; a glob that names nothing matches nothing");
  if (ABSOLUTE_PATH.test(glob) || glob.includes("\\")) {
    throw new SchemaError(
      path,
      pointer,
      `${JSON.stringify(glob)} is not a repo-relative, '/'-separated glob. git reports every conflicted path relative to the repository root with '/', so this would match nothing`,
    );
  }
  return glob;
}

/**
 * A mechanical glob that matches `nen/contract.json` itself is refused
 * (hanten N7): the declaration would class its own conflict as mechanical,
 * and a caller following the printed steps would stage a file nen then
 * cannot read.
 */
function repoGlobs(path: string, pointer: string, value: unknown): readonly string[] {
  if (value === undefined || value === null) return [];
  return requireArray(path, pointer, value).map((item, index): string => {
    const at = `${pointer}[${index}]`;
    const glob = requireRepoGlob(path, at, item);
    if (matchesGlob(CONTRACT_FILE, glob)) {
      throw new SchemaError(
        path,
        at,
        `${JSON.stringify(glob)} matches ${CONTRACT_FILE} -- the file this block lives in. A conflict on the declaration is never mechanical; narrow the glob so it cannot reach it`,
      );
    }
    return glob;
  });
}

// A mirror glob made of nothing but `*` and `/` is refused: whatever its
// spelling (`*`, `**`, `***`, `*/**`, `**/*`), it names paths by depth alone,
// never by a generated directory, so nearly every conflict would be classed
// a mirror's and the stop would read as mechanical whatever conflicted.
const WHOLE_TREE_GLOB = /^[*/]+$/;

/**
 * `mechanical` -- what `nen wc catch-up` may call a MECHANICAL conflict
 * (zheref/nen#326): a version manifest bumped on both sides, a changelog
 * whose top section both sides added, a generated mirror both sides
 * regenerated. Parsed rather than preserved, for the reason every acting
 * block here is: a mistyped key preserved on `raw` would classify every
 * conflict as `other`, and the verb would keep handing the same three
 * shapes back as hand work while the file plainly declares them.
 *
 * NOTHING HERE IS EVER SPAWNED BY THE VERB THAT READS IT. `regenerate` is
 * printed as the command to run, because a catch-up that ran a generator
 * would be resolving a conflict, and nen picks no side.
 */
export function parseMechanical(path: string, value: unknown): MechanicalBlock {
  const raw = requireRecord(path, "mechanical", value);
  refuseNearMissKey(
    path,
    "mechanical",
    raw,
    MECHANICAL_KEYS,
    "mechanical",
    (meant): string =>
      `'nen wc catch-up' would classify every '${meant}' conflict as 'other' and exit 1 as though nothing were declared`,
  );
  const manifests = repoGlobs(path, "mechanical.manifests", raw["manifests"]);
  const changelog = repoGlobs(path, "mechanical.changelog", raw["changelog"]);
  const mirrorsRaw = raw["mirrors"] === undefined || raw["mirrors"] === null ? [] : requireArray(path, "mechanical.mirrors", raw["mirrors"]);
  const mirrors = mirrorsRaw.map((item, index): MechanicalMirror => {
    const at = `mechanical.mirrors[${index}]`;
    const entry = requireRecord(path, at, item);
    refuseNearMissKey(path, at, entry, MECHANICAL_MIRROR_KEYS, at, (meant): string =>
      meant === "paths"
        ? "no conflicted path would ever be classified as this mirror's"
        : "'nen wc catch-up' would have no regenerate command to print for this mirror",
    );
    if (entry["paths"] === undefined) {
      throw new SchemaError(path, `${at}.paths`, "expected the glob list, got nothing (the field is absent). A mirror covering no paths classifies nothing");
    }
    const paths = repoGlobs(path, `${at}.paths`, entry["paths"]);
    paths.forEach((glob, globIndex): void => {
      if (WHOLE_TREE_GLOB.test(glob)) {
        throw new SchemaError(
          path,
          `${at}.paths[${globIndex}]`,
          `${JSON.stringify(glob)} covers the whole tree, so every conflicted path would be classed this mirror's and the stop would read as mechanical whatever conflicted. Name the generated directory`,
        );
      }
    });
    if (paths.length === 0) {
      throw new SchemaError(path, `${at}.paths`, "is an empty array. A mirror covering no paths classifies nothing");
    }
    if (entry["regenerate"] === undefined) {
      throw new SchemaError(
        path,
        `${at}.regenerate`,
        "expected the argv that regenerates these paths, got nothing (the field is absent). A generated tree is only mechanical because a command rewrites it; without one the conflict is hand work",
      );
    }
    return { paths, regenerate: requireArgv(path, `${at}.regenerate`, entry["regenerate"]), raw: entry };
  });
  if (manifests.length === 0 && changelog.length === 0 && mirrors.length === 0) {
    throw new SchemaError(
      path,
      "mechanical",
      "declares no manifests, no changelog and no mirrors. A block that classifies nothing is indistinguishable from one that was never declared; state at least one, or delete the block",
    );
  }
  return { manifests, changelog, mirrors, raw };
}

// ── precedence (HR-1) ───────────────────────────────────────────────────────
//
// ONE ORDERED LIST OF CANON SOURCES, FIRST WINS. Hatsu's ruling HR-1 replaced a
// three-item prose order with this machine-readable list, and asked that
// `nen schema check` validate it. The list is checked by SHAPE ONLY (delivery
// round on zheref/nen#498, reading 10): each entry is a `<plane>.CON`, a dotted
// source name (`roster.ruling`) or a repository-relative path, non-empty and
// unique. A closed list in this binary would gate a G4 canon ruling -- a new
// source, a renamed one -- on a nen release. The six sources the consumer
// names today stay as DOCUMENTED KNOWN NAMES: an entry one edit from one of
// them is refused as the typo it almost certainly is, because a typo'd entry
// would sit in the list, outrank everything after it, and point at nothing.
// The ORDER is the repository's own and is never checked against any
// preferred order -- nen detects and validates; it does not decide which text
// wins.

/**
 * The sources a consumer names today: documented known names, used to refuse
 * a near-miss (one edit away) as a typo. Not a closed vocabulary -- any entry
 * of the right shape is read.
 */
export const PRECEDENCE_SOURCES = [
  "skill.hardLimit",
  "roster.ruling",
  "nen/decisions.json",
  "docs/WORKFLOW.md",
  "docs/PROCESS.md",
  "handbooks",
] as const;

/**
 * A governance plane's constitution clauses, `<plane>.CON`. THE PLANE'S NAME IS
 * DATA (§3, names are data): this binary ships no system's name, so the plane
 * is the repository's to spell and only the SHAPE is checked -- a lower-case
 * slug, a dot, `CON`. One such entry per plane; the uniqueness rule below
 * refuses the same plane twice.
 */
export const CON_SOURCE = /^[a-z][a-z0-9-]*\.CON$/;

/** A `precedence` entry: one of the fixed sources, or a `<plane>.CON`. */
export type PrecedenceSource = string;

/** A dotted source name (`roster.ruling`, `skill.hardLimit`). */
const DOTTED_SOURCE = /^[a-z][A-Za-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*)+$/;
/** A repository-relative path or bare name (`docs/WORKFLOW.md`, `handbooks`): no leading '/', no '..', no empty segment. */
const PATH_SOURCE = /^(?![/\\])(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

/** Whether `name` has a precedence source's shape: `<plane>.CON`, a dotted name, or a repository-relative path. */
export function precedenceShape(name: string): boolean {
  if (CON_SOURCE.test(name)) return true;
  // A last segment that spells CON in any other way is a malformed plane entry, never a dotted name.
  if (/\.con$/i.test(name)) return false;
  return DOTTED_SOURCE.test(name) || PATH_SOURCE.test(name);
}

export function parsePrecedence(path: string, value: unknown): readonly PrecedenceSource[] | null {
  if (value === undefined || value === null) return null;
  const list = requireArray(path, "precedence", value);
  if (list.length === 0) {
    throw new SchemaError(
      path,
      "precedence",
      "is an empty array. A precedence that ranks nothing decides no disagreement; list the sources first-wins, or delete the key",
    );
  }
  const seen = new Map<string, number>();
  return list.map((item, index): PrecedenceSource => {
    const pointer = `precedence[${index}]`;
    const name = requireString(path, pointer, item);
    const known = (PRECEDENCE_SOURCES as readonly string[]).includes(name);
    const meant = known ? undefined : PRECEDENCE_SOURCES.find((source): boolean => withinOneEdit(name, source) || source.toLowerCase() === name.toLowerCase());
    if (!known && (meant !== undefined || !precedenceShape(name))) {
      throw new SchemaError(
        path,
        pointer,
        `${JSON.stringify(name)} is not a precedence source.${meant === undefined ? "" : ` It is one edit from '${meant}'.`} A source is '<plane>.CON' for a governance plane's constitution clauses (a lower-case slug, a dot, CON), a dotted source name (as ${PRECEDENCE_SOURCES[1]}), or a repository-relative path (as ${PRECEDENCE_SOURCES[3]}); the names in use are ${PRECEDENCE_SOURCES.join(", ")}. An entry no reader can locate would outrank every source after it and point at nothing`,
      );
    }
    const previous = seen.get(name);
    if (previous !== undefined) {
      throw new SchemaError(
        path,
        pointer,
        `repeats precedence[${previous}] ('${name}'). A source ranked twice has two ranks, and a reader comparing two sources would get whichever one it found first`,
      );
    }
    seen.set(name, index);
    return name;
  });
}

/**
 * `precedenceRestatedIn` (zheref/nen#474): the repository-relative files that
 * restate the order in prose. HOW A FILE RESTATES IT IS ONE FIXED SHAPE: a run
 * of two or more code spans joined by `**>**`, wrapped across lines or not --
 * Hatsu's form (`` `a` **>** `b` ``). The key names the files rather than nen
 * guessing which prose is a restatement, so a file that restates nothing is
 * never read, and a declared file that no longer carries one is a finding.
 */
export function parsePrecedenceRestatedIn(path: string, value: unknown, precedence: readonly PrecedenceSource[] | null): readonly string[] | null {
  if (value === undefined || value === null) return null;
  const list = requireArray(path, "precedenceRestatedIn", value);
  if (precedence === null) {
    throw new SchemaError(path, "precedenceRestatedIn", "names files that restate 'precedence', and this file declares no 'precedence' to hold them to. Declare the order, or delete the key");
  }
  if (list.length === 0) {
    throw new SchemaError(path, "precedenceRestatedIn", "is an empty array. A restatement list that names no file checks nothing; name the files, or delete the key");
  }
  const seen = new Map<string, number>();
  return list.map((item, index): string => {
    const pointer = `precedenceRestatedIn[${index}]`;
    const file = requireString(path, pointer, item);
    if (!PATH_SOURCE.test(file)) {
      throw new SchemaError(path, pointer, `${JSON.stringify(file)} is not a repository-relative file path (no leading '/', no '..', no empty segment)`);
    }
    const previous = seen.get(file);
    if (previous !== undefined) throw new SchemaError(path, pointer, `repeats precedenceRestatedIn[${previous}] ('${file}')`);
    seen.set(file, index);
    return file;
  });
}

/** One prose restatement of the order: the code spans in sequence, and the 1-based line it starts on. */
export interface PrecedenceRestatement {
  readonly line: number;
  readonly sequence: readonly string[];
}

const RESTATEMENT_RUN = /`([^`\n]+)`(?:\s*\*\*>\*\*\s*`[^`\n]+`)+/g;

/**
 * Every run of two or more code spans joined by `**>**` in `text`, outside
 * fenced code blocks. CRLF reads as LF; a run may wrap across lines.
 */
export function findPrecedenceRestatements(text: string): readonly PrecedenceRestatement[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let fence: string | null = null;
  const visible = lines.map((line): string => {
    const opener = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null && opener !== null) {
      fence = (opener[1] as string)[0] as string;
      return "";
    }
    if (fence !== null) {
      if (new RegExp(`^\\s{0,3}${fence === "`" ? "`" : "~"}{3,}\\s*$`).test(line)) fence = null;
      return "";
    }
    return line;
  });
  const joined = visible.join("\n");
  const found: PrecedenceRestatement[] = [];
  for (const match of joined.matchAll(RESTATEMENT_RUN)) {
    const sequence = [...match[0].matchAll(/`([^`\n]+)`/g)].map((span): string => (span[1] as string).trim());
    found.push({ line: joined.slice(0, match.index).split("\n").length, sequence });
  }
  return found;
}

/** The findings for one restating file: none when every run equals `precedence` and at least one run exists. */
export function precedenceRestatementFindings(file: string, text: string, precedence: readonly PrecedenceSource[]): readonly string[] {
  const runs = findPrecedenceRestatements(text);
  if (runs.length === 0) {
    return [`${file}: restates no order -- no run of code spans joined by '**>**' (declared in precedenceRestatedIn)`];
  }
  const findings: string[] = [];
  for (const run of runs) {
    if (run.sequence.length === precedence.length && run.sequence.every((entry, index): boolean => entry === precedence[index])) continue;
    const at = run.sequence.findIndex((entry, index): boolean => entry !== precedence[index]);
    const where = at === -1 ? `it stops after ${run.sequence.length} of ${precedence.length} sources` : `position ${at + 1} reads '${run.sequence[at] ?? ""}' where the array has '${precedence[at] ?? "(nothing)"}'`;
    findings.push(`${file}:${run.line}: restates ${run.sequence.join(" > ")} -- drifted from precedence (${where})`);
  }
  return findings;
}

/** A root key one edit from `precedence`, refused by the name it meant. */
function refuseNearMissPrecedence(path: string, raw: Readonly<Record<string, unknown>>): void {
  for (const key of Object.keys(raw)) {
    if (key.startsWith("$") || key === "precedence" || !withinOneEdit(key, "precedence")) continue;
    throw new SchemaError(
      path,
      key,
      `is one edit from 'precedence', which IS a key nen reads, and is not itself one. Every other root key is preserved verbatim, which is exactly why this one cannot be: '${key}' would be kept, read by nobody, and the repository's precedence would go unvalidated. Fix the spelling`,
    );
  }
}

export function parseContract(
  path: string,
  location: SchemaLocation,
  value: unknown,
): RepositoryContract {
  const raw = requireRecord(path, "(root)", value);
  const hasDependency = raw["dependency"] !== undefined && raw["dependency"] !== null;
  const hasProject = raw["project"] !== undefined && raw["project"] !== null;
  const hasMechanical = raw["mechanical"] !== undefined && raw["mechanical"] !== null;
  refuseNearMissPrecedence(path, raw);
  const precedence = parsePrecedence(path, raw["precedence"]);
  const precedenceRestatedIn = parsePrecedenceRestatedIn(path, raw["precedenceRestatedIn"], precedence);
  if (!hasDependency && !hasProject && !hasMechanical && precedence === null) {
    const stray = Object.keys(raw).filter((key): boolean => !key.startsWith("$"));
    throw new SchemaError(
      path,
      "(root)",
      `declares neither a "dependency" block (what this repository needs FROM nen) nor a "project" block (what nen needs to know ABOUT it) -- nor a "mechanical" block (the conflict set 'nen wc catch-up' classifies), nor a "precedence" list (HR-1) -- so nothing can ever read it. ${
        stray.length === 0
          ? "The file is empty of both; delete it, or add the block you meant."
          : `Its top-level keys are [${stray.join(", ")}] -- if this file was moved here from a root 'nen.contract.json', wrap that object in a "dependency" key.`
      }`,
    );
  }
  return {
    path,
    location,
    // `$schema` IS A `$`-KEY LIKE EVERY OTHER, and this loader's header says
    // those are "read by nobody". Requiring it to be a STRING made it the one
    // `$`-key that could FAIL a document -- a repository whose `$schema` is an
    // object (a JSON Schema written inline, a `{"id": …, "version": …}` pair)
    // would be refused over a field nen does not use. It is surfaced when it
    // happens to be a string, ignored otherwise, and preserved either way by
    // `raw`, which is what every other `$`-key already gets.
    schema: typeof raw["$schema"] === "string" && raw["$schema"] !== "" ? raw["$schema"] : null,
    dependency: hasDependency ? parseDependencyBlock(path, raw["dependency"]) : null,
    project: hasProject ? parseProjectBlock(path, raw["project"]) : null,
    mechanical: hasMechanical ? parseMechanical(path, raw["mechanical"]) : null,
    precedence,
    precedenceRestatedIn,
    raw,
  };
}

/**
 * Read and validate `nen/contract.json`.
 *
 * OPTIONAL LIKE `gates.json`: an absent file is not an error here. The caller
 * decides -- `nen schema check` reports it as absent, and a verb that needs a
 * block refuses by name. `readSchemaJson`'s own ENOENT sentence is what
 * `checkTaxonomy` branches on, so it is passed through untouched.
 */
export function loadContract(repoRoot: string): RepositoryContract {
  const { path, text, location } = readSchemaFile(repoRoot, CONTRACT_FILE);
  // A REPEATED KEY UNDER `project.targets` IS REFUSED BEFORE PARSING
  // (zheref/nen#300, Feitan N1): `{"nonProduction": false, "nonProduction":
  // true}` reads as `true` to `JSON.parse` and as `false` to a reviewer. The
  // scan is the one gates.json goes through; the rest of this file has not
  // adopted the rule, so a repeat elsewhere is left to `JSON.parse` as before.
  refuseDuplicateKeyWithin(path, text, "project.targets");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new SchemaError(path, null, `is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  return parseContract(path, location, value);
}

/** A one-line `nen schema check` summary of what the file declares. */
export function describeContract(contract: RepositoryContract): string {
  const blocks: string[] = [];
  if (contract.dependency !== null) {
    blocks.push(
      `dependency (nen >= ${contract.dependency.minimum}, pinned ${contract.dependency.pinnedRef})`,
    );
  }
  if (contract.project !== null) {
    const lanes = Object.keys(contract.project.lanes);
    const verbs = Object.values(contract.project.verbs).reduce(
      (sum, perLane): number => sum + Object.keys(perLane).length,
      0,
    );
    const tools = Object.keys(contract.project.toolchain).length;
    blocks.push(
      `project (${lanes.length} ${lanes.length === 1 ? "lane" : "lanes"}: ${lanes.join(", ")}; ${verbs} ${verbs === 1 ? "verb" : "verbs"}; ${tools} toolchain ${tools === 1 ? "entry" : "entries"})`,
    );
  }
  if (contract.mechanical !== null) {
    const { manifests, changelog, mirrors } = contract.mechanical;
    blocks.push(
      `mechanical (${manifests.length} manifest ${manifests.length === 1 ? "glob" : "globs"}, ${changelog.length} changelog ${changelog.length === 1 ? "glob" : "globs"}, ${mirrors.length} ${mirrors.length === 1 ? "mirror" : "mirrors"})`,
    );
  }
  if (contract.precedence !== null) {
    blocks.push(`precedence (${contract.precedence.length} ${contract.precedence.length === 1 ? "source" : "sources"}: ${contract.precedence.join(" > ")}${contract.precedenceRestatedIn === null ? "" : `; restated in ${contract.precedenceRestatedIn.join(", ")}`})`);
  }
  return blocks.join(", ");
}
