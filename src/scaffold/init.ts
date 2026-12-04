// src/scaffold/init.ts -- `nen scaffold init`, on an EXISTING repository.
//
// WHAT THIS VERB WAS, AND WHAT IT IS NOW. Through v0.2.0 it did three
// scenario-agnostic things -- a directory skeleton, the trailer-enforcing
// commit-msg hook (./hook.ts, new here and never ported from anywhere), and a
// canon-values template. All three are unchanged, byte for byte, and
// ./init.test.ts still pins them. What is added is the stack-aware layer the
// repository needed a second verb for otherwise: the declaration, the legacy
// taxonomy migration, the CI workflow, `.gitignore` upkeep, and a closing
// toolchain CHECK that installs nothing.
//
// IT NEVER GUESSES A STACK. `--stack <id>` states one; `--accept-detected`
// accepts the proposal `nen shu detect` prints, seats and all. With neither,
// this verb refuses at exit 2 naming both flags -- an inferred stack written
// into a declaration is an inference that every later verb then treats as a
// decision.
//
// EVERY WRITE IS ONE OF FOUR OUTCOMES -- `created`, `skipped`, `would-create`,
// `refused` -- and the report carries every one of them with the reason. A step
// that quietly did nothing is the failure mode a scaffold has: the caller reads
// "done", and finds out three verbs later that the file they were promised is
// not there.
//
// IT SPAWNS NOTHING ITSELF. The closing toolchain check is a function the
// caller passes in (./command.ts builds it out of `nen shu tools`), so this
// module imports no seam and `--dry-run` cannot spawn even by accident: a dry
// run never calls it.

import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { VerbUsageError } from "../cli/command.js";
import { containedPath, realContainment } from "../repo/contain.js";
import { gitEntryKind } from "../repo/linked.js";
import { loadContract } from "../schema/contract.js";
import {
  CONTRACT_FILE,
  LEGACY_MIGRATABLE_FILES,
  inspectShadow,
  resolveSchemaFile,
} from "../schema/source.js";
import { SchemaError } from "../schema/errors.js";
import {
  WORKFLOW_FILE,
  loadWorkflow,
  parseWorkflow,
  refusedTrailerKeys,
  trailerAdmitted,
  type Workflow,
} from "../schema/workflow.js";
import { detect, type DetectReport } from "../shu/detect.js";
import { PROGRAM, VERSION } from "../version.js";
import { renderCommitMsgHook, renderPreCommitHook, writeHookFile, type HookSpec } from "./hook.js";
import {
  NEN_REF,
  documentationStack,
  unsupportedDocumentationSeats,
  TEMPLATE_DIRECTORY,
  WORKFLOW_TEMPLATE_FILE,
  compareNenRefs,
  defaultWorkflowDocument,
  minimumNenRef,
  stackHosts,
  laneWorkflow,
  substitute,
  templateForStack,
  type WorkflowLane,
} from "./templates.js";

/** `nen.scaffold.init/v0.1` -- this verb's own versioned contract string. */
export const SCAFFOLD_INIT_CONTRACT = "nen.scaffold.init/v0.1";

/** The workflow directory a CI template's path is rooted at. Data names the file. */
export const GITIGNORE_FILE = ".gitignore";

/** The one line `.gitignore` upkeep appends, and the comment above it. */
export const GITIGNORE_ENTRY = ".nen/";

/**
 * The file name of the generated trunk guard, beside the commit-msg hook.
 *
 * IT TAKES NO FLAG OF ITS OWN. `--hook-path` names the commit-msg hook, and
 * this one is written into that path's DIRECTORY -- so a caller who points the
 * first at `.husky/commit-msg` gets `.husky/pre-commit`, and one who points it
 * at a temporary directory in a test gets both there. A second flag would be a
 * second way to write the two hooks to two unrelated places, which is a
 * repository with one guard installed and the other somewhere nobody looks.
 */
export const PRE_COMMIT_HOOK = "pre-commit";

/**
 * The taxonomy files the `schemas/` -> `nen/` migration covers.
 *
 * IT IS THE LOADER'S OWN LIST, not a copy of it. A hand-written four-entry list
 * here would be a second place the migration set is written down, and the two
 * would come apart in exactly one direction: a file the loader still falls back
 * for, that the scaffold silently stops copying.
 */
export const MIGRATED_FILES: readonly string[] = LEGACY_MIGRATABLE_FILES;

/**
 * What happened to one path.
 *
 * `skipped` IS NOT A SYNONYM FOR `created`. "It was already exactly this" and
 * "nen wrote it" are different facts about the repository, and an idempotent
 * second run has to be able to say which one it is for every line it prints --
 * otherwise "idempotent" is a claim rather than an observation.
 *
 * AND `appended` IS NOT A SYNONYM FOR EITHER. Exactly one step of this verb adds
 * to a file somebody else owns rather than writing one of nen's own
 * (`.gitignore`), and reporting that as `created` about a file that was already
 * there -- with the caller's own thirty lines still in it -- is the one line in
 * the report that would need a second look to be believed. The dry form says
 * `would-append` for the same reason: a preview that says `would-create` about
 * an existing file invites exactly the wrong question.
 */
export type WriteAction =
  | "created"
  | "appended"
  | "skipped"
  | "would-create"
  | "would-append"
  | "refused";

export interface ScaffoldWrite {
  /** Repo-relative, forward-slashed -- the spelling every message prints. */
  readonly path: string;
  readonly action: WriteAction;
  /** Why this outcome, in one sentence. Never empty. */
  readonly why: string;
}

export interface ScaffoldMigration {
  /** The legacy path, repo-relative. */
  readonly from: string;
  /** The canonical path, repo-relative. */
  readonly to: string;
  readonly action: WriteAction;
  readonly why: string;
}

/**
 * What a closing toolchain check reported, or the reason it could not run.
 *
 * THERE IS NO "the command to run" FIELD, deliberately. `shu tools` renders its
 * own advice -- the `--install --dry-run` line and the `--install` line, in that
 * order -- and those lines arrive here in `lines`. A second field carrying a
 * second spelling of the same command is a second thing to keep in step with
 * that verb, and the two would come apart the first time its advice changed.
 */
export interface ToolsOutcome {
  /** The `nen.shu.tools/v0.1` document, or null when the check did not run. */
  readonly report: unknown;
  /** The rendered table, plus that verb's own advice when it did not pass. */
  readonly lines: readonly string[];
}

/**
 * The closing check, injected.
 *
 * IT IS A PARAMETER AND NOT AN IMPORT, so that this module imports no seam and
 * a `--dry-run` cannot spawn a probe by any path at all -- there is nothing
 * here to spawn WITH. ./command.ts supplies the real one out of
 * `nen shu tools`, reusing that verb's own report assembly rather than growing
 * a second opinion about the same host.
 */
export type ToolsChecker = (install: boolean) => ToolsOutcome;

export interface ScaffoldInitOptions {
  readonly root: string;
  /** The host `nen shu detect`'s `{gw}` resolution answers for. */
  readonly platform: NodeJS.Platform;
  /** Repo-relative directories to create, e.g. ["src", "tests", "docs"]. */
  readonly directories: readonly string[];
  readonly hook: HookSpec;
  /** Repo-relative hook path. A linked checkout must state it explicitly. */
  readonly hookPath?: string;
  /**
   * When a DIFFERENT hook already lives at the hook path, overwrite it
   * anyway -- backing up the previous content to '<path>.bak' first. Without
   * it, a differing existing hook is refused rather than silently replaced.
   */
  readonly force?: boolean;
  /** Repo-relative path for the canon-values template. Omit to skip it. */
  readonly canonValuesPath?: string;
  readonly scenario?: string;
  /** The stack this repository builds, stated. Never inferred. */
  readonly stack?: string;
  /** Accept `nen shu detect`'s proposal exactly as `detect --write` writes it. */
  readonly acceptDetected?: boolean;
  /** Explicit argv for the documentation lint seat; never inferred or executed here. */
  readonly lintArgv?: readonly string[];
  /** The nen release the generated workflow pins. Omitted, nen chooses one. */
  readonly nenRef?: string;
  /** Print every write and perform none. Spawns nothing, not even a probe. */
  readonly dryRun?: boolean;
  /** Run the closing check as `--install` rather than as a check. */
  readonly installTools?: boolean;
  /** The closing toolchain check. Omitted, the report says it did not run. */
  readonly tools?: ToolsChecker;
}

