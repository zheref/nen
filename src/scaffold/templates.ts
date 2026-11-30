// src/scaffold/templates.ts -- the DATA side of `nen scaffold`: which template
// a stack gets, and every byte that template would write.
//
// THIS IS THE ONE MODULE OF THIS FAMILY THAT READS THE PROFILES PACK, and that
// is why it is its own file. `nen scaffold init` ends by running `nen shu tools`
// in check mode, which spawns the version probes the target repository declares;
// ../profiles/inertness.test.ts computes its rule from the SEAM, so the half
// that can reach a spawn must never be the half that reads the catalogue. So:
//
//   * THIS module reads the pack, for exactly one fact per stack -- the NAME of
//     the template the catalogue points that stack at (`scaffoldTemplate`), plus
//     the id list a `--stack` is validated against. It imports no seam, imports
//     nothing that imports one, and spawns nothing.
//   * ./init.ts and ./new.ts WRITE FILES and never spawn.
//   * ./command.ts joins them with the `shu tools` check, and imports no seam of
//     its own -- exactly as ../shu/command.ts already joins ../shu/detect.ts
//     (which reads the pack) with ../shu/run.ts (which spawns).
//
// The pack contributes a template NAME to a filename lookup and a runner NAME to
// a generated YAML file. It contributes nothing to any argv, because this family
// builds none: every command in a template's CI file is `nen shu <verb>`, whose
// argv comes from the scaffolded repository's own declaration.
//
// NO TOOLCHAIN NAME LIVES IN ANY MODULE OF THIS FAMILY -- ./templates.test.ts
// sweeps `src/scaffold/*.ts` for one, the way ../shu/purity.test.ts sweeps the
// execution path. A template's BODY may name whatever a project's own manifest
// has to name; that body is a data file under `templates/`, versioned with nen
// and readable end to end by a reviewer, which is the whole reason it is data.

// ── the bundled documents ───────────────────────────────────────────────────
//
// STATIC IMPORTS, FOR THE REASON ../profiles/pack.ts's own import list is
// static: `bun build --compile` embeds what a static import names and cannot
// follow a directory read, so a template absent from this list is absent from
// every shipped binary -- the worst available failure, because it only shows up
// on a machine nobody is testing on. ./templates.test.ts pins this list against
// `templates/` in both directions and against `templates/index.json`, so the
// list cannot fall behind the data quietly.

import laneWorkflowPack from "../../templates/ci-lanes.json";
import fullTemplate from "../../templates/full/template.json";
import minimalTemplate from "../../templates/minimal/template.json";
import proseTemplate from "../../templates/prose/template.json";
import templateIndex from "../../templates/index.json";
import workflowPack from "../../templates/workflow.json";

import { VerbUsageError } from "../cli/command.js";
import { loadProfilesPack, profileById } from "../profiles/pack.js";

/** The template pack's directory name, relative to the repository root. */
export const TEMPLATE_DIRECTORY = "templates";

/** Its table of contents, inside that directory. */
export const TEMPLATE_INDEX_FILE = "index.json";

/** The one document each template directory holds. */
export const TEMPLATE_FILE = "template.json";

/** The one-job-per-lane CI workflow, beside the index for the same reason. */
export const LANE_WORKFLOW_TEMPLATE_FILE = "ci-lanes.json";

/** The default policy document, beside the index rather than in a directory. */
export const WORKFLOW_TEMPLATE_FILE = "workflow.json";

/**
 * The token shape a `--stack` value must have.
 *
 * THE SAME POSITIVE ALLOWLIST ../canon/resolve.ts USES, and for the same
 * reason: the id is looked up in a bundled table and printed into a generated
 * file, and a value that has to be escaped before either is a value that was
 * never a stack id. Membership is checked separately and second -- this is the
 * shape gate, so a `../../etc` never reaches a lookup at all.
 */
const STACK_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/** `{{token}}`, the only substitution a template body performs. */
const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g;

/** `vX.Y.Z` -- the only ref shape a generated workflow may pin nen at. */
export const NEN_REF = /^v\d+\.\d+\.\d+$/;

interface BundledTemplate {
  /** The directory inside `templates/`, which is also the template's name. */
  readonly directory: string;
  readonly document: unknown;
}

