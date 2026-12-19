// src/schema/workflow.test.ts -- the policy loader, held to the two properties
// it exists for: an absent file is a full policy, and a present-and-wrong one
// is refused by pointer rather than defaulted around.

import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchemaError } from "./errors.js";
import {
  ATTRIBUTION_TRAILERS,
  DEFAULT_BASE,
  DEFAULT_BRANCH_TEMPLATE,
  POOL_LABEL_PREFIX,
  PROFILE_NAMES,
  RUNNER_NAMING,
  WORKFLOW_FILE,
  declaredPoolLabels,
  defaultWorkflow,
  describeProfile,
  describeReviewScopes,
  describeRunners,
  describeSections,
  describeWorkflow,
  loadWorkflow,
  parseWorkflow,
  poolLabels,
  poolOwnLabel,
  refusedTrailerKeys,
  trailerAdmitted,
  trailerRefusal,
} from "./workflow.js";

it("refuses a legacy workflow schema", () => {
  expect(() => parseWorkflow("nen/workflow.json", { $schema: "nen.workflow/v0.1" }))
    .toThrow(/\$schema.*nen\.workflow\/v1/);
});

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "nen-workflow-"));
}

/** A root carrying the given policy document, written verbatim. */
function repoWith(body: unknown): string {
  const root = tempRoot();
  mkdirSync(join(root, "nen"), { recursive: true });
  writeFileSync(
    join(root, "nen", "workflow.json"),
    typeof body === "string" ? body : JSON.stringify(body),
  );
  return root;
}

/** The SchemaError a malformed document produces, for pointer assertions. */
function refusal(body: unknown): SchemaError {
  try {
    loadWorkflow(repoWith(body));
  } catch (error) {
    if (error instanceof SchemaError) return error;
    throw error;
  }
  throw new Error("expected a SchemaError, got a successful load");
}

describe("loadWorkflow -- an absent file is a POLICY, not an error", () => {
  it("answers present:false with every default, and names the path to create", () => {
    const root = tempRoot();
    const loaded = loadWorkflow(root);
    expect(loaded.present).toBe(false);
    expect(loaded.path).toBe(join(root, "nen", "workflow.json"));
    expect(loaded.raw).toEqual({});
    expect(loaded.workflow).toEqual(defaultWorkflow());
  });

  it("states the whole §3 default set, so a reader can check one number at a time", () => {
    const { workflow } = loadWorkflow(tempRoot());
    expect(workflow.branch).toMatchObject({ template: DEFAULT_BRANCH_TEMPLATE, base: DEFAULT_BASE });
    expect(workflow.iteration.checks).toEqual(["build"]);
    expect(workflow.iteration.lane).toBeNull();
    expect(workflow.tests).toMatchObject({ required: ["test"], extra: [] });
    expect(workflow.coverage).toMatchObject({
      minimum: 80,
      recommended: 85,
      ideal: 90,
      scope: "touched",
    });
    expect(workflow.launch).toMatchObject({ default: null, fallback: null });
    expect(workflow.reports).toMatchObject({
      dir: "Reports",
      retain: "final-only",
      template: "rikugan",
      captures: "Reports/captures",
    });
    expect(workflow.notifications).toMatchObject({
      rungs: ["push", "os", "sound"],
      sound: "Glass",
      turn: "rung1",
    });
    expect(workflow.commits).toMatchObject({
      allowedAttributionTrailers: [],
      forbiddenTrailers: [],
    });
    expect(workflow.monitor).toMatchObject({ maxCycles: 20, pollSeconds: 300 });
    expect(workflow.lifecycle).toEqual({ mode: "production", declared: false, raw: {} });
  });

  it("invents NO name: models, launch.default and iteration.lane come back empty", () => {
    // The line this loader draws: a default for a SHAPE is a number nobody
    // owns; a default for a NAME would be nen deciding somebody's vocabulary.
    const { workflow } = loadWorkflow(tempRoot());
    expect(workflow.models).toEqual({ rule: null, surfaces: {}, persona: {}, roles: {}, raw: {} });
    expect(workflow.launch.default).toBeNull();
    expect(workflow.iteration.lane).toBeNull();
  });

  it("reads a stray FILE named 'nen' as an absence, exactly as ./source.ts's probe does", () => {
    // A path component that is a file can never hold anything, so this is the
    // same answer a repository with no `nen` entry at all gets. Deciding it
    // from the READ's errno instead made it an UNREADABLE policy -- a much
    // louder thing, and a false one.
    const root = tempRoot();
    writeFileSync(join(root, "nen"), "not a directory\n");
    expect(loadWorkflow(root).present).toBe(false);
  });

  it("does NOT read an unreadable file as an absence", () => {
    // A dangling symlink is present to the probe and fails the read; answering
    // "defaults apply" would run the loop under parameters nobody chose.
    const root = tempRoot();
    mkdirSync(join(root, "nen"), { recursive: true });
    symlinkSync(join(root, "nen", "nothing-here.json"), join(root, "nen", "workflow.json"));
    expect((): unknown => loadWorkflow(root)).toThrow(SchemaError);
  });
});

describe("loadWorkflow -- a present file", () => {
  it("reads a partial document and defaults everything it does not state", () => {
    const loaded = loadWorkflow(repoWith({ coverage: { minimum: 70 } }));
    expect(loaded.present).toBe(true);
    expect(loaded.workflow.coverage.minimum).toBe(70);
    expect(loaded.workflow.coverage.recommended).toBe(85);
    expect(loaded.workflow.branch.base).toBe("main");
  });

  it("preserves an unknown key rather than rejecting it -- the file is the repository's", () => {
    const loaded = loadWorkflow(
      repoWith({ $comment: "ours", cadence: { standup: "daily" }, branch: { note: "ours too" } }),
    );
    expect(loaded.raw["cadence"]).toEqual({ standup: "daily" });
    expect(loaded.workflow.branch.raw["note"]).toBe("ours too");
    // ...and the `$`-keys travel with it, read by nobody.
    expect(loaded.workflow.schema).toBeNull();
    expect(loaded.raw["$comment"]).toBe("ours");
  });

  it("surfaces a string $schema and ignores one of any other shape", () => {
    expect(loadWorkflow(repoWith({ $schema: "nen.workflow/v1" })).workflow.schema).toBe(
      "nen.workflow/v1",
    );
    expect(loadWorkflow(repoWith({ $schema: { id: 1 } })).workflow.schema).toBeNull();
  });

  it("reads the whole models block, both levels open", () => {
    const { workflow } = loadWorkflow(
      repoWith({
        models: {
          rule: "aliases only",
          surfaceA: { frontier: "alpha", fast: "beta", note: "a sentence" },
          roles: { reviewer: "deep" },
        },
      }),
    );
    expect(workflow.models.rule).toBe("aliases only");
    expect(workflow.models.surfaces["surfaceA"]).toEqual({
      frontier: "alpha",
      fast: "beta",
      note: "a sentence",
    });
    expect(workflow.models.roles).toEqual({ reviewer: "deep" });
  });

  it("preserves a string-valued Antigravity tier named persona", () => {
    const antigravity = { persona: "pro", deep: "flash" };
    const { models } = parseWorkflow("<doc>", { models: { antigravity } });
    expect(models.surfaces["antigravity"]).toEqual(antigravity);
    expect(models.persona["antigravity"]).toBeUndefined();
  });

  it("separates Antigravity persona keys from lead aliases and checks each override by pointer", () => {
    const deep = "gemini-pro-orchestrator-neon";
    const { models } = parseWorkflow("<doc>", { models: { antigravity: { persona: { deep: "pro" }, deep } } });
    expect(models.surfaces["antigravity"]).toEqual({ deep });
    expect(models.persona["antigravity"]).toEqual({ deep: "pro" });
    for (const [persona, suffix] of [
      [null, ""], [42, ""], [[], ""], [{ deep: "neon" }, ".deep"], [{ deep: 42 }, ".deep"],
      [{ typo: "pro" }, ".typo"], [{ constructor: "flash" }, ".constructor"],
    ] as const) {
      expect(refusal({ models: { antigravity: { deep, persona } } }).pointer).toBe(`models.antigravity.persona${suffix}`);
    }
  });

  it("keeps rejected Antigravity keys and tiers on one diagnostic line", () => {
    const deep = "pro";
    for (const persona of [{ deep: "bad\nforged" }, { ["bad\nforged"]: "flash" }, { deep: { ["bad\nforged"]: true } }]) {
      const error = refusal({ models: { antigravity: { deep, persona } } });
      expect(error.message).toContain("bad\\nforged");
      expect(error.message).not.toContain("\n");
    }
  });

  it("refuses a models leaf that is not a string, by pointer", () => {
    const error = refusal({ models: { surfaceA: { frontier: { name: "alpha" } } } });
    expect(error.pointer).toBe("models.surfaceA.frontier");
  });
});

describe("a near-miss key is refused, because an unknown one is PRESERVED", () => {
  // The two rules are one rule: preservation is what would make a typo silent,
  // so the typo is the one key preservation cannot cover.
  it.each([
    [{ coverage: { minimun: 95 } }, "coverage.minimun", "minimum"],
    [{ coverage: { recommeded: 95 } }, "coverage.recommeded", "recommended"],
    [{ branch: { templat: "x/{descriptor}" } }, "branch.templat", "template"],
    [{ iteration: { check: ["build"] } }, "iteration.check", "checks"],
    [{ commits: { forbiddenTrailer: ["X"] } }, "commits.forbiddenTrailer", "forbiddenTrailers"],
    [{ monitor: { maxCycle: 5 } }, "monitor.maxCycle", "maxCycles"],
    [{ coverages: {} }, "coverages", "coverage"],
    [{ notifications: { turns: "rung1" } }, "notifications.turns", "turn"],
    [{ notifications: { Turn: "rung1" } }, "notifications.Turn", "turn"],
  ])("refuses %j at its own pointer", (document, pointer, meant) => {
    const error = refusal(document);
    expect(error.pointer).toBe(pointer);
    expect(error.message).toContain(`one letter away from '${meant}'`);
  });

  it("still preserves a key that is NOT a near-miss of anything nen reads", () => {
    const loaded = loadWorkflow(repoWith({ coverage: { minimum: 80, region: "eu" } }));
    expect(loaded.workflow.coverage.raw["region"]).toBe("eu");
  });

  it("applies NO near-miss rule inside models, whose key space is open", () => {
    // A surface is whatever the ecosystem calls it, exactly as
    // `project.verbs` is open -- there is nothing there for a key to silently
    // fail to be, so `rules` beside `rule` is a surface and not a typo.
    const { workflow } = loadWorkflow(repoWith({ models: { rules: { fast: "x" } } }));
    expect(workflow.models.surfaces["rules"]).toEqual({ fast: "x" });
  });
});