export type HookOutcome = "installed" | "unchanged" | "refused" | "would-install";

export interface ScaffoldInitResult {
  readonly contract: string;
  readonly createdDirectories: readonly string[];
  readonly hookWritten: string;
  /**
   * "installed": no hook existed, or --force replaced a differing one.
   * "unchanged": a hook already existed with the SAME generated content.
   * "refused": a DIFFERENT hook already existed and --force was not given --
   * see hookError.
   * "would-install": a dry run, which wrote nothing.
   */
  readonly hookOutcome: HookOutcome;
  readonly hookError: string | null;
  /** Where the trunk guard went -- ./PRE_COMMIT_HOOK beside the commit-msg hook. */
  readonly preCommitWritten: string;
  /** The same four outcomes, decided the same way, for the trunk guard. */
  readonly preCommitOutcome: HookOutcome;
  readonly preCommitError: string | null;
  readonly canonValuesWritten: string | null;
  /** The lane set this run declared, or null when nothing was written. */
  readonly stack: string | null;
  readonly writes: readonly ScaffoldWrite[];
  readonly migrated: readonly ScaffoldMigration[];
  /** Lines worth printing that are not a write: detect's notes, the `git rm`. */
  readonly notes: readonly string[];
  readonly tools: ToolsOutcome | null;
  readonly exitCode: number;
}

function ensureDir(path: string, created: string[], dry: boolean): void {
  if (existsSync(path)) return;
  if (!dry) mkdirSync(path, { recursive: true });
  created.push(path);
}

/** Repo-relative and forward-slashed, the one spelling a report prints. */
function repoRelative(root: string, path: string): string {
  const rel = relative(root, path);
  return rel === "" ? "." : rel.split(sep).join("/");
}

export function renderCanonValuesTemplate(scenario: string | undefined): string {
  const lines = [
    "# Generated by 'nen scaffold init'. Bind every {{TOKEN}} 'nen canon mirror generate'",
    "# needs for this repo's rule set. See handbooks/stacks/<scenario>/rules/placeholders.md",
    "# in the canon source for the token registry.",
  ];
  if (scenario !== undefined) lines.push(`scenario: ${scenario}`);
  lines.push("values:");
  lines.push("  # TOKEN_NAME: literal value");
  return `${lines.join("\n")}\n`;
}

/**
 * The `project` block this run would write, and the notes that go with it.
 *
 * BOTH ROUTES GO THROUGH `detect`, and that is the point rather than an
 * implementation detail: `--accept-detected` takes its proposal whole, and
 * `--stack <id>` takes the same proposal NARROWED to that stack's lanes. A
 * `--stack` for a stack no marker answered still gets a lane -- at the
 * repository root, with an EMPTY verb map -- because the caller stated the
 * stack and nen may not contradict them; what nen will not do is fill that
 * lane's rows with commands it never cross-checked against this tree.
 *
 * AN AMBIGUOUS TREE IS NOT AN ERROR. More than one lane means `defaultLane` is
 * null and `--lane` becomes required, and a withheld row means a seat a
 * maintainer answers. Both are written exactly as `detect --write` writes them,
 * with detect's own notes printed: refusing here would leave the repository
 * with no declaration at all, which is strictly worse than one that says out
 * loud which questions are still open.
 */
function proposeProject(
  report: DetectReport,
  stack: string | undefined,
  acceptDetected: boolean,
): { document: Record<string, unknown>; stack: string | null; notes: readonly string[] } {
  if (acceptDetected) {
    if (report.proposal === null) {
      throw new VerbUsageError(
        `--accept-detected has nothing to accept: no lane was detected under ${report.repo}. Nen proposes a lane only from a marker it can see, so state the stack with --stack <id> instead.`,
      );
    }
    const stacks = [...new Set(report.lanes.map((lane): string => lane.stack))].sort();
    return {
      document: report.proposal,
      stack: stacks.length === 1 ? (stacks[0] ?? null) : null,
      notes: report.notes,
    };
  }
  const named = stack as string;
  const lanes = report.lanes.filter((lane): boolean => lane.stack === named);
  const notes = [...report.notes];
  if (lanes.length === 0) {
    notes.push(
      `no marker for '${named}' was found under ${report.repo}, and --stack said so anyway. One lane is declared at the repository root with an EMPTY verb map: nen writes a command row only for a verb it cross-checked against this tree, so every row here is yours to write. '${PROGRAM} shu detect --repo ${report.repo}' prints what the markers do say.`,
    );
    return {
      document: {
        $schema: "nen.contract/v0.1",
        project: {
          lanes: { [named]: { stack: named, cwd: "." } },
          defaultLane: named,
          verbs: { [named]: documentationStack(named) ? unsupportedDocumentationSeats(named) : {} },
          hosts: stackHosts(named),
        },
      },
      stack: named,
      notes,
    };
  }
  if (lanes.length !== report.lanes.length) {
    notes.push(
      `--stack ${named} narrowed the proposal to ${lanes.length} of ${report.lanes.length} detected lanes; the others are not written. Re-run with --accept-detected to take every lane the markers answered.`,
    );
  }
  return {
    document: {
      $schema: "nen.contract/v0.1",
      project: {
        lanes: Object.fromEntries(
          lanes.map((lane): [string, unknown] => [lane.lane, { stack: lane.stack, cwd: lane.cwd }]),
        ),
        defaultLane: lanes.length === 1 ? (lanes[0]?.lane ?? null) : null,
        verbs: Object.fromEntries(lanes.map((lane): [string, unknown] => [lane.lane, lane.verbs])),
        hosts: stackHosts(named),
      },
    },
    stack: named,
    notes,
  };
}

/**
 * Every lane the proposal declares, with its stack, for the per-lane workflow.
 * A lane with no string stack is passed on with an empty one, so the workflow
 * reports it uncovered rather than leaving it out without a word.
 */
function proposedLanes(document: Record<string, unknown>): readonly WorkflowLane[] {
  const project = document["project"];
  const lanes =
    typeof project === "object" && project !== null ? (project as Record<string, unknown>)["lanes"] : undefined;
  if (typeof lanes !== "object" || lanes === null) return [];
  const out: WorkflowLane[] = [];
  for (const [lane, entry] of Object.entries(lanes as Record<string, unknown>)) {
    // `$`-prefixed keys are metadata (`$comment`), which the contract reader
    // skips too (../schema/contract.ts `parseLanes`) -- never a lane.
    if (lane.startsWith("$")) continue;
    const stack = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>)["stack"] : undefined;
    out.push({ lane, stack: typeof stack === "string" ? stack : "" });
  }
  return out;
}

/**
 * The lane this run's proposal declares as its default, or null.
 *
 * IT IS READ BACK OFF THE PROPOSAL rather than recomputed from the detect
 * report, so `nen/workflow.json`'s `iteration.lane` and `nen/contract.json`'s
 * `project.defaultLane` cannot name two different lanes. `null` is the honest
 * answer for an ambiguous tree -- the same answer the declaration gives -- and
 * it means the policy states no lane, so `--lane` decides.
 */
function declaredLane(document: Record<string, unknown>): string | null {
  const project = document["project"];
  if (project === null || typeof project !== "object" || Array.isArray(project)) return null;
  const lane = (project as Record<string, unknown>)["defaultLane"];
  return typeof lane === "string" && lane !== "" ? lane : null;
}