// Sorted, so this list and `templates/index.json` read in the same order.
const BUNDLED: readonly BundledTemplate[] = [
  { directory: "full", document: fullTemplate },
  { directory: "minimal", document: minimalTemplate },
  { directory: "prose", document: proseTemplate },
];

/** Every bundled template directory name, for the test that pins the list. */
export function bundledTemplateNames(): readonly string[] {
  return BUNDLED.map((entry): string => entry.directory);
}

/** The names `templates/index.json` lists, for the same test. */
export function indexedTemplateNames(): readonly string[] {
  const listed = (templateIndex as { templates?: unknown }).templates;
  if (!Array.isArray(listed) || listed.some((name): boolean => typeof name !== "string")) {
    throw new TemplateError(
      `${TEMPLATE_DIRECTORY}/${TEMPLATE_INDEX_FILE}`,
      "templates",
      "must be an array of template directory names",
    );
  }
  return listed as readonly string[];
}

/**
 * The oldest nen release a generated workflow may be pinned at, and why.
 *
 * IT IS DATA, IN THE FILE THE WORKFLOW BODIES LIVE IN. Every CI template here
 * runs `nen shu tools`, `nen shu build`, `nen shu test` and `nen shu lint`, and
 * a workflow pinned at a ref whose binary has no `shu` family is red on the
 * first push -- twice over, because the bootstrap refuses at exit 6 before any
 * verb runs when the tag carries no published release. The build's own
 * `src/version.ts` cannot answer this: it says which nen WROTE the file, not
 * which nen can RUN it, and while `shu` is unreleased those two are different
 * numbers. Declaring it beside the bodies keeps the two facts in one file --
 * add a verb to a template body, and the ref it needs is on the next screen.
 */
export interface MinimumRef {
  /** `vX.Y.Z`. */
  readonly ref: string;
  /** One sentence, printed whenever the written ref is not this build's own. */
  readonly why: string;
}

export function minimumNenRef(): MinimumRef {
  const path = `${TEMPLATE_DIRECTORY}/${TEMPLATE_INDEX_FILE}`;
  const block = objectAt(templateIndex, path, "minimumNenRef");
  const ref = stringAt(block, path, "ref");
  if (!NEN_REF.test(ref)) {
    throw new TemplateError(path, "minimumNenRef.ref", "must be a 'vX.Y.Z' tag");
  }
  return { ref, why: stringAt(block, path, "why") };
}

/**
 * Compare two `vX.Y.Z` refs numerically. Negative when `a` is older.
 *
 * FIELD BY FIELD, NEVER `localeCompare`: `v0.10.0` sorts BEFORE `v0.9.0` as a
 * string, which would let a minimum of `v0.9.0` silently accept a `v0.10.0`
 * pin's older sibling, and the whole point of the minimum is that the
 * comparison is right.
 */
