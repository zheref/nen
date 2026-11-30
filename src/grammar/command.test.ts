import { describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFamily, type Io } from "../index.js";
import { BANKAI_REPO } from "../schema/fixtures/paths.js";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import type { Seams } from "../seam/exec.js";
import { parseCommand } from "./command.js";

async function capture(
  argv: readonly string[],
  script: readonly ScriptedCall[] = [],
  options: { repoFlag?: string | null; json?: boolean } = {},
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (line): void => {
      out.push(line);
    },
    err: (line): void => {
      err.push(line);
    },
  };
  const seams: Seams = new ScriptedSeams(script);
  const code = await runFamily(
    parseCommand,
    argv,
    // `=== undefined`, not `??`: `repoFlag: null` is a REAL case (the
    // invocation that never typed --repo, zheref/nen#28) and must not be
    // coalesced back into the fixture default.
    options.repoFlag === undefined ? BANKAI_REPO : options.repoFlag,
    options.json ?? false,
    io,
    seams,
  );
  return { code, out, err };
}

describe("nen parse <skill> -- the generic --grammar/--line engine (main's own family)", () => {
  it("parses and echoes a matching line", async () => {
    const result = await capture([
      "parse",
      "my-skill",
      "--grammar",
      "do <thing>",
      "--line",
      "do the dishes",
    ]);
    expect(result.code).toBe(0);
  });

  it("requires --grammar and --line for a skill that is not futon/izanagi/izanami", async () => {
    expect((await capture(["parse", "my-skill"])).code).toBe(2);
  });

  // zheref/nen#170, narrowed by #366: a fully bracketed clause accepts an
  // EMPTY --line with the clause absent; an unbracketed introducer (`at
  // [<gate>]`) is the spelling for which a bare 'at' parses instead.
  it("accepts an EMPTY --line when every clause of the grammar is optional", async () => {
    const empty = await capture(["parse", "jutaisho", "--grammar", "[at <gate:G2|G4>]", "--line", ""]);
    expect(empty.code).toBe(0);
    expect(empty.out).toEqual(["gate: (clause absent)"]);
    expect(empty.err).toEqual([]);

    const bare = await capture(["parse", "jutaisho", "--grammar", "at [<gate:G2|G4>]", "--line", "at"]);
    expect(bare.code).toBe(0);
    expect(bare.out).toEqual(empty.out);
  });

  it("still refuses an empty --line at exit 2 when the grammar requires a clause", async () => {
    const result = await capture(["parse", "backlog-state", "--grammar", "<repo>[@<gate:G1|G2>]", "--line", ""]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/<repo> is required and the line does not supply it/);
    expect(result.err.join("\n")).toContain("backlog-state <repo>");
  });

  // zheref/nen#30: a single-slot template's `[ ... ]` clause used to collapse
  // into the first slot and exit 0 -- 'BC@G9' came back as repo='BC@G9', ok:true.
  it("splits a bracketed clause after the template's only leading slot (zheref/nen#30)", async () => {
    const result = await capture(
      ["parse", "backlog-state", "--grammar", "<repo>[@<gate:G1|G2|all>]", "--line", "BC@G2"],
      [],
      { json: true },
    );
    expect(result.code).toBe(0);
    // The asserted type carries `suffix` because the --json contract does: every
    // slot reports whether its `[+]` suffix was present, even when false.
    const parsed = JSON.parse(result.out.join("\n")) as {
      slots: { name: string; value: string; suffix: boolean }[];
    };
    expect(parsed.slots).toEqual([
      { name: "repo", value: "BC", suffix: false },
      { name: "gate", value: "G2", suffix: false },
    ]);
  });

  it("exits 2 on an out-of-set bracketed enum instead of swallowing it (zheref/nen#30)", async () => {
    const result = await capture([
      "parse",
      "backlog-state",
      "--grammar",
      "<repo>[@<gate:G1|G2|all>]",
      "--line",
      "BC@G9",
    ]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/G1 \| G2 \| all/);
    expect(result.err.join("\n")).toMatch(/BC@<gate:/);
  });

  it("exits 2 on an unsupported template shape instead of mis-parsing the line (zheref/nen#30)", async () => {
    const result = await capture(["parse", "my-skill", "--grammar", "[<repo>]", "--line", "BC"]);
    expect(result.code).toBe(2);
  });
});

