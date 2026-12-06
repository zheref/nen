// src/report/data.test.ts -- `nen report data`, driven through the real
// ../index.ts `runFamily` so the exit codes are the binary's own.
//
// NO LIVE GIT. Every subprocess is a ScriptedSeams entry, which THROWS on a call
// nobody scripted -- so "this verb reads and never writes" is proved by the
// fixture rather than asserted in a comment: a `git commit` or a `git checkout`
// growing into this module would be an unscripted call and a red test, and the
// recorded call list below is checked against the four reads this verb is
// allowed to make.
//
// THE COVERAGE HALF RUNS AGAINST A COMMITTED FIXTURE, ../schema/fixtures/
// shu-coverage-repo, which is `nen shu coverage`'s own: five lanes, one per
// answer -- a report that parses, a lane declaring no artifact, an artifact that
// is not a report, a declared report that is not on disk. Reusing it rather than
// building a second one is deliberate; the two verbs must not disagree about
// what an lcov file says, and they cannot, because they share the parser.

import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFamily, type Io } from "../index.js";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import { matchesPattern, parseTiers, tierOf, type TierTable } from "./data.js";
import { reportCommand } from "./command.js";
import { makeTempDir } from "../testing/tempdir.js";

const FIELD = "\u001f";
const LOG_FORMAT = `%H${FIELD}%s${FIELD}%an${FIELD}%aI`;
const NOW = new Date("2026-09-09T12:34:56.000Z");

const COVERAGE_REPO = join(process.cwd(), "src", "schema", "fixtures", "shu-coverage-repo");

/** The reads this verb makes, all answered: the four of the branch, then the context's (zheref/nen#258). */
function script(options: { base?: string; branch?: string | null; log?: string; diff?: string } = {}): ScriptedCall[] {
  const base = options.base ?? "main";
  const branch = options.branch === undefined ? "feat/report" : options.branch;
  return [
    { match: `git rev-parse --verify --quiet ${base}^{commit}`, result: { code: 0, stdout: "0123456789abcdef\n" } },
    {
      match: "git symbolic-ref --short HEAD",
      result: branch === null ? { code: 128, stderr: "fatal: ref HEAD is not a symbolic ref\n" } : { code: 0, stdout: `${branch}\n` },
    },
    { match: "git remote get-url origin", result: { code: 0, stdout: "git@github.com:zheref/nen.git\n" } },
    { match: `git log ${base}..HEAD --format=${LOG_FORMAT}`, result: { code: 0, stdout: options.log ?? "" } },
    { match: `git diff --name-status ${base}...HEAD`, result: { code: 0, stdout: options.diff ?? "" } },
    { match: "git rev-parse --path-format=absolute --git-dir --git-common-dir --show-toplevel", result: { code: 0, stdout: "/w/nen/.git\n/w/nen/.git\n/w/nen\n" } },
    // The ledgers' home (zheref/nen#509): these fixtures are no repository to it, so phases/usage/sessions are read under the root.
    { match: "git rev-parse --path-format=absolute --git-common-dir", result: { code: 128, stderr: "fatal: not a git repository" } },
    { match: `git rev-parse --verify --quiet refs/remotes/origin/${branch ?? ""}`, result: { code: 1, stdout: "" } },
  ];
}

interface Captured {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
  readonly seams: ScriptedSeams;
}

async function capture(argv: readonly string[], calls: readonly ScriptedCall[]): Promise<Captured> {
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
  const seams = new ScriptedSeams(calls, { now: (): Date => NOW, platform: "linux" });
  const code = await runFamily(reportCommand, argv, null, false, io, seams);
  return { code, out, err, seams };
}

function documentFrom(captured: Captured): Record<string, unknown> {
  return JSON.parse(captured.out.join("\n")) as Record<string, unknown>;
}

const LOG = [
  `aaaaaaaaaaaaaaaaaaaaaaaa${FIELD}feat(report): add the report family${FIELD}Sergio${FIELD}2026-09-09T09:00:00+02:00`,
  `bbbbbbbbbbbbbbbbbbbbbbbb${FIELD}docs(usage): a\tsubject with a tab${FIELD}Sergio${FIELD}2026-09-08T18:00:00+02:00`,
].join("\n");

const DIFF = ["M\tsrc/report/data.ts", "A\tsrc/report/data.test.ts", "R096\tdocs/OLD.md\tdocs/NEW.md", "D\tsrc/gone.ts"].join("\n");