export function compareNenRefs(a: string, b: string): number {
  const parse = (ref: string): number[] => ref.slice(1).split(".").map(Number);
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * A malformed bundled document. It is not a `VerbUsageError`: nothing the
 * caller typed can produce it, and telling them to read `--help` would be
 * advice about the wrong file entirely.
 */
export class TemplateError extends Error {
  constructor(path: string, field: string, message: string) {
    super(`${path}: '${field}' ${message}.`);
    this.name = "TemplateError";
  }
}

/**
 * `--agent-trailer`'s own default, when a caller states none.
 *
 * DATA, NOT A LITERAL IN SHIPPED CODE (zheref/nen#167). This project
 * family's own CI-plane provenance trailer (the maintainer's 2026-09-10
 * ruling, zheref/nen#164, docs/USAGE.md's "Two provenance trailers") could
 * not be a hard-coded string in ./command.ts without being exactly the
 * persona/system-name violation ../taxonomy-purity.test.ts's §3 sweep exists
 * to catch -- so it lives beside the rest of this pack's own defaults, in
 * `templates/workflow.json`'s `$defaultAgentTrailer`, and is read at the one
 * place a caller who wants a different key already overrides it
 * (--agent-trailer <key>).
 */
export function defaultAgentTrailer(): string {
  const path = `${TEMPLATE_DIRECTORY}/${WORKFLOW_TEMPLATE_FILE}`;
  const pack = workflowPack as { $defaultAgentTrailer?: unknown };
  const value = pack.$defaultAgentTrailer;
  if (typeof value !== "string" || value === "") {
    throw new TemplateError(path, "$defaultAgentTrailer", "must be a non-empty string");
  }
  return value;
}

/** The three values a caller states; everything else is copied verbatim. */
export interface WorkflowDefaults {
  /** The lane being scaffolded, or null when this run declared more than one. */
  readonly lane: string | null;
  /** Attribution trailer keys this repository ADMITS. The caller's own. */
  readonly allowedAttributionTrailers: readonly string[];
  /**
   * The run-identifier trailer key this invocation named (`--run-trailer`),
   * or `null` when it named none. NEVER FOLDED INTO
   * `allowedAttributionTrailers`: a run identifier says which RUN produced a
   * commit, not who or what did, so it is never an attribution trailer and
   * gets its own field, `commits.runTrailer`.
   */
  readonly runTrailer: string | null;
}

/**
 * The default `nen/workflow.json`, with the caller's three values overlaid.
 *
 * WHY THE DOCUMENT IS DATA AND THIS FUNCTION IS THE ONLY READER. Every byte
 * this verb writes into somebody else's repository should be readable in one
 * file by a reviewer who does not read TypeScript -- the same argument
 * each template directory's own `template.json` already rests on -- and the
 * policy document is the one nen writes with no stack in it at all, so it sits
 * beside the index rather than inside a template directory.
 *
 * EXACTLY THREE VALUES ARE OVERLAID, AND ALL THREE ARE THE CALLER'S. The lane
 * is the one this run declared; the allowed attribution trailers are the
 * `--agent-trailer` key the invocation resolved to (its own default, or a
 * caller override); the run trailer is `--run-trailer`, when named. Everything
 * else -- the ladder, the branch template, the model matrix -- is the pack's,
 * verbatim. A fourth overlay would be nen deciding a policy on a repository's
 * behalf, which is what the file exists to stop.
 *
 * IT RETURNS A FRESH OBJECT EVERY CALL. The imported document is module state
 * shared by every invocation in this process (`nen scaffold init` runs
 * in-process inside its own tests, and inside ./command.ts's `shu tools`
 * join); overlaying onto the import itself would leak one run's lane into the
 * next one's document.
 */
export function defaultWorkflowDocument(defaults: WorkflowDefaults): Record<string, unknown> {
  const pack = workflowPack as { document?: unknown };
  const document = pack.document;
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new TemplateError(
      `${TEMPLATE_DIRECTORY}/${WORKFLOW_TEMPLATE_FILE}`,
      "document",
      "must be the default policy object",
    );
  }
  // A STRUCTURED CLONE, not a shallow spread: the overlays below reach into
  // nested blocks, and a shallow copy would write them through to the import.
  const copy = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
  const overlay = (block: string, key: string, value: unknown): void => {
    const target = copy[block];
    if (target === null || typeof target !== "object" || Array.isArray(target)) {
      throw new TemplateError(
        `${TEMPLATE_DIRECTORY}/${WORKFLOW_TEMPLATE_FILE}`,
        `document.${block}`,
        "must be an object -- it is one of the blocks a caller's own values are written into",
      );
    }
    (target as Record<string, unknown>)[key] = value;
  };
  overlay("iteration", "lane", defaults.lane);
  overlay("commits", "allowedAttributionTrailers", [...defaults.allowedAttributionTrailers]);
  overlay("commits", "runTrailer", defaults.runTrailer);
  return copy;
}

/** One file a template would write: a repo-relative path and its whole body. */
export interface TemplateFile {
  /** Repo-relative, forward-slashed -- the spelling every message prints. */
  readonly path: string;
  /** The body, with every `{{token}}` still in it. */
  readonly body: string;
}

/**
 * Everything one stack's template says, flattened.
 *
 * `freshTree` IS NULL FOR A STACK NEN CANNOT HONESTLY WRITE A TREE FOR, and
 * `noFreshTree` then carries the template's own sentence saying why. Two of the
 * five stacks with a template are in that state, and the reason is the same
 * shape in both: their stack marker is not text. A wrapper script paired with a
 * downloaded jar and an IDE-authored project document are things nen would have
 * to fabricate, and a fabricated marker is a declaration that lies about a tree
 * `nen shu build` then cannot build. `scaffold init` still serves both -- the
 * CI file, the declaration and the hook are text either way.
 */