describe("nen parse futon -- CLI wiring (verbs/4-remainders, merged into this family)", () => {
  it("resolves a known consumer code, build-only", async () => {
    const result = await capture(["parse", "futon", "KP@high", "--self", "zheref/bankai-core"]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/repo: zheref\/KroApple \(KP\)/);
    expect(result.out.join("\n")).toMatch(/terminal: \(none -- build-only\)/);
  });

  it("emits the stable --json contract", async () => {
    const result = await capture(
      ["parse", "futon", "KP@high+", "--self", "zheref/bankai-core"],
      [],
      { json: true },
    );
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { band: { severities: string[] } };
    expect(parsed.band.severities).toEqual(["critical", "high"]);
  });

  it("reports --idle (HR-5) whether it is typed inside the line or as its own argv word, and refuses it on another skill", async () => {
    const inline = await capture(["parse", "futon", "KP@bug --idle", "--self", "zheref/bankai-core"], [], { json: true });
    expect(inline.code).toBe(0);
    expect(JSON.parse(inline.out.join("\n"))).toMatchObject({ label: "bug", idle: true });
    const word = await capture(["parse", "futon", "KP@bug", "--idle", "--self", "zheref/bankai-core"]);
    expect(word.code).toBe(0);
    expect(word.out).toContain("idle: yes (--idle: an idle batch under the repository's typed idle profile, HR-5)");
    expect((await capture(["parse", "izanagi", "a until b up to 2", "--idle"])).code).toBe(2);
  });

  it("reports --dry-run (zheref/nen#520) whether it is typed inside the line or as its own argv word, beside --idle, and refuses it on another skill", async () => {
    const inline = await capture(["parse", "futon", "KP@bug --dry-run", "--self", "zheref/bankai-core"], [], { json: true });
    expect(inline.code).toBe(0);
    expect(JSON.parse(inline.out.join("\n"))).toMatchObject({ label: "bug", idle: false, dryRun: true });
    const word = await capture(["parse", "futon", "KP@bug", "--dry-run", "--idle", "--self", "zheref/bankai-core"], [], { json: true });
    expect(word.code).toBe(0);
    expect(JSON.parse(word.out.join("\n"))).toMatchObject({ label: "bug", idle: true, dryRun: true });
    const plain = await capture(["parse", "futon", "KP@bug", "--dry-run", "--self", "zheref/bankai-core"]);
    expect(plain.code).toBe(0);
    expect(plain.out).toContain("dry-run: yes (--dry-run: the calling skill decides what a dry futon run does)");
    const twice = await capture(["parse", "futon", "KP@bug --dry-run", "--dry-run", "--self", "zheref/bankai-core"]);
    expect(twice.code).toBe(2);
    expect(twice.err.join("\n")).toMatch(/try: KP@bug --dry-run$/m);
    for (const flag of ["--dry-run", "--idle"]) {
      const words = await capture(["parse", "futon", flag, "KP@bug", flag, "--self", "zheref/bankai-core"]);
      expect(words.code, flag).toBe(2);
      expect(words.err.join("\n"), flag).toMatch(new RegExp(`'${flag}' is given twice`));
    }
    expect((await capture(["parse", "izanagi", "a until b up to 2", "--dry-run"])).code).toBe(2);
  });

  it("refuses text after a bare '--' on parse futon rather than dropping it (Feitan F2 on zheref/nen#562)", async () => {
    const result = await capture(["parse", "futon", "KP@bug", "--self", "zheref/bankai-core", "--", "--dry-run"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/takes nothing after '--' \(got '--dry-run'\)/);
  });

  it("strips control bytes from the echoed line in text mode and keeps them escaped in --json (Feitan F4 on zheref/nen#562)", async () => {
    const refused = await capture(["parse", "futon", "KP@bug \u001b[2K then x --dry-run", "--self", "zheref/bankai-core"]);
    expect(refused.code).toBe(2);
    expect(refused.err.join("\n")).not.toMatch(/\u001b/);
    expect(refused.err.join("\n")).toMatch(/try: KP@bug \[2K --dry-run then x/);
    const label = await capture(["parse", "futon", "KP@bug\u001b[31mX", "--self", "zheref/bankai-core"]);
    expect(label.code).toBe(0);
    expect(label.out.join("\n")).toContain("label: bug[31mX (exact match, no expansion)");
    const json = await capture(["parse", "futon", "KP@bug\u001b[31mX", "--self", "zheref/bankai-core"], [], { json: true });
    expect(json.out.join("\n")).toContain("\\u001b");
  });

  it("emits a label selector with band null", async () => {
    const result = await capture(["parse", "futon", "KP@bug", "--self", "zheref/bankai-core"], [], { json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { band: unknown; label: string };
    expect(parsed).toMatchObject({ band: null, label: "bug" });
  });

  it("never refuses a skill or prose step against a non-self consumer -- the caller authorizes", async () => {
    const result = await capture(["parse", "futon", "KP@bug then notify the channel", "--self", "zheref/bankai-core"]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/then: prose "notify the channel"/);
  });

  it("refuses a 'then tag' clause against a non-self consumer, with a corrected line", async () => {
    const result = await capture(["parse", "futon", "KP@high then tag", "--self", "zheref/bankai-core"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/is refused against 'zheref\/KroApple'/);
    expect(result.err.join("\n")).toMatch(/try: KP@high/);
  });

  it("refuses an unparseable invocation before ever touching the registry", async () => {
    const result = await capture(["parse", "futon", "not an invocation"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/no '@<severity>'/);
  });

  // zheref/nen#28: the futon usage line lists --repo unbracketed, so omitting
  // it is refused by name -- never silently resolved against the cwd's registry.
  it("refuses an OMITTED --repo at the parser (exit 2), naming the flag", async () => {
    const result = await capture(["parse", "futon", "KP@high"], [], { repoFlag: null });
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/--repo <path> is required/);
  });

  it("requires an invocation string", async () => {
    expect((await capture(["parse", "futon"])).code).toBe(2);
  });

  it("resolves 'the repo you are standing in' from origin when the token is omitted", async () => {
    const result = await capture(["parse", "futon", "@critical"], [
      { match: "git remote get-url origin", result: { stdout: "git@github.com:zheref/bankai-core.git\n" } },
    ]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/repo: zheref\/bankai-core/);
  });
});

// ── the advance-go gate (maintainer's ruling, 2026-09-26) ───────────────────
//
// A checkout carrying nen/repos.json (BANKAI_REPO's own, so 'BC' resolves to
// 'bankai-core' and the bare '@severity' form -- repoToken null -- resolves to
// the checkout's own origin), nen/contract.json (a declared project.kind, so
// ../repo/classify.ts's kindOf() does not have to derive one from stacks) and
// nen/workflow.json's futon.advanceGo. The origin is scripted to
// 'zheref/bankai-core' so the resolved repo (via the bare '@severity' form) IS
// the checkout -- ../repo/classify.ts derives a kind only then, which is
// exactly the condition this gate is proving.
/** A repo fixture whose 'nen/workflow.json' is written VERBATIM -- lets N17's tests state a bare 'futon' block, an explicit '{}' advanceGo, or no workflow.json at all, none of which `gateRepo` below can express. */
function gateRepoRaw(kind: "product" | "process" | "library", workflowJson: Record<string, unknown> | null): string {
  const dir = mkdtempSync(join(tmpdir(), "nen-futon-gate-"));
  mkdirSync(join(dir, "nen"), { recursive: true });
  copyFileSync(join(BANKAI_REPO, "nen", "repos.json"), join(dir, "nen", "repos.json"));
  writeFileSync(
    join(dir, "nen", "contract.json"),
    JSON.stringify({ project: { kind, lanes: { default: { stack: "generic", cwd: "." } }, verbs: { default: { build: { unsupported: "test fixture" } } } } }),
  );
  if (workflowJson !== null) writeFileSync(join(dir, "nen", "workflow.json"), JSON.stringify(workflowJson));
  return dir;
}

function gateRepo(kind: "product" | "process" | "library", advanceGo: Readonly<Record<string, readonly string[]>>): string {
  return gateRepoRaw(kind, { futon: { advanceGo } });
}

const ORIGIN_IS_SELF: readonly ScriptedCall[] = [
  { match: "git remote get-url origin", result: { stdout: "git@github.com:zheref/bankai-core.git\n" } },
];

describe("nen parse futon -- the advance-go gate on a skill chain", () => {
  it("annotates an ALLOWED step with gate.allowed true and the classified kind", async () => {
    const root = gateRepo("process", { mugetsu: ["process", "library"] });
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as {
      then: { kind: string; steps: { skill: string; gate?: { allowed: boolean; kind: string } }[] };
    };
    expect(parsed.then.kind).toBe("skills");
    expect(parsed.then.steps).toEqual([{ skill: "mugetsu", target: null, gate: { allowed: true, kind: "process", reason: expect.any(String), source: "declared" } }]);
  });

  it("annotates a REFUSED step (repo kind is a declared product, skill allows only process/library) and still exits 0", async () => {
    const root = gateRepo("product", { mugetsu: ["process", "library"] });
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as {
      then: { steps: { skill: string; gate?: { allowed: boolean; kind: string; reason: string } }[] };
    };
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: false, kind: "product", reason: expect.any(String), source: "declared" });

    // The plain rendering prints a 'refused: <skill> (<reason>)' line, and the
    // exit code stays 0 -- a refused step does NOT fail the parse.
    const plain = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root });
    expect(plain.code).toBe(0);
    expect(plain.out.join("\n")).toMatch(/refused: mugetsu \(/);
  });

  it("fails CLOSED (refused) when the target repo's kind is unknown -- not this checkout", async () => {
    // No --self and no scripted origin match for THIS call: the token 'BC'
    // resolves through the registry's product_codes to 'bankai-core', which is
    // NOT the checkout at --repo (origin answers something else entirely), so
    // classifyRepo() can never read that OTHER repo's contract and reports
    // kind 'unknown'.
    const root = gateRepo("product", { mugetsu: ["process", "library", "product"] });
    const script: readonly ScriptedCall[] = [
      { match: "git remote get-url origin", result: { stdout: "git@github.com:someone/unrelated.git\n" } },
    ];
    const result = await capture(["parse", "futon", "KP@high then mugetsu", "--repo", root], script, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as {
      then: { steps: { skill: string; gate?: { allowed: boolean; kind: string; reason: string } }[] };
    };
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: false, kind: "unknown", reason: expect.any(String), source: "declared" });
    // item 10: a proper possessive ("zheref/KroApple's"), never the doubled
    // apostrophe a literal-quoted slug used to produce ("...''s").
    expect(parsed.then.steps[0]?.gate?.reason).toMatch(/^zheref\/KroApple's repo kind is unknown/);
    expect(parsed.then.steps[0]?.gate?.reason).not.toContain("''s");
  });

  it("leaves an UNLISTED skill unannotated -- no 'gate' field at all", async () => {
    const root = gateRepo("process", { mugetsu: ["process", "library"] });
    const result = await capture(["parse", "futon", "@high then kagutsuchi", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: unknown }[] } };
    expect(parsed.then.steps[0]?.gate).toBeUndefined();
  });

  it("matches a 'plugin:'-prefixed step against the same unprefixed key", async () => {
    const root = gateRepo("process", { mugetsu: ["process", "library"] });
    const result = await capture(["parse", "futon", "@high then plugin:mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { allowed: boolean } }[] } };
    expect(parsed.then.steps[0]?.gate?.allowed).toBe(true);
  });

  // F1: the lookup once stripped ONLY 'plugin:', so a chain step from any
  // other namespace ('hatsu:mugetsu') fell through as an unlisted skill and
  // the gate fell open (unannotated) instead of judging it against the same
  // 'mugetsu' policy key. A refusing kind must still refuse it.
  it("matches a 'hatsu:'-prefixed step against the same unprefixed key, and still refuses a disallowed kind (F1)", async () => {
    const root = gateRepo("product", { mugetsu: ["process", "library"] });
    const result = await capture(["parse", "futon", "@high then hatsu:mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { allowed: boolean; kind: string } }[] } };
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: false, kind: "product", reason: expect.any(String), source: "declared" });
  });

  // Maintainer's ruling, 2026-09-28: a repo that declares NO 'futon.advanceGo'
  // at all never gets "no gate" -- it gets DEFAULT_ADVANCE_GO, source 'default'.
  it("applies the built-in default policy when 'futon.advanceGo' is entirely absent, marking gate.source 'default'", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nen-futon-gate-default-"));
    mkdirSync(join(dir, "nen"), { recursive: true });
    copyFileSync(join(BANKAI_REPO, "nen", "repos.json"), join(dir, "nen", "repos.json"));
    writeFileSync(
      join(dir, "nen", "contract.json"),
      JSON.stringify({ project: { kind: "product", lanes: { default: { stack: "generic", cwd: "." } }, verbs: { default: { build: { unsupported: "test fixture" } } } } }),
    );
    // No nen/workflow.json at all -- the absent-file case.
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", dir], ORIGIN_IS_SELF, { repoFlag: dir, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as {
      then: { steps: { skill: string; gate?: { allowed: boolean; kind: string; source: string } }[] };
    };
    // DEFAULT_ADVANCE_GO.mugetsu is ["process", "library"] -- a 'product' repo is refused.
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: false, kind: "product", reason: expect.any(String), source: "default" });
  });

  it("applies the declared policy, source 'declared', when the repo states its own futon.advanceGo", async () => {
    const root = gateRepo("product", { mugetsu: ["product"] });
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as {
      then: { steps: { skill: string; gate?: { allowed: boolean; kind: string; source: string } }[] };
    };
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: true, kind: "product", reason: expect.any(String), source: "declared" });
  });

  // N17: no 'nen/workflow.json' at all -- distinct from an explicit '{}' or
  // an explicit-but-empty 'futon' block below, and every one of them must
  // read as UNDECLARED (source 'default'), never "declared but ungated".
  it("N17: no nen/workflow.json at all -> default policy applies", async () => {
    const root = gateRepoRaw("process", null);
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { source: string } }[] } };
    expect(parsed.then.steps[0]?.gate?.source).toBe("default");
  });

  it("N17: an explicit '{}' workflow document (no 'futon' block at all) -> default policy applies", async () => {
    const root = gateRepoRaw("process", {});
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { source: string } }[] } };
    expect(parsed.then.steps[0]?.gate?.source).toBe("default");
  });

  it("N17: 'futon.advanceGo' declared as an explicit empty object -> default policy applies", async () => {
    const root = gateRepoRaw("process", { futon: { advanceGo: {} } });
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { source: string } }[] } };
    expect(parsed.then.steps[0]?.gate?.source).toBe("default");
  });

  it("N17: 'futon.advanceGo' declared with only a $-prefixed metadata key -> default policy applies (a $-key is not a declared skill)", async () => {
    const root = gateRepoRaw("process", { futon: { advanceGo: { $comment: "note to self" } } });
    const result = await capture(["parse", "futon", "@high then mugetsu", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { source: string } }[] } };
    expect(parsed.then.steps[0]?.gate?.source).toBe("default");
  });

  // N17: a declared map naming ONLY mugetsu replaces the default WHOLESALE
  // -- getsuga, which the default would have gated, is left UNANNOTATED.
  it("N17: a declared map naming only mugetsu leaves getsuga entirely ungated (no 'gate' field), never falling back to the default for it", async () => {
    const root = gateRepo("product", { mugetsu: ["process", "library"] });
    const result = await capture(["parse", "futon", "@high then mugetsu+getsuga", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: unknown }[] } };
    expect(parsed.then.steps[0]?.skill).toBe("mugetsu");
    expect(parsed.then.steps[0]?.gate).toBeDefined();
    expect(parsed.then.steps[1]?.skill).toBe("getsuga");
    expect(parsed.then.steps[1]?.gate).toBeUndefined();
  });

  // N17: kagutsuchi and getsuga both sit under the built-in default too, not
  // only mugetsu.
  it("N17: kagutsuchi sits under the built-in default policy too", async () => {
    const root = gateRepoRaw("process", null);
    const result = await capture(["parse", "futon", "@high then kagutsuchi", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { allowed: boolean; source: string } }[] } };
    // DEFAULT_ADVANCE_GO.kagutsuchi allows product/process/library -- 'process' is allowed.
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: true, kind: "process", reason: expect.any(String), source: "default" });
  });

  it("N17: getsuga sits under the built-in default policy too", async () => {
    const root = gateRepoRaw("process", null);
    const result = await capture(["parse", "futon", "@high then getsuga", "--repo", root], ORIGIN_IS_SELF, { repoFlag: root, json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n")) as { then: { steps: { skill: string; gate?: { allowed: boolean; source: string } }[] } };
    expect(parsed.then.steps[0]?.gate).toEqual({ allowed: true, kind: "process", reason: expect.any(String), source: "default" });
  });
});