/** What a repository's own `dependency` block pins nen at, or null. */
function declaredRef(root: string): string | null {
  try {
    return loadContract(root).dependency?.pinnedRef ?? null;
  } catch {
    // An absent or malformed contract is not this step's business to report:
    // the declaration step above has already said what it found.
    return null;
  }
}

/** The ref a generated workflow will pin nen at, and what to say about it. */
export interface BootstrapRef {
  readonly ref: string;
  /** Lines to print, empty when the ref is this build's own version. */
  readonly notes: readonly string[];
}

/**
 * The ref a generated CI workflow pins nen at.
 *
 * THREE ANSWERS, IN THIS ORDER, AND THE MINIMUM IS A FLOOR UNDER ALL OF THEM.
 *
 *   1. `--nen-ref vX.Y.Z` -- the caller states it. Validated by shape, and
 *      refused BY NAME below the minimum: a caller who pins a release that
 *      cannot run the workflow has made a typo, not a decision.
 *   2. The repository's own `dependency.pinnedRef`. A repository that carries
 *      one has decided which nen it runs, and a scaffold that wrote a different
 *      ref into its CI would have quietly re-pinned it.
 *   3. This build's own `v${VERSION}` -- the one ref nen can state about itself.
 *
 * AND THEN THE GREATER OF THAT AND `templates/index.json`'s `minimumNenRef`,
 * which is the whole point. `src/version.ts` says which nen WROTE the workflow;
 * the minimum says which nen can RUN it. Between a version bump and the release
 * that publishes it those are different numbers -- v0.3.0 shipped `nen shu`
 * after this build's own version had already moved past the last published
 * release, and writing that ref instead of the floor produced a workflow that
 * was red on the first push of every repository this verb ever scaffolded --
 * the bootstrap refusing at exit 6 before a single verb ran, because the tag
 * exists and no release does.
 *
 * NEN CANNOT CHECK OFFLINE THAT THE REF IT WRITES HAS A RELEASE, and says so
 * rather than implying it did: whenever the written ref is not this build's own
 * version, the notes name it, quote the exit-6 behaviour, and send the caller to
 * the releases page.
 */
export function bootstrapRef(root: string, override: string | undefined): BootstrapRef {
  const minimum = minimumNenRef();
  const own = `v${VERSION}`;
  if (override !== undefined) {
    if (!NEN_REF.test(override)) {
      throw new VerbUsageError(
        `--nen-ref '${override}' is not a release tag (vX.Y.Z). It is written into the generated workflow as the ref the bootstrap fetches, and a value that is not a tag fetches nothing.`,
      );
    }
    if (compareNenRefs(override, minimum.ref) < 0) {
      throw new VerbUsageError(
        `--nen-ref '${override}' is older than ${minimum.ref}, which is the oldest release the generated workflow can run: ${minimum.why} Pass ${minimum.ref} or newer, or write the workflow yourself.`,
      );
    }
    return { ref: override, notes: override === own ? [] : [offlineNote(override, minimum.ref)] };
  }
  const declared = declaredRef(root);
  const chosen = declared ?? own;
  const ref = compareNenRefs(chosen, minimum.ref) < 0 ? minimum.ref : chosen;
  const notes: string[] = [];
  if (declared !== null && ref !== declared) {
    notes.push(
      `this repository's nen/contract.json pins nen at ${declared}, which is older than ${minimum.ref}: ${minimum.why} The workflow is pinned at ${minimum.ref} instead -- re-pin the declaration, or pass --nen-ref to state a ref yourself.`,
    );
  }
  if (ref !== own) notes.push(offlineNote(ref, minimum.ref));
  return { ref, notes };
}

function offlineNote(ref: string, minimum: string): string {
  return `the generated workflow pins nen at ${ref}, not at this binary's own v${VERSION}${ref === minimum ? ` (${minimum} is the oldest release that carries the verbs the workflow runs)` : ""}. nen cannot verify offline that a release exists for ${ref}: a tag is not a release, and until one is published 'bash nen-bootstrap.sh --ref ${ref}' refuses at exit 6 -- the tag exists but no release does, so there is no SHA256SUMS to verify a binary against. Check https://github.com/zheref/nen/releases before the first CI run.`;
}

/** Compare what is on disk with what would be written, byte for byte. */
function existingText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8").replace(/\r\n/g, "\n") : null;
}

/** The raw bytes on disk, unnormalised. Null when nothing is there. */
function rawText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/**
 * A path a FLAG stated, resolved against the repository and refused if it left.
 *
 * `--hook-path ../outside/evil-hook` used to write an EXECUTABLE outside
 * `--repo` and report success. The rule is ../repo/contain.ts's, shared with
 * `nen shu` -- which asks the same question of a path a declaration states --
 * and the refusal is exit 2 because it is decided before the first write, like
 * every other usage refusal this verb makes.
 */
function containFlag(root: string, value: string, flag: string): string {
  const absolute = containedPath(root, value);
  if (absolute === null) {
    throw new VerbUsageError(
      `${flag} '${value}' resolves to '${resolve(root, value)}', which is outside the repository at ${root}. Every path this verb writes is relative to the repository root, and nen will not write outside the tree --repo pointed it at.`,
    );
  }
  return absolute;
}

/**
 * The same question, asked of the path the KERNEL would write to.
 *
 * A LEXICAL CHECK IS NOT ENOUGH FOR A DIRECTORY NEN CREATES ITSELF. `nen/` and
 * `.github/workflows/` are two directories this verb makes when they are
 * absent; when one is a SYMLINK the write lands wherever it points, and the
 * report still says `nen/contract.json`. Only these two writes are held to it:
 * `.git/` is legitimately a symlink or a gitdir file in a worktree, and a check
 * here would refuse a repository that is merely laid out that way.
 *
 * Returns the refusal sentence, or null when the write may proceed.
 */
function symlinkEscape(root: string, absolute: string, printed: string): string | null {
  const check = realContainment(root, absolute);
  if (check.contained) return null;
  return `'${printed}' would be written to '${check.real}', outside the repository at ${root}: '${check.link ?? absolute}' is a symlink pointing at '${check.target ?? check.real}'. nen writes what its report says it writes, so this write is refused rather than followed -- remove the link, or point --repo at the tree you meant.`;
}

/** True when `path` exists and is a symbolic link, dangling or not. */
function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** True when `absolute` is the repository's `.git` entry or below it. */
function isUnderDotGit(root: string, absolute: string): boolean {
  const rel = relative(join(root, ".git"), absolute);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || isAbsolute(rel));
}

/**
 * Why the DEFAULT hook path cannot be written in this checkout, or null when
 * it can. The recourse depends on the layout (Nobunaga N3 on zheref/nen#620):
 * a linked worktree shares its hooks with the main checkout, while a submodule
 * or a `--separate-git-dir` repository keeps them in its own git directory.
 */
function defaultHookRefusal(root: string): string | null {
  const kind = gitEntryKind(root);
  if (kind === "linked-worktree") {
    return "this checkout is a linked worktree: its .git is a gitdir file, so there is no .git/hooks here, and git reads hooks from the main checkout's shared git directory. Run scaffold init from the main checkout to install the shared hooks, or pass --hook-path for a hooks path inside this checkout that core.hooksPath names. nen does not parse Git configuration; the hook was not written.";
  }
  if (kind === "gitdir-file") {
    return "this checkout's .git is a gitdir file (a submodule or a --separate-git-dir repository), so there is no .git/hooks here: git reads this repository's hooks from the git directory that file names. Pass --hook-path for a hooks path inside this checkout that core.hooksPath names, or install the hook in that git directory yourself. nen does not parse Git configuration; the hook was not written.";
  }
  return null;
}

/** The errno a failed filesystem call carried, for a `refused` row. */
function errnoOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.message : String(error);
}