export interface StackTemplate {
  readonly stack: string;
  /** The template's name, which is the pack's own `scaffoldTemplate` value. */
  readonly template: string;
  /** The CI runner label this stack's workflow uses. */
  readonly runner: string;
  /** The CI workflow, the one file `scaffold init` adds from a template. */
  readonly ci: TemplateFile;
  /** Why this stack has no fresh-tree form, or null when it has one. */
  readonly noFreshTree: string | null;
  /** The whole tree `scaffold new` would write, shared files included. */
  readonly freshTree: readonly TemplateFile[];
  /** Stack-specific post-steps, printed by `scaffold new` and never run. */
  readonly postSteps: readonly string[];
}

function objectAt(document: unknown, path: string, field: string): Record<string, unknown> {
  const value =
    typeof document === "object" && document !== null && !Array.isArray(document)
      ? (document as Record<string, unknown>)[field]
      : undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TemplateError(path, field, "must be an object");
  }
  return value as Record<string, unknown>;
}

function stringAt(document: Record<string, unknown>, path: string, field: string): string {
  const value = document[field];
  if (typeof value !== "string" || value === "") {
    throw new TemplateError(path, field, "must be a non-empty string");
  }
  return value;
}

/**
 * A path a template WRITES, held to the shape a report can print and a caller
 * can trust.
 *
 * THIS IS CHECKED AT LOAD TIME, NOT AT WRITE TIME, and the difference is who
 * finds out. A `files` key of `../ESCAPED.txt` is joined against `--dir` and
 * lands one directory ABOVE the fresh tree, reported as `../ESCAPED.txt` at
 * exit 0 -- a template that writes outside the tree it was pointed at. The
 * containment checks in ./init.ts guard a path a CALLER typed; this guards a
 * path the DATA states, and a bad one must fail this repository's own suite
 * rather than a user's scaffold, because every byte of it shipped inside the
 * binary. Forward slashes only: the key is split on `/` before it is joined,
 * so a backslash would be a filename on POSIX and a separator on Windows.
 */
export function assertWritablePath(value: string, path: string, field: string): string {
  const segments = value.split("/");
  const bad =
    value === "" ||
    value.startsWith("/") ||
    value.includes("\\") ||
    /^[A-Za-z]:/.test(value) ||
    segments.some((segment): boolean => segment === "" || segment === "." || segment === "..");
  if (bad) {
    throw new TemplateError(
      path,
      field,
      `names '${value}', which is not a repo-relative forward-slashed path. A template writes INSIDE the tree it was pointed at: no leading '/', no drive letter, no '\\', and no '.' or '..' segment`,
    );
  }
  return value;
}

function fileMap(document: Record<string, unknown>, path: string, field: string): TemplateFile[] {
  const raw = objectAt(document, path, field);
  const files: TemplateFile[] = [];
  // BYTE ORDER, so a template's file list reads the same on every platform and
  // a golden transcript is a golden transcript.
  for (const key of Object.keys(raw).sort()) {
    const body = raw[key];
    if (typeof body !== "string") {
      throw new TemplateError(path, `${field}.${key}`, "must be a string body");
    }
    files.push({ path: assertWritablePath(key, path, `${field}.${key}`), body });
  }
  return files;
}

function documentFor(name: string): { path: string; document: Record<string, unknown> } {
  const bundled = BUNDLED.find((entry): boolean => entry.directory === name);
  const path = `<bundled>:${TEMPLATE_DIRECTORY}/${name}/${TEMPLATE_FILE}`;
  if (bundled === undefined) {
    // BOTH SOURCES OF THE NAME ARE NAMED. A template name reaches this function
    // from `profiles/<stack>.json`'s `scaffoldTemplate` as often as from
    // `templates/index.json`, and blaming only the index sends a reader to the
    // file that is usually right: the pack points a stack at a template, and
    // the template pack has not caught up.
    throw new TemplateError(
      `${TEMPLATE_DIRECTORY}/${TEMPLATE_INDEX_FILE}`,
      "templates",
      `names '${name}', which no bundled document answers -- and so does the 'scaffoldTemplate' of whichever profiles/<stack>.json points a stack at it. The import list in src/scaffold/templates.ts must name ${TEMPLATE_DIRECTORY}/${name}/${TEMPLATE_FILE}: a bundler cannot follow a directory read, so a template absent from that list is absent from the binary`,
    );
  }
  if (
    typeof bundled.document !== "object" ||
    bundled.document === null ||
    Array.isArray(bundled.document)
  ) {
    throw new TemplateError(path, "(document)", "must be a JSON object");
  }
  return { path, document: bundled.document as Record<string, unknown> };
}