describe("nen parse izanagi/izanami -- dispatch through the merged family", () => {
  it("izanagi parses a valid invocation", async () => {
    const result = await capture(["parse", "izanagi", "retry the build until it is green up to 3"]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/cap: 3/);
  });

  it("izanami classifies a read-only command", async () => {
    const result = await capture(["parse", "izanami", "gh pr checks 42 until it is green"]);
    expect(result.code).toBe(0);
  });

  // zheref/nen#31's exact transcripts: a plain file read and a read-only nen
  // verb came back [unknown] and refused the whole run; both must accept now,
  // and a genuinely mutating nen verb must STILL refuse whole.
  it("izanami accepts a plain file read (#31)", async () => {
    const result = await capture(["parse", "izanami", "until it says ok\ncat somefile.txt"]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/\[read-only\] cat somefile\.txt/);
  });

  it("izanami accepts a read-only nen verb invocation (#31)", async () => {
    const result = await capture(["parse", "izanami", "until it says ready\nnen pr ready 925 --gh-repo owner/repo"]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/\[read-only\] nen pr ready 925/);
  });

  it("izanami still refuses a mutating nen verb, whole (#31)", async () => {
    const result = await capture([
      "parse",
      "izanami",
      "until applied\nnen label apply XX-PR-#1 --label wake --repo-slug o/r --run",
    ]);
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toMatch(/\[mutating\] nen label apply/);
    expect(result.err.join("\n")).toMatch(/WHOLE run is refused/);
  });
});

