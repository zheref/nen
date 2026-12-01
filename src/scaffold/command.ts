// src/scaffold/command.ts -- `nen scaffold init`, `nen scaffold new` and
// `nen scaffold migrate`.
//
// WHY THE JOIN IS HERE. ./templates.ts reads the profiles pack and spawns
// nothing; the closing toolchain check spawns the version probes the target
// repository declares. ../profiles/inertness.test.ts computes its rule from the
// SEAM, so the two halves cannot be one module -- and the join has to live in a
// module that imports no seam of its own. This file is that module: it holds
// `Command` objects and calls them, exactly as ../shu/command.ts joins
// ../shu/detect.ts (which reads the pack) with ../shu/run.ts (which spawns).
//
// THE CHECK IS `nen shu tools` ITSELF, NOT A SECOND OPINION ABOUT IT. It runs
// that verb in-process with `--json`, then renders the document it produced
// with that verb's own renderer. A scaffold that re-derived the table would be
// a second implementation of a host verdict, free to disagree with the one the
// caller gets from running `shu tools` directly -- and it would disagree
// silently, because both would look right.

import { assertRepoRoot } from "../repo/root.js";
import { commaList } from "../cli/comma.js";
import { ENV_VAR_NAME } from "../schema/contract.js";
import { TRAILER_KEY } from "../schema/workflow.js";
import {
  emit,
  requireRepoFlag,
  requireSubcommand,
  requireValue,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { mergeFlags } from "../cli/command.js";
import { parseArgs } from "../cli/args.js";
import type { Io } from "../index.js";
import { shuCommand } from "../shu/command.js";
import { renderToolsReport, type ToolsReport } from "../shu/tools.js";
import { PROGRAM } from "../version.js";
import { executeNative } from "./native-exec.js";
import { scaffoldHookOnly, scaffoldInit, type ScaffoldInitResult, type ToolsOutcome } from "./init.js";
import { renderMigrate, scaffoldMigrate } from "./migrate.js";
import { scaffoldNew, type ScaffoldNewResult } from "./new.js";
import { defaultAgentTrailer, freshTreeSupport, nativeHandoffStacks, resolveStackId } from "./templates.js";

// A trailer key is interpolated into the hook both as an ERE inside a
// single-quoted shell string and inside a double-quoted echo string (see
// ../scaffold/hook.ts). Anything outside a git trailer key's own legal
// charset either changes what the hook matches (a regex metacharacter) or
// breaks out of the quoting (a quote character) -- refusing it here is both
// safer and more honest than trying to escape a key that was never a valid
// trailer key to begin with.
//
// THE RULE IS THE SCHEMA'S, IMPORTED RATHER THAN RESTATED. The same question
// is asked of every key `nen/workflow.json`'s `commits` block lists, and those
// keys reach the same hook by the same route (../schema/workflow.ts's
// TRAILER_KEY) -- a second copy here would be a second rule the day either is
// widened, exactly as MARKER_ENV_VAR below already avoids.
// `--marker-env` asks the SAME question the declaration loader asks of the
// variable names `project.targets.<name>.requiresEnv` and an `env` precondition
// state (../schema/contract.ts's ENV_VAR_NAME): "is this a name an environment
// variable can have". It used to be a second copy of that regex here, which is
// a second rule the day either is widened.
const MARKER_ENV_VAR = ENV_VAR_NAME;

/**
 * The three fresh-tree lists, rendered for `--help`.
 *
 * NO STACK ID IS SPELLED IN THIS FILE. ./templates.test.ts sweeps every module
 * of this family for a toolchain name and this text would carry four, so the
 * ids come out of the packs at render time -- which also means a stack that
 * gains or loses a template updates `--help` on the same commit.
 */
function freshTreeLines(): string {
  const support = freshTreeSupport();
  const list = (ids: readonly string[]): string => (ids.length === 0 ? "(none)" : ids.join(", "));
  return [
    `  'new' writes a tree for:      ${list(support.freshTree)}`,
    `  'init' only (no fresh tree):  ${list(support.initOnly)}`,
    `  native generator (--run-native): ${list(nativeHandoffStacks("generator"))}`,
    `  manual IDE handoff (printed):    ${list(nativeHandoffStacks("manual"))}`,
    `  no template at all:           ${list(support.noTemplate)} -- 'init' adds no workflow and says so`,
  ].join("\n");
}

function usageText(): string {
  return `nen scaffold -- stand a repository up: the taxonomy layer, the stack layer, and the CI file.

usage:
  nen scaffold init --repo <path> --marker-env <VAR>
                    [--agent-trailer <key>] [--run-trailer <key>]
                    [--directories src,tests,docs]
                    (--stack <id> | --accept-detected)
                    [--hook-path .git/hooks/commit-msg] [--force]
                    [--canon-values-path .claude/canon-values.yml] [--scenario <name>]
                    [--lint-argv '["tool","argument"]'] [--nen-ref vX.Y.Z] [--install-tools] [--dry-run] [--json]

  nen scaffold init --repo <path> --hook-only --marker-env <VAR> [--agent-trailer <key>]
                    [--run-trailer <key>] [--hook-path <dir>/commit-msg] [--force] [--dry-run] [--json]

  nen scaffold new --stack <id> --name <project> --dir <path>
                   [--marker-env <VAR> [--agent-trailer <key>] [--run-trailer <key>]]
                   [--nen-ref vX.Y.Z] [--run-native] [--dry-run] [--json]

  nen scaffold migrate --repo <path> [--dry-run] [--json]

'init' works on an EXISTING repository. It creates every --directories entry
that does not exist, installs the trailer-enforcing commit-msg hook (a NEW
mechanism -- see ../scaffold/hook.ts), writes a canon-values.yml template when
--canon-values-path is given and nothing is there yet, COPIES any of the four
taxonomy files still under 'schemas/' into 'nen/' (never a move, never a
delete -- the removal command is printed), writes nen/contract.json's project
block into absence, adds the stack's CI workflow (one job per lane when the
proposal declares several, or a note naming the manual step when a lane's stack
has no template -- zheref/nen#586), appends '.nen/' to
.gitignore, and ends by running 'nen shu tools' in CHECK mode -- printing what
this host is missing and the --install command, rather than installing
anything. --install-tools is the explicit flag that runs the install.

'new' works on a FRESH tree: an empty or nonexistent --dir, never merged into.
It writes the stack template's files with {{name}} substituted, the CI
workflow, .gitignore, the hook when a trailer convention is stated, and
nen/contract.json -- proposed by 'nen shu detect' off the marker it just
wrote, so a scaffolded project and a declared one cannot disagree. EVERY
post-step (git init, a dependency install, a native prebuild) is PRINTED and
none is run except the declared native generator under explicit --run-native.
Native plans write no placeholder markers; manual IDE seats stay manual. It sits BESIDE a full project scaffolder rather than replacing
one: it ports the toolchain/CI/declaration slice only.

NEN NEVER GUESSES A STACK. 'init' takes --stack <id> or --accept-detected (the
caller confirming the proposal 'nen shu detect' prints, seats and notes and
all); with neither it refuses at exit 2 naming both. 'new' requires --stack.

NOT EVERY STACK HAS A FRESH-TREE FORM, and this list is read out of the packs
rather than written here:
${freshTreeLines()}
A stack with a template and no tree has one because its stack MARKER is not
text -- a downloaded jar, or an IDE-authored project document -- and a
fabricated marker is a declaration that lies about a tree 'nen shu build' then
cannot build. Each refusal names the way forward.

--nen-ref pins the nen release the generated workflow fetches. Left off, nen
writes the greater of this binary's own version and the minimum
templates/index.json declares (the first release carrying the 'nen shu' verbs
the workflow runs) -- and says so, because nen cannot verify offline that a
release exists for a ref. A --nen-ref below that minimum is refused by name.
'init' prefers this repository's own nen/contract.json dependency.pinnedRef
when it has one and that pin is not below the minimum.

--agent-trailer/--run-trailer/--marker-env are caller data: which trailer
key(s) and which environment variable mark an automated commit is this
system's own convention, never a literal shipped here (--marker-env has no
default: no environment-variable name is anybody's ratified convention).
Each must be a legal git trailer key / shell identifier (--agent-trailer,
--run-trailer: [A-Za-z0-9][A-Za-z0-9-]*; --marker-env: [A-Za-z_][A-Za-z0-9_]*)
-- refused otherwise, since each is interpolated into the generated hook
script. --marker-env is REQUIRED on 'init', and is the flag 'new' treats as
"install the hook" -- omitted on 'new' (with neither of the other two
stated), the hook becomes a printed post-step. --agent-trailer is OPTIONAL:
omitted, it defaults to '${defaultAgentTrailer()}', this project family's own
CI-plane provenance trailer (docs/USAGE.md's "Two provenance trailers", the
maintainer's 2026-09-10 ruling, zheref/nen#164) -- state a different key to
use a different one. --run-trailer is OPTIONAL with no default; when given,
the written policy's commits.runTrailer takes it, and the generated hook's
automated half then requires a run identifier too, alongside the one
attribution trailer --agent-trailer resolved to (zheref/nen#167).

--hook-path defaults to .git/hooks/commit-msg, and names the DIRECTORY both
generated hooks go in: the trunk guard is written as 'pre-commit' beside it,
with no flag of its own. In a checkout whose .git is a gitdir file the two
hook rows are refused (exit 1) and the rest is written: a linked worktree is
told to run from the main checkout to install the shared hooks; a submodule or
--separate-git-dir repository is told its hooks live in its own git directory.
Pass --hook-path for hooks configured inside this checkout. Nen does not read
core.hooksPath; state its matching hook path explicitly when configured. An
explicit --hook-path outside .git/ that a symlink leads out of the repository
is refused at exit 2 before any write.
When a DIFFERENT hook already exists at either path,
init REFUSES rather than overwriting it silently; pass --force to replace it
(the existing hook is backed up to '<path>.bak' first). A hook with identical
generated content is left alone either way (idempotent). The same
refuse-rather-than-overwrite rule covers the CI workflow, the declaration and a
conflicting migration -- all at exit 1, with no --force for any of them.

BOTH HOOKS ARE MADE OUT OF nen/workflow.json, and 'init' writes that file into
absence when there is none. The commit-msg guard bakes in, as data, every
attribution trailer the policy does not admit -- so it needs no nen on PATH at
the moment of commit; the pre-commit guard bakes in branch.base and refuses a
commit made on it. A policy file that is already there WINS and is never
overwritten (the hooks are generated from it); one that is there and MALFORMED
refuses the whole run at exit 2, before the first write, naming the pointer.
The written default admits exactly the one trailer key --agent-trailer
resolved to, and records --run-trailer (when given) under the SEPARATE
commits.runTrailer key rather than the allow-list, since a run identifier is
not itself an attribution claim; a repository that also uses another
attribution trailer of its own (its local plane's, say) adds it to
commits.allowedAttributionTrailers and re-runs. THE COMMIT-MSG GUARD'S
AUTOMATED HALF IS ITSELF DERIVED FROM THAT POLICY: when an EXISTING
nen/workflow.json does not admit the key --agent-trailer resolved to, 'init'
generates a hook whose automated half refuses every automated commit outright,
naming the missing policy -- there is no message a repository that has not
admitted the key could ever write that would satisfy a check for it, so the
hook does not pretend to check. '.gitignore' upkeep appends the policy's
reports.dir beside '.nen/'.

commits.stripInjected (zheref/nen#594) is the one OPT-IN that adds a step:
with keys listed, the commit-msg hook gains a strip step, run before the
refusals and only when NEN_COMPOSED_TRAILER_KEYS is set (the variable 'nen
commit write' and 'nen wc squash' give their child 'git commit', beside a
run id in NEN_STRIP_RUN), that removes a listed key a hook added -- and the
composed message did not carry -- from the trailer block, reporting each
removal on stderr and in <git dir>/nen-stripped-trailers.<run id> (the verbs'
exit 4). Neither variable is ever exported by hand: found without a
well-formed run id, the hook still strips but says the variable leaked and
records nothing. It admits nothing: a plain 'git commit' strips nothing, and
a key the message carried is refused as before. Every listed key must be one
the policy refuses. With the list empty (the default) the hook is byte-identical to
one generated before the key existed, so 'init' still reports it unchanged. A
repository that edits the list regenerates the hook with 'nen scaffold init
... --force'.

--dry-run prints every write, every migration and every post-step, and
performs none. It spawns NOTHING, probes included: the toolchain check is
reported as "would check" rather than run.

'migrate' works on an EXISTING repository scaffolded before nen/colors.yml
and nen/gates.json existed (zheref/nen#592). It writes each of those two
files that is ABSENT from a seed that widens nothing -- colors.yml with no
category declared, gates.json failing closed (a bot review round owed at
head on every pull request, requested or not) with a delivery carve-out that
matches no author -- reads each one back through the loader
'schema check' uses, and touches nothing else: a file already there, in any
form, is reported 'kept' and is never opened. It is idempotent (a second run
reports every row 'kept' and exits 0). A legacy schemas/ copy is refused with
the 'init' migration named, and a 'nen/' that is a symlink is refused before
anything is written. nen/labels.json and nen/repos.json are never seeded:
their names are the repository's to choose. 'schema check' names this verb on
the row of each file it can create. Exits 0 when nothing was refused, 1
otherwise, 2 on usage.

SCOPE: scenario-specific project GENERATION (a framework's own source tree) is
still not ported. What is here is the slice every project needs whatever its
stack: the declaration, the hook, the CI file and the taxonomy layer.`;
}

/**
 * Run `nen shu tools` in-process and hand back its own document and table.
 *
 * `--json` IS HOW THE DOCUMENT COMES BACK, because that verb emits exactly one
 * JSON document on stdout and that is a published contract. The table is then
 * rendered from the parsed document by that verb's own renderer, so the two
 * surfaces this file prints are the two surfaces `shu tools` prints -- and a
 * field that verb drops goes missing here too, loudly, rather than being
 * re-derived into existence.
 */
function toolsChecker(context: CommandContext, repoRoot: string): (install: boolean) => ToolsOutcome {
  return (install: boolean): ToolsOutcome => {
    const captured: string[] = [];
    const failures: string[] = [];
    const io: Io = {
      out: (line): void => {
        captured.push(line);
      },
      err: (line): void => {
        failures.push(line);
      },
    };
    const argv = install ? ["shu", "tools", "--install"] : ["shu", "tools"];
    // `argv.join`, NOT `argv.slice(1).join`. The family name is index 0, and
    // dropping it advised the caller to run `nen tools --repo ...` -- a verb
    // this CLI does not have, in the one line of the report whose whole job is
    // to be pasted.
    const invocation = `${PROGRAM} ${argv.join(" ")} --repo ${repoRoot}`;
    let report: ToolsReport | null = null;
    try {
      // The verb's OWN dispatcher, parsed through the same argv reader the
      // top-level one uses -- not a hand-built context, which would be a second
      // place this repository decides what `--repo` and `--json` mean.
      //
      // `Command.run` is typed `number | Promise<number>` for the ONE verb in
      // this CLI that reads the network. `shu tools` is synchronous under the
      // hood (spawnSync, readFileSync), so the value is a number and the guard
      // below is a fact this file checks rather than one it assumes.
      const outcome = shuCommand.run({
        args: parseArgs(argv, mergeFlags(shuCommand.flags)),
        repoFlag: repoRoot,
        json: true,
        io,
        seams: context.seams,
      });
      if (typeof outcome !== "number") throw new Error("shu tools answered asynchronously");
      report = JSON.parse(captured.join("\n")) as ToolsReport;
    } catch (error) {
      failures.push(`nen shu: ${error instanceof Error ? error.message : String(error)}`);
      report = null;
    }
    if (report === null) {
      return {
        report: null,
        lines: [
          `toolchain: not checked. '${invocation}' could not report -- most often because this repository declares no project.toolchain yet. Run it yourself to see why.`,
          ...failures,
        ],
      };
    }
    // `failures` IS THAT VERB'S OWN ADVICE, not an error dump: `shu tools`
    // writes its table to stdout and, when the check did not pass, the two
    // lines that fix it to stderr -- including the `--install` command this
    // verb names and never runs. Both surfaces land in `lines`, in that order,
    // so the caller reads exactly what `shu tools` would have shown them.
    return { report, lines: [...renderToolsReport(report), ...failures] };
  };
}

/**
 * Everything the text form prints that the `--json` document has no field for.
 *
 * IN `--json` MODE IT GOES TO STDERR, so stdout stays exactly one JSON
 * document -- the contract every machine reader of this CLI depends on -- while
 * the part a human still needs is on screen. It is ../shu/run.ts's own rule for
 * a child's output, applied to the same problem: the two published shapes carry
 * `writes`, `migrated`, `tools` and `exitCode`, and detect's open questions and
 * the printed post-steps are prose that would have to become a field to
 * survive. Dropping them silently is the option this exists to avoid.
 */
function relayProse(context: CommandContext, lines: readonly string[]): void {
  if (!context.json) return;
  for (const line of lines) context.io.err(line);
}

function renderInit(result: ScaffoldInitResult, dry: boolean): readonly string[] {
  const lines: string[] = [];
  // THE FIRST THREE LINES ARE v0.2.0's OUTPUT, BYTE FOR BYTE, so a caller that
  // greps them keeps working across this change -- with one exception, and it
  // is the honest direction: on a `--dry-run` the verb creates nothing, and a
  // line reading "created directories: <paths>" about directories that are not
  // there would be the one place in this report a preview lies. `--dry-run` is
  // NEW here, so no v0.2.0 caller can be reading that spelling.
  const created = `${dry ? "would create" : "created"} directories`;
  lines.push(`${created}: ${result.createdDirectories.join(", ") || "(none -- all already existed)"}`);
  lines.push(`hook: ${result.hookOutcome} (${result.hookWritten})`);
  lines.push(`pre-commit: ${result.preCommitOutcome} (${result.preCommitWritten})`);
  if (result.canonValuesWritten !== null) lines.push(`canon-values: ${result.canonValuesWritten}`);
  lines.push(`stack: ${result.stack ?? "(several -- see the lanes below)"}`);
  for (const entry of result.migrated) {
    lines.push(`migrated: ${entry.from} -> ${entry.to}  (${entry.action}) -- ${entry.why}`);
  }
  for (const write of result.writes) {
    lines.push(`${write.action}: ${write.path} -- ${write.why}`);
  }
  for (const note of result.notes) lines.push(note);
  if (result.tools !== null) lines.push(...result.tools.lines);
  return lines;
}

function renderNew(result: ScaffoldNewResult): readonly string[] {
  const lines: string[] = [];
  lines.push(`stack: ${result.stack}   name: ${result.name}   dir: ${result.dir}`);
  for (const write of result.writes) {
    lines.push(`${write.action}: ${write.path} -- ${write.why}`);
  }
  for (const note of result.notes) lines.push(note);
  lines.push("post-steps (nen does NOT run these):");
  result.postSteps.forEach((step, index): void => {
    lines.push(`  ${index + 1}. ${step}`);
  });
  return lines;
}

/**
 * The trailer convention, validated.
 *
 * `--marker-env` IS THE ONE FLAG THAT DECIDES WHETHER A HOOK IS WANTED AT
 * ALL, now that the other two are no longer both mandatory (zheref/nen#167).
 * `--agent-trailer` defaults to ./templates.ts's `defaultAgentTrailer()` when
 * omitted, and `--run-trailer` is always optional with no default -- neither
 * states "install a hook" on its own, so only the marker variable that turns
 * the automated half on does. `init` requires it; `new` treats it as the
 * signal that turns the other two from ignored to acted-on, and refuses a
 * caller who named either of them without it -- half a convention is a
 * caller mistake, not something to silently drop.
 */
function readHookSpec(
  context: CommandContext,
  required: boolean,
): { agentTrailer: string; runTrailer: string | null; markerEnvVar: string } | undefined {
  const agentTrailerFlag = context.args.values["agent-trailer"];
  const runTrailerFlag = context.args.values["run-trailer"];
  const markerEnv = context.args.values["marker-env"];
  if (markerEnv === undefined) {
    if (!required && agentTrailerFlag === undefined && runTrailerFlag === undefined) return undefined;
    throw new VerbUsageError(
      required
        ? `scaffold init requires --marker-env <VAR>: the generated commit-msg hook reads it to recognise an automated commit. --agent-trailer <key> is optional -- omitted, it defaults to '${defaultAgentTrailer()}', this project family's own CI-plane provenance trailer (docs/USAGE.md's "Two provenance trailers") -- and --run-trailer <key> is optional with no default: when this repository's nen/workflow.json does not exist yet, this run writes commits.runTrailer from it and the generated hook then also requires a run identifier; when nen/workflow.json already exists, that file's own commits.runTrailer wins and this flag is ignored (a printed note says so) -- edit the file directly to change it. Missing: --marker-env.`
        : "--marker-env <VAR> is required alongside --agent-trailer/--run-trailer: without it nothing marks a commit as automated, so neither flag has anything to act on. Omit all three and the hook becomes a printed post-step instead.",
    );
  }
  const agentTrailer = agentTrailerFlag ?? defaultAgentTrailer();
  const runTrailer = runTrailerFlag ?? null;
  if (!TRAILER_KEY.test(agentTrailer)) {
    throw new VerbUsageError(`--agent-trailer '${agentTrailer}' is not a legal trailer key ([A-Za-z0-9][A-Za-z0-9-]*).`);
  }
  if (runTrailer !== null && !TRAILER_KEY.test(runTrailer)) {
    throw new VerbUsageError(`--run-trailer '${runTrailer}' is not a legal trailer key ([A-Za-z0-9][A-Za-z0-9-]*).`);
  }
  if (!MARKER_ENV_VAR.test(markerEnv)) {
    throw new VerbUsageError(`--marker-env '${markerEnv}' is not a legal shell identifier ([A-Za-z_][A-Za-z0-9_]*).`);
  }
  return { agentTrailer, runTrailer, markerEnvVar: markerEnv };
}

function readLintArgv(value: string | undefined): readonly string[] | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new VerbUsageError("--lint-argv must be a JSON array of argument strings."); }
  if (!Array.isArray(parsed) || parsed.length < 2 || parsed.some((arg) => typeof arg !== "string" || arg.length === 0 || /[\x00-\x1f\x7f]/.test(arg))) {
    throw new VerbUsageError("--lint-argv must name an executable and at least one argument in a JSON array, without controls.");
  }
  return parsed as string[];
}