describe("the coverage ladder", () => {
  it("accepts an ascending ladder, equal rungs included", () => {
    const { workflow } = loadWorkflow(
      repoWith({ coverage: { minimum: 90, recommended: 90, ideal: 90 } }),
    );
    expect(workflow.coverage.minimum).toBe(90);
  });

  it("refuses one that does not ascend, and will not guess which rung was mistyped", () => {
    const error = refusal({ coverage: { minimum: 95, ideal: 80 } });
    expect(error.pointer).toBe("coverage");
    expect(error.message).toContain("does not ascend");
    expect(error.message).toContain("minimum <= recommended <= ideal");
  });

  it("refuses a fraction, naming the unit", () => {
    const error = refusal({ coverage: { minimum: 0.85 } });
    expect(error.pointer).toBe("coverage.minimum");
    expect(error.message).toContain("PERCENTAGES");
  });

  it.each([-1, 101])("refuses %i, which no run could report honestly", (value) => {
    expect(refusal({ coverage: { minimum: value } }).pointer).toBe("coverage.minimum");
  });

  it("refuses a rung that is not a number at all", () => {
    expect(refusal({ coverage: { ideal: "90" } }).pointer).toBe("coverage.ideal");
  });
});

describe("branch.template and branch.base", () => {
  it("refuses a template with no {descriptor}: one branch name for every effort", () => {
    const error = refusal({ branch: { template: "{model}/{persona}" } });
    expect(error.pointer).toBe("branch.template");
    expect(error.message).toContain("{descriptor}");
  });

  it("accepts any other shape that carries it", () => {
    const { workflow } = loadWorkflow(repoWith({ branch: { template: "feature/{descriptor}" } }));
    expect(workflow.branch.template).toBe("feature/{descriptor}");
  });

  it.each(['ma"in', "main$(id)", "-main", "a/../b", "main branch"])(
    "refuses '%s' as a trunk: it is interpolated into a generated hook",
    (base) => {
      expect(refusal({ branch: { base } }).pointer).toBe("branch.base");
    },
  );

  it("accepts the trunk names real repositories use", () => {
    for (const base of ["main", "master", "develop", "release/1.x", "trunk_2"]) {
      expect(loadWorkflow(repoWith({ branch: { base } })).workflow.branch.base).toBe(base);
    }
  });
});

describe("reports paths are repo-relative and inert", () => {
  it.each(["/etc", "../outside", "a/../..", "Reports\nnode_modules"])(
    "refuses reports.dir '%s'",
    (dir) => {
      expect(refusal({ reports: { dir } }).pointer).toBe("reports.dir");
    },
  );

  it("refuses the same shapes under reports.captures", () => {
    expect(refusal({ reports: { captures: "/tmp/x" } }).pointer).toBe("reports.captures");
  });

  it("accepts a nested repo-relative directory", () => {
    expect(loadWorkflow(repoWith({ reports: { dir: "docs/reports" } })).workflow.reports.dir).toBe(
      "docs/reports",
    );
  });
});

describe("notifications.turn -- how loud an ordinary (no-gate) turn is", () => {
  it("defaults to 'rung1' when the key is absent", () => {
    expect(loadWorkflow(repoWith({ notifications: { sound: "Ping" } })).workflow.notifications.turn).toBe(
      "rung1",
    );
  });

  it("accepts 'all', a repository asking to be interrupted every turn", () => {
    const { workflow } = loadWorkflow(repoWith({ notifications: { turn: "all" } }));
    expect(workflow.notifications.turn).toBe("all");
  });

  it("refuses a value outside the closed two-value set, by pointer", () => {
    const error = refusal({ notifications: { turn: "always" } });
    expect(error.pointer).toBe("notifications.turn");
    expect(error.message).toContain("rung1, all");
  });

  it("refuses a value of the wrong type", () => {
    expect(refusal({ notifications: { turn: true } }).pointer).toBe("notifications.turn");
  });
});

describe("commits -- the trailer policy", () => {
  it("reads both lists as trailer KEYS", () => {
    const { workflow } = loadWorkflow(
      repoWith({ commits: { allowedAttributionTrailers: ["X-Agent"], forbiddenTrailers: ["Q-Z"] } }),
    );
    expect(workflow.commits.allowedAttributionTrailers).toEqual(["X-Agent"]);
    expect(workflow.commits.forbiddenTrailers).toEqual(["Q-Z"]);
  });

  it.each(["X-Agent: value", "X Agent", "-X", "X.Agent", "^X"])(
    "refuses '%s', which is not a key a hook can match on",
    (key) => {
      expect(refusal({ commits: { allowedAttributionTrailers: [key] } }).pointer).toBe(
        "commits.allowedAttributionTrailers[0]",
      );
    },
  );

  it("refuses a key listed as BOTH allowed and forbidden, rather than picking", () => {
    const error = refusal({
      commits: { allowedAttributionTrailers: ["Signed-off-by"], forbiddenTrailers: ["signed-off-by"] },
    });
    expect(error.pointer).toBe("commits");
    expect(error.message).toContain("both allowed and forbidden");
  });
});

describe("refusedTrailerKeys / trailerRefusal / trailerAdmitted", () => {
  const policy = (
    allowedAttributionTrailers: readonly string[],
    forbiddenTrailers: readonly string[] = [],
  ): {
    allowedAttributionTrailers: readonly string[];
    forbiddenTrailers: readonly string[];
    runTrailer: string | null;
    subjectCase: null;
    bodyMaxLineLength: null;
    stripInjected: readonly string[];
    raw: Readonly<Record<string, unknown>>;
  } => ({
    allowedAttributionTrailers,
    forbiddenTrailers,
    runTrailer: null,
    subjectCase: null,
    bodyMaxLineLength: null,
    stripInjected: [],
    raw: {},
  });

  it("refuses every attribution-shaped key by default -- nothing is admitted unasked", () => {
    const refused = refusedTrailerKeys(policy([])).map((key): string => key.toLowerCase());
    for (const key of ATTRIBUTION_TRAILERS) expect(refused).toContain(key.toLowerCase());
    // ...and each of them ONCE. The enumeration carries two spellings of the
    // same trailer because both are written in the wild; matching ignores case,
    // so emitting both would put two identical greps in the generated hook.
    expect(new Set(refused).size).toBe(refused.length);
  });

  it("drops a key the repository admits, in any spelling of it", () => {
    const refused = refusedTrailerKeys(policy(["signed-off-by"]));
    expect(refused.some((key): boolean => key.toLowerCase() === "signed-off-by")).toBe(false);
    expect(refused).toContain("Co-Authored-By");
  });

  it("adds every forbiddenTrailers key, and lists no key twice", () => {
    const refused = refusedTrailerKeys(policy([], ["X-Agent", "co-authored-by"]));
    expect(refused).toContain("X-Agent");
    expect(refused.filter((key): boolean => key.toLowerCase() === "co-authored-by")).toHaveLength(1);
  });

  it("matches a caller's key without regard to case, as every reader of the commit will", () => {
    expect(trailerRefusal(policy([]), "co-authored-by")).toBe("Co-Authored-By");
    expect(trailerRefusal(policy([]), "  Claude-Session  ")).toBe("Claude-Session");
    expect(trailerRefusal(policy([]), "Closes")).toBeNull();
    expect(trailerRefusal(policy(["Co-Authored-By"]), "CO-AUTHORED-BY")).toBeNull();
  });

  // zheref/nen#167: a key nen has never heard of (a caller's own vocabulary,
  // like 'Akatsuki-Agent') is neither refused NOR admitted unless the policy's
  // own allow-list says so -- ./scaffold/hook.ts's generated hook needs to
  // tell the two apart.
  it("trailerAdmitted: a caller's own key is admitted only when the allow-list lists it, case-insensitively", () => {
    expect(trailerAdmitted(policy(["Akatsuki-Agent"]), "Akatsuki-Agent")).toBe(true);
    expect(trailerAdmitted(policy(["Akatsuki-Agent"]), "akatsuki-agent")).toBe(true);
    expect(trailerAdmitted(policy([]), "Akatsuki-Agent")).toBe(false);
    expect(trailerAdmitted(policy(["Hatsu-Agent"]), "Akatsuki-Agent")).toBe(false);
  });

  it("trailerAdmitted and trailerRefusal can both say 'no' about the same unrecognised key", () => {
    // 'Akatsuki-Agent' is not one of ATTRIBUTION_TRAILERS, so an empty policy
    // refuses nothing about it -- and admits nothing about it either.
    expect(trailerRefusal(policy([]), "Akatsuki-Agent")).toBeNull();
    expect(trailerAdmitted(policy([]), "Akatsuki-Agent")).toBe(false);
  });
});

describe("commits.runTrailer", () => {
  it("is null when the key is absent", () => {
    expect(loadWorkflow(tempRoot()).workflow.commits.runTrailer).toBeNull();
    expect(loadWorkflow(repoWith({ commits: { allowedAttributionTrailers: ["X-Agent"] } })).workflow.commits.runTrailer).toBeNull();
  });

  it("reads a stated key, held to the same trailer-key shape every other one is", () => {
    const { workflow } = loadWorkflow(repoWith({ commits: { runTrailer: "X-Run" } }));
    expect(workflow.commits.runTrailer).toBe("X-Run");
  });

  it.each(["X-Run: value", "X Run", "-X", "X.Run"])(
    "refuses '%s', which is not a key a hook can match on",
    (key) => {
      expect(refusal({ commits: { runTrailer: key } }).pointer).toBe("commits.runTrailer");
    },
  );

  // A runTrailer this same policy also REFUSES is a requirement no commit
  // could ever satisfy: required by the automated half, and refused on every
  // commit by the check above it.
  it("refuses a runTrailer this policy also REFUSES (attribution-shaped, and not admitted)", () => {
    const error = refusal({ commits: { runTrailer: "Co-Authored-By" } });
    expect(error.pointer).toBe("commits.runTrailer");
    expect(error.message).toContain("REFUSES");
  });

  it("refuses a runTrailer explicitly listed under forbiddenTrailers", () => {
    const error = refusal({ commits: { runTrailer: "X-Run", forbiddenTrailers: ["X-Run"] } });
    expect(error.pointer).toBe("commits.runTrailer");
  });

  it("admits a runTrailer that is ALSO in allowedAttributionTrailers -- no contradiction there", () => {
    const { workflow } = loadWorkflow(
      repoWith({ commits: { allowedAttributionTrailers: ["X-Run"], runTrailer: "X-Run" } }),
    );
    expect(workflow.commits.runTrailer).toBe("X-Run");
  });
});