describe("nen parse -- refuses an invocation with no skill named", () => {
  it("exits 2", async () => {
    expect((await capture(["parse"])).code).toBe(2);
  });
});

describe("published kage-bunshin grammar (#593)", () => {
  const urls = "https://github.com/zheref/hatsu/issues/470 https://github.com/zheref/nen/issues/300";
  it("takes its published invocation without a custom template and reports absent cap", async () => {
    const result = await capture(["parse", "kage-bunshin", `${urls} --parallel`, "--json"], [], { json: true });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out.join("\n"));
    expect(parsed.slots[0].items).toEqual(urls.split(" "));
    expect(parsed.echo).toContain("cap: (clause absent)");
    const capped = await capture(["parse", "kage-bunshin", "--line", `${urls} --parallel --cap 3`]);
    expect(capped.code).toBe(0);
    expect(capped.out).toContain("cap: 3");
  });
  it("names missing mode, unknown mode and missing issues", async () => {
    for (const [line, slot] of [[urls, "mode"], [`${urls} --unknown`, "mode"], ["--parallel", "urls"]]) {
      const result = await capture(["parse", "kage-bunshin", `--line=${line}`]);
      expect(result.code).toBe(2);
      expect(result.err.join(" ")).toContain(`<${slot}>`);
    }
  });
  it("passes first-anchor syntax through the public command", async () => {
    const result = await capture(["parse", "bankai-rule", "--grammar", "<from:a|b> to <to:a|b> [ruling <text>]{first}", "--line", "a to b ruling x maps to y; the ruling is map"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("text: x maps to y; the ruling is map");
  });
});


it("refuses mixed line sources and passthrough for kage-bunshin", async () => {
  const line = "https://github.com/zheref/nen/issues/300 --parallel";
  for (const args of [
    [line, "--line", line],
    [line, "--", "discarded"],
  ]) {
    const result = await capture(["parse", "kage-bunshin", ...args]);
    expect(result.code).toBe(2);
    expect(result.out).toEqual([]);
  }
});

// Existing skills may still publish the same grammar explicitly.
it("keeps an explicit kage-bunshin grammar usable for existing callers", async () => {
  const urls = "https://github.com/zheref/hatsu/issues/470 https://github.com/zheref/nen/issues/300";
  const result = await capture(["parse", "kage-bunshin", "--grammar", "<urls>{ } --<mode:sequential|parallel> [--cap <cap>]", "--line", `${urls} --parallel`, "--json"], [], { json: true });
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out.join("\n")).slots[0].items).toEqual(urls.split(" "));
});