describe("nen report data", () => {
  it("assembles one document in the contract's key order", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"],
      script({ log: LOG, diff: DIFF }),
    );
    expect(captured.code).toBe(0);
    const document = documentFrom(captured);
    expect(Object.keys(document)).toEqual([
      "contract",
      "repo",
      "branch",
      "base",
      "generatedAt",
      "commits",
      "files",
      "evidence",
      "coverage",
      "proof",
      "phases",
      "lastStop",
      // APPENDED, DELIBERATELY, AT THE END (zheref/nen#220, #227). The twelve
      // keys above are v0.11's, in v0.11's order, so a consumer reading them
      // reads the same document it always did; `usage` is v0.13's thirteenth
      // (the usage ledgers, `[]` when none is there) and `objects` stays LAST,
      // `[]` unless one of the five register flags was given. Moving any
      // earlier key to make room would be the reshuffle this test exists to
      // prevent.
      "usage",
      "objects",
      // THE DERIVED CONTEXT (zheref/nen#258), appended after `objects` for the
      // same reason `objects` was appended after `usage`.
      "worktree",
      "effortStage",
      "gate",
      "stageClass",
      "turnNumber",
      "generatedAtLocal",
      "generatedDateLocal",
      "timeZone",
      "sessions",
    ]);
    expect(document["sessions"]).toEqual([]);
    expect(document["contract"]).toBe("nen.report.data/v1");
    expect(document["branch"]).toBe("feat/report");
    expect(document["base"]).toBe("main");
    expect(document["generatedAt"]).toBe("2026-09-09T12:34:56.000Z");
  });

  it("carries the project's owner/name from origin, never the directory's name or its path (zheref/nen#258)", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"],
      script(),
    );
    expect(documentFrom(captured)["repo"]).toBe("zheref/nen");
    expect(captured.out.join("\n")).not.toContain(COVERAGE_REPO);
    expect(captured.out.join("\n")).not.toContain("shu-coverage-repo");
  });

  it("reports no readable origin as a null repo, with the reason, never the directory name back", async () => {
    const calls = script().map((call): ScriptedCall =>
      call.match === "git remote get-url origin" ? { match: call.match, result: { code: 2, stderr: "error: No such remote 'origin'\n" } } : call,
    );
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"], calls);
    expect(captured.code).toBe(0);
    expect(documentFrom(captured)["repo"]).toBeNull();
    expect(captured.err.join("\n")).toMatch(/repo: this checkout has no readable 'origin' remote \(error: No such remote 'origin'\)/);
    const text = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main"], calls);
    expect(text.out[0]).toBe("repo: (no owner/name) on 'feat/report', base 'main'");
  });

  it("splits a commit on the unit separator, so a subject with a TAB in it stays one field", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"],
      script({ log: LOG }),
    );
    const commits = documentFrom(captured)["commits"] as { subject: string; author: string; date: string }[];
    expect(commits).toHaveLength(2);
    expect(commits[1]?.subject).toBe("docs(usage): a\tsubject with a tab");
    expect(commits[1]?.author).toBe("Sergio");
    expect(commits[1]?.date).toBe("2026-09-08T18:00:00+02:00");
  });

  it("reports a rename's DESTINATION path and git's own status token", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"],
      script({ diff: DIFF }),
    );
    const files = documentFrom(captured)["files"] as { path: string; status: string; tier: string | null }[];
    expect(files.map((file): string => `${file.status} ${file.path}`)).toEqual([
      "M src/report/data.ts",
      "A src/report/data.test.ts",
      "R096 docs/NEW.md",
      "D src/gone.ts",
    ]);
    expect(files.every((file): boolean => file.tier === null)).toBe(true);
  });

  it("makes only git reads, and no write of any kind", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main"], script());
    expect(captured.seams.calls.map((call): string => call.args.slice(0, 2).join(" "))).toEqual([
      "rev-parse --verify",
      "symbolic-ref --short",
      "remote get-url",
      "log main..HEAD",
      "diff --name-status",
      "rev-parse --path-format=absolute",
      "rev-parse --path-format=absolute",
      "rev-parse --verify",
    ]);
    expect(captured.seams.calls.every((call): boolean => call.cwd === COVERAGE_REPO)).toBe(true);
  });

  it("reports a detached HEAD as a null branch rather than refusing", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"],
      script({ branch: null }),
    );
    expect(captured.code).toBe(0);
    expect(documentFrom(captured)["branch"]).toBeNull();
  });

  it("uses the three-dot diff and the two-dot log -- the merge-base file set a PR shows", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "origin/main"], script({ base: "origin/main" }));
    const joined = captured.seams.calls.map((call): string => call.args.join(" "));
    expect(joined).toContain(`log origin/main..HEAD --format=${LOG_FORMAT}`);
    expect(joined).toContain("diff --name-status origin/main...HEAD");
  });
});