export function scaffoldInit(options: ScaffoldInitOptions): ScaffoldInitResult {
  const { root } = options;
  const dry = options.dryRun === true;
  const writes: ScaffoldWrite[] = [];
  const migrated: ScaffoldMigration[] = [];
  const notes: string[] = [];
  const record = (path: string, action: WriteAction, why: string): void => {
    writes.push({ path: repoRelative(root, path), action, why });
  };

  /**
   * One step, whose FILESYSTEM failure is a `refused` row rather than a crash.
   *
   * WHY THE REPORT SURVIVES AN EACCES. Without this, an unwritable `.gitignore`
   * (or a full disk, or a read-only checkout, or a directory sitting where a
   * file goes) threw out of the middle of the run: exit 1, EMPTY stdout under
   * `--json`, and four files already on disk that the caller was never told
   * about. A scaffold's whole contract is that every path it touched is in the
   * report with an outcome beside it, and "it crashed" is the one outcome that
   * cannot be. So the errno becomes a row, the run continues, and the exit code
   * is 1 because a write was refused -- which is exactly what happened.
   *
   * A `VerbUsageError` STILL PROPAGATES. An unsubstituted template token is not
   * a filesystem failure; it is the caller's invocation being wrong, it is exit
   * 2, and swallowing it here would turn a usage error into a mystery row.
   */
  const step = (path: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      if (error instanceof VerbUsageError) throw error;
      record(
        path,
        "refused",
        `the filesystem refused this write (${errnoOf(error)}). Every step before it stands and is reported above; fix the path or the permission and re-run -- this verb is idempotent, so a second run does only what is left.`,
      );
    }
  };

  // ── 1. the stack, resolved BEFORE the first write ──────────────────────────
  //
  // A refusal here must leave the repository exactly as it was, so it happens
  // before the directory step rather than after it.
  const stackNamed = options.stack !== undefined;
  const accept = options.acceptDetected === true;
  if (stackNamed && accept) {
    throw new VerbUsageError(
      "--stack and --accept-detected say the same thing two ways and can disagree. Pass one: --stack <id> states the stack, --accept-detected takes the proposal 'nen shu detect' prints.",
    );
  }
  if (!stackNamed && !accept) {
    throw new VerbUsageError(
      `scaffold init needs a stack, and nen never guesses one: pass --stack <id> to state it, or --accept-detected to write exactly the proposal '${PROGRAM} shu detect --repo ${root}' prints (seats, notes and all).`,
    );
  }
  // Both flag-stated paths are CONTAINED HERE, before the first write, so a
  // refusal leaves the repository exactly as it was -- and so that `--hook-path`
  // and `--canon-values-path` are answered at exit 2 like every other usage
  // refusal rather than half-way through a report.
  const hookRelative = options.hookPath ?? join(".git", "hooks", "commit-msg");
  const hookPath = containFlag(root, hookRelative, "--hook-path");
  // AN EXPLICIT --hook-path IS HELD TO THE REAL PATH TOO, unless it is under
  // `.git/` (which is legitimately a symlink in some layouts): a symlinked
  // `.githooks` would otherwise send an executable, and a `--force` backup,
  // outside the tree while the report named a path inside it.
  //
  // AND NEITHER HOOK FILE MAY BE A SYMLINK (Nobunaga R2-1 on zheref/nen#620).
  // The directory check above cannot see a leaf link: a DANGLING
  // `.githooks/commit-msg -> /outside/x` resolves to nothing, and the write
  // would create an executable wherever it points; a `pre-commit` link to an
  // outside file would be overwritten under --force. Both leaves are lstat'ed
  // and a symlink at either is refused at exit 2, before any write.
  if (options.hookPath !== undefined && !isUnderDotGit(root, hookPath)) {
    const escape = symlinkEscape(root, hookPath, options.hookPath);
    if (escape !== null) throw new VerbUsageError(`--hook-path: ${escape}`);
    for (const leaf of [hookPath, join(dirname(hookPath), PRE_COMMIT_HOOK)]) {
      if (isSymlink(leaf)) {
        throw new VerbUsageError(
          `--hook-path: '${repoRelative(root, leaf)}' is a symlink, and nen never writes a hook through one: the write (or a --force backup) would land wherever it points, outside what the report names. Remove the link, or pass a --hook-path whose hook files are regular files. Nothing was written.`,
        );
      }
    }
  }
  // THE DEFAULT HOOK PATH NEEDS A `.git` DIRECTORY (zheref/nen#533 AC-3). In a
  // checkout whose `.git` is a gitdir file there is no `.git/hooks` to write
  // to, so the two hook rows are refused with the recourse for THIS layout,
  // and every other step of the run still happens -- exactly as when the
  // filesystem refuses a hook write. Decided here, before the first write.
  const hookBlocked = options.hookPath === undefined ? defaultHookRefusal(root) : null;
  const canonValuesPath =
    options.canonValuesPath === undefined
      ? null
      : containFlag(root, options.canonValuesPath, "--canon-values-path");
  // The workflow's ref is decided here for the same reason: a `--nen-ref` that
  // is not a tag, or is older than the workflow can run, is a usage refusal.
  const bootstrap = bootstrapRef(root, options.nenRef);

  const report = detect(root, options.platform);
  const proposed = proposeProject(report, options.stack, accept);
  const stack = proposed.stack;
  notes.push(...proposed.notes);
  if (options.lintArgv !== undefined) {
    if (stack === null || !documentationStack(stack)) {
      throw new VerbUsageError("--lint-argv requires one explicitly confirmed documentation stack.");
    }
    if (options.lintArgv.length < 2 || options.lintArgv.some((arg) => typeof arg !== "string" || arg.length === 0 || /[\x00-\x1f\x7f]/.test(arg))) {
      throw new VerbUsageError("--lint-argv must name an executable and at least one argument in a JSON array, without controls.");
    }
    const project = proposed.document.project as { verbs: Record<string, Record<string, unknown>> };
    for (const verbs of Object.values(project.verbs)) {
      verbs.lint = { exe: options.lintArgv[0], argv: options.lintArgv.slice(1) };
    }
  }

  // ── 1b. the policy, resolved BEFORE the first write too ────────────────────
  //
  // BOTH GENERATED HOOKS ARE MADE OUT OF IT -- the commit-msg guard bakes in
  // the attribution trailers this repository refuses, the pre-commit guard
  // bakes in the name of its trunk -- and `.gitignore` upkeep takes its second
  // entry from `reports.dir`. So the policy is decided here, with the stack,
  // rather than at the step that writes the file.
  //
  // AN EXISTING POLICY WINS, AND A MALFORMED ONE STOPS THE RUN BEFORE IT
  // STARTS. A repository that already states a policy has decided something,
  // and hooks generated from nen's defaults would enforce a policy nobody
  // wrote; a file that is there and cannot be read is the same problem with no
  // honest way out, so it refuses HERE, at exit 2, with the pointer -- leaving
  // the repository exactly as it was, which is this step's whole rule.
  const workflowDocument = defaultWorkflowDocument({
    lane: declaredLane(proposed.document),
    // THE CALLER'S OWN KEY, and the only attribution trailer a freshly
    // scaffolded repository admits until somebody edits the file. What
    // `--agent-trailer` resolved to (this invocation's own value, or its
    // default) is what marks an automated commit; writing anything else into
    // the allow-list would be nen shipping a convention, which ./hook.ts's
    // header refuses to do. `--run-trailer` is a SEPARATE, OPTIONAL key -- it
    // is never itself an attribution trailer, so it never joins this list.
    allowedAttributionTrailers: [options.hook.agentTrailer],
    runTrailer: options.hook.runTrailer,
  });
  const workflowBody = `${JSON.stringify(workflowDocument, null, 2)}\n`;
  // Parsed OUTSIDE the try below, deliberately: the default document is nen's
  // own data (`templates/workflow.json`, pinned valid by
  // ./workflow-default.test.ts), so a failure here is a defect in this binary
  // and must never be reported as a defect in the target repository's file.
  const defaultPolicy = parseWorkflow(
    `${TEMPLATE_DIRECTORY}/${WORKFLOW_TEMPLATE_FILE}`,
    workflowDocument,
  );
  let policy: Workflow;
  // WHETHER AN EXISTING FILE WAS THE SOURCE, kept alongside `policy` itself:
  // the notice below (an existing policy's `commits.runTrailer` winning over
  // `--run-trailer`) only makes sense when there WAS an existing file to win
  // -- against `defaultPolicy`, the two can never disagree, since that
  // document is built from `options.hook.runTrailer` in the first place (the
  // `allowedAttributionTrailers`/`runTrailer` overlay a few lines above).
  let policyWasExisting = false;
  try {
    const loaded = loadWorkflow(root);
    policy = loaded.present ? loaded.workflow : defaultPolicy;
    policyWasExisting = loaded.present;
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    throw new VerbUsageError(
      `this repository's ${WORKFLOW_FILE} could not be read: ${error.message}. Both generated hooks are made out of that policy -- which attribution trailers a commit may carry, and which branch is the trunk -- so nen will not scaffold around a file it cannot read, and has changed nothing. Fix the file ('${PROGRAM} schema check --repo ${root}' prints the whole verdict), then re-run.`,
    );
  }
  // THE HOOK'S runTrailer COMES FROM THE POLICY THAT GOVERNS IT, not from
  // whatever `--run-trailer` this particular invocation happened to carry.
  // `options.hook.agentTrailer`/`markerEnvVar` stay caller data -- there is no
  // policy key for either, `trailerAdmitted` below is exactly the check that
  // reconciles `agentTrailer` against an existing policy, and the marker
  // variable is this invocation's own, never a repository's -- but
  // `commits.runTrailer` IS a policy key, and an EXISTING policy already wins
  // over this invocation everywhere else in this function (the trunk name,
  // the refused-trailer list, whether `agentTrailer` is admitted at all). A
  // hook that required whatever `--run-trailer` this run happened to name,
  // regardless of what the repository's own file states, could demand a
  // trailer on every automated commit that the repository's own policy never
  // asked for -- or silently drop one the policy DOES require, when this run
  // named none. Against `defaultPolicy` (no existing file) the two are the
  // same value by construction, so this changes nothing there.
  if (policyWasExisting && options.hook.runTrailer !== null && options.hook.runTrailer !== policy.commits.runTrailer) {
    notes.push(
      policy.commits.runTrailer === null
        ? `--run-trailer '${options.hook.runTrailer}' is not required: this repository's ${WORKFLOW_FILE} already exists and states no commits.runTrailer, and an existing policy wins over this invocation's flags. Add "commits": { "runTrailer": "${options.hook.runTrailer}" } to that file (then re-run) to require it.`
        : `--run-trailer '${options.hook.runTrailer}' is ignored: this repository's ${WORKFLOW_FILE} already states commits.runTrailer '${policy.commits.runTrailer}', and an existing policy wins over this invocation's flags. The generated hook requires '${policy.commits.runTrailer}', not '${options.hook.runTrailer}'.`,
    );
  }
  const hookSpec: HookSpec = { ...options.hook, runTrailer: policy.commits.runTrailer };

  // ── 2. directories, the hooks and the canon-values template ────────────────
  //
  // Unchanged from v0.2.0, in the same order, producing the same bytes.
  const createdDirectories: string[] = [];
  for (const dir of options.directories) {
    step(join(root, dir), (): void => {
      ensureDir(join(root, dir), createdDirectories, dry);
    });
  }

  if (hookBlocked === null) {
    step(dirname(hookPath), (): void => {
      ensureDir(dirname(hookPath), createdDirectories, dry);
    });
  }
  /**
   * One generated hook, under the four outcomes this verb has.
   *
   * ONE LADDER FOR BOTH HOOKS, and the reason is the `--force` promise rather
   * than the line count. "A DIFFERENT hook already there is refused; --force
   * replaces it after writing a .bak first" is one sentence `--help` makes
   * about this verb, and two hand-written copies of it are two places it can
   * quietly stop being true. The trunk guard arrived second; a second copy of
   * this ladder is exactly how it would have got a subtly different one.
   *
   * `refused` UNTIL A BRANCH SAYS OTHERWISE: a step whose write the filesystem
   * rejected has not installed a hook, and the summary line must not claim it
   * did.
   */
  const installHook = (
    path: string,
    desired: string,
    what: string,
  ): { outcome: HookOutcome; error: string | null } => {
    if (hookBlocked !== null) {
      record(path, "refused", hookBlocked);
      return { outcome: "refused", error: hookBlocked };
    }
    const existing = existingText(path);
    if (existing !== null && existing === desired) {
      // Same content already installed -- nothing to do, nothing to back up.
      record(path, "skipped", `the same generated ${what} hook is already installed`);
      return { outcome: "unchanged", error: null };
    }
    if (existing !== null && options.force !== true) {
      // A DIFFERENT hook already lives here. Writing over it unconditionally
      // would destroy whatever the project already had installed -- with no
      // guard, no backup and no record -- for a script that has no way to know
      // whether that hook was load-bearing. Refuse; --force is the explicit
      // override, and even then a backup is written first (below).
      const error = `a different ${what} hook already exists at '${path}' -- refusing to overwrite it. Pass --force to replace it (the existing hook is backed up to '${path}.bak' first).`;
      record(path, "refused", error);
      return { outcome: "refused", error };
    }
    if (dry) {
      record(
        path,
        "would-create",
        existing === null
          ? "no hook is installed there"
          : "--force would replace a different hook, backing it up to <path>.bak first",
      );
      return { outcome: "would-install", error: null };
    }
    let outcome: HookOutcome = "refused";
    step(path, (): void => {
      if (existing !== null) {
        // --force: back up what was there before replacing it, RAW. A backup
        // that normalised the line endings of the file it is preserving would
        // be a backup the caller cannot restore byte for byte.
        writeFileSync(`${path}.bak`, rawText(path) ?? existing, "utf8");
      }
      // ONE HOOK WRITER for every hook and both verbs (./hook.ts), and the mode
      // is the reason: `git` silently skips a hook that is not executable.
      writeHookFile(path, desired);
      outcome = "installed";
      record(path, "created", existing === null ? "installed" : "--force replaced a different hook");
    });
    return {
      outcome,
      error:
        outcome === "refused"
          ? `the ${what} hook at '${path}' could not be written -- see the refused row above.`
          : null,
    };
  };

  const commitMsg = installHook(
    hookPath,
    // THE REFUSED LIST, AND WHETHER THE REQUIRED KEY IS ADMITTED, ARE BOTH
    // RESOLVED ONCE, HERE, AND BAKED INTO THE SCRIPT. The hook then needs no
    // nen on PATH at the moment of commit, and cannot drift from the policy
    // between runs -- and `nen commit format` answers the refused-list
    // question from the same function, so the CLI cannot admit a trailer the
    // hook then rejects. A policy that does not admit `--agent-trailer`'s own
    // resolved key (the repository's own `nen/workflow.json`, read above,
    // WINS over what this invocation asked for) generates a hook whose
    // automated half refuses every automated commit, naming the missing
    // policy, rather than one that checks for a trailer nobody could add
    // without it also being refused. `hookSpec` carries the SAME reconciliation
    // for `runTrailer`, computed above: an existing policy's `commits.runTrailer`
    // wins over `--run-trailer` too. `commits.stripInjected` (zheref/nen#594)
    // goes through as the policy states it: empty -- the default -- renders
    // the hook byte for byte as before (so an existing hook stays
    // `unchanged`); a list adds ./hook.ts's strip step, and a repository that
    // edits it regenerates with --force.
    renderCommitMsgHook(
      hookSpec,
      refusedTrailerKeys(policy.commits),
      trailerAdmitted(policy.commits, options.hook.agentTrailer),
      policy.commits.stripInjected,
    ),
    "commit-msg",
  );
  const hookOutcome = commitMsg.outcome;
  const hookError = commitMsg.error;
  // THE TRUNK GUARD GOES BESIDE THE COMMIT-MSG HOOK, in the same directory the
  // caller pointed `--hook-path` at -- see PRE_COMMIT_HOOK's own note on why it
  // takes no flag of its own.
  const preCommitPath = join(dirname(hookPath), PRE_COMMIT_HOOK);
  const preCommit = installHook(
    preCommitPath,
    renderPreCommitHook(policy.branch.base),
    PRE_COMMIT_HOOK,
  );

  let canonValuesWritten: string | null = null;
  if (canonValuesPath !== null) {
    const path = canonValuesPath;
    step(dirname(path), (): void => {
      ensureDir(dirname(path), createdDirectories, dry);
    });
    if (existsSync(path)) {
      record(path, "skipped", "a canon-values file is already there, and this verb never overwrites one");
    } else if (dry) {
      record(path, "would-create", "nothing is there yet");
    } else {
      step(path, (): void => {
        writeFileSync(path, renderCanonValuesTemplate(options.scenario), "utf8");
        record(path, "created", "the canon-values template");
      });
    }
    canonValuesWritten = path;
  }

  // ── 3. migrate schemas/ -> nen/, BY COPY ───────────────────────────────────
  //
  // Never a move and never a delete. A delete is not recoverable if some tool
  // in the caller's estate still reads the old path, and this verb's hook rule
  // already established refuse-and-report over destroy. The `nen/` copy wins
  // immediately because the loader prefers it, so the caller gets the new
  // behaviour before they get round to the removal -- and `nen schema check`
  // reports the leftover as shadowed until they do.
  const removals: string[] = [];
  for (const file of MIGRATED_FILES) {
    const resolved = resolveSchemaFile(root, file);
    const legacy = resolved.legacy;
    if (legacy === null || !legacy.present) continue;
    // A SYMLINKED LEGACY SOURCE IS NOT A LEGACY TAXONOMY FILE. `copyFileSync`
    // follows the link and copies whatever it points at INTO the repository
    // under a taxonomy file's name, and the printed next step then tells the
    // caller to `git add` it: `schemas/labels.json -> ../../outside/secret.json`
    // is a file this verb would have committed on their behalf. `lstat`, not
    // `stat`, is the whole check.
    const link = ((): string | null => {
      try {
        return lstatSync(legacy.path).isSymbolicLink() ? legacy.path : null;
      } catch {
        return null;
      }
    })();
    if (link !== null) {
      migrated.push({
        from: legacy.relative,
        to: resolved.canonical.relative,
        action: "refused",
        why: `'${legacy.relative}' is a SYMLINK, not a taxonomy file. nen copies bytes it can see into '${resolved.canonical.relative}' and prints the 'git add' that commits them, and following a link would commit whatever it points at under a name that says otherwise. Copy the file yourself if that is what you meant.`,
      });
      continue;
    }
    if (!resolved.canonical.present) {
      if (dry) {
        migrated.push({
          from: legacy.relative,
          to: resolved.canonical.relative,
          action: "would-create",
          why: "the legacy copy is there, the canonical one is not",
        });
        removals.push(legacy.relative);
        continue;
      }
      let copied = false;
      step(resolved.canonical.path, (): void => {
        mkdirSync(dirname(resolved.canonical.path), { recursive: true });
        copyFileSync(legacy.path, resolved.canonical.path);
        migrated.push({
          from: legacy.relative,
          to: resolved.canonical.relative,
          action: "created",
          why: "copied; the original is left in place",
        });
        copied = true;
      });
      // The removal line is printed only for a copy that HAPPENED. Telling a
      // caller to `git rm` a legacy file whose copy the filesystem refused is
      // telling them to delete the only copy there is.
      if (copied) removals.push(legacy.relative);
      continue;
    }
    const shadow = inspectShadow(resolved);
    if (shadow.state === "identical") {
      migrated.push({
        from: legacy.relative,
        to: resolved.canonical.relative,
        action: "skipped",
        why: "both copies are already byte-identical, so the migration is done and only the removal is left",
      });
      removals.push(legacy.relative);
      continue;
    }
    migrated.push({
      from: legacy.relative,
      to: resolved.canonical.relative,
      action: "refused",
      why:
        shadow.state === "different"
          ? `'${legacy.relative}' and '${resolved.canonical.relative}' are both there and their bytes DIFFER. Two disagreeing taxonomies is not a merge nen can make, and there is deliberately no --force: diff them, keep one, delete the other.`
          : `'${legacy.relative}' and '${resolved.canonical.relative}' are both there and could not be compared (${shadow.errno ?? "unknown"}). nen will not copy over a file it could not read.`,
    });
  }
  if (removals.length > 0) {
    notes.push(`next: git rm ${removals.join(" ")} && git add nen/`);
  }

  // ── 4. nen/contract.json, INTO ABSENCE ONLY ────────────────────────────────
  //
  // The same rule `shu detect --write` applies, and for the same reason: a file
  // that is there was written by a human who decided something, and merging two
  // decisions is a human's job with a diff in front of them. The block is
  // printed either way, so a refusal still hands the caller what to paste.
  const contractResolved = resolveSchemaFile(root, CONTRACT_FILE);
  const contractBody = `${JSON.stringify(proposed.document, null, 2)}\n`;
  const existingContract = existingText(contractResolved.canonical.path);
  if (existingContract === contractBody) {
    // THE ONE PLACE THIS VERB IS MORE PERMISSIVE THAN `shu detect --write`,
    // and it is idempotence rather than a loosening. `detect --write` refuses
    // on PRESENCE, full stop, because it is a one-shot proposal verb. `scaffold
    // init` promises that a second run changes nothing and says so per item --
    // so a file whose bytes are already exactly what this run would write is
    // `skipped`, exactly as the commit-msg hook is. Any other content is still
    // refused: that file is a decision somebody made, and merging two decisions
    // is a human's job with a diff in front of them.
    record(contractResolved.canonical.path, "skipped", "the same declaration is already there");
  } else if (contractResolved.canonical.present) {
    record(
      contractResolved.canonical.path,
      "refused",
      `${contractResolved.canonical.relative} already exists with different content, and this verb never overwrites a declaration -- a declaration is a decision. The block to merge is printed above; there is deliberately no --force.`,
    );
    notes.push(contractBody.trimEnd());
  } else if (dry) {
    record(contractResolved.canonical.path, "would-create", "no declaration is there yet");
    notes.push(contractBody.trimEnd());
  } else {
    // THE ONE PLACE A LEXICAL CHECK IS NOT ENOUGH: this write CREATES `nen/`
    // when it is absent, and a symlinked `nen/` sends it out of the tree while
    // the report still says `nen/contract.json`.
    const escape = symlinkEscape(
      root,
      contractResolved.canonical.path,
      contractResolved.canonical.relative,
    );
    if (escape !== null) {
      record(contractResolved.canonical.path, "refused", escape);
    } else {
      step(contractResolved.canonical.path, (): void => {
        mkdirSync(dirname(contractResolved.canonical.path), { recursive: true });
        writeFileSync(contractResolved.canonical.path, contractBody, "utf8");
        record(contractResolved.canonical.path, "created", "the project block, written into absence");
      });
    }
  }

  // ── 4b. nen/workflow.json, INTO ABSENCE ONLY ───────────────────────────────
  //
  // THE SAME RULE THE DECLARATION FOLLOWS, and for a stronger version of the
  // same reason. A policy that is there is a policy somebody decided, and this
  // run has already been generated FROM it (step 1b): overwriting it would
  // replace a repository's own rules with nen's suggestion, and the hooks on
  // disk would then enforce the rules that were just deleted. Identical bytes
  // are `skipped`, so a second run changes nothing; anything else is `refused`,
  // with the document printed so a caller can diff it by eye.
  const workflowResolved = resolveSchemaFile(root, WORKFLOW_FILE);
  const existingWorkflow = existingText(workflowResolved.canonical.path);
  if (existingWorkflow === workflowBody) {
    record(workflowResolved.canonical.path, "skipped", "the same policy is already there");
  } else if (workflowResolved.canonical.present) {
    record(
      workflowResolved.canonical.path,
      "skipped",
      `${workflowResolved.canonical.relative} already states this repository's policy, and this run was generated FROM it -- the hooks above enforce what that file says. nen never overwrites it; edit it and re-run to regenerate the hooks.`,
    );
  } else if (dry) {
    record(workflowResolved.canonical.path, "would-create", "no policy is there yet");
    notes.push(workflowBody.trimEnd());
  } else {
    // `nen/` again, and a symlinked `nen/` again sends this write out of the
    // tree while the report says otherwise -- the same real-path rule the
    // declaration is held to, for the same reason.
    const escape = symlinkEscape(
      root,
      workflowResolved.canonical.path,
      workflowResolved.canonical.relative,
    );
    if (escape !== null) {
      record(workflowResolved.canonical.path, "refused", escape);
    } else {
      step(workflowResolved.canonical.path, (): void => {
        mkdirSync(dirname(workflowResolved.canonical.path), { recursive: true });
        writeFileSync(workflowResolved.canonical.path, workflowBody, "utf8");
        record(
          workflowResolved.canonical.path,
          "created",
          "the delivery policy, written into absence -- every key in it carries nen's own default, so editing one line changes one thing",
        );
      });
    }
  }

  // ── 5. the stack's CI workflow ─────────────────────────────────────────────
  //
  // ONE LANE, its stack template's workflow. SEVERAL (zheref/nen#586) -- more
  // than one stack, or one stack in several directories, where defaultLane is
  // null and a verb with no --lane refuses -- one job per lane from
  // templates/ci-lanes.json; or, when a lane cannot have a job, no file and a
  // note naming the step, never a workflow that skips a lane.
  //
  // THE LANES ARE THE DECLARATION'S. A declaration already on disk that is not
  // this run's proposal was refused above and stands, and it is the file CI's
  // verbs will read -- so a workflow written from the proposal would name
  // lanes it does not declare, or omit `--lane` where it has no default.
  let ci: { path: string; body: string; what: string } | null = null;
  const lanes = ((): readonly WorkflowLane[] => {
    if (existingContract === null || existingContract === contractBody) return proposedLanes(proposed.document);
    try {
      const declared = JSON.parse(existingContract) as unknown;
      if (typeof declared === "object" && declared !== null && !Array.isArray(declared)) {
        const own = proposedLanes(declared as Record<string, unknown>);
        if (own.length > 0) return own;
      }
    } catch {
      // Fall through: an unreadable declaration is reported by its own row.
    }
    // A declaration that states no lane (a `dependency` block alone, say) has
    // not decided this, so the proposal's lanes stand.
    return proposedLanes(proposed.document);
  })();
  if (stack === null || lanes.length > 1) {
    const lanesCi = laneWorkflow(lanes, bootstrap.ref);
    if (lanesCi.kind === "written") {
      ci = {
        path: lanesCi.path,
        body: lanesCi.body,
        what: `one job per lane (${lanes.map((lane): string => `${lane.lane}: ${lane.stack}`).sort().join(", ")})`,
      };
    } else {
      const each = lanesCi.lanes.map((lane): string => `'${lane.lane}' (${lane.stack}): ${lane.why}`).join("; ");
      notes.push(
        `no CI workflow: the declaration has ${lanes.length} lanes across ${new Set(lanes.map((lane): string => lane.stack)).size === 1 ? "one stack" : `${new Set(lanes.map((lane): string => lane.stack)).size} stacks`}, and ${lanesCi.lanes.length === 1 ? "one lane" : `${lanesCi.lanes.length} lanes`} cannot have a job -- ${each}. nen writes the per-lane workflow only when it covers every lane, so ${lanesCi.path} is not written. The manual step: write ${lanesCi.path} with one job per lane, each running 'nen shu tools', then 'nen shu build', 'nen shu test' and 'nen shu lint', every one with '--repo . --lane <lane>' on a runner that carries that lane's toolchain.`,
      );
    }
  } else {
    const template = templateForStack(stack);
    if (template === null) {
      notes.push(
        `no CI workflow: the catalogue proposes no template for '${stack}', so nen has none to add. Write the workflow yourself; every step in it is 'nen shu <verb> --repo .'.`,
      );
    } else {
      ci = {
        path: template.ci.path,
        body: substitute(
          template.ci.body,
          { runner: template.runner, nenRef: bootstrap.ref },
          `the '${template.template}' CI template`,
        ),
        what: `the '${template.template}' template's workflow for ${stack}`,
      };
    }
  }
  if (ci !== null) {
    const ciPath = join(root, ...ci.path.split("/"));
    const { body, what } = ci;
    const existing = existingText(ciPath);
    if (existing === body) {
      record(ciPath, "skipped", "the same workflow is already there");
    } else if (existing !== null) {
      record(
        ciPath,
        "refused",
        `a DIFFERENT file already exists at '${ci.path}' -- refusing to overwrite it, the same rule the commit-msg hook follows. Diff it against the template and keep the one you mean.`,
      );
    } else if (dry) {
      record(ciPath, "would-create", what);
      notes.push(...bootstrap.notes);
    } else {
      // `.github/workflows/` is the second directory this verb creates, and is
      // held to the same real-path rule as `nen/` for the same reason.
      const escape = symlinkEscape(root, ciPath, ci.path);
      if (escape !== null) {
        record(ciPath, "refused", escape);
      } else {
        step(ciPath, (): void => {
          mkdirSync(dirname(ciPath), { recursive: true });
          writeFileSync(ciPath, body, "utf8");
          record(ciPath, "created", what);
          notes.push(...bootstrap.notes);
        });
      }
    }
  }

  // ── 6. .gitignore upkeep ───────────────────────────────────────────────────
  //
  // APPEND ONLY. It never rewrites the file and never reorders it: a
  // `.gitignore` is a file people edit, and a scaffold that normalised one
  // would produce a diff nobody asked for on every run.
  const gitignorePath = join(root, GITIGNORE_FILE);
  // THE RAW BYTES ARE WHAT GETS WRITTEN BACK, and only a NORMALISED copy is
  // scanned. Reading through existingText() and writing the result back
  // rewrote a CRLF `.gitignore` wholesale -- every line of it, in a diff nobody
  // asked for -- under a comment promising the file is never rewritten. The
  // appended line matches the file's own ending for the same reason: a lone LF
  // in a CRLF file is a line some Windows tools do not see at all.
  // A read that FAILS is not an absence: `.gitignore` being a directory, or
  // unreadable, must become a `refused` row rather than "there was nothing
  // there, so create one" -- which is how a crash used to escape this step.
  let gitignore: string | null = null;
  let unreadable: unknown = null;
  try {
    gitignore = rawText(gitignorePath);
  } catch (error) {
    unreadable = error;
  }
  // TWO ENTRIES NOW, AND THE SECOND ONE IS THE POLICY'S. `.nen/` is nen's own
  // generated output; the reports directory is the loop's, and it is read from
  // `reports.dir` rather than written here because a repository that renamed it
  // in its policy would otherwise get the wrong line ignored -- silently, since
  // an ignored directory that does not exist looks exactly like one that does.
  //
  // EACH ENTRY IS DECIDED SEPARATELY. A repository that already ignores `.nen/`
  // and not the reports directory must get the one line it is missing, not a
  // `skipped` row about the one it has; and the file is still only ever
  // APPENDED to, never rewritten and never reordered.
  const ignoreEntries: readonly { readonly entry: string; readonly why: string }[] = [
    {
      entry: GITIGNORE_ENTRY,
      why: "# nen writes generated output here; committed configuration lives in nen/.",
    },
    {
      entry: `${policy.reports.dir}/`,
      why: `# ${WORKFLOW_FILE}'s reports.dir -- generated reports, never committed.`,
    },
  ];
  const normalised = gitignore === null ? [] : gitignore.replace(/\r\n/g, "\n").split("\n");
  const missing = ignoreEntries.filter(
    (candidate): boolean => !normalised.some((line): boolean => line.trim() === candidate.entry),
  );
  const names = missing.map((candidate): string => `'${candidate.entry}'`).join(" and ");
  const eol = gitignore !== null && gitignore.includes("\r\n") ? "\r\n" : "\n";
  const gitignoreBlock = [
    ...missing.flatMap((candidate): string[] => [candidate.why, candidate.entry]),
    "",
  ].join(eol);
  if (unreadable !== null) {
    record(
      gitignorePath,
      "refused",
      `'${GITIGNORE_FILE}' could not be read (${errnoOf(unreadable)}), so nen cannot tell whether ${ignoreEntries
        .map((candidate): string => `'${candidate.entry}'`)
        .join(" and ")} are already there -- and it will not append to a file it could not read. Every step before this one stands and is reported above.`,
    );
  } else if (missing.length === 0) {
    record(
      gitignorePath,
      "skipped",
      `${ignoreEntries.map((candidate): string => `'${candidate.entry}'`).join(" and ")} are already ignored`,
    );
  } else if (dry) {
    record(
      gitignorePath,
      gitignore === null ? "would-create" : "would-append",
      gitignore === null
        ? `create it, ignoring ${names}`
        : `append ${names}; nothing else in the file is touched`,
    );
  } else {
    const prefix = gitignore === null || gitignore === "" || /\r?\n$/.test(gitignore) ? "" : eol;
    step(gitignorePath, (): void => {
      writeFileSync(gitignorePath, `${gitignore ?? ""}${prefix}${gitignoreBlock}`, "utf8");
      record(
        gitignorePath,
        gitignore === null ? "created" : "appended",
        gitignore === null ? `created, ignoring ${names}` : `appended ${names}`,
      );
    });
  }

  // ── 7. the closing toolchain check ─────────────────────────────────────────
  //
  // LAST, AND IT INSTALLS NOTHING. Scaffolding succeeded; whether this host can
  // build the thing is a separate question with its own verb and its own exit
  // code. A `scaffold init` that failed because an IDE is absent would be
  // permanently red on every machine that is not already set up, CI runners
  // that legitimately never build this stack included.
  //
  // A DRY RUN DOES NOT CALL IT AT ALL. That is what makes `--dry-run` the form
  // ../parse/izanami.ts can certify read-only: not "it spawns something
  // harmless", but "there is no call".
  let tools: ToolsOutcome | null = null;
  if (dry) {
    notes.push(
      `would check: '${PROGRAM} shu tools --repo ${root}' runs last and installs nothing. A dry run spawns nothing at all, probes included, so no host was looked at.`,
    );
  } else if (options.tools !== undefined) {
    tools = options.tools(options.installTools === true);
  }

  const refused =
    writes.some((write): boolean => write.action === "refused") ||
    migrated.some((entry): boolean => entry.action === "refused");

  return {
    contract: SCAFFOLD_INIT_CONTRACT,
    createdDirectories,
    hookWritten: hookPath,
    hookOutcome,
    hookError,
    preCommitWritten: preCommitPath,
    preCommitOutcome: preCommit.outcome,
    preCommitError: preCommit.error,
    canonValuesWritten,
    stack,
    writes,
    migrated,
    notes,
    tools,
    exitCode: refused ? 1 : 0,
  };
}