describe("commits.subjectCase -- the commitlint subject-case rule, declared as data (zheref/nen#263)", () => {
  it("is null when the key is absent or null -- no default rule, ever", () => {
    expect(loadWorkflow(tempRoot()).workflow.commits.subjectCase).toBeNull();
    expect(loadWorkflow(repoWith({ commits: { allowedAttributionTrailers: ["X-Agent"] } })).workflow.commits.subjectCase).toBeNull();
    expect(loadWorkflow(repoWith({ commits: { subjectCase: null } })).workflow.commits.subjectCase).toBeNull();
  });

  it("reads 'config-conventional' as that preset's published default", () => {
    expect(loadWorkflow(repoWith({ commits: { subjectCase: "config-conventional" } })).workflow.commits.subjectCase).toEqual({
      form: "config-conventional",
      level: 2,
      when: "never",
      checks: ["sentence-case", "start-case", "pascal-case", "upper-case"].map((name) => ({ when: "always", case: name })),
    });
  });

  it("reads an explicit commitlint tuple, normalized as commitlint normalizes it", () => {
    const read = (rule: unknown): unknown => loadWorkflow(repoWith({ commits: { subjectCase: rule } })).workflow.commits.subjectCase;
    expect(read([2, "always", "lower-case"])).toEqual({ form: "rule", level: 2, when: "always", checks: [{ when: "always", case: "lower-case" }] });
    expect(read([1, "never", ["upper-case", { case: "pascal-case", when: "never" }]])).toEqual({
      form: "rule",
      level: 1,
      when: "never",
      checks: [
        { when: "always", case: "upper-case" },
        { when: "never", case: "pascal-case" },
      ],
    });
    expect(read([0])).toEqual({ form: "rule", level: 0, when: "always", checks: [] });
    // Disabled, so its case list is never read -- commitlint does not reject a bad one either.
    expect(read([0, "never", ["shouty-case"]])).toMatchObject({ level: 0, checks: [] });
  });

  it.each([
    ["conventional", "commits.subjectCase", /'conventional' is not a subject-case rule nen can apply.*'config-conventional'/],
    ["@commitlint/config-conventional", "commits.subjectCase", /any other preset is a JavaScript package nen does not execute/],
    [{ level: 2 }, "commits.subjectCase", /expected 'config-conventional' or a commitlint rule/],
    [2, "commits.subjectCase", /expected 'config-conventional' or a commitlint rule/],
    [[3, "never", "lower-case"], "commits.subjectCase[0]", /a level of 0, 1 or 2/],
    [["2", "never"], "commits.subjectCase[0]", /a level of 0, 1 or 2/],
    [[2], "commits.subjectCase", /2 or 3 items long/],
    [[2, "never", "lower-case", "x"], "commits.subjectCase", /2 or 3 items long/],
    [[2, "sometimes", "lower-case"], "commits.subjectCase[1]", /'always' or 'never'/],
    [[2, "never", "shouty-case"], "commits.subjectCase[2]", /"shouty-case", which is not a case commitlint knows/],
    [[2, "never", ["lower-case", "shouty-case"]], "commits.subjectCase[2][1]", /which is not a case commitlint knows/],
    [[2, "never", [{ when: "never" }]], "commits.subjectCase[2][0]", /which is not a case commitlint knows/],
  ])("refuses %j by pointer, at %s", (rule, pointer, message) => {
    const error = refusal({ commits: { subjectCase: rule } });
    expect(error.pointer).toBe(pointer);
    expect(error.message).toMatch(message);
  });

  it("refuses a near-miss of the key rather than preserving it unread", () => {
    const error = refusal({ commits: { subjectcase: "config-conventional" } });
    expect(error.pointer).toBe("commits.subjectcase");
    expect(error.message).toContain("one letter away from 'subjectCase'");
  });
});

describe("commits.bodyMaxLineLength -- the body width, declared as data (zheref/nen#290)", () => {
  it("is null when absent or null -- no default width is nen's to invent", () => {
    expect(loadWorkflow(tempRoot()).workflow.commits.bodyMaxLineLength).toBeNull();
    expect(loadWorkflow(repoWith({ commits: { allowedAttributionTrailers: ["X-Agent"] } })).workflow.commits.bodyMaxLineLength).toBeNull();
    expect(loadWorkflow(repoWith({ commits: { bodyMaxLineLength: null } })).workflow.commits.bodyMaxLineLength).toBeNull();
  });

  it("reads a positive whole number, beside the other commits keys", () => {
    const commits = loadWorkflow(repoWith({ commits: { subjectCase: "config-conventional", bodyMaxLineLength: 150 } })).workflow.commits;
    expect(commits.bodyMaxLineLength).toBe(150);
    expect(commits.subjectCase?.form).toBe("config-conventional");
    expect(loadWorkflow(repoWith({ commits: { bodyMaxLineLength: 1 } })).workflow.commits.bodyMaxLineLength).toBe(1);
  });

  it.each([[0], [-72], [72.5], ["100"], [[100]], [{ width: 100 }], [true]])("refuses %j by pointer, naming what it takes", (value) => {
    const error = refusal({ commits: { bodyMaxLineLength: value } });
    expect(error.pointer).toBe("commits.bodyMaxLineLength");
    expect(error.message).toMatch(/the declared body width must be a whole number of at least 1 -- the longest body line the repository allows.*, got /);
  });

  it("refuses a near-miss of the key rather than preserving it unread", () => {
    const error = refusal({ commits: { bodyMaxLinelength: 100 } });
    expect(error.pointer).toBe("commits.bodyMaxLinelength");
    expect(error.message).toContain("'bodyMaxLineLength'");
  });
});

describe("commits.stripInjected -- the opt-in strip list (zheref/nen#594)", () => {
  it("is empty when absent, null, or the file itself is absent -- OFF by default", () => {
    expect(loadWorkflow(tempRoot()).workflow.commits.stripInjected).toEqual([]);
    expect(defaultWorkflow().commits.stripInjected).toEqual([]);
    expect(loadWorkflow(repoWith({ commits: { allowedAttributionTrailers: ["X-Agent"] } })).workflow.commits.stripInjected).toEqual([]);
    expect(loadWorkflow(repoWith({ commits: { stripInjected: null } })).workflow.commits.stripInjected).toEqual([]);
  });

  it("reads the listed keys in order, as written, beside the allow-list", () => {
    const commits = loadWorkflow(
      repoWith({ commits: { allowedAttributionTrailers: ["Hatsu-Agent"], stripInjected: ["Co-authored-by", "Made-with"] } }),
    ).workflow.commits;
    expect(commits.stripInjected).toEqual(["Co-authored-by", "Made-with"]);
    expect(commits.allowedAttributionTrailers).toEqual(["Hatsu-Agent"]);
  });

  it("refuses a key the policy ADMITS, by pointer at the entry -- a key the policy admits is never stripped", () => {
    const error = refusal({ commits: { allowedAttributionTrailers: ["Hatsu-Agent", "Co-Authored-By"], stripInjected: ["Made-with", "Co-Authored-By"] } });
    expect(error.pointer).toBe("commits.stripInjected[1]");
    expect(error.message).toContain("a key the policy admits is never stripped");
    expect(error.message).toContain("commits.allowedAttributionTrailers");
  });

  it("refuses a key NOTHING refuses, by pointer -- a key nothing refuses is never stripped (hanten round 1, A)", () => {
    const error = refusal({ commits: { allowedAttributionTrailers: ["Hatsu-Agent"], stripInjected: ["Co-authored-by", "Refs"] } });
    expect(error.pointer).toBe("commits.stripInjected[1]");
    expect(error.message).toContain("'Refs' is a key nothing refuses");
    expect(error.message).toContain("a key nothing refuses is never stripped");
    expect(error.message).toContain("commits.forbiddenTrailers");
  });

  it("accepts a REFUSED key in another case, a forbiddenTrailers key, and a -by/-with key the allow-list does not admit", () => {
    const commits = loadWorkflow(
      repoWith({ commits: { allowedAttributionTrailers: ["Hatsu-Agent"], forbiddenTrailers: ["X-Harness"], stripInjected: ["CO-AUTHORED-BY", "x-harness", "Made-with"] } }),
    ).workflow.commits;
    expect(commits.stripInjected).toEqual(["CO-AUTHORED-BY", "x-harness", "Made-with"]);
  });

  it("compares CASE-INSENSITIVELY, as every trailer check does", () => {
    const error = refusal({ commits: { allowedAttributionTrailers: ["Co-Authored-By"], stripInjected: ["co-authored-by"] } });
    expect(error.pointer).toBe("commits.stripInjected[0]");
    expect(error.message).toContain("'Co-Authored-By' is listed");
  });

  it.each([["Co-authored-by: x"], ["bad key"], ["-lead"], [""]])("refuses %j -- not a trailer key's shape -- by pointer", (value) => {
    const error = refusal({ commits: { stripInjected: [value] } });
    expect(error.pointer).toBe("commits.stripInjected[0]");
  });

  it("refuses a non-list and a non-string entry by pointer", () => {
    expect(refusal({ commits: { stripInjected: "Co-authored-by" } }).pointer).toBe("commits.stripInjected");
    expect(refusal({ commits: { stripInjected: [7] } }).pointer).toBe("commits.stripInjected[0]");
  });

  it("refuses a near-miss of the key rather than preserving it unread", () => {
    const error = refusal({ commits: { stripinjected: ["Co-authored-by"] } });
    expect(error.pointer).toBe("commits.stripinjected");
    expect(error.message).toContain("'stripInjected'");
  });
});

describe("describeWorkflow", () => {
  it("names the ladder, the template and the trunk -- the three a reader checks", () => {
    const line = describeWorkflow(
      parseWorkflow("<doc>", { coverage: { minimum: 70, recommended: 75, ideal: 95 } }),
    );
    expect(line).toContain("coverage 70/75/95 (touched)");
    expect(line).toContain(`branch '${DEFAULT_BRANCH_TEMPLATE}' off 'main'`);
    expect(line).toContain("checks: build");
  });

  it("says '(none)' rather than nothing when a repository declares no check", () => {
    expect(describeWorkflow(parseWorkflow("<doc>", { iteration: { checks: [] } }))).toContain(
      "checks: (none)",
    );
  });
});

describe("the file's own name is stated once", () => {
  it("is under the committed nen/, never the generated .nen/", () => {
    expect(WORKFLOW_FILE).toBe("nen/workflow.json");
  });
});