describe("NN#366 literal boundaries", () => {
  it.each(["backlog-loop stalls on a closed issue", "backlog-loop stalls", "backlog_repo", "backlog/repo", "backlog.repo", "backlogé", "backlog:repo"])("AC-1 refuses a token containing the literal: %s", async (line) => {
    const result = await capture(["parse", "classify", "--grammar", "backlog [<repo>]", "--line", line, "--json"], [], { json: true });
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out.join("\n")) as { ok: boolean; slots: unknown[]; corrected: string | null };
    expect(parsed.ok).toBe(false);
    expect(parsed.slots).toEqual([]);
    expect(parsed.corrected).toBe("classify backlog");
  });
  it.each(["", "  ", "\t"])("AC-2 requires an unbracketed leading literal: %j", async (line) => {
    const result = await capture(["parse", "classify", "--grammar", "backlog [<repo>]", "--line", line]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("literal 'backlog'");
  });
  it.each(["backlog", "BACKLOG", "backlog\tzheref/nen", "backlog board renders twice"])("preserves complete literal tokens and free tails: %s", async (line) => {
    expect((await capture(["parse", "classify", "--grammar", "backlog [<repo>]", "--line", line])).code).toBe(0);
  });
  it("fully bracketed clauses remain optional", async () => {
    expect((await capture(["parse", "classify", "--grammar", "[backlog <repo>]", "--line", ""])).code).toBe(0);
  });
});