function runInit(context: CommandContext): number {
  if (context.args.booleans.has("run-native")) throw new VerbUsageError("--run-native belongs to scaffold new.");
  const hook = readHookSpec(context, true);
  if (hook === undefined) {
    throw new VerbUsageError("scaffold init requires --marker-env <VAR>.");
  }
  // Usage lists --repo unbracketed: omitting it is refused by name at exit 2
  // -- a scaffold that defaulted to the cwd would write directories and a
  // commit-msg hook into whatever repository the process was standing in
  // (zheref/nen#28).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the repository being scaffolded."),
  });
  if (context.args.booleans.has("hook-only")) {
    const forbidden = ["stack", "lint-argv", "directories", "canon-values-path", "scenario", "nen-ref"].filter(flag => context.args.values[flag] !== undefined);
    forbidden.push(...["accept-detected", "install-tools"].filter(flag => context.args.booleans.has(flag)));
    if (forbidden.length) throw new VerbUsageError(`--hook-only does not take ${forbidden.map(flag => `--${flag}`).join(", ")}; it installs only commit-msg from existing policy.`);
    const result = scaffoldHookOnly({ root, hook, hookPath: context.args.values["hook-path"], force: context.args.booleans.has("force"), dryRun: context.args.booleans.has("dry-run") });
    emit(context.io, context.json, result, [...result.writes.map(row => `${row.action}: ${row.path} -- ${row.why}`), ...result.notes.map(note => `note: ${note}`)]);
    relayProse(context, result.notes.map(note => `note: ${note}`));
    return result.exitCode;
  }
  const stackFlag = context.args.values["stack"];
  const dryRun = context.args.booleans.has("dry-run");
  const installTools = context.args.booleans.has("install-tools");
  if (dryRun && installTools) {
    throw new VerbUsageError(
      "--dry-run and --install-tools contradict each other: one says nothing happens, the other changes the HOST. Pass one.",
    );
  }

  const result = scaffoldInit({
    root,
    platform: context.seams.platform,
    directories: commaList(context.args.values["directories"]),
    hook,
    hookPath: context.args.values["hook-path"],
    force: context.args.booleans.has("force"),
    canonValuesPath: context.args.values["canon-values-path"],
    scenario: context.args.values["scenario"],
    stack: stackFlag === undefined ? undefined : resolveStackId(stackFlag),
    lintArgv: readLintArgv(context.args.values["lint-argv"]),
    acceptDetected: context.args.booleans.has("accept-detected"),
    nenRef: context.args.values["nen-ref"],
    dryRun,
    installTools,
    tools: toolsChecker(context, root),
  });

  emit(
    context.io,
    context.json,
    {
      contract: result.contract,
      writes: result.writes,
      migrated: result.migrated,
      tools: result.tools?.report ?? null,
      exitCode: result.exitCode,
    },
    renderInit(result, dryRun),
  );
  relayProse(context, [...result.notes, ...(result.tools?.lines ?? [])]);
  if (result.exitCode !== 0) {
    // THE HOOK ERRORS FIRST, IN ORDER, BECAUSE THEY ARE THE ONES A CALLER
    // CANNOT SEE IN THE ROWS. Every other refusal is a `refused:` line in the
    // report above with its own sentence; a hook refusal carries the `--force`
    // instruction, which is the one piece of advice this summary line exists to
    // repeat. Both are named when both refused -- a run that installed neither
    // guard must not report only one of them.
    const failure =
      [result.hookError, result.preCommitError].filter((error): boolean => error !== null).join(" ") ||
      "a write was refused -- see the report above";
    context.io.err(`nen: ${failure}`);
  }
  return result.exitCode;
}