describe("nen report data refuses rather than reporting an empty answer", () => {
  it("refuses an unresolvable --base at exit 2, naming the ref, before reading anything", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "nope"], [
      { match: "git rev-parse --verify --quiet nope^{commit}", result: { code: 1, stdout: "" } },
    ]);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/--base 'nope' does not resolve to a commit/);
    expect(captured.seams.calls).toHaveLength(1);
  });

  it("refuses a failed 'git log' at exit 1 -- git itself failing, not a mistyped flag -- rather than reporting a branch with nothing on it", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main"], [
      ...script().slice(0, 3),
      { match: `git log main..HEAD --format=${LOG_FORMAT}`, result: { code: 128, stderr: "fatal: bad object\n" } },
    ]);
    expect(captured.code).toBe(1);
    expect(captured.err.join("\n")).toMatch(/Refusing to report an empty commit list/);
  });

  it("refuses a failed 'git diff' at exit 1 -- git itself failing, not a mistyped flag -- rather than reporting a branch that changed nothing", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main"], [
      ...script().slice(0, 4),
      { match: "git diff --name-status main...HEAD", result: { code: 128, stderr: "fatal: bad object\n" } },
    ]);
    expect(captured.code).toBe(1);
    expect(captured.err.join("\n")).toMatch(/Refusing to report an empty file list/);
  });

  it("refuses a missing --repo and a missing --base by name", async () => {
    expect((await capture(["report", "data", "--base", "main"], [])).code).toBe(2);
    const noBase = await capture(["report", "data", "--repo", COVERAGE_REPO], []);
    expect(noBase.code).toBe(2);
    expect(noBase.err.join("\n")).toMatch(/--base is required/);
  });

  it("refuses a flag the OTHER verb reads, rather than ignoring it", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--out", "x.html"], []);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/--out is not read by 'report data'/);
  });

  it("refuses a subcommand it has not got, naming the ones it has", async () => {
    const captured = await capture(["report", "publish"], []);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/unknown 'report' subcommand 'publish'\. Known: data, render, mermaid, check, desk\./);
  });
});

describe("the coverage field", () => {
  it("parses the lane's declared report when it is on disk", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"],
      script(),
    );
    const coverage = documentFrom(captured)["coverage"] as Record<string, unknown>;
    expect(coverage["lane"]).toBe("web");
    expect(coverage["format"]).toBe("istanbul-summary");
    expect(coverage["path"]).toBe("coverage/coverage-summary.json");
    expect((coverage["total"] as { lines: { percent: number } }).lines.percent).toBe(82.35);
  });

  it("defaults to the declaration's OWN defaultLane", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main"], script());
    expect(captured.out.join("\n")).toMatch(/coverage: 82.35% lines on 'web'/);
  });

  it("is null, with the reason on stderr, for a lane declaring no report nen reads", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--lane", "native", "--json"],
      script(),
    );
    expect(captured.code).toBe(0);
    expect(documentFrom(captured)["coverage"]).toBeNull();
    expect(captured.err.join("\n")).toMatch(/declares no artifact nen recognises/);
  });

  it("is null, with the reason on stderr, for a declared report that is not on disk", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--lane", "gone", "--json"],
      script(),
    );
    expect(documentFrom(captured)["coverage"]).toBeNull();
    expect(captured.err.join("\n")).toMatch(/which is not there/);
  });

  it("is null for a lane that declares no coverage verb at all", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--lane", "nothing-here", "--json"],
      script(),
    );
    expect(documentFrom(captured)["coverage"]).toBeNull();
    expect(captured.err.join("\n")).toMatch(/declares no 'coverage' verb/);
  });

  it("refuses a --lane that would escape the tree through the proof path", async () => {
    const captured = await capture(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--lane", "../../../etc/passwd"],
      script(),
    );
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/resolves outside the repository/);
  });
});

