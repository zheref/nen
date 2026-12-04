#!/usr/bin/env bun
// src/index.ts -- the CLI entry point.
//
// THREE CONSUMERS, ONE SURFACE (§1): a human reading the terminal, a Claude Code
// skill, and CI. Human-readable output is the default; `--json` is a stable
// contract. That is why `run()` takes its argv and its output sinks as ARGUMENTS
// and returns an exit code, instead of reading `process.argv` and calling
// `process.exit()`: a CLI that can only be exercised by spawning itself is a CLI
// whose output contract is tested by nobody, and the `--json` shape is the half
// that other programs depend on.
//
// THE SUPPLY VERBS LIVE HERE... AND, UNTIL THIS MERGE, SO DID DEV. Two of the
// original three pre-registry commands stay written out below because they
// predate ../cli/registry.ts and their exit codes are pinned by name in
// tests: `nen --version` and `nen bootstrap` are what zheref/hatsu#1's D10
// minimum-version contract needs; `nen schema check` exists because "taxonomy
// behavior demonstrably follows the target repo's schema files" has to be
// demonstrable from the command line and not only from a test. `nen dev test`
// was the THIRD (D16's one-command harness) until this merge: verbs/4-
// remainders' own ../dev/command.ts already covers 'test' plus 'lint' and
// 'replay', so the narrower hard-coded case here was retired in favor of that
// one registered family -- see ../cli/registry.ts's header for why keeping
// both would have been the "two entry points for one name" mistake this file
// otherwise refuses.
//
// AN EMPTY VERB IS STILL WORSE THAN A MISSING ONE. A family that printed "not
// implemented" would be a surface other repositories could start depending on
// before it means anything, so a family appears in the registry only when it
// does something.
//
// TWO-STAGE PARSE. The top-level parse understands the GLOBAL flags and stops at
// the first positional; the family re-parses the remainder against its own spec
// plus the globals. Without the stop, this file would have to know every flag
// every family accepts merely in order not to reject them -- and a union of all
// of them is the same as not being strict at all, because one family's typo
// would parse as another family's flag (./cli/args.ts).
//
// `run()` IS ASYNC because some verbs read GitHub over the network
// (./github/pr_state.ts, on top of octokit) and there is no synchronous way to
// do that from Node -- `nen pr ready` and the verbs that read it in-process
// (`pr merge`, `watch until --pr`, zheref/nen#264), among others. Many verbs
// stay synchronous under the hood (spawnSync, readFileSync) and return their
// number the same way they always did; awaiting an already-resolved value
// costs nothing. `runFamily`, below, awaits `family.run(...)` for exactly the
// same reason: a family is a Command like any other, and the dispatch layer
// cannot know in advance which of its subcommands needed the network.
//
// EXIT CODES. 0 success, 1 a verb's own failure, 2 a usage error, and whatever
// the bootstrap script returned for `nen bootstrap` (its codes are a published
// contract -- see ../supply/bootstrap.ts). A usage error is deliberately
// distinct from a failure: "you typed it wrong" and "the thing you asked for did
// not work" want different reactions from a caller.

import { parseArgs, UsageError } from "./cli/args.js";
import { commandErrorExitCode, mergeFlags, VerbUsageError, type Command } from "./cli/command.js";
import { escapeInvisibleJson, plainLine } from "./cli/plain.js";
import { refuse } from "./cli/refusal.js";
import { COMMANDS, findCommand } from "./cli/registry.js";
import { RepoRootError } from "./repo/root.js";
import { checkTaxonomy } from "./schema/taxonomy.js";
import { WORKFLOW_FILE } from "./schema/workflow.js";
import { GATES_FILE } from "./schema/source.js";
import { runSchemaSet, SCHEMA_SET_FLAGS } from "./schema/set.js";
import { CANON_VALUES_FILE, isMirrorReadError, mirrorRowFile } from "./schema/canonmirror.js";
import { defaultSeams, type Seams } from "./seam/exec.js";
import { BootstrapExit, runBootstrap } from "./supply/bootstrap.js";
import { PROGRAM, VERSION } from "./version.js";

export interface Io {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /**
   * Raw stdout, no newline appended. Optional because almost nothing needs it:
   * it exists for a NUL-delimited form (`nen stage list --nul`, zheref/nen#237),
   * where the newline `out` appends would reach `git add --pathspec-file-nul`
   * as one more pathspec -- `"\n"`, matching nothing, and git then stages
   * nothing at all. A sink that does not supply it gets the NUL form through
   * `out`, which is only ever a test harness's capture.
   */
  readonly write?: (chunk: string) => void;
}

const USAGE = `${PROGRAM} ${VERSION} -- the local dev CLI for repository-driven agentic delivery.

usage: ${PROGRAM} [--version] [--help] <command> [options]

commands:
  bootstrap --ref <tag>     Fetch, checksum-verify and cache a pinned ${PROGRAM} binary.
                            Refuses on any integrity gap; prints the verified
                            path on stdout and nothing else.
      --source <owner/name>   GitHub repository to fetch release assets from.
      --cache-dir <dir>       Cache root.
      --script <path>         The bootstrap script, when not under --repo.

  schema check              Load and validate the target repository's taxonomy
                            files and report each one's verdict.
  schema set                Write one value into a nen/ JSON declaration, by
                            JSON pointer, validated by its loader first.

${COMMANDS.map((command): string => `  ${command.name.padEnd(24)}${command.summary}`).join("\n")}

Run '${PROGRAM} <command> --help' for a family's own verbs and flags.

global options:
  --repo <path>             The TARGET repository's working-tree root. A PATH,
                            never an owner/name slug. Defaults to the current
                            directory -- resolved at the call site, never from
                            the location of this executable.
  --json                    Machine-readable output, where a command has one.
  --version, -v             Print the version and exit.
  --help, -h                Print this and exit.`;