/**
 * The flags `scaffold init` takes and `scaffold new` does not.
 *
 * REFUSED BY NAME RATHER THAN IGNORED. The two verbs share one `Command` and so
 * one flag spec, which means the argv reader accepts every `init` flag on a
 * `new` invocation and hands it to a function that never reads it:
 * `scaffold new --hook-path .husky/commit-msg` used to write the hook to
 * `.git/hooks/commit-msg` and report success, and `--install-tools` used to
 * promise a host change that this verb has no code path for. Silently ignoring
 * a flag the caller typed is the failure mode a scaffold has -- the caller reads
 * "done" and finds out three verbs later.
 */
const INIT_ONLY_VALUES: readonly string[] = [
  "lint-argv",
  "hook-path",
  "canon-values-path",
  "scenario",
  "directories",
];
const INIT_ONLY_BOOLEANS: readonly string[] = ["hook-only", "force", "install-tools", "accept-detected"];

function runNew(context: CommandContext): number {
  const offending = [
    ...INIT_ONLY_VALUES.filter((flag): boolean => context.args.values[flag] !== undefined),
    ...INIT_ONLY_BOOLEANS.filter((flag): boolean => context.args.booleans.has(flag)),
  ].sort();
  if (offending.length > 0) {
    throw new VerbUsageError(
      `'scaffold new' does not take ${offending.map((flag): string => `--${flag}`).join(", ")}. ${offending.length === 1 ? "That flag belongs" : "Those flags belong"} to 'scaffold init', which works on an EXISTING repository -- and a flag this verb accepted and ignored would be a change the caller asked for and did not get. Run '${PROGRAM} scaffold init --repo <path>' once the tree exists.`,
    );
  }
  if (context.repoFlag !== null) {
    // The global flag, refused HERE and nowhere else, because here it is the
    // one that means something else: this verb writes into `--dir`, and a
    // caller who passed both has named two directories and will be told which
    // one nen used only by reading the report.
    throw new VerbUsageError(
      `'scaffold new' writes into --dir, not --repo: it creates a tree rather than reading an existing repository, so '--repo ${context.repoFlag}' would be accepted and ignored. Drop it, or run '${PROGRAM} scaffold init --repo ${context.repoFlag}' to add nen's files to that repository instead.`,
    );
  }
  const stack = resolveStackId(
    requireValue(context.args, "stack", "'scaffold new' writes one stack's tree, and nen never guesses one."),
  );
  const name = requireValue(context.args, "name", "It is written into this tree's own manifest.");
  const dir = requireValue(context.args, "dir", "It is the directory the fresh tree is written into.");
  const planned = scaffoldNew({
    stack,
    name,
    dir,
    platform: context.seams.platform,
    hook: readHookSpec(context, false),
    runNative: context.args.booleans.has("run-native"),
    nenRef: context.args.values["nen-ref"],
    dryRun: context.args.booleans.has("dry-run"),
  });
  const execution = planned.nativeExecution === undefined ? null : executeNative(planned.nativeExecution, context.seams);
  // After a generator that completed, its own step is done, so only `init`
  // remains to print; any other outcome leaves the whole plan to the caller.
  const result = execution === null ? planned : { ...planned, path: execution.path, exitCode: execution.exitCode, notes: [...planned.notes, ...execution.notes], postSteps: execution.exitCode === 0 ? planned.postSteps.slice(1) : planned.postSteps };
  emit(
    context.io,
    context.json,
    {
      contract: result.contract,
      path: result.path ?? "template",
      postSteps: result.postSteps,
      notes: result.notes,
      writes: result.writes,
      migrated: result.migrated,
      tools: result.tools,
      ...(execution === null ? {} : { generatorExitCode: execution.generatorExitCode, generatorSignal: execution.generatorSignal }),
      exitCode: result.exitCode,
    },
    renderNew(result),
  );
  relayProse(context, [
    ...result.notes,
    "post-steps (nen does NOT run these):",
    ...result.postSteps.map((step, index): string => `  ${index + 1}. ${step}`),
  ]);
  if (result.exitCode !== 0) {
    context.io.err(
      result.path === "native-failed"
        ? `nen: the native generator ran and failed -- '${result.dir}' may hold a partial tree; see the report above`
        : result.path === "refused"
          ? "nen: scaffold new refused this plan -- nothing was written and no process started; see the report above"
          : "nen: a write was refused -- see the report above",
    );
  }
  return result.exitCode;
}