/** Every stack the profiles pack lists, in the pack's own (sorted) order. */
export function knownStacks(): readonly string[] {
  return loadProfilesPack().ids;
}

/**
 * A `--stack` value, validated by SHAPE first and MEMBERSHIP second.
 *
 * Both refusals are exit 2 and both name the known ids, because a caller who
 * typed a stack that does not exist and a caller who typed something that could
 * never be one want the same next line on screen.
 */
export function resolveStackId(value: string): string {
  const known = knownStacks();
  if (!STACK_ID.test(value)) {
    throw new VerbUsageError(
      `--stack '${value}' is not a stack id ([A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9]). Known: ${known.join(", ")}.`,
    );
  }
  if (!known.includes(value)) {
    throw new VerbUsageError(`--stack '${value}' is not a stack nen knows. Known: ${known.join(", ")}.`);
  }
  return value;
}

/**
 * The platforms the catalogue records for one stack, keyed by verb.
 *
 * IT IS A REPORT COLUMN, NOT AN ARGUMENT. The map lands verbatim in a proposed
 * `project.hosts` block for a human to read and edit -- the same value
 * `nen shu detect` proposes, which is why a `--stack` declaration and a
 * detected one cannot disagree about a platform. Nothing spawns from it.
 */
export function stackHosts(stack: string): Readonly<Record<string, readonly string[]>> {
  return profileById(loadProfilesPack(), stack).hosts;
}

/**
 * The template for one stack, or null when the catalogue proposes none.
 *
 * NULL IS AN ANSWER THE PACK GIVES, not an omission: no bundled stack carries
 * `scaffoldTemplate: null` today (#470 gave Compose desktop and WinUI one), but
 * a pack that declines to propose one states its reason beside the null, and a
 * scaffold that invented a skeleton for such a stack would be nen deciding a
 * project's shape. `scaffold init`
 * reports the CI step `skipped` and says so.
 */
export function templateForStack(stack: string): StackTemplate | null {
  const profile = profileById(loadProfilesPack(), stack);
  const name = profile.scaffoldTemplate;
  if (name === null) return null;
  const { path, document } = documentFor(name);
  const declaredName = stringAt(document, path, "name");
  if (declaredName !== name) {
    throw new TemplateError(
      path,
      "name",
      `is '${declaredName}', but this document was read as '${name}'. The name and the directory are the same fact spelled twice; ${TEMPLATE_DIRECTORY}/${TEMPLATE_INDEX_FILE} addresses a template by name and the bundler addresses it by directory`,
    );
  }
  const stacks = objectAt(document, path, "stacks");
  const entry = stacks[stack];
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new TemplateError(
      path,
      `stacks.${stack}`,
      `is missing. The pack points '${stack}' at the '${name}' template, so this document must carry a row for it -- a stack with a template name and no template row is a stack every scaffold refuses at runtime`,
    );
  }
  const row = entry as Record<string, unknown>;
  const ciBlock = objectAt(document, path, "ci");
  const noFreshTree = row["noFreshTree"];
  if (noFreshTree !== null && typeof noFreshTree !== "string") {
    throw new TemplateError(path, `stacks.${stack}.noFreshTree`, "must be a string or null");
  }
  const own = fileMap(row, path, "files");
  const postSteps = row["postSteps"];
  if (!Array.isArray(postSteps) || postSteps.some((step): boolean => typeof step !== "string")) {
    throw new TemplateError(path, `stacks.${stack}.postSteps`, "must be an array of strings");
  }
  // A row that carries files and a refusal, or neither, is a document that has
  // not decided what it is -- and the caller would find out only by running it.
  if ((noFreshTree === null) !== (own.length > 0)) {
    throw new TemplateError(
      path,
      `stacks.${stack}`,
      "must carry EITHER a non-empty 'files' map (a fresh tree nen can write) OR a 'noFreshTree' sentence saying why it cannot, and never both or neither",
    );
  }
  const shared = noFreshTree === null ? fileMap(document, path, "shared") : [];
  return {
    stack,
    template: name,
    runner: stringAt(row, path, "runner"),
    ci: {
      path: assertWritablePath(stringAt(ciBlock, path, "path"), path, "ci.path"),
      body: stringAt(ciBlock, path, "body"),
    },
    noFreshTree,
    freshTree: [...shared, ...own].sort((a, b): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    postSteps: postSteps as readonly string[],
  };
}