describe("NN#366 review edge cases", () => {
  it.each(["戻る先", "部署-prod"])("refuses a longer token following a non-ASCII literal: %s", async (line) => {
    const literal = line.startsWith("戻る") ? "戻る" : "部署";
    expect((await capture(["parse", "demo", "--grammar", `${literal} [<repo>]`, "--line", line])).code).toBe(2);
  });
  it.each(["戻る", "部署"])("accepts a complete non-ASCII literal: %s", async (literal) => {
    expect((await capture(["parse", "demo", "--grammar", `${literal} [<repo>]`, "--line", literal])).code).toBe(0);
    expect((await capture(["parse", "demo", "--grammar", `${literal} [<repo>]`, "--line", `${literal} target`])).code).toBe(0);
  });
  it.each(["at", "at first", "at first at second"])("reserves the required leading literal before a repeated optional one: %s", async (line) => {
    const result = await capture(["parse", "demo", "--grammar", "at [<target>] [at <fallback>]", "--line", line], [], { json: true });
    expect(result.code).toBe(0);
    const value = JSON.parse(result.out.join("\n")) as { slots: { name: string; value: string }[] };
    expect(value.slots).toEqual(line === "at" ? [] : line === "at first" ? [{ name: "target", value: "first", suffix: false }] : [{ name: "target", value: "first", suffix: false }, { name: "fallback", value: "second", suffix: false }]);
  });
  it("refuses a mixed word/symbol introducer rather than discarding its required word", async () => {
    const result = await capture(["parse", "demo", "--grammar", "backlog [@<repo>]", "--line", ""]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/word.*symbol|symbol.*word/);
  });
});