// `bootstrap` and `schema` are the two PRE-REGISTRY commands (see the header
// above) that ALSO take `--help`, so each needs its own usage block the same
// way a registry family's `command.usage` does -- these two are it, read by
// `run()` below rather than by ../cli/command.ts's mergeFlags path a
// registered family goes through.
export const BOOTSTRAP_USAGE = `${PROGRAM} bootstrap --ref <tag> [--source <owner/name>] [--cache-dir <dir>] [--script <path>] [--script-sha256 <hex>] [--repo <path>]

Fetch, checksum-verify and cache a pinned ${PROGRAM} binary. There is
deliberately no default and no 'latest': a bootstrap that picked the newest
release would convert a source-pinned supply chain into an unpinned one.
Refuses on any integrity gap; prints the verified path on stdout and nothing
else.

  --ref <tag>              The tag to pin to. Required -- no default.
  --source <owner/name>    GitHub repository to fetch release assets from.
  --cache-dir <dir>        Cache root.
  --script <path>          The bootstrap script, when not under --repo.
  --repo <path>            The target repository's working-tree root.

Exit codes are a PUBLISHED CONTRACT -- this command relays the script's own,
and adds exactly one of its own on top (zheref/nen#58). A caller branching on
them does not have to discover any of these empirically:

  0  the path on stdout is a verified binary.
  2  usage: a flag is missing or malformed. Nothing was attempted.
  3  unsupported host: no binary is published for this OS/arch.
  4  the binary could not be DOWNLOADED. The only retryable one.
  5  SECURITY: the bytes did not verify, or could not be. Never retry --
     a mismatching binary does not become trustworthy by being asked for again.
  6  the SHA256SUMS manifest was unfetchable, missing, malformed, or silent
     about this artifact. Never retry, for the same reason.
  7  THIS WRAPPER could not run the script at all -- no 'bash' on PATH, or no
     'bootstrap/nen.sh' under --repo and none named by --script. It is the one
     code the script itself can never return, which is why it is 7 rather than
     1: "the bootstrap failed" and "the bootstrap never ran" are different
     facts, and only the first says anything about the release you asked for.`;