/** One lane of a multi-lane declaration, as the lane workflow needs it. */
export interface WorkflowLane {
  readonly lane: string;
  readonly stack: string;
}

/** A lane the lane workflow cannot give a job, and why, in one clause. */
export interface UncoveredLane {
  readonly lane: string;
  readonly stack: string;
  readonly why: string;
}

/** The lane workflow, or every lane that stopped it being written. */
export type LaneWorkflow =
  | { readonly kind: "written"; readonly path: string; readonly body: string }
  | { readonly kind: "uncovered"; readonly path: string; readonly lanes: readonly UncoveredLane[] };

/**
 * The shape a lane name must have to be printed into a generated workflow.
 *
 * STACK_ID's allowlist, for STACK_ID's reason. A lane name is a directory name
 * (../shu/detect.ts `laneName`), so it can carry a space, a quote or a `$`, and
 * it lands in a YAML scalar and a job id. A name that would need escaping in
 * either is refused by name rather than escaped: the caller types it into
 * `--lane`, and a name that survives YAML but not a shell is no better.
 */
const LANE_TOKEN = STACK_ID;

/**
 * The CI workflow for a declaration with MORE THAN ONE lane -- several stacks,
 * or one stack in several directories (zheref/nen#586): `templates/ci-lanes.json`'s header once, then its `job`
 * once per lane, each on the runner that lane's own stack template names and
 * each verb pinned to its lane with `--lane`.
 *
 * ALL OR NOTHING. A lane whose stack has no template has no runner nen can
 * name, and a lane whose name is not a plain token cannot be printed safely;
 * either way that lane would get no job, and a workflow that quietly skips a
 * lane is a green check over code nothing built -- the defect this exists to
 * end. So any uncovered lane returns every uncovered lane, and the caller
 * writes no file and names the manual step.
 */
export function laneWorkflow(lanes: readonly WorkflowLane[], nenRef: string): LaneWorkflow {
  const path = `${TEMPLATE_DIRECTORY}/${LANE_WORKFLOW_TEMPLATE_FILE}`;
  const pack = laneWorkflowPack as Record<string, unknown>;
  const ciPath = assertWritablePath(stringAt(pack, path, "path"), path, "path");
  const header = stringAt(pack, path, "header");
  const job = stringAt(pack, path, "job");
  const uncovered: UncoveredLane[] = [];
  const jobs: string[] = [];
  const ids = new Set<string>();
  const sorted = [...lanes].sort((a, b): number => (a.lane < b.lane ? -1 : a.lane > b.lane ? 1 : 0));
  for (const { lane, stack } of sorted) {
    if (!LANE_TOKEN.test(lane)) {
      uncovered.push({
        lane,
        stack,
        why: "its name is not a plain token (letters, digits, '.', '_', '-'), so nen will not print it into a job id or a YAML scalar",
      });
      continue;
    }
    const template = knownStacks().includes(stack) ? templateForStack(stack) : null;
    if (template === null) {
      uncovered.push({ lane, stack, why: `the catalogue proposes no template for '${stack}', so nen has no runner to name` });
      continue;
    }
    // A job id takes no '.', so a dot becomes '_', and GitHub compares job ids
    // case-insensitively -- so two lanes that differ only in a dot or in case
    // would share an id, which GitHub refuses at parse time.
    const id = `shu-${lane.replace(/\./g, "_")}`;
    if (ids.has(id.toLowerCase())) {
      uncovered.push({ lane, stack, why: `its job id '${id}' is already another lane's (job ids ignore case)` });
      continue;
    }
    ids.add(id.toLowerCase());
    jobs.push(
      substitute(
        job,
        { job: id, lane: `'${lane}'`, runner: template.runner, nenRef },
        `the lane CI template (${path})`,
      ),
    );
  }
  if (uncovered.length > 0) return { kind: "uncovered", path: ciPath, lanes: uncovered };
  return { kind: "written", path: ciPath, body: `${header}${jobs.join("\n")}` };
}