// ── reports.sections and review.scopes (zheref/nen#220) ─────────────────────
//
// BOTH BLOCKS ARE VALIDATED FOR SHAPE AND NEVER FOR VOCABULARY, which is the
// property worth pinning: a variant name, a block name, a persona and a tier
// are the repository's own words, and a test that asserted nen knew any of
// them would be a test demanding nen invent somebody's roster.

const SECTIONS = {
  turn: { template: "rikugan", blocks: ["masthead", "tally", "desk", "lastTurn"] },
  final: { template: "spiritual-message", blocks: ["masthead", "register", "spend"] },
};

describe("reports.sections", () => {
  it("is absent by default, and an absent block is 'none declared' rather than a refusal", () => {
    expect(defaultWorkflow().reports.sections).toEqual({});
    expect(parseWorkflow("<doc>", {}).reports.sections).toEqual({});
    expect(describeSections(parseWorkflow("<doc>", {}))).toBe("none declared");
  });

  it("reads every declared variant, in the file's own order, and skips a $comment", () => {
    const workflow = parseWorkflow("<doc>", { reports: { sections: { $comment: "why", ...SECTIONS } } });
    expect(Object.keys(workflow.reports.sections)).toEqual(["turn", "final"]);
    expect(workflow.reports.sections["final"]?.template).toBe("spiritual-message");
    expect(workflow.reports.sections["turn"]?.blocks).toEqual(["masthead", "tally", "desk", "lastTurn"]);
    expect(describeSections(workflow)).toBe("2 variant(s): turn, final");
  });

  it("refuses a variant with no blocks -- a report with nothing in it reads as an effort that did nothing", () => {
    expect(() => parseWorkflow("<doc>", { reports: { sections: { turn: { template: "rikugan", blocks: [] } } } })).toThrow(
      SchemaError,
    );
  });

  it("refuses a REPEATED block rather than collapsing it: the flag is a presence map", () => {
    expect(() =>
      parseWorkflow("<doc>", { reports: { sections: { turn: { template: "rikugan", blocks: ["desk", "desk"] } } } }),
    ).toThrow(/names 'desk' more than once/);
  });

  it("holds a BLOCK to the template language's own token shape, not to a lowercase slug", () => {
    // `lastTurn` and `prBody` are what a template author writes, and
    // `{{#if sections.lastTurn}}` is a token the renderer accepts -- so a
    // stricter rule here would refuse a name that works.
    const workflow = parseWorkflow("<doc>", {
      reports: { sections: { landing: { template: "rikugan", blocks: ["lastTurn", "prBody"] } } },
    });
    expect(workflow.reports.sections["landing"]?.blocks).toEqual(["lastTurn", "prBody"]);
  });

  it("refuses a non-slug variant, a non-token block and a non-slug template by pointer", () => {
    expect(() => parseWorkflow("<doc>", { reports: { sections: { "Turn Fast": SECTIONS.turn } } })).toThrow(
      /reports\.sections\.Turn Fast/,
    );
    expect(() =>
      parseWorkflow("<doc>", { reports: { sections: { turn: { template: "rikugan", blocks: ["last turn"] } } } }),
    ).toThrow(/reports\.sections\.turn\.blocks\[0\]/);
    expect(() =>
      parseWorkflow("<doc>", { reports: { sections: { turn: { template: "Rikugan", blocks: ["desk"] } } } }),
    ).toThrow(/reports\.sections\.turn\.template/);
  });

  it("is a key `reports` now reads, so a near-miss of it is refused like every other", () => {
    expect(() => parseWorkflow("<doc>", { reports: { section: SECTIONS } })).toThrow(
      /is one letter away from 'sections'/,
    );
  });
});

describe("review.scopes", () => {
  const SCOPES = {
    code: { persona: "nobunaga", tier: "deep", budget: 2, paths: ["**"] },
    security: { persona: "feitan", tier: "deep", budget: 1, paths: ["hooks/**"] },
  };

  it("is absent by default, and an absent block is 'none declared'", () => {
    expect(defaultWorkflow().review.scopes).toEqual({});
    expect(describeReviewScopes(parseWorkflow("<doc>", {}))).toBe("none declared");
  });

  it("reads every scope in declaration order, with its persona, tier, budget and paths", () => {
    const workflow = parseWorkflow("<doc>", { review: { $comment: "why", scopes: { $comment: "why", ...SCOPES } } });
    expect(Object.keys(workflow.review.scopes)).toEqual(["code", "security"]);
    expect(workflow.review.scopes["security"]).toEqual({
      persona: "feitan",
      tier: "deep",
      budget: 1,
      paths: ["hooks/**"],
    });
    expect(describeReviewScopes(workflow)).toBe("2 scope(s): code (nobunaga), security (feitan)");
  });

  it("defaults a missing budget to one, and admits a budget of zero as a real statement", () => {
    const workflow = parseWorkflow("<doc>", {
      review: { scopes: { code: { persona: "n", tier: "deep", paths: ["**"] }, ui: { persona: "h", tier: "fast", budget: 0, paths: ["**/*.css"] } } },
    });
    expect(workflow.review.scopes["code"]?.budget).toBe(1);
    expect(workflow.review.scopes["ui"]?.budget).toBe(0);
  });

  it("refuses a scope that claims no path -- it could never be raised by any diff", () => {
    expect(() => parseWorkflow("<doc>", { review: { scopes: { code: { persona: "n", tier: "deep", paths: [] } } } })).toThrow(
      /review\.scopes\.code\.paths/,
    );
  });

  it("refuses a scope naming a persona review.excludedPersonas declares, by pointer, trimmed and case-insensitively (zheref/nen#472)", () => {
    const review = (persona: string, excludedPersonas: unknown = ["satotz", "bisky"]): unknown => ({
      review: { excludedPersonas, scopes: { code: { persona: "n", tier: "deep", paths: ["**"] }, intake: { persona, tier: "deep", paths: ["docs/**"] } } },
    });
    for (const persona of ["bisky", "  BISKY", "Satotz "]) {
      expect(() => parseWorkflow("<doc>", review(persona)), persona).toThrow(/review\.scopes\.intake\.persona.*review\.excludedPersonas declares is never a code reviewer/);
    }
    expect(parseWorkflow("<doc>", review("hisoka")).review.excludedPersonas).toEqual(["satotz", "bisky"]);
    expect(() => parseWorkflow("<doc>", review("hisoka", ["a", " A "]))).toThrow(/review\.excludedPersonas\[1\].*repeats/);
    expect(() => parseWorkflow("<doc>", review("hisoka", [" "]))).toThrow(/review\.excludedPersonas\[0\].*empty/);
    expect(() => parseWorkflow("<doc>", review("hisoka", "bisky"))).toThrow(/review\.excludedPersonas/);
    expect(() => parseWorkflow("<doc>", { review: { excludedPersona: ["x"] } })).toThrow(/excludedPersona/);
  });

  it("refuses an empty persona, an empty tier and an empty pattern by pointer", () => {
    expect(() => parseWorkflow("<doc>", { review: { scopes: { code: { persona: "  ", tier: "deep", paths: ["**"] } } } })).toThrow(
      /review\.scopes\.code\.persona/,
    );
    expect(() => parseWorkflow("<doc>", { review: { scopes: { code: { persona: "n", tier: " ", paths: ["**"] } } } })).toThrow(
      /review\.scopes\.code\.tier/,
    );
    expect(() => parseWorkflow("<doc>", { review: { scopes: { code: { persona: "n", tier: "deep", paths: [""] } } } })).toThrow(
      /review\.scopes\.code\.paths\[0\]/,
    );
  });

  it.each(["=", "= ", "=/README.md", "=../README.md", "=./README.md", "=src//file", "=README.md/", "=src/*.ts", "=src/?.ts", "=src\\file", "=file\nname"])("refuses invalid exact review path %j by pointer", (pattern) => {
    expect(() => parseWorkflow("<doc>", { review: { scopes: { code: { persona: "n", tier: "deep", paths: ["src/**", pattern] } } } })).toThrow(/review\.scopes\.code\.paths\[1\].*exact repo-relative path/);
  });

  it("retains bare prefix/glob paths and accepts an exact filename beginning '='", () => {
    const paths = ["src/", "src/**/*.ts", "=README.md", "==literal"];
    expect(parseWorkflow("<doc>", { review: { scopes: { code: { persona: "n", tier: "deep", paths } } } }).review.scopes["code"]?.paths).toEqual(paths);
  });

  it("validates a persona and a tier as NAMES and never against a list", () => {
    // A tier nen has never heard of is fine: `models` is an open map at both
    // levels, and an enumeration here would be nen inventing a roster.
    const workflow = parseWorkflow("<doc>", {
      review: { scopes: { code: { persona: "somebody-new", tier: "a-tier-nobody-shipped", budget: 1, paths: ["**"] } } },
    });
    expect(workflow.review.scopes["code"]?.tier).toBe("a-tier-nobody-shipped");
  });

  it("is a root block now, so a near-miss of it is refused and 'review' itself is preserved", () => {
    expect(() => parseWorkflow("<doc>", { reviews: {} })).toThrow(/is one letter away from 'review'/);
    expect(parseWorkflow("<doc>", { review: { scopes: {} } }).raw["review"]).toEqual({ scopes: {} });
  });

  it("refuses a key `review` does not read that is one edit from one it does", () => {
    expect(() => parseWorkflow("<doc>", { review: { scope: {} } })).toThrow(/is one letter away from 'scopes'/);
  });
});

describe("release.unitPaths -- a bounded unit, never everything (FEI-3)", () => {
  it("is null when the key is never declared", () => {
    expect(parseWorkflow("<doc>", {}).release.unitPaths).toBeNull();
  });

  it("accepts a genuine bounded list", () => {
    expect(parseWorkflow("<doc>", { release: { unitPaths: ["src/my-unit/**"] } }).release.unitPaths).toEqual([
      "src/my-unit/**",
    ]);
  });

  it.each(["**", "**/*"])("refuses '%s', which claims every path", (pattern) => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [pattern] } })).toThrow(
      /claims every path in the checkout/,
    );
  });

  it("does not refuse a narrower glob that merely starts with '*'", () => {
    expect(parseWorkflow("<doc>", { release: { unitPaths: ["*.md"] } }).release.unitPaths).toEqual(["*.md"]);
  });

  it("accepts a bare '*' -- one path segment, never every path (item 6)", () => {
    expect(parseWorkflow("<doc>", { release: { unitPaths: ["*"] } }).release.unitPaths).toEqual(["*"]);
  });

  it("refuses '/**' as an invalid absolute pattern, with its own message, not the catch-all one (item 6)", () => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: ["/**"] } })).toThrow(
      /begins with a leading '\/'/,
    );
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: ["/**"] } })).not.toThrow(
      /claims every path in the checkout/,
    );
  });

  it("refuses a glob the shared matcher proves universal even though it is not one of the literal spellings (item 6)", () => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: ["**/**"] } })).toThrow(
      /claims every path in the checkout/,
    );
  });
});