describe("a repository that has declared nothing to nen", () => {
  function bareRepo(): string {
    return mkdtempSync(join(tmpdir(), "nen-report-bare-"));
  }

  it("still produces the whole document, with coverage, proof and lastStop null", async () => {
    const root = bareRepo();
    const captured = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script({ log: LOG }));
    expect(captured.code).toBe(0);
    const document = documentFrom(captured);
    expect(document["coverage"]).toBeNull();
    expect(document["proof"]).toBeNull();
    expect(document["lastStop"]).toBeNull();
    expect((document["commits"] as unknown[]).length).toBe(2);
  });

  it("reads .nen/proof/<lane>.json and .nen/last-stop.json VERBATIM when they are there", async () => {
    const root = bareRepo();
    mkdirSync(join(root, ".nen", "proof"), { recursive: true });
    writeFileSync(join(root, ".nen", "proof", "web.json"), JSON.stringify({ treeHash: "abc", lane: "web", exitCode: 0 }));
    writeFileSync(join(root, ".nen", "last-stop.json"), JSON.stringify({ gate: "G5", at: "2026-09-09T11:00:00Z" }));
    const captured = await capture(
      ["report", "data", "--repo", root, "--base", "main", "--lane", "web", "--json"],
      script(),
    );
    const document = documentFrom(captured);
    expect(document["proof"]).toEqual({ treeHash: "abc", lane: "web", exitCode: 0 });
    expect(document["lastStop"]).toEqual({ gate: "G5", at: "2026-09-09T11:00:00Z" });
  });

  it("normalizes the ids from persisted legacy proofs and markers without rewriting either file", async () => {
    const root = bareRepo();
    const proofPath = join(root, ".nen", "proof", "web.json");
    const stopPath = join(root, ".nen", "last-stop.json");
    const proof = JSON.stringify({ contract: "nen.shu.proof/v0.1", treeHash: "abc", lane: "web" });
    const stop = JSON.stringify({ contract: "nen.stop.mark/v0.1", who: "k", gate: "G5", notified: false, at: NOW.toISOString() });
    mkdirSync(join(root, ".nen", "proof"), { recursive: true });
    writeFileSync(proofPath, proof);
    writeFileSync(stopPath, stop);
    const captured = await capture(["report", "data", "--repo", root, "--base", "main", "--lane", "web", "--json"], script());
    expect(captured.code).toBe(0);
    expect(documentFrom(captured)).toMatchObject({
      proof: { contract: "nen.shu.proof/v1", treeHash: "abc" },
      lastStop: { contract: "nen.stop.mark/v1", gate: "G5", effort: null },
    });
    expect(readFileSync(proofPath, "utf8")).toBe(proof);
    expect(readFileSync(stopPath, "utf8")).toBe(stop);
  });

  it("reports a marker file that is not JSON as null, with the reason, rather than failing the run", async () => {
    const root = bareRepo();
    mkdirSync(join(root, ".nen"), { recursive: true });
    writeFileSync(join(root, ".nen", "last-stop.json"), "not json at all");
    const captured = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script());
    expect(captured.code).toBe(0);
    expect(documentFrom(captured)["lastStop"]).toBeNull();
    expect(captured.err.join("\n")).toMatch(/is present and is not valid JSON/);
  });
});

describe("the phase ledgers carry note and steps (zheref/nen#227)", () => {
  it("flattens each entry with its effort, note and the shu steps recorded under it", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-report-phases-"));
    mkdirSync(join(root, ".nen", "phases"), { recursive: true });
    writeFileSync(
      join(root, ".nen", "phases", "e.json"),
      JSON.stringify({
        contract: "nen.phase.ledger/v0.1",
        effort: "e",
        phases: [
          { phase: "old", startedAt: "2026-01-01T00:00:00.000Z", endedAt: null, durationMs: null, exitCode: null, surface: null, model: null, note: "kept" },
          { phase: "rasengan", startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:09.000Z", durationMs: 9000, exitCode: 0, surface: "codex", model: "fast", note: null, steps: [{ verb: "build", argv: "placeholder-tool go", exitCode: 0, durationMs: 1000, stalled: false }] },
        ],
      }),
    );
    const captured = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script({ log: LOG }));
    const phases = documentFrom(captured)["phases"] as Record<string, unknown>[];
    expect(Object.keys(phases[0] ?? {})).toEqual(["effort", "phase", "startedAt", "endedAt", "durationMs", "exitCode", "surface", "model", "note", "steps", "dial", "countedMs", "idleWaitMs"]);
    expect(phases[0]).toMatchObject({ effort: "e", note: "kept", steps: [], countedMs: null, idleWaitMs: null });
    expect(phases[1]?.["steps"]).toEqual([{ verb: "build", argv: "placeholder-tool go", exitCode: 0, durationMs: 1000, stalled: false }]);
    expect(phases[1]).toMatchObject({ durationMs: 9000, countedMs: 9000, idleWaitMs: 0 });
  });
});