/** Which stacks `scaffold new` can write a tree for, and which it cannot. */
export interface FreshTreeSupport {
  /** Stacks with a fresh-tree form: `scaffold new` writes these. */
  readonly freshTree: readonly string[];
  /** Stacks with a template but no tree: `scaffold init` serves these. */
  readonly initOnly: readonly string[];
  /** Stacks the catalogue proposes no template for at all. */
  readonly noTemplate: readonly string[];
}

/**
 * The three lists, COMPUTED FROM THE PACKS rather than written down.
 *
 * `--help` HAS TO ANSWER THIS QUESTION -- a caller who types
 * `scaffold new --stack <one of the two>` gets a refusal they could have read
 * first -- and it may not answer it from a literal, because no module of this
 * family names a stack (./templates.test.ts sweeps for one, the way
 * ../shu/purity.test.ts sweeps the execution path). Deriving it also means the
 * help text cannot go stale: a stack that gains a template joins the list on
 * the same commit.
 */
export function freshTreeSupport(): FreshTreeSupport {
  const freshTree: string[] = [];
  const initOnly: string[] = [];
  const noTemplate: string[] = [];
  for (const stack of knownStacks()) {
    const template = templateForStack(stack);
    if (template === null) noTemplate.push(stack);
    else if (template.noFreshTree !== null) initOnly.push(stack);
    else freshTree.push(stack);
  }
  return { freshTree, initOnly, noTemplate };
}

/**
 * Substitute every `{{token}}` a template body carries.
 *
 * AN UNSUBSTITUTED TOKEN IS A REFUSAL, NEVER A FILE. A body written to disk
 * still carrying `{{name}}` is a file that looks scaffolded and is not, and the
 * caller finds out from whatever tool reads it next rather than from nen. So a
 * token with no value refuses at exit 2 NAMING THE TOKEN -- the same rule
 * `nen shu` applies to an unsubstituted argv placeholder.
 */
export function substitute(
  body: string,
  values: Readonly<Record<string, string>>,
  where: string,
): string {
  const missing = new Set<string>();
  const out = body.replace(PLACEHOLDER, (whole, token: string): string => {
    // `Object.hasOwn`, NOT `values[token] !== undefined`. A plain object's
    // prototype answers for `constructor`, `toString` and `valueOf`, so a
    // template body carrying `{{constructor}}` used to substitute the SOURCE OF
    // A NATIVE FUNCTION into a generated file at exit 0 -- a template writing
    // whatever the runtime happened to hold, rather than being refused for
    // naming a token this invocation did not supply.
    if (!Object.hasOwn(values, token)) {
      missing.add(token);
      return whole;
    }
    return values[token] as string;
  });
  if (missing.size > 0) {
    throw new VerbUsageError(
      `${where} needs ${[...missing].sort().map((token): string => `{{${token}}}`).join(", ")}, which this invocation did not supply. nen never invents a project name, an organisation or an identifier -- pass it, or edit the template.`,
    );
  }
  return out;
}

/** A declared native planning seat. Execution is a separate module and explicit command opt-in. */
export function nativeSeat(stack: string): unknown {
  return profileById(loadProfilesPack(), stack).raw.nativeScaffolder;
}

/** Documentation-only behavior is declared by the catalogue, never inferred as project kind. */
export function documentationStack(stack: string): boolean {
  return profileById(loadProfilesPack(), stack).raw.documentationDetection === true;
}

export function unsupportedDocumentationSeats(stack: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(profileById(loadProfilesPack(), stack).verbs).map(([verb, cell]) => [verb, { unsupported: cell.kind === "unsupported" && cell.invocation.kind === "unsupported" ? cell.invocation.reason : "Declare this command explicitly." }]));
}

export function nativeHandoffStacks(mode?: "generator" | "manual"): readonly string[] {
  return knownStacks().filter((stack): boolean => {
    const seat = nativeSeat(stack);
    if (seat === undefined) return false;
    return mode === undefined || (typeof seat === "object" && seat !== null && (seat as Record<string, unknown>)["mode"] === mode);
  });
}