describe("release.unitPaths -- the content-scoped (object) entry form", () => {
  it("accepts exact strings and a text line bound alongside the existing JSON bound", () => {
    const entries = ["=CHANGELOG.md", { path: "src/version.ts", lines: ['^export const VERSION = "[0-9.]+";$', "^$"] }, { path: "package.json", keys: ["version"] }];
    expect(parseWorkflow("<doc>", { release: { unitPaths: entries } }).release.unitPaths).toEqual(entries);
  });

  it.each(["=", "=/README.md", "=../README.md", "=README.md/", "=./README.md", "=src//file", "=src/*.ts", "=src/?.ts", "=src\\file", "=README.md\nfile"])("refuses invalid exact entry %j by pointer", (entry) => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [entry] } })).toThrow(/release\.unitPaths\[0\].*exact repo-relative path/);
  });

  it.each([
    { path: "file.txt", lines: [], pointer: "lines" },
    { path: "file.txt", lines: [""], pointer: "lines[0]" },
    { path: "file.txt", lines: ["["], pointer: "lines[0]" },
    { path: "file.txt", lines: ["(a+)+$"], pointer: "lines[0]" },
    { path: "file.txt", lines: ["(a)\\1"], pointer: "lines[0]" },
    { path: "file.txt", lines: ["(?=a)a"], pointer: "lines[0]" },
    { path: "file.txt", lines: ["a".repeat(4097)], pointer: "lines[0]" },
    { path: "file.txt", lines: ["(".repeat(65) + "a" + ")".repeat(65)], pointer: "lines[0]" },
    { path: "file.txt", lines: ["a{1024}"], pointer: "lines[0]" },
    { path: "file.txt", lines: ["[" + "a".repeat(257) + "]"], pointer: "lines[0]" },
    { path: "file.txt", lines: Array<string>(65).fill("a"), pointer: "lines[64]" },
    { path: "file.txt", lines: Array<string>(64).fill("a".repeat(256)), pointer: "lines[63]" },
    { path: "file.txt", lines: [1], pointer: "lines[0]" },
    { path: "file.txt", lines: null, pointer: "lines" },
  ])("refuses malformed or unsafe line bounds: $lines", ({ pointer, ...entry }) => {
    try {
      parseWorkflow("<doc>", { release: { unitPaths: [entry] } });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaError);
      expect((error as Error).message).toContain("release.unitPaths[0]." + pointer);
    }
  });

  it("accepts ambiguous adjacent repetition only through the bounded release matcher", () => {
    const lines = ["a+".repeat(10)];
    expect(parseWorkflow("<doc>", { release: { unitPaths: [{ path: "file.txt", lines }] } }).release.unitPaths).toEqual([{ path: "file.txt", lines }]);
  });

  it("refuses a mixed keys/lines object instead of choosing one bound silently", () => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path: "file.txt", keys: ["version"], lines: ["ok"] }] } })).toThrow(/exactly one of 'keys'.*'lines'/);
  });

  it.each(["dir/../file", "dir/./file", "dir//file", "dir/*", "dir\\file", "file\nname"])("refuses a non-exact content path %j", (path) => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path, lines: ["ok"] }] } })).toThrow(/release\.unitPaths\[0\]\.path/);
  });

  it("accepts a {path, keys} entry alongside a plain string pattern", () => {
    const unitPaths = parseWorkflow("<doc>", {
      release: { unitPaths: ["src/my-unit/**", { path: "nen/contract.json", keys: ["version"] }] },
    }).release.unitPaths;
    expect(unitPaths).toEqual(["src/my-unit/**", { path: "nen/contract.json", keys: ["version"] }]);
  });

  it("refuses an object entry with no 'keys'", () => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path: "nen/contract.json" }] } })).toThrow(
      SchemaError,
    );
  });

  it("refuses an object entry with an empty 'keys' array", () => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path: "nen/contract.json", keys: [] }] } })).toThrow(
      /names no keys/,
    );
  });

  it("refuses an object entry with no 'path'", () => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ keys: ["version"] }] } })).toThrow(SchemaError);
  });

  it("refuses an object entry's 'path' with a leading '/'", () => {
    expect(() =>
      parseWorkflow("<doc>", { release: { unitPaths: [{ path: "/nen/contract.json", keys: ["version"] }] } }),
    ).toThrow(/not a path this policy can act on/);
  });

  // N2: '#', '?' and '%' would change what the contents API URL means once
  // this path is interpolated into it (a fragment, a second query string, a
  // percent-escape) -- refused at load rather than at the misrouted request.
  it.each(["nen/contract#a.json", "nen/contract?a.json", "nen/contract%2F.json"])(
    "refuses a 'path' carrying '%s' (N2)",
    (badPath) => {
      expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path: badPath, keys: ["version"] }] } })).toThrow(
        /carries a '#', '\?' or '%'/,
      );
    },
  );

  it("refuses an object entry carrying an unknown key", () => {
    expect(() =>
      parseWorkflow("<doc>", { release: { unitPaths: [{ path: "nen/contract.json", keys: ["version"], extra: 1 }] } }),
    ).toThrow(/is not a key a content-scoped release-unit entry can carry/);
  });

  it("accepts a JSON-pointer style key ('/version') as well as a dotted one", () => {
    const unitPaths = parseWorkflow("<doc>", {
      release: { unitPaths: [{ path: "nen/contract.json", keys: ["/version", "nested.field"] }] },
    }).release.unitPaths;
    expect(unitPaths).toEqual([{ path: "nen/contract.json", keys: ["/version", "nested.field"] }]);
  });
});

describe("futon.advanceGo -- duplicate names after namespace normalization are refused (item 7)", () => {
  it("accepts distinct skill names", () => {
    const parsed = parseWorkflow("<doc>", { futon: { advanceGo: { mugetsu: ["product"], getsuga: ["product"] } } });
    expect(parsed.futon.advanceGo["mugetsu"]).toEqual(["product"]);
    expect(parsed.futon.advanceGo["getsuga"]).toEqual(["product"]);
  });

  it("refuses 'mugetsu' and 'plugin:mugetsu' -- the same gate under two spellings", () => {
    expect(() =>
      parseWorkflow("<doc>", { futon: { advanceGo: { mugetsu: ["product"], "plugin:mugetsu": ["library"] } } }),
    ).toThrow(/normalizes to 'mugetsu', the same as 'futon\.advanceGo\.mugetsu'/);
  });

  it("refuses two differently-namespaced spellings of the same name ('hatsu:mugetsu' vs 'plugin:mugetsu')", () => {
    expect(() =>
      parseWorkflow("<doc>", { futon: { advanceGo: { "hatsu:mugetsu": ["product"], "plugin:mugetsu": ["library"] } } }),
    ).toThrow(/normalizes to 'mugetsu'/);
  });
});