describe("a readiness phase left open across days (zheref/nen#639)", () => {
  it("keeps durationMs verbatim and derives countedMs 0 and the idle wait, writing nothing", async () => {
    const root = makeTempDir("nen-report-idle-");
    mkdirSync(join(root, ".nen", "phases"), { recursive: true });
    const ledger = readFileSync(join(process.cwd(), "src", "report", "fixtures", "idle-readiness-ledger.json"), "utf8");
    const path = join(root, ".nen", "phases", "fixture%2Fkp-12-sample.json");
    writeFileSync(path, ledger);
    const captured = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script({ log: LOG }));
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const phases = documentFrom(captured)["phases"] as Record<string, unknown>[];
    expect(phases.map((phase): unknown => [phase["phase"], phase["durationMs"], phase["countedMs"], phase["idleWaitMs"]])).toEqual([
      ["pr", 132619, 132619, 0],
      ["readiness", 396726699, 0, 396726699],
    ]);
    expect(phases[1]?.["effort"]).toBe("fixture/kp-12-sample");
    // Read time only: the ledger on disk is byte for byte what was written.
    expect(readFileSync(path, "utf8")).toBe(ledger);
  });
});

describe("the usage ledgers (zheref/nen#227)", () => {
  it("flattens every .nen/usage/<effort>.json entry with its effort, and skips a file of another contract", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-report-usage-"));
    mkdirSync(join(root, ".nen", "usage"), { recursive: true });
    writeFileSync(
      join(root, ".nen", "usage", "e.json"),
      JSON.stringify({
        contract: "nen.usage.ledger/v0.1",
        effort: "e",
        entries: [
          { recordedAt: "2026-09-20T10:00:00.000Z", surface: "cursor", model: null, input: null, output: null, cacheRead: null, cacheWrite: null, minutes: null, source: null, note: null, notReported: true },
          { recordedAt: "2026-09-20T10:01:00.000Z", surface: "claude-code", model: "opus", input: 12, output: 3, cacheRead: 0, cacheWrite: 0, minutes: 1.5, source: "claude /cost", note: null, notReported: false },
        ],
      }),
    );
    writeFileSync(join(root, ".nen", "usage", "other.json"), JSON.stringify({ contract: "nope/v1", effort: "x", entries: [] }));
    const captured = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script({ log: LOG }));
    expect(captured.code).toBe(0);
    const usage = documentFrom(captured)["usage"] as Record<string, unknown>[];
    expect(usage).toHaveLength(2);
    expect(Object.keys(usage[0] ?? {})).toEqual(["effort", "recordedAt", "surface", "model", "input", "output", "cacheRead", "cacheWrite", "minutes", "source", "note", "notReported", "dial"]);
    expect(usage[0]?.["notReported"]).toBe(true);
    expect(usage[1]).toMatchObject({ effort: "e", surface: "claude-code", model: "opus", input: 12, minutes: 1.5 });
    expect(captured.err.join("\n")).toMatch(/usage\/other\.json: not a 'nen.usage.ledger\/v1' ledger -- skipped/);
    const text = await capture(["report", "data", "--repo", root, "--base", "main"], script({ log: LOG }));
    expect(text.out.join("\n")).toContain("usage: 2 entries, 1 not reported");
  });
});

describe("the evidence seam", () => {
  it("is an empty list in this release, and says whose it is", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main"], script());
    expect(captured.out.join("\n")).toMatch(/evidence: 0 row\(s\) -- 'nen shu evidence' fills this/);
  });
});