/**
 * `scaffold migrate` takes `--repo`, `--dry-run` and `--json`, and REFUSES BY
 * NAME every other flag the shared spec accepts, for `runNew`'s reason: a flag
 * accepted and ignored is a change the caller asked for and did not get.
 */
const MIGRATE_REFUSED_VALUES: readonly string[] = [
  "lint-argv",
  "directories",
  "agent-trailer",
  "run-trailer",
  "marker-env",
  "hook-path",
  "canon-values-path",
  "scenario",
  "stack",
  "name",
  "dir",
  "nen-ref",
];
const MIGRATE_REFUSED_BOOLEANS: readonly string[] = ["hook-only", "run-native", "force", "accept-detected", "install-tools"];

function runMigrate(context: CommandContext): number {
  const offending = [
    ...MIGRATE_REFUSED_VALUES.filter((flag): boolean => context.args.values[flag] !== undefined),
    ...MIGRATE_REFUSED_BOOLEANS.filter((flag): boolean => context.args.booleans.has(flag)),
  ].sort();
  if (offending.length > 0) {
    throw new VerbUsageError(
      `'scaffold migrate' does not take ${offending.map((flag): string => `--${flag}`).join(", ")}. It writes only the absent nen/colors.yml and nen/gates.json from their seeds, so no flag changes what it writes; '${PROGRAM} scaffold init' is the verb that takes ${offending.length === 1 ? "that flag" : "those flags"}.`,
    );
  }
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the repository whose missing nen/ files are written."),
  });
  const result = scaffoldMigrate({ root, dryRun: context.args.booleans.has("dry-run") });
  emit(
    context.io,
    context.json,
    {
      contract: result.contract,
      repo: result.repo,
      dryRun: result.dryRun,
      files: result.files,
      exitCode: result.exitCode,
    },
    renderMigrate(result),
  );
  if (result.exitCode !== 0) {
    context.io.err("nen: a seed was refused -- see the report above");
  }
  return result.exitCode;
}

export const scaffoldCommand: Command = {
  name: "scaffold",
  subcommands: ["init", "new", "migrate"],
  summary: "Stand a repository up: taxonomy layer, declaration, CI file -- existing tree or fresh; seed missing nen/ files.",
  // A GETTER, so the packs are read when `--help` is printed rather than when
  // this module is imported: ../cli/registry.ts imports every family on every
  // invocation, and a malformed template must fail the verb that needs it, not
  // `nen --version`.
  get usage(): string {
    return usageText();
  },
  flags: {
    values: [
      "lint-argv",
      "directories",
      "agent-trailer",
      "run-trailer",
      "marker-env",
      "hook-path",
      "canon-values-path",
      "scenario",
      "stack",
      "name",
      "dir",
      "nen-ref",
    ],
    booleans: ["force", "accept-detected", "install-tools", "dry-run", "run-native", "hook-only"],
  },
  run(context: CommandContext): number {
    const subcommand = requireSubcommand("scaffold", context.args, ["init", "new", "migrate"]);
    if (subcommand === "migrate") return runMigrate(context);
    return subcommand === "init" ? runInit(context) : runNew(context);
  },
};