describe("a workflow's NINETEEN blocks", () => {
  it("says twenty-four, including privateNames, the CI declaration, the idle profile, spec, alwaysOverlaps, canon and lifecycle", () => {
    expect(() => parseWorkflow("<doc>", { reviews: {} })).toThrow(/A workflow's twenty-four blocks are/);
  });
});

describe("privateNames -- the guard's committed named list (zheref/nen#441)", () => {
  it("is null by default, and the declared path otherwise", () => {
    expect(parseWorkflow("<doc>", {}).privateNames).toEqual({ namedFile: null, raw: {} });
    expect(parseWorkflow("<doc>", { privateNames: { namedFile: null } }).privateNames.namedFile).toBeNull();
    const declared = parseWorkflow("<doc>", { privateNames: { namedFile: "scripts/private_name_named.txt" } });
    expect(declared.privateNames.namedFile).toBe("scripts/private_name_named.txt");
    expect(declared.privateNames.raw).toEqual({ namedFile: "scripts/private_name_named.txt" });
  });

  it("refuses a near-miss key by pointer", () => {
    expect(() => parseWorkflow("<doc>", { privateNames: { namedFiles: "x" } })).toThrow(/privateNames\.namedFiles.*one letter away from 'namedFile'/);
    expect(() => parseWorkflow("<doc>", { privateName: { namedFile: "x" } })).toThrow(/one letter away from 'privateNames'/);
  });

  it.each([
    [42, "expected a non-empty string, got number (42)"],
    ["", "expected a non-empty string"],
    ["/etc/named.txt", "is not a path the private-name guard can read"],
    ["../elsewhere/named.txt", "is not a path the private-name guard can read"],
    ["scripts/", "is not a path the private-name guard can read"],
    ["scripts/named txt", "is not a path the private-name guard can read"],
  ])("refuses %j by pointer", (value, reason) => {
    let thrown: unknown;
    try {
      parseWorkflow("<doc>", { privateNames: { namedFile: value } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SchemaError);
    expect((thrown as SchemaError).pointer).toBe("privateNames.namedFile");
    expect((thrown as SchemaError).message).toContain(reason);
  });
});

// ── profile (zheref/nen#227) ────────────────────────────────────────────────

describe("profile -- the run profile a turn runs under", () => {
  it("defaults to standard, allowing all three, and describes itself so", () => {
    expect(defaultWorkflow().profile).toEqual({ default: "standard", allowed: ["fast", "standard", "thorough"], raw: {} });
    expect(describeProfile(parseWorkflow("<doc>", {}))).toBe("default standard; allowed fast, standard, thorough");
    expect(PROFILE_NAMES).toEqual(["fast", "standard", "thorough"]);
  });

  it("reads a declared default and allow-list, in the file's order", () => {
    const workflow = parseWorkflow("<doc>", { profile: { $comment: "why", default: "thorough", allowed: ["thorough", "standard"] } });
    expect(workflow.profile.default).toBe("thorough");
    expect(workflow.profile.allowed).toEqual(["thorough", "standard"]);
    expect(describeProfile(workflow)).toBe("default thorough; allowed thorough, standard");
    expect(workflow.raw["profile"]).toEqual({ $comment: "why", default: "thorough", allowed: ["thorough", "standard"] });
  });

  it("a default with no allow-list allows all three; an allow-list with no default falls back to standard, or its first entry", () => {
    expect(parseWorkflow("<doc>", { profile: { default: "fast" } }).profile).toMatchObject({ default: "fast", allowed: ["fast", "standard", "thorough"] });
    expect(parseWorkflow("<doc>", { profile: { allowed: ["fast", "standard"] } }).profile.default).toBe("standard");
    expect(parseWorkflow("<doc>", { profile: { allowed: ["thorough"] } }).profile.default).toBe("thorough");
  });

  it("refuses an unknown name, by pointer, in either key", () => {
    expect(() => parseWorkflow("<doc>", { profile: { default: "turbo" } })).toThrow(/profile\.default.*not a run profile nen knows/);
    expect(() => parseWorkflow("<doc>", { profile: { allowed: ["fast", "turbo"] } })).toThrow(/profile\.allowed\[1\]/);
  });

  it("refuses a default outside the allow-list, an empty allow-list, and a repeat", () => {
    expect(() => parseWorkflow("<doc>", { profile: { default: "thorough", allowed: ["fast"] } })).toThrow(/profile\.default.*is not in profile\.allowed \(fast\)/);
    expect(() => parseWorkflow("<doc>", { profile: { allowed: [] } })).toThrow(/profile\.allowed.*is empty/);
    expect(() => parseWorkflow("<doc>", { profile: { allowed: ["fast", "fast"] } })).toThrow(/profile\.allowed\[1\].*repeats 'fast'/);
  });

  it("refuses a wrong type by pointer, and a near-miss of its keys and of the block itself", () => {
    expect(() => parseWorkflow("<doc>", { profile: "fast" })).toThrow(/profile/);
    expect(() => parseWorkflow("<doc>", { profile: { allowed: "fast" } })).toThrow(/profile\.allowed/);
    expect(() => parseWorkflow("<doc>", { profile: { defalt: "fast" } })).toThrow(/is one letter away from 'default'/);
    expect(() => parseWorkflow("<doc>", { profiles: {} })).toThrow(/is one letter away from 'profile'/);
  });

  it("loads from disk like every other block", () => {
    const root = repoWith({ profile: { default: "fast", allowed: ["fast", "standard"] } });
    expect(loadWorkflow(root).workflow.profile).toMatchObject({ default: "fast", allowed: ["fast", "standard"] });
    expect(() => loadWorkflow(repoWith({ profile: { default: "turbo" } }))).toThrow(SchemaError);
  });
});

// ── prototype keys (Copilot #221, threads …ctM and …ctV) ───────────────────
//
// A name that is a perfectly good slug and is still not a KEY. Assigning
// `__proto__` on a plain object invokes the prototype setter rather than
// creating an own property, so a variant or a scope this schema called valid
// would be missing from `Object.keys` and from every reader downstream.

describe("a name that is a slug and is not a key", () => {
  for (const reserved of ["__proto__", "constructor", "prototype"]) {
    it(`refuses '${reserved}' as a report VARIANT name, by pointer`, () => {
      expect(() =>
        parseWorkflow("<doc>", {
          reports: { sections: { [reserved]: { template: "rikugan", blocks: ["desk"] } } },
        }),
      ).toThrow(/is also a JavaScript prototype key/);
    });

    it(`refuses '${reserved}' as a review SCOPE name, by pointer`, () => {
      expect(() =>
        parseWorkflow("<doc>", {
          review: { scopes: { [reserved]: { persona: "n", tier: "deep", budget: 1, paths: ["**"] } } },
        }),
      ).toThrow(/is also a JavaScript prototype key/);
    });

    it(`refuses '${reserved}' as a BLOCK name, naming the injected map`, () => {
      expect(() =>
        parseWorkflow("<doc>", {
          reports: { sections: { turn: { template: "rikugan", blocks: [reserved] } } },
        }),
      ).toThrow(/prototype key assigned there invokes the prototype setter/);
    });
  }

  it("builds every name-keyed map with a null prototype, so no future key can reach through", () => {
    const workflow = parseWorkflow("<doc>", {
      reports: { sections: { turn: { template: "rikugan", blocks: ["desk"] } } },
      review: { scopes: { code: { persona: "n", tier: "deep", budget: 1, paths: ["**"] } } },
      models: { claude: { deep: "opus" }, roles: { reviewer: "deep" } },
    });
    for (const [what, map] of [
      ["reports.sections", workflow.reports.sections],
      ["review.scopes", workflow.review.scopes],
      ["models.surfaces", workflow.models.surfaces],
      ["models.roles", workflow.models.roles],
      ["models.<surface>", workflow.models.surfaces["claude"] as object],
    ] as const) {
      expect(Object.getPrototypeOf(map), `${what} is an ordinary object`).toBeNull();
    }
    // And the defaults are the same shape, so an absent file behaves like a
    // present one rather than like a different kind of object.
    expect(Object.getPrototypeOf(defaultWorkflow().reports.sections)).toBeNull();
    expect(Object.getPrototypeOf(defaultWorkflow().review.scopes)).toBeNull();
  });

  it("still admits every ordinary name, so the guard is about keys and not about words", () => {
    const workflow = parseWorkflow("<doc>", {
      reports: { sections: { "turn-fast": { template: "rikugan", blocks: ["lastTurn", "toString"] } } },
    });
    // `toString` is a prototype METHOD but not a prototype KEY: assigning it
    // creates an own property, so it is a name a repository may use.
    expect(workflow.reports.sections["turn-fast"]?.blocks).toEqual(["lastTurn", "toString"]);
  });
});

// ── runners (hatsu:jusshin) ─────────────────────────────────────────────────

const WINDOWS_POOL = {
  id: "windows-x64",
  os: "Windows",
  arch: "X64",
  labels: ["self-hosted", "Windows", "X64"],
  enableVariable: "NEN_WINDOWS_RUNNER",
  tools: ["git", "bash", "gh"],
  preflightWorkflow: "runner-preflight-windows-x64.yml",
  root: { windows: "C:\\GithubRunners", linux: "/opt/actions-runners", darwin: "~/actions-runners" },
};

/** A pool with one key dropped. */
const without = (pool: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(pool).filter(([name]) => name !== key));

const runnersWith = (pool: Record<string, unknown>, extra: Record<string, unknown> = {}): unknown => ({
  runners: { naming: "{machine}-{consumer}R{slot}", pools: [pool], ...extra },
});

describe("runners -- the self-hosted runner policy hatsu:jusshin executes", () => {
  it("has no default: an absent block is null, and says so in schema check", () => {
    expect(defaultWorkflow().runners).toBeNull();
    expect(parseWorkflow("<doc>", {}).runners).toBeNull();
    expect(parseWorkflow("<doc>", { runners: null }).runners).toBeNull();
    expect(describeRunners(parseWorkflow("<doc>", {}))).toBe("none declared");
  });

  it("reads a whole pool, keeping $comment and the raw block", () => {
    const workflow = parseWorkflow("<doc>", runnersWith(WINDOWS_POOL, { $comment: "why" }));
    const pool = workflow.runners?.pools[0];
    expect(workflow.runners?.naming).toBe(RUNNER_NAMING);
    expect(pool).toMatchObject({
      id: "windows-x64",
      os: "Windows",
      arch: "X64",
      labels: ["self-hosted", "Windows", "X64", "pool-windows-x64"],
      enableVariable: "NEN_WINDOWS_RUNNER",
      tools: ["git", "bash", "gh"],
      preflightWorkflow: "runner-preflight-windows-x64.yml",
      root: { windows: "C:\\GithubRunners", linux: "/opt/actions-runners", darwin: "~/actions-runners" },
    });
    expect((workflow.raw["runners"] as Record<string, unknown>)["$comment"]).toBe("why");
    expect(describeRunners(workflow)).toBe("1 pool(s): windows-x64 [self-hosted, Windows, X64, pool-windows-x64] via NEN_WINDOWS_RUNNER");
  });

  it("takes enableVariable and root as optional, and naming as defaulting to the one template", () => {
    const bare = without(without(WINDOWS_POOL, "enableVariable"), "root");
    const workflow = parseWorkflow("<doc>", { runners: { pools: [bare] } });
    expect(workflow.runners?.naming).toBe(RUNNER_NAMING);
    expect(workflow.runners?.pools[0]?.enableVariable).toBeNull();
    expect(workflow.runners?.pools[0]?.root).toEqual({ windows: null, linux: null, darwin: null });
    expect(describeRunners(workflow)).toBe("1 pool(s): windows-x64 [self-hosted, Windows, X64, pool-windows-x64]");
  });

  it("accepts the one naming template and refuses every other, naming it", () => {
    expect(() => parseWorkflow("<doc>", runnersWith(WINDOWS_POOL, { naming: "{machine}-{slot}" }))).toThrow(
      /runners\.naming.*'\{machine\}-\{slot\}' is not a naming template this release accepts\. The one template is '\{machine\}-\{consumer\}R\{slot\}'/,
    );
  });

  it("refuses an os or arch outside GitHub's label case, naming the canonical spelling", () => {
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, os: "windows" }))).toThrow(/runners\.pools\[0\]\.os.*'windows' is spelled 'Windows'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, os: "win32" }))).toThrow(/'win32' is spelled 'Windows'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, os: "darwin" }))).toThrow(/'darwin' is spelled 'macOS'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, os: "BeOS" }))).toThrow(/'BeOS' is not an operating system.*Linux, macOS, Windows/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, arch: "x64" }))).toThrow(/runners\.pools\[0\]\.arch.*'x64' is spelled 'X64'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, arch: "amd64" }))).toThrow(/'amd64' is spelled 'X64'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, arch: "aarch64" }))).toThrow(/'aarch64' is spelled 'ARM64'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, arch: "ARM" }))).toThrow(/'ARM' is not an architecture.*X64, ARM64/);
  });

  it("refuses labels that are not exactly self-hosted, os, arch -- an extra label, a missing one, a bare self-hosted", () => {
    for (const labels of [
      ["self-hosted", "Windows", "X64", "gpu"],
      ["self-hosted", "Windows"],
      ["self-hosted"],
      ["Windows", "self-hosted", "X64"],
      ["self-hosted", "Linux", "X64"],
    ]) {
      expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, labels }))).toThrow(
        /runners\.pools\[0\]\.labels.*A pool's labels are exactly \["self-hosted","Windows","X64"\].*nen appends the pool's own label 'pool-windows-x64' last/,
      );
    }
  });

  it("derives the pool's own label from its id and appends it LAST; a declaration may write it out, and nothing else (#340)", () => {
    const declared = parseWorkflow("<doc>", runnersWith(WINDOWS_POOL)).runners?.pools[0];
    const written = parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, labels: ["self-hosted", "Windows", "X64", "pool-windows-x64"] })).runners?.pools[0];
    expect(declared?.labels).toEqual(["self-hosted", "Windows", "X64", "pool-windows-x64"]);
    expect(written?.labels).toEqual(declared?.labels);
    expect(POOL_LABEL_PREFIX).toBe("pool-");
    expect(poolOwnLabel("windows-x64")).toBe("pool-windows-x64");
    expect(declaredPoolLabels("Windows", "X64", "interactive")).toEqual(["self-hosted", "Windows", "X64", "desktop"]);
    expect(poolLabels("Windows", "X64", "interactive", "kwi-desktop")).toEqual(["self-hosted", "Windows", "X64", "desktop", "pool-kwi-desktop"]);
    expect(poolLabels("macOS", "ARM64", "interactive", "macos-arm64")).toEqual(["self-hosted", "macOS", "ARM64", "pool-macos-arm64"]);
  });

  it.each([
    ["a bare self-hosted", ["self-hosted"], /a bare 'self-hosted' would match every runner the repository has/],
    ["a set missing the os", ["self-hosted", "X64", "pool-windows-x64"], /its os 'Windows' is missing/],
    ["a set missing the arch", ["self-hosted", "Windows", "pool-windows-x64"], /its arch 'X64' is missing/],
    ["a second extra label", ["self-hosted", "Windows", "X64", "pool-windows-x64", "gpu"], /it carries 2 labels beyond the defaults, and a pool carries exactly one of its own, 'pool-windows-x64'.*'gpu' is an extra label/],
    ["a free-form own label", ["self-hosted", "Windows", "X64", "nz-windows"], /'nz-windows' is an extra label/],
    ["another pool's label", ["self-hosted", "Windows", "X64", "pool-macos-arm64"], /'pool-macos-arm64' is not this pool's own label: a pool's own label is derived from its id, 'pool-windows-x64', so it is never another pool's -- and since ids are unique, no two pools can carry one/],
    ["the own label out of place", ["pool-windows-x64", "self-hosted", "Windows", "X64"], /its labels are out of order/],
    ["the own label in the wrong case (N8)", ["self-hosted", "Windows", "X64", "Pool-Windows-X64"], /'Pool-Windows-X64' is the pool label, in the wrong case: write 'pool-windows-x64'/],
    ["another pool's label in upper case", ["self-hosted", "Windows", "X64", "POOL-macos-arm64"], /'POOL-macos-arm64' is not this pool's own label/],
    ["an interactive pool without desktop", ["self-hosted", "Windows", "X64", "pool-windows-x64"], /'desktop' is missing\..*'pool-windows-x64' last/, { mode: "interactive" }],
  ])("refuses %s, naming it (#340)", (_case, labels, pattern, extra: Record<string, unknown> = {}) => {
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, ...extra, labels }))).toThrow(pattern);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, ...extra, labels }))).toThrow(/runners\.pools\[0\]\.labels/);
  });

  it("needs no duplicate-pool-label refusal: ids are unique, so a repeated id is the only collision (#340)", () => {
    const a = { ...WINDOWS_POOL, labels: ["self-hosted", "Windows", "X64", "pool-windows-x64"] };
    const b = { ...WINDOWS_POOL, preflightWorkflow: "b.yml", labels: ["self-hosted", "Windows", "X64", "pool-windows-x64"] };
    expect(() => parseWorkflow("<doc>", { runners: { pools: [a, b] } })).toThrow(/pools\[1\]\.id.*repeats 'windows-x64'/);
  });

  it("refuses a malformed enableVariable, tool, preflightWorkflow or root by pointer", () => {
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, enableVariable: "nen_windows" }))).toThrow(/enableVariable.*not a repository variable name/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, tools: [] }))).toThrow(/tools.*is empty/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, tools: ["git", "rm -rf /"] }))).toThrow(/tools\[1\].*not a tool name/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, tools: ["git", "git"] }))).toThrow(/tools\[1\].*repeats 'git'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, preflightWorkflow: ".github/workflows/x.yml" }))).toThrow(/preflightWorkflow.*not a workflow basename/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, preflightWorkflow: "x.yaml" }))).toThrow(/preflightWorkflow.*not a workflow basename/);
    const noPreflight = without(WINDOWS_POOL, "preflightWorkflow");
    expect(() => parseWorkflow("<doc>", runnersWith(noPreflight))).toThrow(/preflightWorkflow.*is required/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, root: { windows: "C:\\Runners'; rm" } }))).toThrow(/root\.windows.*not a root nen can render/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, root: { windows: "C:\\$env:x" } }))).toThrow(/root\.windows.*not a root nen can render/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, root: { linx: "/x" } }))).toThrow(/is one letter away from 'linux'/);
  });

  it("refuses a pool without an id, an id that is not a slug, and a repeated id", () => {
    const noId = without(WINDOWS_POOL, "id");
    expect(() => parseWorkflow("<doc>", runnersWith(noId))).toThrow(/pools\[0\]\.id.*is required/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, id: "Windows_X64" }))).toThrow(/pools\[0\]\.id/);
    const mac = { ...WINDOWS_POOL, os: "macOS", arch: "ARM64", labels: ["self-hosted", "macOS", "ARM64"], preflightWorkflow: "b.yml" };
    expect(() => parseWorkflow("<doc>", { runners: { pools: [WINDOWS_POOL, mac] } })).toThrow(/pools\[1\]\.id.*repeats 'windows-x64'/);
  });

  it("admits two pools of one os and arch -- each carries its own label (#340) -- and refuses two sharing a preflight file", () => {
    const twin = { ...WINDOWS_POOL, id: "windows-two", preflightWorkflow: "other.yml" };
    const pools = parseWorkflow("<doc>", { runners: { pools: [WINDOWS_POOL, twin] } }).runners?.pools ?? [];
    expect(pools.map((pool) => pool.labels.join(","))).toEqual(["self-hosted,Windows,X64,pool-windows-x64", "self-hosted,Windows,X64,pool-windows-two"]);
    const mac = { ...WINDOWS_POOL, id: "macos-arm64", os: "macOS", arch: "ARM64", labels: ["self-hosted", "macOS", "ARM64"] };
    expect(() => parseWorkflow("<doc>", { runners: { pools: [WINDOWS_POOL, mac] } })).toThrow(
      /pools\[1\]\.preflightWorkflow.*already runners\.pools\[0\]'s preflight workflow.*runner-preflight-macos-arm64\.yml/,
    );
  });

  it("refuses an empty pool list, a non-list, and a near-miss key at every level", () => {
    expect(() => parseWorkflow("<doc>", { runners: { pools: [] } })).toThrow(/runners\.pools.*is empty/);
    expect(() => parseWorkflow("<doc>", { runners: { pools: {} } })).toThrow(/runners\.pools/);
    expect(() => parseWorkflow("<doc>", { runners: { pool: [] } })).toThrow(/is one letter away from 'pools'/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, tool: ["git"] }))).toThrow(/is one letter away from 'tools'/);
    expect(() => parseWorkflow("<doc>", { runner: {} })).toThrow(/is one letter away from 'runners'/);
  });

  it("defaults mode by OS: a Windows or Linux pool is a service, a macOS pool is interactive (#333)", () => {
    const linux = { ...WINDOWS_POOL, id: "linux-x64", os: "Linux", labels: ["self-hosted", "Linux", "X64"], preflightWorkflow: "l.yml" };
    const mac = { ...WINDOWS_POOL, id: "macos-arm64", os: "macOS", arch: "ARM64", labels: ["self-hosted", "macOS", "ARM64"], preflightWorkflow: "m.yml" };
    const pools = parseWorkflow("<doc>", { runners: { pools: [WINDOWS_POOL, linux, mac] } }).runners?.pools ?? [];
    expect(pools.map((pool) => pool.mode)).toEqual(["service", "service", "interactive"]);
    expect(parseWorkflow("<doc>", runnersWith({ ...mac, mode: "interactive" })).runners?.pools[0]?.mode).toBe("interactive");
    expect(parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, mode: "service" })).runners?.pools[0]?.mode).toBe("service");
  });

  it("gives an interactive Windows pool the four declared labels, desktop then its own label last, beside a service pool on one host (#333, #340)", () => {
    const desktop = {
      ...WINDOWS_POOL,
      id: "windows-x64-desktop",
      mode: "interactive",
      labels: ["self-hosted", "Windows", "X64", "desktop"],
      preflightWorkflow: "runner-preflight-windows-x64-desktop.yml",
    };
    const workflow = parseWorkflow("<doc>", { runners: { pools: [WINDOWS_POOL, desktop] } });
    expect(workflow.runners?.pools[1]).toMatchObject({ mode: "interactive", labels: ["self-hosted", "Windows", "X64", "desktop", "pool-windows-x64-desktop"] });
    expect(describeRunners(workflow)).toBe(
      "2 pool(s): windows-x64 [self-hosted, Windows, X64, pool-windows-x64] via NEN_WINDOWS_RUNNER; windows-x64-desktop [self-hosted, Windows, X64, desktop, pool-windows-x64-desktop] via NEN_WINDOWS_RUNNER",
    );
    for (const labels of [["self-hosted", "Windows", "X64"], ["self-hosted", "Windows", "X64", "gui"], ["self-hosted", "Windows", "desktop", "X64"]]) {
      expect(() => parseWorkflow("<doc>", runnersWith({ ...desktop, labels }))).toThrow(
        /pools\[0\]\.labels.*An interactive Windows pool's labels are exactly \["self-hosted","Windows","X64","desktop"\]/,
      );
    }
  });

  it("names the missing mode when a service Windows pool carries desktop, and refuses an unknown mode (#333)", () => {
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, labels: ["self-hosted", "Windows", "X64", "desktop"] }))).toThrow(
      /'desktop' is an interactive pool's fourth label: declare "mode": "interactive"/,
    );
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, mode: "desktop" }))).toThrow(
      /pools\[0\]\.mode.*'desktop' is not a runner mode\. The two are service and interactive; absent means service for a Windows pool/,
    );
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, mode: 1 }))).toThrow(/pools\[0\]\.mode/);
    expect(() => parseWorkflow("<doc>", runnersWith({ ...WINDOWS_POOL, mod: "service" }))).toThrow(/is one letter away from 'mode'/);
  });

  it("refuses a macOS service pool and a Linux interactive one, naming why (#333)", () => {
    const mac = { ...WINDOWS_POOL, os: "macOS", arch: "ARM64", labels: ["self-hosted", "macOS", "ARM64"] };
    expect(() => parseWorkflow("<doc>", runnersWith({ ...mac, mode: "service" }))).toThrow(/pools\[0\]\.mode.*launchd LaunchAgent.*nen renders no LaunchDaemon/);
    const linux = { ...WINDOWS_POOL, os: "Linux", labels: ["self-hosted", "Linux", "X64"] };
    expect(() => parseWorkflow("<doc>", runnersWith({ ...linux, mode: "interactive" }))).toThrow(/pools\[0\]\.mode.*only as a systemd service/);
  });

  it("is what this repository's own nen/workflow.json declares, and it loads", () => {
    const loaded = loadWorkflow(process.cwd());
    expect(loaded.workflow.runners?.pools.map((pool): string => pool.id)).toEqual(["windows-x64", "macos-arm64"]);
    expect(loaded.workflow.runners?.pools[0]?.enableVariable).toBe("NEN_WINDOWS_RUNNER");
    expect(loaded.workflow.runners?.pools[1]?.enableVariable).toBeNull();
    // Declared without the pool label, as before #340, and parsed with it.
    expect(loaded.workflow.runners?.pools.map((pool) => pool.labels)).toEqual([
      ["self-hosted", "Windows", "X64", "pool-windows-x64"],
      ["self-hosted", "macOS", "ARM64", "pool-macos-arm64"],
    ]);
  });
});