describe("--tiers", () => {
  function table(document: unknown): TierTable {
    return parseTiers(document, "tiers.json");
  }

  it("labels each file with the FIRST tier whose patterns match, in the file's key order", () => {
    const tiers = table({ tests: ["src/**/*.test.ts"], source: ["src"], docs: ["docs"] });
    expect(tierOf("src/report/data.test.ts", tiers)).toBe("tests");
    expect(tierOf("src/report/data.ts", tiers)).toBe("source");
    expect(tierOf("docs/USAGE.md", tiers)).toBe("docs");
    expect(tierOf("README.md", tiers)).toBeNull();
  });

  it("matches a plain pattern as a PATH PREFIX, on segment boundaries", () => {
    expect(matchesPattern("src/report/data.ts", "src/report")).toBe(true);
    expect(matchesPattern("src/report", "src/report")).toBe(true);
    expect(matchesPattern("src/reporting.ts", "src/report")).toBe(false);
    expect(matchesPattern("src/report/data.ts", "src/report/")).toBe(true);
  });

  it("matches a glob narrowly: * stops at a separator, ** crosses one, ? is one character", () => {
    expect(matchesPattern("src/a.ts", "src/*.ts")).toBe(true);
    expect(matchesPattern("src/deep/a.ts", "src/*.ts")).toBe(false);
    expect(matchesPattern("src/deep/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesPattern("src/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesPattern("src/a.ts", "src/?.ts")).toBe(true);
    expect(matchesPattern("src/ab.ts", "src/?.ts")).toBe(false);
    expect(matchesPattern("src/a.ts", "")).toBe(false);
  });

  it("claims only the exact path with '=', never a same-named directory or a sibling", () => {
    expect(matchesPattern("README.md", "=README.md")).toBe(true);
    expect(matchesPattern("README.md/payload.ts", "=README.md")).toBe(false);
    expect(matchesPattern("README.md.bak", "=README.md")).toBe(false);
    expect(matchesPattern("src/a.ts", "=src/*.ts")).toBe(false);
    expect(matchesPattern("src/*.ts", "=src/*.ts")).toBe(true);
    expect(matchesPattern("README.md/payload.ts", "README.md")).toBe(true);
  });

  it("escapes a regex metacharacter in a glob instead of honouring it", () => {
    expect(matchesPattern("a+b/x.ts", "a+b/*.ts")).toBe(true);
    expect(matchesPattern("aab/x.ts", "a+b/*.ts")).toBe(false);
  });

  it("refuses a table that is not an object of string lists", () => {
    expect(() => table([1, 2])).toThrow(/is not a tier table/);
    expect(() => table({ tests: "src" })).toThrow(/is not a list of path patterns/);
    expect(() => table({ tests: [1] })).toThrow(/is not a list of path patterns/);
  });

  it.each(["=", "= ", "=/README.md", "=../README.md", "=./README.md", "=src//file", "=README.md/", "=src/*.ts", "=src/?.ts", "=src\\file", "=file\nname"])("refuses invalid exact tier path %j at its read-seam pointer", (pattern) => {
    expect(() => table({ source: ["src/**", pattern] })).toThrow(/tiers\["source"\]\[1\].*exact repo-relative path/);
  });

  it("reads valid exact tier entries without widening them or changing bare paths", () => {
    const tiers = table({ exact: ["=README.md", "==literal"], bare: ["src/", "docs/**"] });
    expect(tierOf("README.md", tiers)).toBe("exact");
    expect(tierOf("README.md/child", tiers)).toBeNull();
    expect(tierOf("=literal", tiers)).toBe("exact");
    expect(tierOf("src/nested/file.ts", tiers)).toBe("bare");
    expect(tierOf("docs/nested/file.md", tiers)).toBe("bare");
  });

  it("labels the changed files end to end", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-report-tiers-"));
    writeFileSync(join(root, "tiers.json"), JSON.stringify({ tests: ["src/**/*.test.ts"], source: ["src"] }));
    const captured = await capture(
      ["report", "data", "--repo", root, "--base", "main", "--tiers", "tiers.json", "--json"],
      script({ diff: DIFF }),
    );
    const files = documentFrom(captured)["files"] as { path: string; tier: string | null }[];
    expect(files.map((file): string | null => file.tier)).toEqual(["source", "tests", null, "source"]);
  });

  it("refuses an empty --tiers value rather than reading the repository root", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--tiers", ""], []);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/--tiers was given an empty value/);
  });

  it("refuses an empty --lane value the same way", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--lane", ""], []);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/--lane was given an empty value/);
  });
});