const SCHEMA_USAGE = `${PROGRAM} schema check --repo <path> [--ledger] [--json]
${PROGRAM} schema set --repo <path> --file <nen/...json> --pointer <JSON pointer> --value <JSON> [--dry-run] [--json]

'$'-PREFIXED KEYS ARE METADATA, in every declaration file nen reads
(nen/labels.json, nen/repos.json, nen/colors.yml, nen/gates.json,
nen/contract.json, nen/workflow.json, nen/decisions.json) and at every level:
a '$' key never fails validation, whatever its value, and no loader reads one
as data -- one inside a map a loader walks key by key is never an entry of it.
Where a loader keeps a block verbatim and reads none of it (contract.json's
project.profiles, a decision row's surfaces overrides, the raw form) the '$'
keys inside are kept with it; a string '$schema' at the root of contract.json
or workflow.json is echoed as the document's declared schema. This is a
published contract (zheref/nen#338), held by a test per file.

schema check

Effort ledger contracts: nen.phase.ledger/v0.1 (phases),
nen.usage.ledger/v0.1 (usage), nen.session.ledger/v0.1 (sessions).
These generated ledgers are read by report data; schema check validates
the declaration files below, and --ledger additionally checks last-stop.

Load and validate the target repository's nen/ files -- nen/labels.json,
nen/repos.json, the optional nen/colors.yml, nen/gates.json, the optional
nen/contract.json, the optional nen/workflow.json and the optional
nen/decisions.json -- and report each one's verdict: ok, or FAIL naming what
is wrong. An absent nen/colors.yml is an ok row reading 'absent (optional)'
from v0.11.0: the verbs that resolve a colour refuse by name when asked, and
the aggregate no longer fails a repository that never adopted the file. An
absent nen/colors.yml row, and the warn row of an absent nen/gates.json, end
with the command that creates the file -- 'nen scaffold migrate --repo
<path>', which writes only absent seeded files (#592); a present-but-broken
file, a legacy-only copy or a dangling symlink gets no such command. An
absent nen/decisions.json is 'absent (none declared)': every stop is then
decided by prose. An absent nen/workflow.json is an ok row reading
'absent (defaults apply)': every parameter of that file has a default, so a
repository that states no policy still runs under one. The legacy schemas/
directory is never read (removed in v0.5.0): a repository carrying a file only
there is reported exactly as one carrying it nowhere, and the row names the
migration -- run 'nen scaffold init --accept-detected', or copy it by hand. A
schemas/ copy left beside a working nen/ one is a separate, harmless 'warn'
row: delete it with git rm.

The '.claude/rules/' row (zheref/nen#262) compares a consumer's canon mirror,
as written by 'nen canon mirror generate', with the bindings in
.claude/canon-values.yml. Absent bindings, or an empty or missing
.claude/rules/, read ok. The values each token held in earlier committed
revisions come from git, offline (GIT_NO_LAZY_FETCH=1; the one row that runs
it, and only when the file and a generated mirror file are both present).
Every comparison that could not be made is a 'warn' row reading NOT CHECKED:
.md files none of which carries nen's marker (an older sync-canon mirror is
not read), a shallow clone, a history or a revision git cannot read, no
committed revision. It FAILs, naming the token, both values and the files,
when a token's bound value is nowhere in the mirror while an earlier value of
it is (a mirror generated before the rebind), or when an earlier value is a
table cell or code span on a line beside the bound value or the token's name
(a hardcoded column). An earlier value anywhere else is not a finding, nor is
one that is any token's current value. Regenerate; never hand-edit (CON-13).

A nen/gates.json key this build does not read is refused, never ignored
(zheref/nen#310): the gates row fails naming every such key, the keys that
object takes with the nen release that introduced each, and the exit is 2.
'$'-prefixed keys are annotations and are allowed at every level; nothing else
outside the known set is, including another tool's own data, which belongs
under a '$' key.

The nen/gates.json#delivery.head_ref_prefixes row (zheref/nen#657) holds the
declared delivery prefixes against nen/workflow.json's branch.template: the
fixed head of every branch it cuts (the template with '{model}' replaced by
each models surface name and tier alias -- a tier keyed 'note' is prose, not
an alias -- up to the first other token) must start with a declared prefix. A
prefix no head needs is allowed. A delivery_holistic_pass reviewer inverts
the reading: with one, uncovered heads are 'narrow on purpose' (ok) and full
coverage is the warn, naming the reviewers. Without one, full coverage is ok
and an uncovered head is the 'drift' warn, naming it and the fix. A template
that starts with another token, starts with an empty segment, or starts with
'{model}' with no models surface is a 'cannot judge' warn, with why. Every
warn leaves the exit code alone. A label-only delivery block reads
'label-only', an absent file 'not checked', and a gates.json or
workflow.json that did not load 'not read -- see that row'.

Exit: 0 every required file loaded; 1 one did not; 2 nen/gates.json carries a
key this build does not read.

  --repo <path>    The target repository's working-tree root. Defaults to the
                   current directory.
  --ledger         Also validate .nen/last-stop.json as nen.stop.mark/v0.1 or
                   v0.2. Absent or consumed is optional; malformed is exit 1.
  --json           Machine-readable output:
                   { root, ok, checks: [...], deprecations: [...],
                     unknownKeys: [...] }.

schema set

Write ONE value into a JSON declaration under nen/ (labels, repos, gates,
contract, workflow or decisions -- never colors.yml, which is YAML), touching
no other byte: formatting, key order, every other member and every '$' note
stay as they are. Four edits only: an existing scalar (string, number,
boolean, null) is replaced in place by a scalar; a member an existing object
lacks is added as its last member, in that object's own style; a pointer
ending in '/-' APPENDS --value as the last item of an existing array, in the
array's own style (--json's 'at' names the index it took); and an existing
object or array is REPLACED WHOLE by an object or an array from --value, in
the layout it had (expanded or inline) and the file's own indentation.
Changing a value's kind (a scalar for a structure, an object for an array,
or back) and creating an object on the way are refused; so is a pointer
through a '$'-prefixed or an empty segment, a --value carrying a '$' key
(exit 2), a replace over an object or array carrying one -- which would
delete the note (exit 1) -- and a path through an object that repeats the
member it names. The file must exist (scaffold init writes
them).

The original text and then the edited text go through that file's own loader
BEFORE anything is written. A result the loader refuses is exit 1, with the
loader's message, and the file untouched; a failure that was already there is
named as such ('the file already fails its loader: ...'), and an edit that
repairs it is allowed. When the loader's typed model does not change -- a key nen
keeps verbatim, and no command reads from its raw form -- the edit is still
made and reported as "the loader's typed model is unchanged" (read: false).

GATE CHANGES FAIL CLOSED. These scopes need --gate-change, else exit 2
naming the pointer and why: every pointer in gates.json and decisions.json;
contract.json dependency/**, project/verbs/**, project/lanes/**,
project/toolchain/**, project/targets/**, and any probe, version_probe, args,
cwd, installer, bootstrap, select or pinned_ref segment anywhere; workflow.json
branch/**, review/**, coverage/**, tests/**, iteration/**, deploy/**. The
named exceptions are prose: a decision row's 'why', and a 'note' anywhere. An
added, appended or replacing object or array is matched at every key path
inside it, and so is the object or array a replace removes; for an object
or array --value that check, and --gate-change given for no gate change, run
after the file is read (still exit 2, after any refusal of the edit itself). With the flag,
a 'security-relevant:' line is printed and --json carries gateChange: true;
the flag on an edit that is no gate change is exit 2. The canon pin
(repos.json maintained_tools/*/pinned) is exit 2 either way: 'nen canon pin
--write' moves it.

The declaration must be a regular file directly in a real nen/: a symbolic
link at the file or at nen/ is exit 1, failure code 'symlink'. A write goes to a temporary file
beside the target, given its mode, renamed over it after the target's
identity and containment are re-checked; a file that changed after it was
read is refused. After the write the file is read back through the loader; a
failure after the rename is read-back-mismatch with written: true.

  --file <nen/...json>  The declaration, repo-relative, as listed above.
  --pointer <pointer>   An RFC 6901 JSON pointer: /coverage/minimum,
                        /reviewers/0/name; '~1' is '/', '~0' is '~'.
  --value <JSON>        The value, as JSON: --value 85, --value true,
                        --value '"main"', --value null. A negative number is
                        --value=-1. A number is written in JSON's normalised
                        spelling (1.0 is written 1). An object or array is
                        accepted only where a member is added.
  --gate-change         Required for a gate change (above), refused on any
                        other edit.
  --dry-run             Validate and print before -> after; write nothing.
  --json                { contract: "nen.schema.set/v0.1", ok, file, pointer,
                          op: "replace"|"add", before (null for an add),
                          after, changed, read, gateChange, repaired, dryRun,
                          written, target, line, failure: null|{ code,
                          message } }

Exit: 0 set, already that value, or a dry run; 1 refused (no-file, symlink,
outside-repo, file-changed, not-json, refused-edit, invalid, write-failed,
read-back-mismatch -- nothing written unless the code is read-back-mismatch,
whose document says written: true); 2 usage (a missing flag, a file that is
not a JSON declaration, a malformed pointer, a '$' or empty segment, a value
that is not JSON, a gate change without --gate-change or the flag without
one, the canon pin).`;