describe("NN#366 an unbracketed leading clause may be omitted when a later clause supplies the line", () => {
  // Hatsu's documented shapes, exit 0 on main before #366 and again after it.
  it.each([
    ["on [<lane>] against [<base>]", "against origin/main", ["lane: (clause absent)", "base: origin/main"]],
    ["for [<scope>] as [<variant:final|register>]", "as final", ["scope: (clause absent)", "variant: final"]],
    ["for [<path>] to [<tag>] as [<mode:check|sync>]", "as check", ["path: (clause absent)", "tag: (clause absent)", "mode: check"]],
    ["for [<scope:code|ui>] against [<base>]", "against main", ["scope: (clause absent)", "base: main"]],
  ])("%s + %j", async (grammar, line, echo) => {
    const result = await capture(["parse", "demo", "--grammar", grammar, "--line", line]);
    expect(result.code).toBe(0);
    expect(result.out).toEqual(echo);
    expect(result.err).toEqual([]);
  });
  it.each(["", "  "])("still refuses an empty line against the unbracketed leading literal: %j", async (line) => {
    const result = await capture(["parse", "demo", "--grammar", "on [<lane>] against [<base>]", "--line", line, "--json"], [], { json: true });
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out.join("\n")) as { ok: boolean; problems: string[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.problems.join(" ")).toContain("literal 'on'");
  });
});