describe("session and dial report facts (#437)", () => {
  it("merges sessions in filename/entry order, carries nullable dial and renders titles", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-report-session-"));
    for (const dir of ["sessions", "phases", "usage"]) mkdirSync(join(root, ".nen", dir), { recursive: true });
    const session = { recordedAt: NOW.toISOString(), surface: "codex", model: "sol", dial: "high", title: "Shibari attribution metadata", id: "local_abc", source: null };
    writeFileSync(join(root, ".nen/sessions/z.json"), JSON.stringify({ contract: "nen.session.ledger/v0.1", effort: "z", entries: [{ ...session, title: "Second" }, { ...session, title: "Third" }] }));
    writeFileSync(join(root, ".nen/sessions/a.json"), JSON.stringify({ contract: "nen.session.ledger/v1", effort: "a", entries: [session] }));
    writeFileSync(join(root, ".nen/phases/e.json"), JSON.stringify({ contract: "nen.phase.ledger/v1", effort: "e", phases: [{ phase: "old" }, { phase: "new", dial: "high" }] }));
    writeFileSync(join(root, ".nen/usage/e.json"), JSON.stringify({ contract: "nen.usage.ledger/v1", effort: "e", entries: [{ surface: "old" }, { surface: "new", dial: "max" }] }));
    const result = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script());
    expect(result.code).toBe(0);
    const doc = documentFrom(result);
    expect(doc["sessions"]).toEqual([{ effort: "a", ...session }, { effort: "z", ...session, title: "Second" }, { effort: "z", ...session, title: "Third" }]);
    expect((doc["phases"] as { dial: unknown }[]).map((r) => r.dial)).toEqual([null, "high"]);
    expect((doc["usage"] as { dial: unknown }[]).map((r) => r.dial)).toEqual([null, "max"]);
    const data = join(root, "data.json"), template = join(root, "template.html"), out = join(root, "report.html");
    writeFileSync(data, JSON.stringify(doc));
    writeFileSync(template, "{{#each sessions}}{{title}}{{/each}}");
    const rendered = await capture(["report", "render", "--repo", root, "--template", template, "--data", data, "--out", out], []);
    expect(rendered.code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("Shibari attribution metadataSecondThird");
  });

  it("warns and skips malformed/foreign session ledgers and invalid entries", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-report-session-bad-"));
    mkdirSync(join(root, ".nen/sessions"), { recursive: true });
    writeFileSync(join(root, ".nen/sessions/a.json"), "bad JSON");
    writeFileSync(join(root, ".nen/sessions/b.json"), JSON.stringify({ contract: "foreign", entries: [] }));
    writeFileSync(join(root, ".nen/sessions/c.json"), JSON.stringify({ contract: "nen.session.ledger/v1", effort: "e", entries: [null] }));
    const result = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script());
    expect(result.code).toBe(0);
    expect(documentFrom(result)["sessions"]).toEqual([]);
    expect(result.err.join("\n")).toContain("not a 'nen.session.ledger/v1' ledger");
    expect(result.err.join("\n")).toContain("invalid session entry");
  });
});


describe("Hanten report regressions (#437)", () => {
  it("N437-1 warns with path and reason when the sessions directory is a regular file", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-session-notdir-"));
    mkdirSync(join(root, ".nen"));
    writeFileSync(join(root, ".nen/sessions"), "not a directory");
    const result = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script());
    expect(result.code).toBe(0);
    expect(documentFrom(result)["sessions"]).toEqual([]);
    expect(result.err.join("\n")).toMatch(/\.nen\/sessions:.*ENOTDIR/);
  });
  it("C437-3 preserves the entire existing unfiltered prefix before appending sessions", async () => {
    const result = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"], script());
    expect(result.code).toBe(0);
    expect(Object.keys(documentFrom(result))).toEqual([
      "contract", "repo", "branch", "base", "generatedAt", "commits", "files", "evidence", "coverage", "proof", "phases", "lastStop", "usage", "objects",
      "worktree", "effortStage", "gate", "stageClass", "turnNumber", "generatedAtLocal", "generatedDateLocal", "timeZone", "sessions",
    ]);
  });
});


it.skipIf(process.platform === "win32")("N437-1 warns for an existing dangling sessions-directory symlink", async () => {
  const root = mkdtempSync(join(tmpdir(), "nen-session-danglingdir-"));
  mkdirSync(join(root, ".nen"));
  symlinkSync("missing-directory", join(root, ".nen/sessions"));
  const result = await capture(["report", "data", "--repo", root, "--base", "main", "--json"], script());
  expect(result.code).toBe(0);
  expect(documentFrom(result)["sessions"]).toEqual([]);
  expect(result.err.join("\n")).toMatch(/\.nen\/sessions:.*ENOENT/);
});