// The flags the TWO pre-registry commands share. Left as one spec because
// those two are parsed together, exactly as they always were; a registry
// family never sees it (see ./cli/command.ts's mergeFlags). A registry family --
// including "pr", whose `ready` subcommand owns its own `--gh-repo` /
// `--reviewers` / `--approvers` / `--round-policy` / `--exclude-run` / `--gates`
// / `--token-env` / `--explain` flags -- declares its OWN flags in its own
// Command entry instead of adding them here, for the same reason: a flag list
// every verb edited by hand here would be a merge conflict per verb.
const GLOBAL_FLAGS = {
  values: ["repo", "source", "cache-dir", "script", "ref"],
  booleans: ["json", "version", "help"],
  aliases: { v: "version", h: "help" },
} as const;

// STAGE ONE: the flags that may appear BEFORE a command, and nothing else. It
// stops at the first positional so that a family's own flags are never
// interpreted here -- see ./cli/args.ts's stopAtFirstPositional.
const TOP_FLAGS = {
  values: ["repo"],
  booleans: ["json", "version", "help"],
  aliases: { v: "version", h: "help" },
  stopAtFirstPositional: true,
} as const;

export async function run(argv: readonly string[], io: Io, seams: Seams = defaultSeams()): Promise<number> {
  let head;
  try {
    head = parseArgs(argv, TOP_FLAGS);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${PROGRAM}: ${error.message}`);
      io.err(`Run '${PROGRAM} --help'.`);
      return 2;
    }
    throw error;
  }

  // `--version` and `--help` are answered from stage one, before a family's
  // parser can refuse the invocation for its own reasons: `nen --version` must
  // work even when everything after it is nonsense, because zheref/hatsu#1's
  // D10 gate calls it on a binary it has not yet decided to trust.
  if (head.booleans.has("version")) {
    io.out(VERSION);
    return 0;
  }
  if (head.booleans.has("help")) {
    io.out(USAGE);
    return 0;
  }
  if (head.rest.length === 0) {
    io.err(USAGE);
    return 2;
  }

  const family = findCommand(head.rest[0] ?? "");
  if (family !== undefined) {
    return runFamily(family, head.rest, head.values["repo"] ?? null, head.booleans.has("json"), io, seams);
  }
  // `schema set` READS ITS OWN FLAGS (zheref/nen#338). `schema` is
  // pre-registry, and its `check` shares the GLOBAL_FLAGS spec below with
  // `bootstrap`; widening that spec for set's --file/--pointer/--value would
  // let `schema check --file x` parse and be silently ignored. So `set` is
  // parsed against its own spec here, before that one.
  //
  // THE SUBCOMMAND IS THE FIRST POSITIONAL after `schema`, past any flag this
  // family knows (Nobunaga N4): `nen schema --repo X set ...` and `nen schema
  // --json set ...` are `set` too.
  if (head.rest[0] === "schema" && schemaSubcommand(head.rest) === "set") {
    return schemaSet(head.rest, head.values["repo"] ?? null, head.booleans.has("json"), io, seams);
  }

  let parsed;
  try {
    // --ledger belongs only to schema check, never bootstrap or schema set.
    const flags = head.rest[0] === "schema" && schemaSubcommand(head.rest) === "check"
      ? { ...GLOBAL_FLAGS, booleans: [...GLOBAL_FLAGS.booleans, "ledger"] }
      : head.rest[0] === "bootstrap" ? { ...GLOBAL_FLAGS, values: [...GLOBAL_FLAGS.values, "script-sha256"] } : GLOBAL_FLAGS;
    parsed = parseArgs(head.rest, flags);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${PROGRAM}: ${error.message}`);
      io.err(`Run '${PROGRAM} --help'.`);
      return 2;
    }
    throw error;
  }

  // `--version` wins over everything, including a command, and prints the
  // version ALONE on stdout. zheref/hatsu#1's D10 gate parses this line: a
  // banner, a leading `v`, or a trailing note would each break a fail-closed
  // contract in the direction where it stops failing closed.
  if (parsed.booleans.has("version")) {
    io.out(VERSION);
    return 0;
  }
  // ASKED-FOR HELP GOES TO STDOUT; help printed BECAUSE the invocation was
  // wrong goes to STDERR. The two are different events and only one of them is
  // success: `nen --help | less` should work, while `nen > out.txt` with no
  // command must not leave a usage message sitting in a file the caller will
  // read as output. The exit code already distinguished them; the stream did
  // not.
  if (parsed.booleans.has("help")) {
    // `bootstrap`/`schema` are pre-registry (this file's header explains why),
    // so unlike a registered family they never reach ../cli/command.ts's
    // mergeFlags -> `family.usage` path. Without this, 'nen schema --help' and
    // 'nen bootstrap --help' fell through to the GLOBAL usage below -- true of
    // every OTHER command name too, but wrong for these two specifically,
    // since (unlike a genuinely unknown command) each has its own usage to
    // print.
    const requested = parsed.positionals[0];
    if (requested === "bootstrap") {
      io.out(BOOTSTRAP_USAGE);
      return 0;
    }
    if (requested === "schema") {
      io.out(SCHEMA_USAGE);
      return 0;
    }
    // AN UNKNOWN COMMAND WITH --help IS STILL AN UNKNOWN COMMAND (zheref/nen#216).
    // Through v0.10.0 'nen bogus --help' printed the global usage at exit 0,
    // so a presence probe by --help passed for a verb that does not exist --
    // the one probe every consumer's warm-up reaches for first. The usage
    // still prints (on stderr, because it was not asked for), and the exit
    // code says what was asked about: nothing by that name is here.
    if (requested !== undefined && requested !== "version") {
      io.err(`${PROGRAM}: unknown command '${requested}'.`);
      io.err(USAGE);
      return 2;
    }
    io.out(USAGE);
    return 0;
  }
  if (parsed.positionals.length === 0) {
    io.err(USAGE);
    return 2;
  }

  // A global flag counts whether it was typed before the command or after it,
  // which is what makes `nen --repo X schema check` and `nen schema check
  // --repo X` the same invocation. Stage one owns the former, this parse the
  // latter, and neither can see the other's tokens.
  const repoFlag = parsed.values["repo"] ?? head.values["repo"] ?? null;
  const json = parsed.booleans.has("json") || head.booleans.has("json");
  const [command, subcommand] = parsed.positionals;

  try {
    switch (command) {
      case "version":
        io.out(VERSION);
        return 0;

      case "bootstrap":
        return bootstrap(parsed.values, repoFlag, io);

      case "schema":
        if (subcommand !== "check") {
          io.err(`${PROGRAM}: unknown 'schema' subcommand '${subcommand ?? "(none)"}'. Try 'schema check' or 'schema set'.`);
          return 2;
        }
        return schemaCheck(repoFlag, json, io, parsed.booleans.has("ledger"), seams);

      default:
        io.err(`${PROGRAM}: unknown command '${command}'.`);
        io.err(`Run '${PROGRAM} --help'.`);
        return 2;
    }
  } catch (error) {
    // The message is printed WHOLE, always. The schema loaders' messages are
    // written to be actionable on their own -- path, expectation, and how to
    // point nen somewhere else -- so truncating or re-wording them here would
    // throw away the thing that makes them useful.
    io.err(`${PROGRAM}: ${error instanceof Error ? error.message : String(error)}`);
    // A RepoRootError IS A USAGE ERROR (2), not a failure (1). `--repo
    // zheref/nen` is a malformed invocation -- the flag takes a path and was
    // handed an owner/name slug -- and reporting it as 1 tells a caller "the
    // thing you asked for did not work" when the truth is "you typed it wrong".
    // The two want different reactions, which is the entire reason this CLI
    // separates the codes; getting it wrong here would have a retry wrapper
    // retrying a typo forever.
    return error instanceof RepoRootError ? 2 : 1;
  }
}

/** Whether `family`'s `subcommand` refuses in a `nen.refusal/v0.1` envelope here. */
function envelopes(family: Command, subcommand: string | undefined, json: boolean): boolean {
  return json && subcommand !== undefined && (family.jsonRefusals ?? []).includes(subcommand);
}

// Dispatch to a registry family: re-parse the remainder against ITS spec plus
// the globals, then run it.
//
// EVERY FAMILY GETS THE SAME ERROR CONTRACT, written once here rather than
// thirty-two times: a UsageError or a VerbUsageError is exit 2, anything else
// is exit 1, and the message is printed whole because each verb's messages are
// written to be actionable on their own.
//
// EXPORTED so a family's own test file drives THIS function rather than
// hand-copying its error-to-exit-code mapping into a local `capture()`
// helper (review finding: several test files did exactly that, and a
// hand-copy can drift from the real mapping silently). Calling this directly
// also exercises the real two-stage re-parse (`mergeFlags`) and the real
// `--repo`/`--json` merge across the two stages, neither of which a test that
// only calls `family.run(...)` touches at all.
//
// ASYNC because a family's `run()` may itself be async (`pr ready`, `watch
// until --pr` and others read GitHub over the network); `await`ing a synchronous
// family's already-resolved return costs nothing.
export async function runFamily(
  family: Command,
  argv: readonly string[],
  headRepo: string | null,
  headJson: boolean,
  io: Io,
  seams: Seams,
): Promise<number> {
  let args;
  try {
    args = parseArgs(argv, mergeFlags(family.flags));
  } catch (error) {
    if (error instanceof UsageError) {
      // A family's opted-in verb refuses in JSON under --json (Hatsu SDD plan
      // N5): the parse failed, so the subcommand and --json are read off argv.
      const hint = argv.map((token): string => token.split("=")[0] ?? token).find((name): boolean => family.hints?.[name] !== undefined);
      if (envelopes(family, argv[1], headJson || argv.includes("--json"))) {
        const reasons = [error.message, ...(hint === undefined ? [] : [family.hints?.[hint] ?? ""])];
        return refuse(io, true, `${family.name} ${argv[1] ?? ""}`, 2, reasons);
      }
      io.err(`${PROGRAM} ${family.name}: ${error.message}`);
      // A HINT FOR A FLAG THE FAMILY KNOWS IT DOES NOT TAKE: the token as
      // typed (a `--flag=value` spelling counts by its name), matched exactly.
      if (hint !== undefined) io.err(`${PROGRAM} ${family.name}: ${family.hints?.[hint] ?? ""}`);
      io.err(`Run '${PROGRAM} ${family.name} --help'.`);
      return 2;
    }
    throw error;
  }

  if (args.booleans.has("help")) {
    // A FAMILY THAT DECLARES ITS SUBCOMMANDS refuses '--help' on one it does
    // not have (zheref/nen#216): 'nen gate stop --help' used to print gate's
    // help at exit 0, which read as "gate stop exists" to a caller probing by
    // exit code. A family that declares none keeps the old behaviour -- its
    // own run() is what refuses an unknown subcommand.
    const asked = args.positionals[1];
    if (asked !== undefined && family.subcommands !== undefined && !family.subcommands.includes(asked)) {
      io.err(`${PROGRAM} ${family.name}: unknown subcommand '${asked}'. Try one of: ${family.subcommands.join(", ")}.`);
      io.err(family.usage);
      return 2;
    }
    io.out(family.usage);
    return 0;
  }

  // ONE JSON WRITER (zheref/nen#515): under `--json` every line a verb puts on
  // stdout passes through `escapeInvisibleJson`, so the bidi and zero-width
  // controls a GitHub or file-sourced string carries reach the document as
  // `\uXXXX` whichever of the family's writers produced it -- `emit`, the
  // refusal envelope, or a verb's own `JSON.stringify`. The parsed value is
  // unchanged.
  const json = args.booleans.has("json") || headJson;
  const verbIo: Io = json ? { ...io, out: (line: string): void => io.out(escapeInvisibleJson(line)) } : io;
  try {
    return await family.run({
      args,
      repoFlag: args.values["repo"] ?? headRepo,
      json,
      io: verbIo,
      seams,
      dispatch: (nestedArgv, options) => {
        const nested = findCommand(nestedArgv[0] ?? "");
        if (nested === undefined) throw new VerbUsageError(`unknown registered command '${nestedArgv[0] ?? ""}'.`);
        return runFamily(nested, nestedArgv, options.repoFlag, options.json, options.io, options.seams);
      },
    });
  } catch (error) {
    // EVERY LINE THROUGH `plainLine` (Feitan F3): a thrown message routinely
    // quotes gh's or git's stderr, a branch name or a file's contents -- text
    // nen did not write -- and a terminal executes a control character in it.
    // Line breaks the message itself carries are kept; each line is cleaned.
    const message = error instanceof Error ? error.message : String(error);
    const code = commandErrorExitCode(error);
    if (envelopes(family, args.positionals[1], args.booleans.has("json") || headJson)) {
      return refuse(io, true, `${family.name} ${args.positionals[1] ?? ""}`, code, [plainLine(message.replace(/\r?\n/g, " "))]);
    }
    io.err(`${PROGRAM} ${family.name}: ${message.split(/\r?\n/).map((line): string => plainLine(line)).join("\n")}`);
    if (error instanceof VerbUsageError) io.err(`Run '${PROGRAM} ${family.name} --help'.`);
    return code;
  }
}

function bootstrap(
  values: Readonly<Record<string, string>>,
  repoFlag: string | null,
  io: Io,
): number {
  const ref = values["ref"];
  if (ref === undefined) {
    io.err(
      `${PROGRAM}: 'bootstrap' requires --ref <tag>. There is deliberately no default and no 'latest': a bootstrap that picked the newest release would convert a source-pinned supply chain into an unpinned one.`,
    );
    return BootstrapExit.USAGE;
  }
  const result = runBootstrap({
    ref,
    repoFlag,
    source: values["source"],
    cacheDir: values["cache-dir"],
    script: values["script"],
    scriptSha256: values["script-sha256"],
  });
  // stderr first, so a failure's explanation is on screen before the (empty)
  // stdout line is not.
  for (const line of result.stderr.split("\n")) {
    if (line !== "") io.err(line);
  }
  if (result.code === BootstrapExit.OK && result.path !== "") io.out(result.path);
  return result.code;
}

/** The flags `schema` and its verbs take a value for, so a scan skips the value too. */
const SCHEMA_VALUE_FLAGS: ReadonlySet<string> = new Set([...GLOBAL_FLAGS.values, ...SCHEMA_SET_FLAGS.values]);

/** The first positional after `schema`, skipping every flag and a value flag's value. */
export function schemaSubcommand(rest: readonly string[]): string | undefined {
  for (let index = 1; index < rest.length; index += 1) {
    const token = rest[index] ?? "";
    if (token === "--") return undefined;
    if (!token.startsWith("-") || token === "-") return token;
    const name = token.replace(/^--?/, "");
    if (!name.includes("=") && SCHEMA_VALUE_FLAGS.has(name)) index += 1;
  }
  return undefined;
}

function schemaSet(argv: readonly string[], headRepo: string | null, headJson: boolean, io: Io, seams: Seams): number {
  let args;
  try {
    args = parseArgs(argv, SCHEMA_SET_FLAGS);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(plainLine(`${PROGRAM} schema set: ${error.message}`));
      io.err(`Run '${PROGRAM} schema --help'.`);
      return 2;
    }
    throw error;
  }
  if (args.booleans.has("help")) {
    io.out(SCHEMA_USAGE);
    return 0;
  }
  try {
    return runSchemaSet(args, args.values["repo"] ?? headRepo, args.booleans.has("json") || headJson, io, seams.platform);
  } catch (error) {
    io.err(plainLine(`${PROGRAM} schema set: ${error instanceof Error ? error.message : String(error)}`));
    return error instanceof RepoRootError ? 2 : 1;
  }
}

function schemaCheck(repoFlag: string | null, json: boolean, io: Io, ledger: boolean, seams: Seams): number {
  const report = checkTaxonomy({ repoFlag, ledger, run: seams.run });
  // An unknown gates.json key is exit 2 (zheref/nen#310), as it is in
  // `nen pr ready`: the file asks for a gate this binary cannot apply.
  // A repeated key (Feitan F3) is refused the same way.
  const refusedGates = report.unknownKeys.length > 0 || report.duplicateKeys.length > 0;
  const failCode = refusedGates ? 2 : 1;
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return report.ok ? 0 : failCode;
  }
  io.out(`repository: ${report.root}`);
  for (const check of report.checks) {
    // THREE MARKS. `ok` is a clean read with nothing to say; `warn` is either
    // an optional file's absence (gates.json, contract.json's "optional",
    // workflow.json's "defaults apply") OR a clean read with a leftover
    // `schemas/` copy still on disk beside it (`note !== null`) -- clutter to
    // delete, never a reason to fail; `FAIL` is a REQUIRED file that did not
    // load, whether it is missing outright or missing under `nen/` with only a
    // legacy `schemas/` copy present -- the two read identically, because they
    // are the same repository state from here down.
    const mark = check.ok
      ? check.note !== null
        ? "warn"
        : "ok  "
      : check.required
        ? "FAIL"
        : "warn";
    // `file` AND `detail` CARRY THE FILE'S TEXT -- a key, a target name, a
    // parse error quoting either -- so the human line goes through `plainLine`
    // whatever row it is (Feitan F1 on #300). `--json` keeps the bytes.
    io.out(`  ${mark}  ${plainLine(check.file)}  ${plainLine(check.detail)}`);
    // The migration sentence goes on its OWN line, under the row it is about.
    // Folding it into `detail` would put it inside the field `--json` publishes
    // as the file's verdict, where a machine reader parsing that string would
    // then have to tell a verdict from a deprecation.
    if (check.note !== null) io.out(`        ^ ${check.note}`);
  }
  if (!report.ok) {
    // FOUR FAILURES, FOUR SENTENCES -- exhaustive, because `report.ok` is
    // false exactly when some REQUIRED check failed: a file that could not be
    // read, `nen/workflow.json` itself (never required unless present and
    // malformed), a policy POINTER row that loaded and failed on what it
    // names (below), or the `.claude/rules/` canon mirror row (zheref/nen#262),
    // which FAILs on a finding or on a bindings file or mirror directory it
    // could not read. The first three are one if/else chain; the mirror's
    // sentence is independent of them and printed after.
    //
    // The second exists because `nen/workflow.json` is the one file that DOES
    // have a built-in default. Every sentence below rests on "nen has no
    // built-in copy", which is true of a TAXONOMY and false of the policy --
    // so when it is the only required row that failed, the refusal says the
    // true thing instead: nen has a default and is deliberately not applying
    // it over a policy this repository states and nen could not parse. Either
    // way, a row that failed because only a legacy `schemas/` copy was found
    // already named the migration in its own `detail`, printed above -- this
    // closing line does not repeat it.
    //
    // A gates row refused ONLY for its keys (unknown or repeated) is not an
    // unreadable taxonomy: the key line below says exactly what is wrong, and
    // "could not be read" beside it would send the reader looking for a
    // broken file that is not broken (N9).
    //
    // A POINTER ROW INTO THE POLICY (`nen/workflow.json#…`) that failed is
    // not an unreadable file either: the policy LOADED, and the row failed on
    // what it says (today only `#deploy.defaultTarget`, judged against the
    // contract -- zheref/nen#300, Nobunaga N1). It gets its own sentence.
    const failedChecks = report.checks.filter((check): boolean => !check.ok && check.required);
    const isPolicyPointer = (file: string): boolean => file.startsWith(`${WORKFLOW_FILE}#`);
    // The canon mirror row (zheref/nen#262) is not a taxonomy file either: it
    // gets its own sentence, below and independent of these three.
    const mirrorRow = mirrorRowFile();
    const unreadable = failedChecks.some(
      (check): boolean =>
        check.file !== WORKFLOW_FILE &&
        check.file !== mirrorRow &&
        !isPolicyPointer(check.file) &&
        !(check.file === GATES_FILE && refusedGates),
    );
    const workflowFailed = failedChecks.some((check): boolean => check.file === WORKFLOW_FILE);
    const pointerFailed = failedChecks.some((check): boolean => isPolicyPointer(check.file));
    if (unreadable) {
      io.err(
        `${PROGRAM}: this repository's taxonomy could not be read. Nen has no built-in copy to fall back on -- a binary that guessed the names would report a taxonomy this repository does not have.`,
      );
    } else if (workflowFailed) {
      io.err(
        `${PROGRAM}: this repository's '${WORKFLOW_FILE}' is present and could not be read -- the pointer is named above. Every parameter in that file HAS a default, and nen is deliberately not applying one: a policy this repository states and nen cannot parse is not a policy nen may quietly replace with its own.`,
      );
    } else if (pointerFailed) {
      io.err(
        `${PROGRAM}: '${WORKFLOW_FILE}' loaded, and it names a deploy destination nen/contract.json does not declare or mark nonProduction -- the row above says which.`,
      );
    }
    const mirrorFailed = failedChecks.find((check): boolean => check.file === mirrorRow);
    if (mirrorFailed !== undefined) {
      io.err(
        isMirrorReadError(mirrorFailed.detail)
          ? `${PROGRAM}: the '${mirrorRow}' row could not read its inputs -- the row above says which. Nothing was compared.`
          : `${PROGRAM}: the generated '${mirrorRow}' mirror does not agree with '${CANON_VALUES_FILE}' -- the row above names each token, both values and the files. Regenerate it with 'nen canon mirror generate'; never hand-edit a mirror file (CON-13).`,
      );
    }
    if (report.duplicateKeys.length > 0) {
      io.err(
        `${PROGRAM}: ${report.duplicateKeys.join(", ")} -- a key repeated in one object; JSON keeps only the last. Exit 2: remove the duplicate.`,
      );
    }
    if (report.unknownKeys.length > 0) {
      io.err(
        `${PROGRAM}: ${report.unknownKeys.join(", ")} -- a key this nen (${VERSION}) does not read. Exit 2: upgrade nen if a newer release introduced it, otherwise correct the file.`,
      );
    }
  }
  return report.ok ? 0 : failCode;
}