describe("amended #366: a bracketed introducer with no value refuses", () => {
  const grammar = "<source> [to <target>] [--dry-run]";
  it.each([
    ["FI-PR-#42 to", "hiraishin FI-PR-#42"],
    ["FI-PR-#42 to --dry-run", "hiraishin FI-PR-#42 --dry-run"],
  ])("%j exits 2 naming <target>, with a corrected line that reparses", async (line, corrected) => {
    const result = await capture(["parse", "hiraishin", "--grammar", grammar, "--line", line, "--json"], [], { json: true });
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out.join("\n")) as { ok: boolean; problems: string[]; corrected: string | null };
    expect(parsed.ok).toBe(false);
    expect(parsed.problems).toEqual([expect.stringContaining("<target> is introduced by 'to'")]);
    expect(parsed.corrected).toBe(corrected);
    const reparse = await capture(["parse", "hiraishin", "--grammar", grammar, "--line", corrected.slice("hiraishin ".length)]);
    expect(reparse.code).toBe(0);
  });
  it.each([
    ["<repo> [--cap <cap>]", "r --cap", "x r"],
    ["[onto <x>]", "onto", "x"],
  ])("%s + %j refuses with the introducer dropped", async (grammar, line, corrected) => {
    const result = await capture(["parse", "x", "--grammar", grammar, `--line=${line}`, "--json"], [], { json: true });
    expect(result.code).toBe(2);
    expect((JSON.parse(result.out.join("\n")) as { corrected: string }).corrected).toBe(corrected);
  });
  it.each([
    [grammar, "FI-PR-#42 to to", "FI-PR-#42 to"],
    ["<repo> [--cap <cap>]", "x --cap --cap", "x --cap"],
    [grammar, "a to b to", "a to b"],
  ])("%s + %j: a repeated introducer offers no correction that refuses again or moves a value", async (template, line, first) => {
    const result = await capture(["parse", "hiraishin", "--grammar", template, `--line=${line}`, "--json"], [], { json: true });
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out.join("\n")) as { ok: boolean; slots: { value: string }[]; corrected: string | null };
    expect(parsed.ok).toBe(false);
    expect(parsed.slots[0]?.value).toBe(first);
    expect(parsed.corrected).toBeNull();
    const text = await capture(["parse", "hiraishin", "--grammar", template, `--line=${line}`]);
    expect(text.err.join("\n")).not.toContain("Corrected line:");
  });
  it("leaves supplied and omitted bracketed clauses alone", async () => {
    expect((await capture(["parse", "hiraishin", "--grammar", grammar, "--line", "FI-PR-#42 to main --dry-run"])).code).toBe(0);
    expect((await capture(["parse", "hiraishin", "--grammar", grammar, "--line", "FI-PR-#42 --dry-run"])).code).toBe(0);
  });
  it.each([["at [<gate>]", "at"], ["from [<base>]", "from"], ["backlog [<repo>]", "backlog"]])(
    "an introducer OUTSIDE the brackets is complete alone: %s + %j",
    async (grammar, line) => {
      const result = await capture(["parse", "x", "--grammar", grammar, "--line", line]);
      expect(result.code).toBe(0);
      expect(result.out).toEqual([expect.stringMatching(/: \(clause absent\)$/)]);
    },
  );
  it("symbol introducers keep their accepted empty segment", async () => {
    expect((await capture(["parse", "state", "--grammar", "<repo>[@<gate>]", "--line", "hatsu@"])).code).toBe(0);
  });
});