/**
 * Install only the trailer guard from an existing policy; no project lane is needed.
 *
 * Refusals exit 1, as the full `init`'s hook refusal does (#450 AC-2: the
 * existing-foreign-hook refusal is unchanged). The destination must be named
 * `commit-msg` -- the only hook name Git calls for a message -- so `--force`
 * cannot turn another tracked file into an executable script, and an existing
 * `<hook>.bak` is never overwritten: the only copy of an earlier foreign hook
 * would be lost (Feitan F3). A `--run-trailer` the existing policy overrides is
 * named in `notes`, in the full `init`'s words.
 */
export function scaffoldHookOnly(options: Pick<ScaffoldInitOptions, "root" | "hook" | "hookPath" | "force" | "dryRun">): {
  contract: string; writes: readonly ScaffoldWrite[]; notes: readonly string[]; exitCode: number;
} {
  const loaded = loadWorkflow(options.root);
  if (!loaded.present) throw new VerbUsageError(`--hook-only requires existing ${WORKFLOW_FILE}; no policy or lane was created.`);
  const path = containFlag(options.root, options.hookPath ?? join(".git", "hooks", "commit-msg"), "--hook-path");
  if (basename(path) !== "commit-msg") throw new VerbUsageError(`--hook-only installs a commit-msg hook; --hook-path must name a file called 'commit-msg', not '${basename(path)}'.`);
  const hookContainment = realContainment(options.root, path);
  if (hookContainment.link !== null || !hookContainment.contained) throw new VerbUsageError("--hook-only refuses redirected hook paths; use a regular contained hook path.");
  for (const candidate of [path, `${path}.bak`]) {
    try { if (lstatSync(candidate).isSymbolicLink()) throw new VerbUsageError("--hook-only refuses symlink hook or backup destinations."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const policy = loaded.workflow.commits;
  if (!trailerAdmitted(policy, options.hook.agentTrailer)) throw new VerbUsageError(`--agent-trailer '${options.hook.agentTrailer}' is not admitted by ${WORKFLOW_FILE}.`);
  const notes: string[] = [];
  if (options.hook.runTrailer !== null && options.hook.runTrailer !== policy.runTrailer) {
    notes.push(
      policy.runTrailer === null
        ? `--run-trailer '${options.hook.runTrailer}' is not required: this repository's ${WORKFLOW_FILE} already exists and states no commits.runTrailer, and an existing policy wins over this invocation's flags. Add "commits": { "runTrailer": "${options.hook.runTrailer}" } to that file (then re-run) to require it.`
        : `--run-trailer '${options.hook.runTrailer}' is ignored: this repository's ${WORKFLOW_FILE} already states commits.runTrailer '${policy.runTrailer}', and an existing policy wins over this invocation's flags. The generated hook requires '${policy.runTrailer}', not '${options.hook.runTrailer}'.`,
    );
  }
  const desired = renderCommitMsgHook({ ...options.hook, runTrailer: policy.runTrailer }, refusedTrailerKeys(policy), true);
  const existing = existingText(path);
  const relativePath = relative(options.root, path).split(sep).join("/");
  const row = (action: WriteAction, why: string, exitCode = 0): { contract: string; writes: readonly ScaffoldWrite[]; notes: readonly string[]; exitCode: number } => ({ contract: SCAFFOLD_INIT_CONTRACT, writes: [{ path: relativePath, action, why }], notes, exitCode });
  if (existing === desired) return row("skipped", "the same generated commit-msg hook is already installed");
  if (existing !== null && !options.force) return row("refused", "a different commit-msg hook exists; pass --force to back it up and replace it", 1);
  if (existing !== null && existsSync(`${path}.bak`)) return row("refused", `${relativePath}.bak already exists and may be the only copy of an earlier hook; move it aside, then re-run with --force`, 1);
  if (options.dryRun) return row("would-create", existing === null ? "install only commit-msg" : "back up and replace commit-msg");
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (existing !== null) writeFileSync(`${path}.bak`, readFileSync(path), { flag: "wx" });
    writeHookFile(path, desired);
    return row("created", "installed only commit-msg from existing workflow policy");
  } catch (error) {
    return row("refused", `hook could not be written: ${(error as NodeJS.ErrnoException).code ?? "I/O error"}`, 1);
  }
}