/**
 * The entry point's LAST RESORT, and the reason it is a named function.
 *
 * `run()` is written not to throw -- `parseArgs`'s UsageError is caught in both
 * stages, the dispatch has its own try/catch, and `runFamily` has another -- and
 * no input has been found that escapes all three. But `run(...).then(...)` with
 * no `.catch` means that if one ever does, the failure becomes an unhandled
 * rejection: `process.exitCode` is never assigned, the diagnostic is the
 * runtime's own rather than this program's, and the exit status becomes a
 * property of whichever runtime is hosting the binary instead of a property of
 * this file. This CLI publishes its exit codes as a contract (see the EXIT CODES
 * paragraph in this file's header), so the code on that path is stated here
 * (zheref/nen#8 item 2).
 *
 * 1, not 2: an error nobody classified is a failure, and calling it a usage
 * error would tell a caller "you typed it wrong" about something no one has
 * established was the caller's doing.
 *
 * Exported so it is a function with a test rather than a closure inside an
 * `import.meta.main` block that no harness can reach.
 */
export function reportUnhandled(error: unknown, err: (line: string) => void): number {
  // The message WHOLE, like every other error sink in this file: a message
  // truncated on the way out is a message that arrives useless.
  err(`${PROGRAM}: ${error instanceof Error ? error.message : String(error)}`);
  return 1;
}