// ── deploy (zheref/nen#300) ─────────────────────────────────────────────────

describe("deploy -- the default target a caller's own tooling sends to", () => {
  /** The SchemaError a document raises, or a failed expectation. */
  function refusedAt(document: unknown): SchemaError {
    try {
      parseWorkflow("<doc>", document);
    } catch (error) {
      if (error instanceof SchemaError) return error;
      throw error;
    }
    throw new Error("expected a SchemaError, got a successful parse");
  }

  it("has NO default name -- absent, an empty block and an explicit null all read as null", () => {
    expect(defaultWorkflow().deploy).toEqual({ defaultTarget: null, raw: {} });
    expect(parseWorkflow("<doc>", {}).deploy.defaultTarget).toBeNull();
    expect(parseWorkflow("<doc>", { deploy: {} }).deploy.defaultTarget).toBeNull();
    expect(parseWorkflow("<doc>", { deploy: { defaultTarget: null } }).deploy.defaultTarget).toBeNull();
  });

  it("reads a stated name, and keeps the block exactly as the file states it", () => {
    const workflow = parseWorkflow("<doc>", {
      deploy: { $comment: "the beta channel", defaultTarget: "testflight", laterKey: true },
    });
    expect(workflow.deploy.defaultTarget).toBe("testflight");
    expect(workflow.deploy.raw).toEqual({ $comment: "the beta channel", defaultTarget: "testflight", laterKey: true });
  });

  it("refuses a non-string or an empty name BY POINTER", () => {
    for (const value of [42, true, ["testflight"], { name: "testflight" }, ""]) {
      const error = refusedAt({ deploy: { defaultTarget: value } });
      expect(error.pointer, JSON.stringify(value)).toBe("deploy.defaultTarget");
      expect(error.message, JSON.stringify(value)).toMatch(/at deploy\.defaultTarget, expected a non-empty string/);
    }
  });

  it("refuses a block that is not an object, by its own pointer", () => {
    expect(refusedAt({ deploy: "testflight" }).pointer).toBe("deploy");
  });

  it("refuses a NEAR-MISS of defaultTarget by pointer, naming the key it meant", () => {
    for (const typo of ["defaultTaget", "defaultTargets", "DefaultTarget"]) {
      const error = refusedAt({ deploy: { [typo]: "testflight" } });
      expect(error.pointer, typo).toBe(`deploy.${typo}`);
      expect(error.message, typo).toMatch(/one letter away from 'defaultTarget'/);
    }
  });

  it("refuses a near-miss of the BLOCK name at the root, now that deploy is one nen reads", () => {
    const error = refusedAt({ deploi: { defaultTarget: "testflight" } });
    expect(error.pointer).toBe("deploi");
    expect(error.message).toMatch(/one letter away from 'deploy'/);
  });
});