/**
 * The entry point's exit code, as a FUNCTION rather than as a promise chain.
 *
 * `reportUnhandled` above was already exported and already tested -- but the
 * thing that decides whether a caller ever REACHES it is the `.catch` wired to
 * `run()`'s promise, and a `.then(...).catch(...)` inside an `import.meta.main`
 * block is unreachable from any harness. Deleting that whole `.catch` left the
 * suite green and the typecheck clean, which is a defect's worth of untested
 * wiring guarding against a defect (zheref/nen#8 item 2, and the one mutant the
 * adversarial review of this branch left alive).
 *
 * So the COMPOSITION is the exported unit: pending promise in, exit code out,
 * `reportUnhandled` on the rejecting path. `import.meta.main` below then holds
 * one call and one assignment, and there is nothing left in it that a test
 * cannot reach.
 *
 * `await` in a try/catch rather than `.catch(...)` for the same reason it is
 * written this way everywhere else in this file: a rejection AND a synchronous
 * throw from awaiting arrive at the same handler, and there is one place to
 * read to know what the exit code will be.
 */
export async function exitCodeFor(
  pending: Promise<number>,
  err: (line: string) => void,
): Promise<number> {
  try {
    return await pending;
  } catch (error) {
    return reportUnhandled(error, err);
  }
}

// The one place `process` is touched, and it is a handful of lines. Everything
// above is a pure function of argv and two sinks.
//
// `import.meta.main` rather than a `BASH_SOURCE`-style guard: it is bun's own
// answer to "was this file the entry point", and it is TRUE in a compiled binary
// -- unlike `import.meta.url`, which resolves to a `/$bunfs/` path and is why
// this repository derives no root from it (§3).
if (import.meta.main) {
  const stderr = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  const pending = run(process.argv.slice(2), {
    out: (line): void => {
      process.stdout.write(`${line}\n`);
    },
    write: (chunk): void => {
      process.stdout.write(chunk);
    },
    err: stderr,
  });
  // Both halves -- the ordinary code and the last-resort one -- come out of
  // `exitCodeFor`, which is a function with tests. Nothing in this block
  // decides anything.
  void exitCodeFor(pending, stderr).then((code): void => {
    process.exitCode = code;
  });
}