describe("deploy -- a repeated key is refused, never collapsed (Feitan N1 on #300)", () => {
  function withPolicyText(text: string): string {
    const root = mkdtempSync(join(tmpdir(), "nen-workflow-dup-"));
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "workflow.json"), text);
    return root;
  }

  it("refuses two defaultTarget keys by pointer -- JSON would keep the last", () => {
    const root = withPolicyText('{"deploy":{"defaultTarget":"staging","defaultTarget":"production"}}');
    expect(() => loadWorkflow(root)).toThrow(SchemaError);
    expect(() => loadWorkflow(root)).toThrow("at deploy, carries the key 'defaultTarget' twice");
  });

  it("refuses the deploy block declared twice at the root", () => {
    const root = withPolicyText('{"deploy":{"defaultTarget":null},"deploy":{"defaultTarget":"production"}}');
    expect(() => loadWorkflow(root)).toThrow("at deploy, carries the key 'deploy' twice");
  });

  it("leaves a repeat in another block to JSON.parse, as before", () => {
    const root = withPolicyText('{"monitor":{"maxCycles":3,"maxCycles":4},"deploy":{"defaultTarget":"staging"}}');
    const loaded = loadWorkflow(root);
    expect(loaded.workflow.monitor.maxCycles).toBe(4);
    expect(loaded.workflow.deploy.defaultTarget).toBe("staging");
  });
});


describe("release.unitPaths -- deletion-only entries (#425)", () => {
  it("accepts a literal file or directory prefix alongside every older entry form", () => {
    const entries = ["=CHANGELOG.md", { path: "changelog.d/", deleteOnly: true }, { path: "old.md", deleteOnly: true }, { path: "package.json", keys: ["version"] }, { path: "src/version.ts", lines: ["version"] }];
    expect(parseWorkflow("<doc>", { release: { unitPaths: entries } }).release.unitPaths).toEqual(entries);
  });

  it.each([false, null, "true", 1, undefined])("refuses deleteOnly=%j by pointer", (deleteOnly) => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path: "changelog.d/", deleteOnly }] } })).toThrow(/release\.unitPaths\[0\]\.deleteOnly/);
  });

  it.each(["", "/", "/changelog.d/", "../fragments", "dir/../file", "dir/./file", "dir//file", "dir//", "**", "dir/*", "dir/?", "=file", "dir\\file", "file\nname", "file#name", "file%20name"])("refuses unsafe deletion prefix %j", (path) => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path, deleteOnly: true }] } })).toThrow(/release\.unitPaths\[0\]\.path/);
  });

  it.each([{ keys: ["version"] }, { lines: ["ok"] }, { extra: true }])("refuses mixed or unknown deletion entry keys %j", (extra) => {
    expect(() => parseWorkflow("<doc>", { release: { unitPaths: [{ path: "changelog.d/", deleteOnly: true, ...extra }] } })).toThrow(SchemaError);
  });
});

describe("severity declarations", () => {
  it("has no invented vocabulary by default", () => expect(defaultWorkflow().severity).toBeNull());
  it.each([
    { family: "bad", order: ["high"] },
    { family: "acme:sev", order: [] },
    { family: "acme:sev", order: ["high", "HIGH"] },
    { family: "priority", order: ["p1"], labels: {} },
    { family: "priority", order: ["p1", "p2"], labels: { p1: "same", p2: "same" } },
    { family: "priority", order: ["p1"], labels: { p1: "one", p2: "two" } },
  ])("refuses malformed or incomplete declarations by pointer: %j", (severity) => {
    expect(() => parseWorkflow("workflow.json", { severity })).toThrow(/severity/);
  });
  it("preserves metadata in the mapping", () => {
    const severity = { family: "priority", order: ["p1"], labels: { p1: "flat label", $comment: "metadata" } };
    expect(parseWorkflow("workflow.json", { severity }).severity?.labels).toEqual({ p1: "flat label" });
  });
});

describe("severity metadata cannot become an ordered label", () => {
  it.each(["$comment", "$source"])("refuses reserved order name %s before looking up its mapping value", (name) => {
    const severity = { family: "priority", order: [name], labels: { [name]: "flat" } };
    expect(() => parseWorkflow("workflow.json", { severity })).toThrow(/severity\.order\[0\]/);
  });
  it("ignores untyped metadata values in severity.labels", () => {
    const severity = { family: "priority", order: ["p1"], labels: { p1: "flat", $comment: { nested: [false, 42] }, $source: null, $flag: true } };
    const parsed = parseWorkflow("workflow.json", { severity }).severity!;
    expect(parsed.labels).toEqual({ p1: "flat" });
    expect(parsed.raw).toEqual(severity);
  });
});


describe("lifecycle.mode", () => {
  it("defaults to production when the block or mode is omitted", () => {
    expect(parseWorkflow("<doc>", {}).lifecycle).toEqual({ mode: "production", declared: false, raw: {} });
    expect(parseWorkflow("<doc>", { lifecycle: {} }).lifecycle.mode).toBe("production");
    expect(parseWorkflow("<doc>", { lifecycle: {} }).lifecycle.declared).toBe(false);
  });

  it.each(["mvp-vibe", "mvp-local", "production"] as const)("reads declared mode %s", (mode) => {
    const parsed = parseWorkflow("<doc>", { lifecycle: { mode } });
    expect(parsed.lifecycle.mode).toBe(mode);
    expect(parsed.lifecycle.declared).toBe(true);
  });

  it("refuses an unknown mode and a near-miss key by pointer", () => {
    expect(() => parseWorkflow("<doc>", { lifecycle: { mode: "yolo" } })).toThrow(/lifecycle\.mode/);
    expect(() => parseWorkflow("<doc>", { lifecycle: { modes: "production" } })).toThrow(/lifecycle\.modes.*one letter away from 'mode'/);
    expect(() => parseWorkflow("<doc>", { lifecyle: { mode: "production" } })).toThrow(/one letter away from 'lifecycle'/);
  });
});

describe("workflow ci declaration (#440)", () => {
  it("preserves provider, tiers, rulings and extension metadata", () => {
    const ci = { provider: "CI", pinned: "v1.0.0", tiers: ["reviewers"], rulings: { enabled: true }, future: 42 };
    expect(parseWorkflow("workflow.json", { ci }).ci).toEqual({ provider: "CI", pinned: "v1.0.0", raw: ci });
    expect(parseWorkflow("workflow.json", {}).ci).toBeNull();
  });
  it.each([{ provider: 42 }, { provider: "CI", pinned: 1 }, { provider: "CI", tiers: "reviewers" }, { provider: "CI", rulings: [] }])("refuses malformed ci with a pointer", (ci) => {
    expect(() => parseWorkflow("workflow.json", { ci })).toThrow(/ci\./);
  });
});
