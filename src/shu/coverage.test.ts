// src/shu/coverage.test.ts -- `nen shu coverage`, driven through the REAL
// dispatch (../index.ts's runFamily), against a fixture repository with one lane
// per answer this verb has to have.
//
// NO LIVE TOOLCHAIN AND NO LIVE COVERAGE RUN. Every subprocess is a
// ScriptedSeams entry, which throws on a call nobody scripted; every report is a
// file committed under ../schema/fixtures/shu-coverage-repo/. What is being
// proved is the SECOND half of this verb -- the parse, the threshold, the
// document -- on top of an executor ./run.test.ts already proves.
//
// THE THREE MUTANTS THIS FILE EXISTS TO KILL, each named at its assertion:
//   1. a threshold that moves the exit code;
//   2. a percentage computed from the counts the wrong way round (that one is
//      ./coverage/parse.test.ts's, on a fixture whose two figures differ);
//   3. a dry run that parses the report sitting on disk from a previous run.

import { describe, expect, it } from "vitest";
import { cpSync, readFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Io } from "../index.js";
import { runFamily } from "../index.js";
import { classifyCommand } from "../parse/izanami.js";
import { loadProfilesPack } from "../profiles/pack.js";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import {
  SHU_COVERAGE_REPO,
  SHU_COVERAGE_SINGLE,
  SHU_COVERAGE_WORKSPACE,
  SHU_REPO,
} from "../schema/fixtures/paths.js";
import { makeTempDir } from "../testing/tempdir.js";
import { shuCommand } from "./command.js";
import { coverageAdvisories } from "./coverage-defaults.js";
import { fileLocator, parseThreshold, relativiseName, repoRootSpellings } from "./coverage.js";
import { advisoryFor } from "./coverage/advisory.js";
import { COVERAGE_CONTRACT, thresholdMet } from "./coverage/report.js";
import { counts, measure } from "./coverage/shape.js";
import { contractName } from "./run.js";

/** The `web` lane's declared coverage command, which every run below scripts. */
const WEB = "pnpm --filter @placeholder/core test:coverage";
const CORE = "pnpm --filter @placeholder/app test:coverage";
const GONE = "npm run coverage";

interface Options {
  readonly script?: readonly ScriptedCall[];
  readonly repo?: string;
  /**
   * The child environment the preconditions are asserted against.
   *
   * EMPTY BY DEFAULT, because this file's own fixture declares none. The
   * executor's fixture (`SHU_REPO`) declares an `env` precondition, and a run
   * against it is a run about a declaration written to the design that shipped
   * -- so that one lane states the name it needs.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface Captured {
  readonly code: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
  readonly seams: ScriptedSeams;
}

async function capture(argv: readonly string[], options: Options = {}): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (line): void => void out.push(line),
    err: (line): void => void err.push(line),
  };
  // TWO READS EVERY RUN NOW MAKES, answered by default AFTER the test's own
  // script (so a test that states either answer wins): `--base main` names a
  // commit, and HEAD is NOT one -- these fixtures are not git work trees, so
  // a run records no capture sidecar into them (zheref/nen#250) and says so
  // on stderr. ./coverage-capture.integration.test.ts proves the sidecar
  // against a real git.
  const seams = new ScriptedSeams([...(options.script ?? []), ...DEFAULT_GIT], {
    platform: "linux",
    env: options.env ?? {},
  });
  const code = await runFamily(
    shuCommand,
    ["shu", ...argv],
    options.repo ?? SHU_COVERAGE_REPO,
    false,
    io,
    seams,
  );
  return { code, out, err, seams };
}

/** `--base <ref>`'s up-front check, as the verb spells it. */
function baseCheck(base: string): string {
  return `git rev-parse --verify --quiet --end-of-options ${base}^{commit}`;
}

/** The first read of a run's capture fingerprint. */
const HEAD_READ = "git rev-parse --verify --quiet HEAD^{commit}";

const DEFAULT_GIT: readonly ScriptedCall[] = [
  { match: baseCheck("main"), result: { code: 0, stdout: `${"c".repeat(40)}\n` } },
  { match: HEAD_READ, result: { code: 128 } },
];

function ok(match: string): ScriptedCall {
  return { match, result: { code: 0 } };
}

interface Counts {
  readonly covered: number;
  readonly total: number;
  readonly percent: number | null;
}

interface TouchedDoc {
  readonly base: string;
  readonly files: readonly string[];
  readonly matched: readonly string[];
  readonly unmatched: readonly string[];
  readonly artifacts?: readonly {
    readonly path: string;
    readonly format: string | null;
    readonly root: string | null;
    readonly basis: string | null;
    readonly rows: number;
    readonly onDisk: number | null;
    readonly error: string | null;
  }[];
}

interface LadderDoc {
  readonly minimum: number;
  readonly recommended: number;
  readonly ideal: number;
  readonly source: string;
}

interface Document {
  readonly contract: string;
  readonly lane: string;
  readonly stack: string;
  readonly total: { readonly lines: Counts; readonly branches?: Counts } | null;
  readonly targets: readonly {
    readonly name: string;
    readonly lines: Counts;
    readonly met?: boolean | null;
    readonly band?: string | null;
  }[];
  readonly threshold: { readonly value: number; readonly met: boolean | null } | null;
  readonly report: { readonly format: string; readonly path: string } | null;
  readonly exitCode: number;
  readonly touched: TouchedDoc | null;
  readonly ladder: LadderDoc | null;
}

/** The one JSON document on stdout, refusing anything that is not exactly one. */
function document(result: Captured): Document {
  const text = result.out.join("\n");
  expect(text.trimStart().startsWith("{"), "stdout is not one JSON document").toBe(true);
  return JSON.parse(text) as Document;
}

// ── the parse ───────────────────────────────────────────────────────────────

describe("a coverage run, parsed", () => {
  it("runs the declared command and reports the report's own numbers", async () => {
    const result = await capture(["coverage", "--json"], { script: [ok(WEB)] });
    expect(result.code).toBe(0);
    expect(result.seams.calls.map((call): string => [call.command, ...call.args].join(" "))).toEqual([HEAD_READ, WEB]);
    const parsed = document(result);
    expect(parsed.total?.lines).toEqual({ covered: 14, total: 17, percent: 82.35 });
    expect(parsed.total?.branches).toEqual({ covered: 3, total: 4, percent: 75 });
    expect(parsed.report).toEqual({ format: "istanbul-summary", path: "coverage/coverage-summary.json" });
  });

  it("takes the captured seam under --heartbeat 0 and the streamed one by default, with the same document (zheref/nen#244)", async () => {
    const captured = await capture(["coverage", "--json", "--heartbeat", "0"], { script: [ok(WEB)] });
    const watched = await capture(["coverage", "--json"], { script: [ok(WEB)] });
    const step = (result: Captured): boolean | undefined =>
      result.seams.calls.find((call): boolean => [call.command, ...call.args].join(" ") === WEB)?.streamed;
    expect(step(captured)).toBeUndefined();
    expect(step(watched)).toBe(true);
    expect(watched.code).toBe(captured.code);
    expect(document(watched)).toEqual(document(captured));
  });

  it("takes the first artifact whose FORMAT it recognises, not the first artifact", async () => {
    // A coverage verb routinely writes several things -- an HTML tree, notes, a
    // JUnit file, the machine report -- and the machine report is rarely
    // first. The `mixed` lane declares `coverage/notes.md` ahead of
    // `coverage/lcov.info`; a reader of `artifacts[0]` alone would refuse a
    // lane that has declared exactly what it was asked for.
    const result = await capture(["coverage", "--lane", "mixed", "--json"], {
      script: [ok("npm run coverage:all")],
    });
    expect(result.code).toBe(0);
    const parsed = document(result);
    expect(parsed.report).toEqual({ format: "lcov", path: "coverage/lcov.info" });
    expect(parsed.total?.lines).toEqual({ covered: 14, total: 17, percent: 82.35 });
  });

  it("carries a row per target, sorted, each with its own counts", async () => {
    const parsed = document(await capture(["coverage", "--json"], { script: [ok(WEB)] }));
    expect(parsed.targets.map((row): unknown => [row.name, row.lines.percent])).toEqual([
      ["packages/app/src/main.ts", 75],
      ["packages/core/src/index.ts", 84.62],
    ]);
  });

  it("prints the totals, the per-target table and the report path as text", async () => {
    const result = await capture(["coverage"], { script: [ok(WEB)] });
    const text = result.out.join("\n");
    expect(text).toContain("report:        coverage/coverage-summary.json  (istanbul-summary)");
    expect(text).toContain("total:         lines 82.35% (14/17)   branches 75.00% (3/4)");
    expect(text).toContain("targets:");
    expect(text).toMatch(/^ {2}lines\s+branches\s+target$/m);
    expect(text).toMatch(/^ {2}84\.62% \(11\/13\)\s+75\.00% \(3\/4\)\s+packages\/core\/src\/index\.ts$/m);
  });

  it("prints the executor's own report first, exactly as every other verb does", async () => {
    const result = await capture(["coverage"], { script: [ok(WEB)] });
    // The run half, unchanged: the same labels `nen shu build` prints.
    expect(result.out[0]).toBe("lane:          web  (nextjs)");
    expect(result.out.some((line): boolean => line.startsWith(`ran:           ${WEB}`))).toBe(true);
    expect(result.out.some((line): boolean => line.startsWith("artifacts:     coverage/coverage-summary.json"))).toBe(
      true,
    );
    // ...and the coverage half after it, in the same label column. A block
    // indented differently reads as a different program's output.
    const labelColumn = (line: string): number => line.indexOf(line.trim().split(/\s{2,}/)[1] ?? "");
    const lane = result.out.find((line): boolean => line.startsWith("lane:"));
    const report = result.out.find((line): boolean => line.startsWith("report:"));
    expect(labelColumn(report ?? "")).toBe(labelColumn(lane ?? ""));
  });

  it("puts the executor's report on STDERR under --json, so stdout is one document", async () => {
    const result = await capture(["coverage", "--json"], { script: [ok(WEB)] });
    expect(JSON.parse(result.out.join("\n"))).toHaveProperty("contract", COVERAGE_CONTRACT);
    expect(result.err.some((line): boolean => line.startsWith("lane:          web"))).toBe(true);
    expect(result.err.some((line): boolean => line.startsWith(`ran:           ${WEB}`))).toBe(true);
    // Nothing on stdout but the document -- not a stray label, not a table.
    expect(result.out.filter((line): boolean => line.startsWith("lane:"))).toEqual([]);
  });
});

// ── the document ────────────────────────────────────────────────────────────

describe("the --json document", () => {
  it("carries its ten keys, in order", async () => {
    const result = await capture(["coverage", "--threshold", "80", "--json"], { script: [ok(WEB)] });
    expect(Object.keys(JSON.parse(result.out.join("\n")) as object)).toEqual([
      "contract",
      "lane",
      "stack",
      "total",
      "targets",
      "threshold",
      "report",
      "exitCode",
      "touched",
      "ladder",
    ]);
  });

  it("'touched' and 'ladder' are null without --touched", async () => {
    const parsed = document(await capture(["coverage", "--json"], { script: [ok(WEB)] }));
    expect(parsed.touched).toBeNull();
    expect(parsed.ladder).toBeNull();
  });

  it("orders the keys inside a measure and a row too", async () => {
    const raw = JSON.parse(
      (await capture(["coverage", "--json"], { script: [ok(WEB)] })).out.join("\n"),
    ) as Record<string, Record<string, object>>;
    expect(Object.keys(raw["total"] ?? {})).toEqual(["lines", "branches"]);
    expect(Object.keys((raw["total"]?.["lines"] ?? {}) as object)).toEqual(["covered", "total", "percent"]);
    const rows = raw["targets"] as unknown as readonly object[];
    expect(Object.keys(rows[0] ?? {})).toEqual(["name", "lines"]);
    expect(Object.keys(rows[1] ?? {})).toEqual(["name", "lines", "branches"]);
  });

  it("names the contract, and the executor names the same one for this verb", () => {
    // The string is restated in ./coverage/report.js rather than imported,
    // because importing ./run.js would put the subprocess seam on the import
    // path of every parser. This is the pin that keeps the two spellings equal.
    expect(COVERAGE_CONTRACT).toBe("nen.shu.coverage/v0.1");
    expect(contractName("coverage")).toBe(COVERAGE_CONTRACT);
  });

  it("says which lane and stack answered", async () => {
    const parsed = document(await capture(["coverage", "--lane", "web", "--json"], { script: [ok(WEB)] }));
    expect([parsed.lane, parsed.stack]).toEqual(["web", "nextjs"]);
  });
});

// ── the threshold ───────────────────────────────────────────────────────────

describe("--threshold reports and never gates", () => {
  it("met: the number cleared the bar, and the exit code is the run's", async () => {
    const result = await capture(["coverage", "--threshold", "80", "--json"], { script: [ok(WEB)] });
    expect(document(result).threshold).toEqual({ value: 80, met: true });
    expect(result.code).toBe(0);
  });

  it("NOT met: still exit 0 -- THE MUTANT. A threshold that fails the run is red here", async () => {
    const result = await capture(["coverage", "--threshold", "95", "--json"], { script: [ok(WEB)] });
    expect(document(result).threshold).toEqual({ value: 95, met: false });
    // nen never decides whether a number is good enough (zheref/nen#91, v3 q16):
    // the tool exited 0, so nen exits 0, whatever the bar says.
    expect(result.code).toBe(0);
  });

  it("met exactly at the bar", async () => {
    const result = await capture(["coverage", "--threshold", "82.35", "--json"], { script: [ok(WEB)] });
    expect(document(result).threshold).toEqual({ value: 82.35, met: true });
  });

  it("absent: the key is null rather than a bar nobody asked for", async () => {
    expect(document(await capture(["coverage", "--json"], { script: [ok(WEB)] })).threshold).toBeNull();
  });

  it("null when there is no percentage to compare it with", async () => {
    const result = await capture(["coverage", "--dry-run", "--threshold", "80", "--json"]);
    expect(document(result).threshold).toEqual({ value: 80, met: null });
  });

  it("prints the verdict and the reason it is not a gate", async () => {
    const result = await capture(["coverage", "--threshold", "95"], { script: [ok(WEB)] });
    expect(result.out.join("\n")).toContain("threshold:     95% -- NOT met.");
    expect(result.out.join("\n")).toMatch(/REPORTED and never enforced/);
    expect(result.code).toBe(0);
  });

  it("compares the COUNTS, not the percentage the table prints", () => {
    // THE FAIL-OPEN MUTANT. 19999 of 25000 lines is 79.996%, which rounds to
    // the 80.00 the table shows -- so a comparison against `percent` reports
    // `met: true` for a project UNDER the bar, in the one direction a
    // pipeline gating on this field cannot survive. One line more and it is
    // genuinely met; the two cases differ by a single line and must differ in
    // the answer.
    const under = measure(counts(19999, 25000), null);
    const exactly = measure(counts(20000, 25000), null);
    expect(under.lines.percent).toBe(80);
    expect(thresholdMet(under, 80)).toBe(false);
    expect(exactly.lines.percent).toBe(80);
    expect(thresholdMet(exactly, 80)).toBe(true);
    // The same shape at the other end: 999999/1000000 is not 100%.
    expect(thresholdMet(measure(counts(999999, 1000000), null), 100)).toBe(false);
    expect(thresholdMet(measure(counts(1000000, 1000000), null), 100)).toBe(true);
    // And nothing to compare stays null rather than becoming a verdict.
    expect(thresholdMet(null, 80)).toBeNull();
    expect(thresholdMet(measure(counts(0, 0), null), 0)).toBeNull();
  });

  it("refuses a value it cannot read, before anything is spawned", async () => {
    // The last two are spelled with `=` because ../cli/args.ts refuses a
    // separate value that begins with `-` before this verb ever sees it -- also
    // exit 2, and its own test's subject rather than this one's.
    for (const value of ["high", "", "101", "=-1", "=1e3"]) {
      const argv = value.startsWith("=") ? [`--threshold${value}`] : ["--threshold", value];
      const result = await capture(["coverage", ...argv]);
      expect(result.code, value).toBe(2);
      expect(result.err.join("\n"), value).toMatch(/is not a percentage between 0 and 100/);
      expect(result.seams.calls).toEqual([]);
    }
  });

  it("is refused on every other verb rather than accepted and ignored", async () => {
    const result = await capture(["build", "--threshold", "80"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/--threshold is not read by 'shu build'/);
  });

  it("parses the flag the same way the verb does", () => {
    expect(parseThreshold(null)).toBeNull();
    expect(parseThreshold("0")).toBe(0);
    expect(parseThreshold("100")).toBe(100);
    expect(parseThreshold(" 82.5 ")).toBe(82.5);
    expect((): unknown => parseThreshold("80%")).toThrow(/not a percentage/);
  });

  it("reads DECIMAL digits and nothing else -- '0x50' is not eighty", () => {
    // `Number` also reads hex, binary, exponent and `Infinity`, so
    // `--threshold 0x50` was silently accepted as 80: a caller who typed
    // something else got a number instead of the sentence that would have told
    // them. Every spelling below is a usage error now.
    for (const raw of ["0x50", "0b1010000", "8e1", "1e2", "+80", ".5", "8 0", "Infinity"]) {
      expect((): unknown => parseThreshold(raw), raw).toThrow(/not a percentage/);
    }
    // Surrounding whitespace is still trimmed rather than refused: a shell that
    // handed over ` 80 ` said 80, and nothing else is ambiguous about it.
    expect(parseThreshold(" 80 ")).toBe(80);
  });
});

// ── the executor's contract, unchanged ──────────────────────────────────────

describe("the executor is the same executor", () => {
  it("--dry-run runs NOTHING and parses NOTHING -- THE STALE-REPORT MUTANT", async () => {
    // The report is on disk. A dry run that read it would report a previous
    // run's numbers for a command it did not execute, which is the most
    // believable wrong answer this verb can give.
    const result = await capture(["coverage", "--dry-run", "--json"]);
    expect(result.code).toBe(0);
    expect(result.seams.calls).toEqual([]);
    const parsed = document(result);
    expect(parsed.total).toBeNull();
    expect(parsed.targets).toEqual([]);
    expect(result.out.join("\n")).not.toContain("82.35");
    expect(result.out.join("\n")).not.toContain("14");
  });

  it("still says which report the real run WOULD parse", async () => {
    const parsed = document(await capture(["coverage", "--dry-run", "--json"]));
    expect(parsed.report).toEqual({ format: "istanbul-summary", path: "coverage/coverage-summary.json" });
    expect(parsed.exitCode).toBe(0);
  });

  it("prints the argv it would run, on stderr under --json", async () => {
    const result = await capture(["coverage", "--dry-run", "--json"]);
    expect(result.err.some((line): boolean => line === `would run:     ${WEB}`)).toBe(true);
  });

  it("tells a dry run from a real one with no dryRun boolean", async () => {
    // exitCode 0 with a null total is produced by nothing else: a successful
    // run whose report could not be read exits 1.
    const dry = document(await capture(["coverage", "--dry-run", "--json"]));
    expect([dry.exitCode, dry.total]).toEqual([0, null]);
    const wet = document(await capture(["coverage", "--json"], { script: [ok(WEB)] }));
    expect(wet.exitCode).toBe(0);
    expect(wet.total).not.toBeNull();
  });

  it("refuses an unknown lane at 2, before anything runs", async () => {
    const result = await capture(["coverage", "--lane", "nope"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/--lane 'nope' is not a lane this repository declares/);
    expect(result.seams.calls).toEqual([]);
  });

  it("refuses a lane that declares no coverage at 4, in the declaration's words", async () => {
    const repo = shuRepoWithout();
    try {
      const result = await capture(["coverage"], { repo });
      expect(result.code).toBe(4);
      expect(result.err.join("\n")).toMatch(/declares no 'coverage'/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("exits 1 when the tool fails, and parses nothing", async () => {
    const result = await capture(["coverage", "--json"], {
      script: [{ match: WEB, result: { code: 3 } }],
    });
    expect(result.code).toBe(1);
    const parsed = document(result);
    // A REPORT FROM A RUN THAT FAILED MAY BE A PREVIOUS RUN'S, and nen cannot
    // tell by looking. The file is right there and is not read.
    expect(parsed.total).toBeNull();
    expect(parsed.exitCode).toBe(1);
    expect(result.out.join("\n")).not.toContain("82.35");
  });

  it("exits 5 when the tool could not be started at all -- AND STILL PRINTS THE REPORT", async () => {
    // ../run.ts hands the report to the sink and then THROWS on this path, so
    // the verb that captures the report is the one that could lose it -- on
    // the one path where the argv that failed is what the reader needs. `nen
    // shu build` prints nine lines and a refusal here; so does this.
    const result = await capture(["coverage"], {
      script: [{ match: WEB, result: { spawnFailed: true, code: -1 } }],
    });
    expect(result.code).toBe(5);
    const text = result.out.join("\n");
    expect(text).toContain("lane:          web  (nextjs)");
    expect(text).toContain(`ran:           ${WEB}  -- did not start`);
    expect(text).toContain("report:        coverage/coverage-summary.json  (istanbul-summary)");
    expect(text).toContain("(nothing parsed -- the run did not succeed");
    // The refusal itself still propagates, in ../command.ts's words.
    expect(result.err.join("\n")).toMatch(/could not be started: 'pnpm'/);
    // And nothing was parsed: the report is on disk and this run did not write it.
    expect(text).not.toContain("82.35");
  });

  it("keeps stdout to ONE document on the exit-5 path under --json", async () => {
    // The same rule as every other path, on the one that throws: `nen shu
    // coverage --json | jq .` reads a document whatever happened, and the
    // executor's own report is beside it on stderr.
    const result = await capture(["coverage", "--json"], {
      script: [{ match: WEB, result: { spawnFailed: true, code: -1 } }],
    });
    expect(result.code).toBe(5);
    const parsed = document(result);
    expect(parsed.exitCode).toBe(5);
    expect(parsed.total).toBeNull();
    expect(parsed.report).toEqual({
      format: "istanbul-summary",
      path: "coverage/coverage-summary.json",
    });
    expect(result.err.some((line): boolean => line.startsWith("lane:          web"))).toBe(true);
    expect(result.out.filter((line): boolean => line.startsWith("lane:"))).toEqual([]);
  });

  it("keeps the precondition table where a human can read it", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      preconditions: { only: [{ kind: "path", value: "not-here", why: "deliberately absent" }] },
      verbs: { only: { coverage: { exe: "x", argv: ["y"] } } },
    });
    try {
      const result = await capture(["coverage"], { repo });
      expect(result.code).toBe(2);
      expect(result.out.join("\n")).toMatch(/FAIL {2}path not-here -- not present/);
      expect(result.seams.calls).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// ── no report to parse ──────────────────────────────────────────────────────

describe("a run with no report to parse", () => {
  it("exits 1 naming the field to declare, and quotes the pack's advisory", async () => {
    const result = await capture(["coverage", "--lane", "core", "--json"], { script: [ok(CORE)] });
    expect(result.code).toBe(1);
    const parsed = document(result);
    expect(parsed.report).toBeNull();
    expect(parsed.total).toBeNull();
    expect(parsed.exitCode).toBe(1);
    const message = result.err.join("\n");
    expect(message).toMatch(/declares no artifacts at all/);
    expect(message).toMatch(/project\.verbs\.core\.coverage\.artifacts/);
    // The advisory is the PACK's sentence, and it says nen did not look there.
    expect(message).toContain("coverage/lcov.info");
    expect(message).toMatch(/ADVISORY, and nen did not look there/);
  });

  it("lists the formats it reads when the declared artifact is not one", async () => {
    const result = await capture(["coverage", "--lane", "native"], {
      script: [ok("placeholder-build-tool test -enableCodeCoverage YES")],
    });
    expect(result.code).toBe(1);
    const message = result.err.join("\n");
    expect(message).toMatch(/recognises none of them as a coverage report: coverage\/notes\.md/);
    expect(message).toMatch(/istanbul-summary/);
    expect(message).toMatch(/lcov/);
    // xcode-ios has no conventional location, and the pack says why rather
    // than inventing one.
    expect(message).toMatch(/records no conventional report location for 'xcode-ios'/);
  });

  it("exits 1 naming the path when the declared report is not there", async () => {
    const result = await capture(["coverage", "--lane", "gone", "--json"], { script: [ok(GONE)] });
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toMatch(/no coverage report at coverage\/gone\/coverage-summary\.json/);
    // The document still names the report it went looking for, so a machine
    // reader can tell "no artifact declared" from "the artifact is missing".
    expect(document(result).report).toEqual({
      format: "istanbul-summary",
      path: "coverage/gone/coverage-summary.json",
    });
  });

  it("says WHICH of the four things left it with nothing to parse", async () => {
    // One null total, four causes. A machine reader has `exitCode` and
    // `report` to tell them apart; a human gets the sentence.
    const cases: readonly (readonly [Captured, string])[] = [
      [await capture(["coverage", "--dry-run"]), "this was a dry run"],
      [
        await capture(["coverage"], { script: [{ match: WEB, result: { code: 3 } }] }),
        "the run did not succeed",
      ],
      [
        await capture(["coverage", "--lane", "core"], { script: [ok(CORE)] }),
        "the run succeeded and this lane declares no report nen reads",
      ],
      [
        await capture(["coverage", "--lane", "gone"], { script: [ok(GONE)] }),
        "the run succeeded and its report could not be read",
      ],
    ];
    for (const [result, why] of cases) {
      expect(result.out.join("\n"), why).toContain(`(nothing parsed -- ${why}`);
    }
  });

  it("says so on a dry run too, without failing the dry run", async () => {
    const result = await capture(["coverage", "--lane", "core", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.err.join("\n")).toMatch(/declares no artifacts at all/);
  });
});

// ── row names are not somebody's home directory ─────────────────────────────

describe("a row name inside the repository is reported relative to it", () => {
  it("relativises an absolute key the reporter wrote, on both separator shapes", () => {
    // nyc and vitest's json-summary write ABSOLUTE keys, so a --json document
    // or a pasted table carries the username and directory layout of whoever
    // ran it -- the same class of leak ./run.ts refuses for a declaration's env
    // VALUES. Both shapes are stated here rather than only this platform's,
    // because a report read on a mac was often written on a CI runner.
    expect(relativiseName("/w/repo", "/w/repo/src/a.ts")).toBe("src/a.ts");
    expect(relativiseName("C:\\Users\\u\\repo", "C:\\Users\\u\\repo\\src\\a.ts")).toBe("src/a.ts");
    // Mixed separators, which is what a POSIX-written path read on win32 is.
    expect(relativiseName("C:\\Users\\u\\repo", "C:/Users/u/repo/src/a.ts")).toBe("src/a.ts");
    // A trailing separator on the root changes nothing.
    expect(relativiseName("/w/repo/", "/w/repo/src/a.ts")).toBe("src/a.ts");
  });

  it("leaves a name that is not inside the repository exactly as written", () => {
    // nen reports what a report states. A row genuinely outside the tree is a
    // fact about the run, not a string to rewrite into a relative path that
    // would resolve somewhere else entirely.
    expect(relativiseName("/w/repo", "/w/other/src/a.ts")).toBe("/w/other/src/a.ts");
    expect(relativiseName("/w/repo", "src/a.ts")).toBe("src/a.ts");
    // A PREFIX IS NOT A PATH BOUNDARY: `/w/repo-2` starts with `/w/repo`.
    expect(relativiseName("/w/repo", "/w/repo-2/src/a.ts")).toBe("/w/repo-2/src/a.ts");
    // And the root itself is left alone rather than becoming an empty name.
    expect(relativiseName("/w/repo", "/w/repo")).toBe("/w/repo");
  });

  it("does it end to end, on a report whose keys are this run's own root", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["coverage-summary.json"] } } },
    });
    try {
      // The keys are absolute BECAUSE the fixture is written at run time: no
      // committed file can name a temporary directory, which is exactly why no
      // committed fixture had caught this.
      writeFileSync(
        join(repo, "coverage-summary.json"),
        JSON.stringify({
          total: { lines: { total: 4, covered: 3 } },
          [join(repo, "src", "a.ts")]: { lines: { total: 4, covered: 3 } },
        }),
      );
      const result = await capture(["coverage", "--json"], { repo, script: [ok("x y")] });
      expect(result.code).toBe(0);
      const rows = document(result).targets.map((row): string => row.name);
      expect(rows).toEqual([["src", "a.ts"].join("/")]);
      // The point of the exercise: the temporary root is nowhere in the output.
      expect(result.out.join("\n")).not.toContain(repo);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// ── a declaration written to the design that was published ──────────────────

describe("a 'report' key the shipped verb does not read is NAMED", () => {
  it("says so, with the pointer and the field that replaced it", async () => {
    // ../schema/fixtures/shu-repo declares `coverage.report` -- zheref/nen#91's
    // v4 §2.10 field -- and no `artifacts`. The schema preserves an unknown key
    // rather than refusing it, so without this the refusal told somebody
    // looking straight at their declared path that they had "declared no
    // artifacts at all".
    const result = await capture(["coverage"], {
      repo: SHU_REPO,
      env: { PLACEHOLDER_LANE_TOKEN: "a value no output may carry" },
      script: [
        ok("pnpm --filter @placeholder/core test:coverage"),
        ok("pnpm --filter @placeholder/app test:coverage"),
      ],
    });
    expect(result.code).toBe(1);
    const message = result.err.join("\n");
    expect(message).toContain("project.verbs.web.coverage.report");
    expect(message).toMatch(/this release does not read/);
    expect(message).toMatch(/reads 'artifacts' instead/);
    expect(message).toContain("project.verbs.web.coverage.artifacts");
  });

  it("says nothing about it on a lane that simply declared nothing", async () => {
    // The sentence is about a key that IS there. A lane with neither field gets
    // the plain refusal, or every reader learns to skip a paragraph.
    const result = await capture(["coverage", "--lane", "core"], { script: [ok(CORE)] });
    expect(result.err.join("\n")).not.toMatch(/this release does not read/);
  });
});

// ── the catalogue half ──────────────────────────────────────────────────────

describe("the advisory comes from the pack, as data", () => {
  const advisories = coverageAdvisories();

  it("carries one entry per profile the pack ships", () => {
    expect(Object.keys(advisories).sort()).toEqual([...loadProfilesPack().ids].sort());
  });

  it("states a reason for every stack, and a path only where one is conventional", () => {
    for (const [stack, advisory] of Object.entries(advisories)) {
      expect(advisory.why, stack).not.toBe("");
      expect(advisory.source, stack).not.toBe("");
    }
    // Three of the seven have a conventional location (expo's from zheref/nen#502,
    // gatsby's from the zheref/nen#530 Jest recipe); the other four say why they
    // do not, which is the finding rather than a gap in the data.
    const withPath = Object.entries(advisories).filter(([, entry]): boolean => entry.path !== null);
    expect(withPath.map(([stack]): string => stack).sort()).toEqual(["expo", "gatsby", "nextjs"]);
  });

  it("answers for a stack the pack has never heard of", () => {
    expect(advisoryFor(advisories, "invented")).toMatch(/carries no profile for stack 'invented'/);
  });
});

// ── izanami ─────────────────────────────────────────────────────────────────

describe("the automation-policy row is unchanged", () => {
  it("refuses the bare form and admits the dry run, --threshold or not", () => {
    expect(classifyCommand("nen shu coverage --repo /x").classification).toBe("mutating");
    expect(classifyCommand("nen shu coverage --repo /x --threshold 80").classification).toBe("mutating");
    expect(classifyCommand("nen shu coverage --repo /x --dry-run").classification).toBe("read-only");
    expect(classifyCommand("nen shu coverage --repo /x --dry-run --threshold 80").classification).toBe(
      "read-only",
    );
  });

  it("--touched --base does not change the class either way -- THE MUTANT", () => {
    // izanami's coverage row is DRY-run-gated on the exact '--dry-run' token
    // alone; a flag pair this verb ADDED must not become a second way to
    // certify the bare (writing) form read-only, and must not make the
    // explicit --dry-run form stop being certified either.
    expect(classifyCommand("nen shu coverage --repo /x --touched --base main").classification).toBe(
      "mutating",
    );
    expect(
      classifyCommand("nen shu coverage --repo /x --touched --base main --dry-run").classification,
    ).toBe("read-only");
  });

  it("says why the bare form is never certified", () => {
    expect(classifyCommand("nen shu coverage").reason).toMatch(/writes its report tree by definition/);
  });
});

// ── --touched --base <ref> ──────────────────────────────────────────────────

describe("--touched --base <ref>", () => {
  const diff = (base: string): string => `git -c core.quotePath=false diff --name-only -z ${base}...HEAD`;

  it("--touched requires --base, refused at 2 before anything runs", async () => {
    const result = await capture(["coverage", "--touched"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/--touched requires --base/);
    expect(result.seams.calls).toEqual([]);
  });

  it("--base is refused without --touched, before anything runs", async () => {
    const result = await capture(["coverage", "--base", "main"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(/--base is read only with --touched/);
    expect(result.seams.calls).toEqual([]);
  });

  it("both are refused on every other verb rather than accepted and ignored", async () => {
    const touched = await capture(["build", "--touched"]);
    expect(touched.code).toBe(2);
    expect(touched.err.join("\n")).toMatch(/--touched is not read by 'shu build'/);
    const base = await capture(["build", "--base", "main"]);
    expect(base.code).toBe(2);
    expect(base.err.join("\n")).toMatch(/--base is not read by 'shu build'/);
  });

  it("runs git diff AFTER the coverage tool, against the repository root", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main"], {
      script: [ok(WEB), { match: diff("main"), result: { code: 0, stdout: "" } }],
    });
    expect(result.code).toBe(0);
    // The base is checked FIRST, then the capture fingerprint's HEAD read,
    // then the tool, then the diff -- never the diff before the tool.
    expect(result.seams.calls.map((call): string => [call.command, ...call.args].join(" "))).toEqual([
      baseCheck("main"),
      HEAD_READ,
      WEB,
      diff("main"),
    ]);
    expect(result.seams.calls[3]?.cwd).toBe(SHU_COVERAGE_REPO);
  });

  it("filters targets to the touched set, file grain, exact-path match", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      script: [
        ok(WEB),
        { match: diff("main"), result: { code: 0, stdout: "packages/core/src/index.ts\0README.md\0" } },
      ],
    });
    expect(result.code).toBe(0);
    const parsed = document(result);
    expect(parsed.targets.map((row): string => row.name)).toEqual(["packages/core/src/index.ts"]);
    expect(parsed.touched).toEqual({
      base: "main",
      files: ["packages/core/src/index.ts", "README.md"],
      matched: ["packages/core/src/index.ts"],
      unmatched: ["README.md"],
      exclusions: { declared: false, patterns: [], excluded: [], unmatchedPatterns: [] },
      // The committed fixture is the SINGLE-PACKAGE shape (zheref/nen#236
      // acceptance 6): artifact under `coverage/`, lane cwd `.`, so every
      // candidate root is the repository root and the rows are untouched.
      artifacts: [
        {
          path: "coverage/coverage-summary.json",
          format: "istanbul-summary",
          root: ".",
          basis: "artifact",
          rows: 2,
          onDisk: 0,
          error: null,
        },
      ],
    });
  });

  it("matches a path whose OWN NAME carries spaces -- git's line is data, not a message", async () => {
    // `git diff --name-only` prints a path with its spaces intact, and a
    // trimmed copy of ' odd .ts' matches no row: the one touched file would be
    // reported unmatched with nothing to say why. ../seam/lines.ts's rawLines
    // exists for exactly this, and this test is what keeps it here.
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["coverage-summary.json"] } } },
    });
    writeFileSync(
      join(repo, "coverage-summary.json"),
      JSON.stringify({
        total: { lines: { total: 4, covered: 4 } },
        "src/ odd .ts": { lines: { total: 4, covered: 4 } },
      }),
    );
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "src/ odd .ts\0" } }],
      });
      const parsed = document(result);
      expect(parsed.touched?.files).toEqual(["src/ odd .ts"]);
      expect(parsed.touched?.matched).toEqual(["src/ odd .ts"]);
      expect(parsed.touched?.unmatched).toEqual([]);
      expect(parsed.targets.map((row): string => row.name)).toEqual(["src/ odd .ts"]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("adds 'met' per row when --threshold is given, against that row's own counts", async () => {
    const result = await capture(
      ["coverage", "--touched", "--base", "main", "--threshold", "80", "--json"],
      {
        script: [
          ok(WEB),
          {
            match: diff("main"),
            result: { code: 0, stdout: "packages/core/src/index.ts\0packages/app/src/main.ts\0" },
          },
        ],
      },
    );
    expect(result.code).toBe(0);
    const parsed = document(result);
    const byName = new Map(parsed.targets.map((row): [string, boolean | null | undefined] => [row.name, row.met]));
    expect(byName.get("packages/core/src/index.ts")).toBe(true); // 84.62%
    expect(byName.get("packages/app/src/main.ts")).toBe(false); // 75%
    // The AGGREGATE 'threshold.met' is unaffected -- it still compares the
    // WHOLE report's total, never the touched subset.
    expect(parsed.threshold).toEqual({ value: 80, met: true });
  });

  it("no threshold: a row carries no 'met' key at all -- 'band' instead, from the ladder", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      script: [ok(WEB), { match: diff("main"), result: { code: 0, stdout: "packages/core/src/index.ts\0" } }],
    });
    const raw = JSON.parse(result.out.join("\n")) as { targets: readonly Record<string, unknown>[] };
    // 'met' answers an EXPLICIT --threshold and there was none; 'band' answers
    // the ladder, which -- since the loader's defaults apply to a repository
    // that declares no policy -- is always in force under --touched.
    expect(Object.keys(raw.targets[0] ?? {})).toEqual(["name", "lines", "branches", "band"]);
  });

  it("still never gates: exit 0 even when a touched row misses the bar", async () => {
    const result = await capture(
      ["coverage", "--touched", "--base", "main", "--threshold", "100", "--json"],
      {
        script: [
          ok(WEB),
          { match: diff("main"), result: { code: 0, stdout: "packages/app/src/main.ts\0" } },
        ],
      },
    );
    expect(result.code).toBe(0);
    expect(document(result).targets[0]?.met).toBe(false);
  });

  it("--dry-run still computes the touched set -- nothing to match against yet", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--dry-run", "--json"], {
      script: [{ match: diff("main"), result: { code: 0, stdout: "a.ts\0" } }],
    });
    expect(result.code).toBe(0);
    const parsed = document(result);
    expect(parsed.total).toBeNull();
    expect(parsed.targets).toEqual([]);
    expect(parsed.touched).toEqual({
      base: "main",
      files: ["a.ts"],
      matched: [],
      unmatched: ["a.ts"],
      artifacts: [],
      exclusions: { declared: false, patterns: [], excluded: [], unmatchedPatterns: [] },
    });
    // NOTHING WAS PARSED, so a zero match here is not the unjoined refusal.
  });

  it("a run that failed still reports the touched set as entirely unmatched, and stays exit 1", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      script: [
        { match: WEB, result: { code: 3 } },
        { match: diff("main"), result: { code: 0, stdout: "a.ts\0" } },
      ],
    });
    expect(result.code).toBe(1);
    expect(document(result).touched?.unmatched).toEqual(["a.ts"]);
  });

  it("a base that names no commit is exit 2 BEFORE the tool runs -- not learned after a whole run", async () => {
    const result = await capture(["coverage", "--touched", "--base", "nope", "--json"], {
      script: [{ match: baseCheck("nope"), result: { code: 1 } }],
    });
    expect(result.code).toBe(2);
    expect(result.out).toEqual([]);
    expect(result.err.join("\n")).toMatch(/--base 'nope' does not name a commit/);
    expect(result.seams.calls.map((call): string => [call.command, ...call.args].join(" "))).toEqual([
      baseCheck("nope"),
    ]);
  });

  it("a diff that still fails after the base checked out surfaces as git's own failure, exit 1", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      script: [ok(WEB), { match: diff("main"), result: { code: 128, stderr: "fatal: no merge base" } }],
    });
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toMatch(/diff --name-only -z main\.\.\.HEAD.*exited 128/);
  });

  it.each([["--base=--output=x"], ["--base=-x"]])(
    "%s is refused at 2 before git sees it -- a base that begins with '-' is an option to git (N5)",
    async (flag) => {
      for (const extra of [[], ["--from-capture"]]) {
        const result = await capture(["coverage", "--touched", flag, ...extra]);
        expect(result.code).toBe(2);
        expect(result.err.join("\n")).toMatch(/begins with '-'/);
        expect(result.seams.calls).toEqual([]);
      }
    },
  );

  it("package grain (a cobertura report naming NO file): a touched file under the package is kept, text says 'BY PACKAGE'", async () => {
    // THE ONE PACKAGE FALLBACK LEFT (zheref/nen#296): its classes state no
    // `filename`, so there is no file to match and the package is the finest
    // grain the report offers. A report that names files is matched by file --
    // see the #296 block below.
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["coverage.cobertura.xml"] } } },
    });
    try {
      writeFileSync(
        join(repo, "coverage.cobertura.xml"),
        '<coverage line-rate="1" lines-covered="4" lines-valid="4"><packages><package name="Placeholder.Core"><classes><class name="C"><lines><line number="1" hits="1"/><line number="2" hits="1"/><line number="3" hits="1"/><line number="4" hits="1"/></lines></class></classes></package></packages></coverage>',
      );
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [
          ok("x y"),
          { match: diff("main"), result: { code: 0, stdout: "src/Placeholder/Core/Store.cs\0" } },
        ],
      });
      expect(result.code).toBe(0);
      const text = result.out.join("\n");
      expect(text).toContain("Placeholder.Core");
      expect(text).toMatch(/matched BY PACKAGE/);
      expect(text).toContain("rows are packages, matched anywhere under a touched path");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("xccov: descends targets[].files[] under --touched, rows are FILES not targets", async () => {
    const repo = withProject({
      lanes: { only: { stack: "xcode-ios", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["xccov-report.json"] } } },
    });
    try {
      writeFileSync(
        join(repo, "xccov-report.json"),
        JSON.stringify({
          coveredLines: 3,
          executableLines: 4,
          targets: [
            {
              name: "Core.framework",
              coveredLines: 3,
              executableLines: 4,
              files: [
                {
                  name: "Store.swift",
                  path: join(repo, "Core", "Store.swift"),
                  coveredLines: 3,
                  executableLines: 4,
                },
              ],
            },
          ],
        }),
      );
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "Core/Store.swift\0" } }],
      });
      expect(result.code).toBe(0);
      const parsed = document(result);
      expect(parsed.targets.map((row): string => row.name)).toEqual(["Core/Store.swift"]);
      expect(parsed.touched?.matched).toEqual(["Core/Store.swift"]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// ── zheref/nen#296: a Cobertura report is matched by FILE ────────────────────
//
// Each class names the file it came from, and `--touched` asks about files. The
// report here is coverlet-shaped: backslash filenames, a space in a directory
// name, one file written as two <class> entries that repeat a line, and a
// <source> that is this repository's own root (spelled with backslashes).

describe("--touched reads a Cobertura report by FILE (zheref/nen#296)", () => {
  const diff = (base: string): string => `git -c core.quotePath=false diff --name-only -z ${base}...HEAD`;
  const REPORT = "TestResults/core.cobertura.xml";

  function coberturaRepo(): string {
    return withProject({
      lanes: { core: { stack: "dotnet-winui", cwd: "." } },
      defaultLane: "core",
      verbs: { core: { coverage: { exe: "x", argv: ["y"], artifacts: [REPORT] } } },
    });
  }

  function writeTree(repo: string, files: readonly string[]): void {
    for (const file of files) {
      mkdirSync(join(repo, file, ".."), { recursive: true });
      writeFileSync(join(repo, file), "namespace Placeholder;\n");
    }
  }

  function writeReport(repo: string, xml: string): void {
    mkdirSync(join(repo, "TestResults"), { recursive: true });
    writeFileSync(join(repo, REPORT), xml);
  }

  const line = (number: number, hits: number, condition?: string): string =>
    `<line number="${number}" hits="${hits}"${condition === undefined ? "" : ` branch="true" condition-coverage="${condition}"`}/>`;

  it("two touched files in ONE package: a row each, banded separately, the test file unmatched", async () => {
    const repo = coberturaRepo();
    try {
      writeTree(repo, ["Core/Models/Order.cs", "Core/Models/Status.cs", "Core/View Models/OrderVm.cs"]);
      const source = `${repo.replace(/\//g, "\\")}\\`;
      writeReport(
        repo,
        `<coverage line-rate="0.7" lines-covered="14" lines-valid="20" branches-covered="3" branches-valid="6"><sources><source>${source}</source></sources><packages><package name="Core"><classes>` +
          // Order.cs as two entries: 10 distinct lines, 7 covered (line 16 only
          // in the closure), and line 14's fuller condition figure (2/2).
          `<class name="Core.Models.Order" filename="Core\\Models\\Order.cs"><lines>${line(10, 1)}${line(11, 1)}${line(12, 1, "50% (1/2)")}${line(13, 1)}${line(14, 1, "50% (1/2)")}${line(15, 1)}${line(16, 0)}${line(17, 0)}${line(18, 0)}${line(19, 0)}</lines></class>` +
          `<class name="Core.Models.Order/&lt;&gt;c__DisplayClass0_0" filename="Core\\Models\\Order.cs"><lines>${line(14, 2, "100% (2/2)")}${line(16, 3)}</lines></class>` +
          `<class name="Core.Models.Status" filename="Core\\Models\\Status.cs"><lines>${line(5, 1)}${line(6, 1)}${line(7, 1)}${line(8, 1)}</lines></class>` +
          `<class name="Core.ViewModels.OrderVm" filename="Core\\View Models\\OrderVm.cs"><lines>${line(20, 1)}${line(21, 1)}${line(22, 1)}${line(23, 1)}${line(24, 0)}</lines></class>` +
          `</classes></package></packages></coverage>`,
      );
      const touched = "Core/Models/Order.cs\0Core/Models/Status.cs\0Core/View Models/OrderVm.cs\0Core.Tests/OrderTests.cs\0";
      const json = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: touched } }],
      });
      expect(json.code).toBe(0);
      const parsed = document(json);
      expect(parsed.targets.map((row) => [row.name, row.lines.percent, row.band])).toEqual([
        ["Core/Models/Order.cs", 70, "under-minimum"],
        ["Core/Models/Status.cs", 100, "ideal"],
        ["Core/View Models/OrderVm.cs", 80, "minimum"],
      ]);
      // Never the package: no row named after it, and none carrying its sum.
      expect(parsed.targets.some((row) => row.name === "Core")).toBe(false);
      expect(parsed.touched?.matched).toEqual(["Core/Models/Order.cs", "Core/Models/Status.cs", "Core/View Models/OrderVm.cs"]);
      expect(parsed.touched?.unmatched).toEqual(["Core.Tests/OrderTests.cs"]);
      expect(parsed.touched?.artifacts).toEqual([
        { path: REPORT, format: "cobertura", root: ".", basis: "source", rows: 3, onDisk: 3, error: null, unresolved: [] },
      ]);
      // A plain run's total is still the writer's own.
      expect(parsed.total?.lines).toEqual({ covered: 14, total: 20, percent: 70 });

      const text = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: touched } }],
      });
      const out = text.out.join("\n");
      expect(out).toMatch(/^ {2}70\.00% \(7\/10\)\s+75\.00% \(3\/4\)\s+under-minimum\s+Core\/Models\/Order\.cs$/m);
      expect(out).toContain(`from: ${REPORT} (cobertura) -- 3 rows, root . [source], 3 on disk`);
      expect(out).not.toMatch(/BY PACKAGE/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a class filename that resolves NOWHERE is unmatched -- never credited to its package -- and nothing joined is exit 6", async () => {
    const repo = coberturaRepo();
    try {
      // The file IS in this tree, and the package `Core` sits in its path: the
      // package fallback would have matched it. But the report names it by a
      // CI runner's absolute path, which is no path here.
      writeTree(repo, ["Core/Store.cs"]);
      writeReport(
        repo,
        `<coverage line-rate="1" lines-covered="1" lines-valid="1"><sources><source>D:\\agent\\_work\\1\\s\\</source></sources><packages><package name="Core"><classes><class name="Core.Store" filename="D:\\agent\\_work\\1\\s\\Core\\Store.cs"><lines>${line(1, 1)}</lines></class></classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "Core/Store.cs\0" } }],
      });
      expect(result.code).toBe(6);
      const out = result.out.join("\n");
      expect(out).toContain("targets:       (no touched file matched a report row)");
      expect(out).toContain(`from: ${REPORT} (cobertura) -- 1 row, root . [lane-cwd], 0 on disk, 1 unresolved (never matched)`);
      expect(out).toContain("    unresolved: D:/agent/_work/1/s/Core/Store.cs -- is an absolute path outside this repository");
      expect(out).toContain("unmatched: Core/Store.cs");
      expect(out).not.toMatch(/BY PACKAGE/);
      const err = result.err.join("\n");
      expect(err).toContain("plus 1 file name a report stated that resolved to no file in this tree, never matched");
      expect(err).toContain("SEEN in the report rows: 'D:/agent/_work/1/s/Core/Store.cs'");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a dry run carries no 'BY PACKAGE' note for cobertura -- its bytes decide, and none were read", async () => {
    const repo = coberturaRepo();
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--dry-run"], {
        repo,
        script: [{ match: diff("main"), result: { code: 0, stdout: "Core/Store.cs\0" } }],
      });
      expect(result.code).toBe(0);
      const out = result.out.join("\n");
      expect(out).toMatch(/^touched: +base main: 1 file \(0 matched, 1 unmatched\)$/m);
      expect(out).not.toMatch(/BY PACKAGE/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a line stating more conditions covered than it has is the report's error, exit 1 -- never the package row instead", async () => {
    const repo = coberturaRepo();
    try {
      writeTree(repo, ["Core/A.cs", "Core/B.cs"]);
      // The PACKAGE row adds up (5 of 6), so the plain parse accepts the file;
      // the per-file view is where a.cs's 5-of-2 is impossible.
      writeReport(
        repo,
        `<coverage line-rate="1" lines-covered="2" lines-valid="2" branches-covered="5" branches-valid="6"><packages><package name="Core"><classes>` +
          `<class name="A" filename="Core\\A.cs"><lines>${line(1, 1, "250% (5/2)")}</lines></class>` +
          `<class name="B" filename="Core\\B.cs"><lines>${line(1, 1, "0% (0/4)")}</lines></class>` +
          `</classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "Core/A.cs\0" } }],
      });
      expect(result.code).toBe(1);
      const parsed = document(result);
      expect(parsed.targets).toEqual([]);
      expect(parsed.touched?.unmatched).toEqual(["Core/A.cs"]);
      expect(parsed.touched?.artifacts?.[0]).toMatchObject({ path: REPORT, root: null, rows: 0 });
      expect(parsed.touched?.artifacts?.[0]?.error).toMatch(
        /^TestResults\/core\.cobertura\.xml: Core\/A\.cs, line 1: states 5 of 2 conditions covered/,
      );
      expect(result.err.join("\n")).toContain("TestResults/core.cobertura.xml: Core/A.cs, line 1: states 5 of 2 conditions covered");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review F1: a name under TWO stated roots is ambiguous -- unmatched with both paths named, never the first root's file", async () => {
    const repo = coberturaRepo();
    try {
      writeTree(repo, ["pkgA/utils.py", "pkgB/utils.py", "pkgA/other.py"]);
      // coverage.py's shape: one <source> per package, every top-level file in
      // package ".", and pkgA's utils.py at 0 of 2 beside pkgB's at 2 of 2.
      writeReport(
        repo,
        `<coverage line-rate="0.66" lines-covered="4" lines-valid="6"><sources><source>${repo}/pkgA</source><source>${repo}/pkgB</source></sources><packages><package name="."><classes>` +
          `<class name="utils.py" filename="utils.py"><lines>${line(1, 0)}${line(2, 0)}</lines></class>` +
          `<class name="utils.py" filename="utils.py"><lines>${line(1, 3)}${line(2, 3)}</lines></class>` +
          `<class name="other.py" filename="other.py"><lines>${line(1, 1)}${line(2, 1)}</lines></class>` +
          `</classes></package></packages></coverage>`,
      );
      const touched = "pkgA/utils.py\0pkgB/utils.py\0pkgA/other.py\0";
      const json = await capture(["coverage", "--touched", "--base", "main", "--threshold", "80", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: touched } }],
      });
      expect(json.code).toBe(0);
      const parsed = document(json);
      // The 0% file is NOT reported at 100%: neither utils.py is a row.
      expect(parsed.targets.map((row) => [row.name, row.lines.percent, row.met])).toEqual([["pkgA/other.py", 100, true]]);
      expect(parsed.touched?.unmatched).toEqual(["pkgA/utils.py", "pkgB/utils.py"]);
      expect(parsed.touched?.artifacts?.[0]).toMatchObject({ rows: 2, onDisk: 1, error: null });
      const reason = (parsed.touched?.artifacts?.[0] as { unresolved?: readonly { name: string; reason: string }[] })
        .unresolved;
      expect(reason).toEqual([
        {
          name: "utils.py",
          reason:
            "is ambiguous: it exists as 'pkgA/utils.py' and 'pkgB/utils.py', under different roots the report states, and nothing in the report says which of them these lines measured",
        },
      ]);

      const text = await capture(["coverage", "--touched", "--base", "main", "--threshold", "80"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: touched } }],
      });
      expect(text.out.join("\n")).toContain("    unresolved: utils.py -- is ambiguous: it exists as 'pkgA/utils.py' and 'pkgB/utils.py'");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review F2: a SYMLINKED --repo still anchors a <source> the tool wrote through the real path", async () => {
    const repo = coberturaRepo();
    const link = join(mkdtempSync(join(tmpdir(), "nen-shu-coverage-link-")), "checkout");
    try {
      writeTree(repo, ["Core/Order.cs"]);
      // The tool ran inside the checkout and wrote what `getcwd` returned --
      // the REAL path, not the symlink nen is about to be handed.
      const real = realpathSync.native(repo);
      writeReport(
        repo,
        `<coverage line-rate="1" lines-covered="1" lines-valid="1"><sources><source>${real}</source></sources><packages><package name="Core"><classes><class name="Core.Order" filename="Core\\Order.cs"><lines>${line(1, 1)}</lines></class></classes></package></packages></coverage>`,
      );
      symlinkSync(repo, link, "junction");
      expect(repoRootSpellings(link)).toEqual([link, real]);
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo: link,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "Core/Order.cs\0" } }],
      });
      expect(result.code).toBe(0);
      const parsed = document(result);
      expect(parsed.targets.map((row) => row.name)).toEqual(["Core/Order.cs"]);
      expect(parsed.touched?.artifacts?.[0]).toMatchObject({ root: ".", basis: "source", onDisk: 1 });
    } finally {
      rmSync(join(link, ".."), { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review F3: a report spelling in another letter case is reported under the ON-DISK spelling where the filesystem folds case", async () => {
    const repo = coberturaRepo();
    try {
      writeTree(repo, ["Core/Models/Order.cs"]);
      writeReport(
        repo,
        `<coverage line-rate="1" lines-covered="1" lines-valid="1"><packages><package name="Core"><classes><class name="Core.Order" filename="core\\models\\order.cs"><lines>${line(1, 1)}</lines></class></classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "Core/Models/Order.cs\0" } }],
      });
      const parsed = document(result);
      if (existsSync(join(repo, "CORE", "MODELS", "ORDER.CS"))) {
        // macOS, Windows: the file IS there under the report's spelling, and
        // the row carries the name git uses -- so it matches, and the account
        // agrees with the table.
        expect(result.code).toBe(0);
        expect(parsed.targets.map((row) => row.name)).toEqual(["Core/Models/Order.cs"]);
        expect(parsed.touched?.matched).toEqual(["Core/Models/Order.cs"]);
      } else {
        // Linux: that spelling names no file, and the account says so.
        expect(result.code).toBe(6);
        expect(parsed.touched?.unmatched).toEqual(["Core/Models/Order.cs"]);
        expect(parsed.touched?.artifacts?.[0]).toMatchObject({ onDisk: 0 });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review round 3 (N1): probeF1b -- a <source> OUTSIDE the repo holding the same name makes it ambiguous, never pkgA's 0% at 100%", async () => {
    const repo = coberturaRepo();
    const sitePackages = mkdtempSync(join(tmpdir(), "nen-shu-coverage-site-"));
    try {
      writeTree(repo, ["pkgA/utils.py", "pkgA/other.py"]);
      writeFileSync(join(sitePackages, "utils.py"), "x = 2\n");
      // coverage.py for a package installed non-editable: its <source> is the
      // site-packages directory, outside the checkout, and its utils.py is
      // named exactly like the checkout's. 0 of 2 in pkgA, 2 of 2 outside.
      writeReport(
        repo,
        `<coverage line-rate="0.66" lines-covered="4" lines-valid="6"><sources><source>${repo}/pkgA</source><source>${sitePackages}</source></sources><packages><package name="."><classes>` +
          `<class name="utils.py" filename="utils.py"><lines>${line(1, 0)}${line(2, 0)}</lines></class>` +
          `<class name="utils.py" filename="utils.py"><lines>${line(1, 3)}${line(2, 3)}</lines></class>` +
          `<class name="other.py" filename="other.py"><lines>${line(1, 1)}${line(2, 1)}</lines></class>` +
          `</classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "pkgA/utils.py\0pkgA/other.py\0" } }],
      });
      expect(result.code).toBe(0);
      const parsed = document(result);
      expect(parsed.targets.map((row) => row.name)).toEqual(["pkgA/other.py"]);
      expect(parsed.touched?.unmatched).toEqual(["pkgA/utils.py"]);
      const unresolved = (parsed.touched?.artifacts?.[0] as { unresolved?: readonly { name: string; reason: string }[] })
        .unresolved;
      expect(unresolved?.map((entry) => entry.name)).toEqual(["utils.py"]);
      expect(unresolved?.[0]?.reason).toContain(
        `is ambiguous: it exists as 'pkgA/utils.py' and '${sitePackages.replace(/\\/g, "/")}/utils.py'`,
      );
    } finally {
      rmSync(sitePackages, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review round 3 (N1): the outside <source> is not on THIS machine -- a 2-entry name in a 2-root report is unverifiable", async () => {
    const repo = coberturaRepo();
    try {
      writeTree(repo, ["pkgA/utils.py", "pkgA/other.py"]);
      writeReport(
        repo,
        `<coverage line-rate="0.66" lines-covered="4" lines-valid="6"><sources><source>${repo}/pkgA</source><source>/nonexistent-nen-e12-runner/site-packages</source></sources><packages><package name="."><classes>` +
          `<class name="utils.py" filename="utils.py"><lines>${line(1, 0)}${line(2, 0)}</lines></class>` +
          `<class name="utils.py" filename="utils.py"><lines>${line(1, 3)}${line(2, 3)}</lines></class>` +
          `<class name="other.py" filename="other.py"><lines>${line(1, 1)}${line(2, 1)}</lines></class>` +
          `</classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "pkgA/utils.py\0pkgA/other.py\0" } }],
      });
      expect(result.code).toBe(0);
      const out = result.out.join("\n");
      expect(out).toMatch(/^ {2}100\.00% \(2\/2\)\s+ideal\s+pkgA\/other\.py$/m);
      // No TABLE row for it (a row starts with its percentage).
      expect(out).not.toMatch(/^ {2}[\d.]+% .*pkgA\/utils\.py$/m);
      expect(out).toContain(
        "    unresolved: utils.py -- cannot be verified: the report names it in 2 entries and states 2 roots, and '/nonexistent-nen-e12-runner/site-packages' is not a directory on this machine",
      );
      expect(out).toContain("unmatched: pkgA/utils.py");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review round 3 (N2): a file DECOMPOSED (NFD) on disk that git and the report name COMPOSED (NFC) matches under the NFC name", async () => {
    const repo = coberturaRepo();
    const nfc = "Core/Café.cs";
    try {
      mkdirSync(join(repo, "Core"), { recursive: true });
      writeFileSync(join(repo, "Core", "Café.cs"), "class Cafe {}\n");
      writeReport(
        repo,
        `<coverage line-rate="1" lines-covered="2" lines-valid="2"><sources><source>${repo}</source></sources><packages><package name="Core"><classes><class name="Core.Cafe" filename="Core\\Café.cs"><lines>${line(1, 1)}${line(2, 1)}</lines></class></classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: `${nfc}\0` } }],
      });
      const parsed = document(result);
      if (existsSync(join(repo, "Core", "Café.cs"))) {
        // macOS: the NFC name finds the NFD file. The row must carry the NFC
        // name git uses -- not the NFD bytes the real path returns.
        expect(result.code).toBe(0);
        expect(parsed.targets.map((row) => row.name)).toEqual([nfc]);
        expect(parsed.targets[0]?.name.normalize("NFC")).toBe(parsed.targets[0]?.name);
        expect(parsed.touched?.matched).toEqual([nfc]);
      } else {
        // Linux, Windows: the NFC name names no file; the account says so.
        expect(result.code).toBe(6);
        expect(parsed.touched?.unmatched).toEqual([nfc]);
        expect(parsed.touched?.artifacts?.[0]).toMatchObject({ onDisk: 0 });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review round 3 (LOW): a PLAIN run refuses a line's impossible figure too -- (5/2) beside (0/4) is exit 1, not 5 of 6", async () => {
    const repo = coberturaRepo();
    try {
      writeReport(
        repo,
        `<coverage line-rate="1" lines-covered="2" lines-valid="2"><packages><package name="Core"><classes>` +
          `<class name="A" filename="Core\\A.cs"><lines>${line(1, 1, "250% (5/2)")}</lines></class>` +
          `<class name="B" filename="Core\\B.cs"><lines>${line(1, 1, "0% (0/4)")}</lines></class>` +
          `</classes></package></packages></coverage>`,
      );
      const result = await capture(["coverage", "--json"], { repo, script: [ok("x y")] });
      expect(result.code).toBe(1);
      expect(document(result).total).toBeNull();
      expect(result.err.join("\n")).toContain(
        "TestResults/core.cobertura.xml: Core/A.cs, line 1: states 5 of 2 conditions covered",
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "fileLocator keeps a SYMLINKED file's own name -- a link's target is not the name git gives it",
    () => {
      const repo = mkdtempSync(join(tmpdir(), "nen-shu-coverage-locate-"));
      try {
        mkdirSync(join(repo, "src"));
        writeFileSync(join(repo, "src", "real.cs"), "x\n");
        symlinkSync("real.cs", join(repo, "src", "alias.cs"));
        const locate = fileLocator(repo);
        expect(locate("src/alias.cs")).toBe("src/alias.cs");
        expect(locate("src/real.cs")).toBe("src/real.cs");
        expect(locate("src/missing.cs")).toBeNull();
        expect(locate("src")).toBeNull();
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );
});

// ── zheref/nen#236: each report against its OWN root ────────────────────────

describe("--touched resolves each declared report against its own root (zheref/nen#236)", () => {
  const diff = (base: string): string => `git -c core.quotePath=false diff --name-only -z ${base}...HEAD`;
  const WORKSPACE_RUN = "pnpm -r test:coverage";
  const SINGLE_RUN = "npm run test:coverage";

  it("a two-package workspace: BOTH package-relative reports join, rows are repo-relative", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      repo: SHU_COVERAGE_WORKSPACE,
      script: [
        ok(WORKSPACE_RUN),
        {
          match: diff("main"),
          result: { code: 0, stdout: ".env.example\0apps/web/src/page.tsx\0packages/a/src/sum.ts\0" },
        },
      ],
    });
    expect(result.code).toBe(0);
    const parsed = document(result);
    // Acceptance 1: the matched ROWS name repo-relative paths, never `src/sum.ts`.
    expect(parsed.targets.map((row): string => row.name)).toEqual([
      "packages/a/src/sum.ts",
      "apps/web/src/page.tsx",
    ]);
    expect(parsed.touched?.matched).toEqual(["apps/web/src/page.tsx", "packages/a/src/sum.ts"]);
    expect(parsed.touched?.unmatched).toEqual([".env.example"]);
    // Acceptance 2, 3 and 5: every report read, each with the root it was
    // resolved against -- auditable without re-deriving it.
    expect(parsed.touched?.artifacts).toEqual([
      {
        path: "packages/a/coverage/lcov.info",
        format: "lcov",
        root: "packages/a",
        basis: "artifact",
        rows: 1,
        onDisk: 1,
        error: null,
      },
      {
        path: "apps/web/coverage/lcov.info",
        format: "lcov",
        root: "apps/web",
        basis: "artifact",
        rows: 1,
        onDisk: 1,
        error: null,
      },
    ]);
    // The whole-report fields stay the FIRST report's: --threshold's aggregate
    // and `report` mean what they meant before this change.
    expect(parsed.report).toEqual({ format: "lcov", path: "packages/a/coverage/lcov.info" });
    expect(parsed.total?.lines).toEqual({ covered: 3, total: 4, percent: 75 });
  });

  it("the text rendering prints one 'from:' line per report, root and basis included", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main"], {
      repo: SHU_COVERAGE_WORKSPACE,
      script: [ok(WORKSPACE_RUN), { match: diff("main"), result: { code: 0, stdout: "apps/web/src/page.tsx\0" } }],
    });
    expect(result.code).toBe(0);
    const text = result.out.join("\n");
    expect(text).toContain(
      "from: packages/a/coverage/lcov.info (lcov) -- 1 row, root packages/a [artifact], 1 on disk",
    );
    expect(text).toContain("from: apps/web/coverage/lcov.info (lcov) -- 1 row, root apps/web [artifact], 1 on disk");
    expect(text).toMatch(/1 file \(1 matched, 0 unmatched\)/);
  });

  it("0 matched against a NON-EMPTY touched set is exit 6, naming both path shapes -- never 0", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      repo: SHU_COVERAGE_WORKSPACE,
      script: [ok(WORKSPACE_RUN), { match: diff("main"), result: { code: 0, stdout: ".env.example\0README.md\0" } }],
    });
    expect(result.code).toBe(6);
    const parsed = document(result);
    expect(parsed.exitCode).toBe(6);
    expect(parsed.touched?.matched).toEqual([]);
    const err = result.err.join("\n");
    expect(err).toMatch(/--touched joined 0 of 2 touched files to the 2 rows nen read/);
    expect(err).toContain("non-failing for a deliberately source-free diff");
    expect(err).toContain("SEEN in the report rows: 'packages/a/src/sum.ts', 'apps/web/src/page.tsx'");
    expect(err).toContain("EXPECTED, as git names the touched files (repo-relative): '.env.example', 'README.md'");
    expect(err).toContain("packages/a/coverage/lcov.info -> root packages/a");
  });

  it("the ISSUE's own shape, one root off: a report nen cannot root still says so at 6, not 0", async () => {
    // A report written package-relative but declared somewhere that gives nen
    // no `coverage/` to strip, on a lane rooted at the repository, whose files
    // are not on disk: every candidate scores 0, the first one wins the tie,
    // and the join finds nothing. That is the exact 0-of-N zheref/nen#236 saw
    // at exit 0.
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["out/lcov.info"] } } },
    });
    mkdirSync(join(repo, "out"));
    writeFileSync(join(repo, "out", "lcov.info"), "SF:src/utils/q.ts\nDA:1,1\nend_of_record\n");
    try {
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [
          ok("x y"),
          { match: diff("main"), result: { code: 0, stdout: "packages/core/src/utils/q.ts\0" } },
        ],
      });
      expect(result.code).toBe(6);
      expect(result.out.join("\n")).toContain("targets:       (no touched file matched a report row)");
      const err = result.err.join("\n");
      expect(err).toContain("SEEN in the report rows: 'src/utils/q.ts'");
      expect(err).toContain("'packages/core/src/utils/q.ts'");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("an EMPTY touched set is still exit 0: nothing touched, nothing to join", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      repo: SHU_COVERAGE_WORKSPACE,
      script: [ok(WORKSPACE_RUN), { match: diff("main"), result: { code: 0, stdout: "" } }],
    });
    expect(result.code).toBe(0);
    expect(document(result).touched?.files).toEqual([]);
  });

  it("a single-package repository is unchanged -- the regression fixture (acceptance 6)", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
      repo: SHU_COVERAGE_SINGLE,
      script: [ok(SINGLE_RUN), { match: diff("main"), result: { code: 0, stdout: "src/a.ts\0" } }],
    });
    expect(result.code).toBe(0);
    const parsed = document(result);
    expect(parsed.targets.map((row): string => row.name)).toEqual(["src/a.ts"]);
    expect(parsed.touched?.matched).toEqual(["src/a.ts"]);
    expect(parsed.touched?.artifacts).toEqual([
      { path: "coverage/lcov.info", format: "lcov", root: ".", basis: "artifact", rows: 1, onDisk: 1, error: null },
    ]);
  });

  it("a plain run (no --touched) on the workspace is untouched: first report only, rows as written", async () => {
    const result = await capture(["coverage", "--json"], {
      repo: SHU_COVERAGE_WORKSPACE,
      script: [ok(WORKSPACE_RUN)],
    });
    expect(result.code).toBe(0);
    const parsed = document(result);
    expect(parsed.report?.path).toBe("packages/a/coverage/lcov.info");
    expect(parsed.targets.map((row): string => row.name)).toEqual(["src/sum.ts"]);
  });

  it("no `coverage/` to strip: the LANE CWD is the root the tree evidences", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "apps/web" } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["apps/web/reports/lcov.info"] } } },
    });
    mkdirSync(join(repo, "apps", "web", "reports"), { recursive: true });
    mkdirSync(join(repo, "apps", "web", "src"), { recursive: true });
    writeFileSync(join(repo, "apps", "web", "reports", "lcov.info"), "SF:src/page.tsx\nDA:1,1\nend_of_record\n");
    writeFileSync(join(repo, "apps", "web", "src", "page.tsx"), "export {};\n");
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "apps/web/src/page.tsx\0" } }],
      });
      expect(result.code).toBe(0);
      const parsed = document(result);
      expect(parsed.touched?.matched).toEqual(["apps/web/src/page.tsx"]);
      expect(parsed.touched?.artifacts?.[0]).toMatchObject({ root: "apps/web", basis: "lane-cwd", onDisk: 1 });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a report that ALREADY writes repo-relative names keeps them: the tree outvotes the `coverage/` guess", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["packages/a/coverage/lcov.info"] } } },
    });
    mkdirSync(join(repo, "packages", "a", "coverage"), { recursive: true });
    mkdirSync(join(repo, "packages", "a", "src"), { recursive: true });
    writeFileSync(
      join(repo, "packages", "a", "coverage", "lcov.info"),
      "SF:packages/a/src/sum.ts\nDA:1,1\nend_of_record\n",
    );
    writeFileSync(join(repo, "packages", "a", "src", "sum.ts"), "export {};\n");
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "packages/a/src/sum.ts\0" } }],
      });
      expect(result.code).toBe(0);
      const parsed = document(result);
      expect(parsed.targets.map((row): string => row.name)).toEqual(["packages/a/src/sum.ts"]);
      expect(parsed.touched?.artifacts?.[0]).toMatchObject({ root: ".", basis: "lane-cwd", onDisk: 1 });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a missing FIRST report is named too, and the sound second one is still read (Copilot on #254)", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: {
        only: {
          coverage: {
            exe: "x",
            argv: ["y"],
            artifacts: ["packages/a/coverage/lcov.info", "apps/web/coverage/lcov.info"],
          },
        },
      },
    });
    mkdirSync(join(repo, "apps", "web", "coverage"), { recursive: true });
    writeFileSync(join(repo, "apps", "web", "coverage", "lcov.info"), "SF:src/page.tsx\nDA:1,1\nend_of_record\n");
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "apps/web/src/page.tsx\0" } }],
      });
      expect(result.code).toBe(1);
      const parsed = document(result);
      expect(parsed.total).toBeNull();
      expect(parsed.touched?.matched).toEqual(["apps/web/src/page.tsx"]);
      expect(parsed.touched?.artifacts?.map((entry): string | null => entry.root)).toEqual([null, "apps/web"]);
      expect(parsed.touched?.artifacts?.[0]?.error).toContain("no coverage report at packages/a/coverage/lcov.info");
      expect(result.err.join("\n")).toContain("no coverage report at packages/a/coverage/lcov.info");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("mixed grains get no global 'BY PACKAGE' note -- each report's own 'from:' line says it (Copilot on #254)", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: {
        only: {
          coverage: { exe: "x", argv: ["y"], artifacts: ["coverage.cobertura.xml", "web/coverage/lcov.info"] },
        },
      },
    });
    // A cobertura report that names NO file, so it is still package-grain
    // beside the lcov report's file rows (zheref/nen#296).
    writeFileSync(
      join(repo, "coverage.cobertura.xml"),
      '<coverage line-rate="1" lines-covered="1" lines-valid="1"><packages><package name="Placeholder.Core"><classes><class name="C"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>',
    );
    mkdirSync(join(repo, "web", "coverage"), { recursive: true });
    writeFileSync(join(repo, "web", "coverage", "lcov.info"), "SF:src/a.ts\nDA:1,1\nend_of_record\n");
    try {
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [
          ok("x y"),
          { match: diff("main"), result: { code: 0, stdout: "src/Placeholder/Core/Store.cs\0web/src/a.ts\0" } },
        ],
      });
      expect(result.code).toBe(0);
      const text = result.out.join("\n");
      expect(text).toMatch(/2 files \(2 matched, 0 unmatched\)$/m);
      expect(text).not.toMatch(/BY PACKAGE/);
      expect(text).toContain("rows are packages, matched anywhere under a touched path");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a SECOND declared report that is missing is NAMED and is exit 1 -- never its files as 'unmatched'", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: {
        only: {
          coverage: {
            exe: "x",
            argv: ["y"],
            artifacts: ["packages/a/coverage/lcov.info", "apps/web/coverage/lcov.info"],
          },
        },
      },
    });
    mkdirSync(join(repo, "packages", "a", "coverage"), { recursive: true });
    writeFileSync(join(repo, "packages", "a", "coverage", "lcov.info"), "SF:src/sum.ts\nDA:1,1\nend_of_record\n");
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: diff("main"), result: { code: 0, stdout: "packages/a/src/sum.ts\0" } }],
      });
      expect(result.code).toBe(1);
      const parsed = document(result);
      expect(parsed.exitCode).toBe(1);
      expect(parsed.touched?.matched).toEqual(["packages/a/src/sum.ts"]);
      expect(parsed.touched?.artifacts?.[1]).toMatchObject({
        path: "apps/web/coverage/lcov.info",
        format: null,
        root: null,
        error: expect.stringContaining("no coverage report at apps/web/coverage/lcov.info"),
      });
      expect(result.err.join("\n")).toContain("no coverage report at apps/web/coverage/lcov.info");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// ── the coverage ladder (nen/workflow.json), --threshold absent only ───────

describe("the coverage ladder, when --threshold is absent", () => {
  const LADDER_REPORT = JSON.stringify({
    total: { lines: { total: 17, covered: 14 }, branches: { total: 4, covered: 3 } },
    "packages/core/src/index.ts": {
      lines: { total: 13, covered: 11 },
      branches: { total: 4, covered: 3 },
    },
    "packages/app/src/main.ts": { lines: { total: 4, covered: 3 } },
  });

  function withLadderProject(coverage: unknown): string {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts: ["coverage-summary.json"] } } },
    });
    writeFileSync(join(repo, "coverage-summary.json"), LADDER_REPORT);
    if (coverage !== undefined) {
      writeFileSync(join(repo, "nen", "workflow.json"), JSON.stringify({ coverage }));
    }
    return repo;
  }

  const DIFF_MAIN = "git -c core.quotePath=false diff --name-only -z main...HEAD";
  const BOTH_TOUCHED = "packages/core/src/index.ts\0packages/app/src/main.ts\0";

  it("bands each touched row against minimum/recommended/ideal -- no key besides 'met' moved", async () => {
    const repo = withLadderProject({ minimum: 80, recommended: 85, ideal: 90, scope: "touched" });
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }],
      });
      expect(result.code).toBe(0);
      const parsed = document(result);
      const byName = new Map(parsed.targets.map((row): [string, string | null | undefined] => [row.name, row.band]));
      // 11/13 = 84.62% -- at or above minimum(80), below recommended(85).
      expect(byName.get("packages/core/src/index.ts")).toBe("minimum");
      // 3/4 = 75% -- below minimum(80).
      expect(byName.get("packages/app/src/main.ts")).toBe("under-minimum");
      expect(parsed.ladder).toEqual({
        minimum: 80,
        recommended: 85,
        ideal: 90,
        source: "nen/workflow.json",
        present: true,
      });
      // No row carries 'met': there was no --threshold to answer for.
      expect(parsed.targets.every((row): boolean => row.met === undefined)).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("bands 'ideal' and 'recommended' too, at the right rungs", async () => {
    // Same report, a lower bar: 84.62% now clears recommended(70) but not
    // ideal(90); 75% clears minimum(50) and recommended(70) but not ideal.
    const repo = withLadderProject({ minimum: 50, recommended: 70, ideal: 90 });
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }],
      });
      const byName = new Map(document(result).targets.map((row): [string, string | null | undefined] => [row.name, row.band]));
      expect(byName.get("packages/core/src/index.ts")).toBe("recommended");
      expect(byName.get("packages/app/src/main.ts")).toBe("recommended");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("an explicit --threshold overrides the ladder entirely: rows carry 'met', 'ladder' stays null", async () => {
    const repo = withLadderProject({ minimum: 80, recommended: 85, ideal: 90 });
    try {
      const result = await capture(
        ["coverage", "--touched", "--base", "main", "--threshold", "80", "--json"],
        { repo, script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }] },
      );
      const parsed = document(result);
      expect(parsed.ladder).toBeNull();
      expect(parsed.targets.every((row): boolean => row.band === undefined)).toBe(true);
      expect(parsed.targets.some((row): boolean => row.met !== undefined)).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("no nen/workflow.json: the DEFAULT ladder still bands, and 'present' says it was assumed", async () => {
    const repo = withLadderProject(undefined);
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }],
      });
      const parsed = document(result);
      expect(parsed.ladder).toEqual({
        minimum: 80,
        recommended: 85,
        ideal: 90,
        source: "nen/workflow.json",
        present: false,
      });
      // The bands are real, not a placeholder: 84.62% is 'minimum', 75% is not.
      const byName = new Map(parsed.targets.map((row): [string, string | null | undefined] => [row.name, row.band]));
      expect(byName.get("packages/core/src/index.ts")).toBe("minimum");
      expect(byName.get("packages/app/src/main.ts")).toBe("under-minimum");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("names the absent file in the text line, so 80 is never mistaken for a declared 80", async () => {
    const repo = withLadderProject(undefined);
    try {
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }],
      });
      expect(result.out.join("\n")).toMatch(
        /^ladder:\s+nen\/workflow\.json is absent -- these are nen's defaults -- minimum 80%/m,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a partial coverage block takes the DEFAULT for every rung it omits", async () => {
    // The loader's rule, not this verb's: every key is optional and every
    // default is published, so 'ideal' left out is 90 rather than "no ladder".
    const repo = withLadderProject({ minimum: 50, recommended: 70 });
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], {
        repo,
        script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }],
      });
      expect(document(result).ladder).toEqual({
        minimum: 50,
        recommended: 70,
        ideal: 90,
        source: "nen/workflow.json",
        present: true,
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a MALFORMED workflow.json refuses at 1, naming the pointer, before the tool is spawned", async () => {
    const repo = withLadderProject(undefined);
    writeFileSync(join(repo, "nen", "workflow.json"), JSON.stringify({ coverage: { minimum: "80" } }));
    try {
      // No script entry for 'x y' at all: if the declared tool were spawned,
      // the seam would fail on an unscripted invocation rather than on this.
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], { repo, script: [] });
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain("coverage.minimum");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a near-miss key is refused rather than silently keeping the default", async () => {
    const repo = withLadderProject(undefined);
    writeFileSync(
      join(repo, "nen", "workflow.json"),
      JSON.stringify({ coverage: { minimun: 95, recommended: 85, ideal: 90 } }),
    );
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--json"], { repo, script: [] });
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain("minimum");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("is scoped to --touched: a plain run with no --threshold and a workflow.json present bands nothing", async () => {
    const repo = withLadderProject({ minimum: 80, recommended: 85, ideal: 90 });
    try {
      const result = await capture(["coverage", "--json"], { repo, script: [ok("x y")] });
      const parsed = document(result);
      expect(parsed.ladder).toBeNull();
      expect(parsed.targets.every((row): boolean => row.band === undefined)).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("prints a 'ladder:' line and a 'band' column, never alongside 'threshold:'", async () => {
    const repo = withLadderProject({ minimum: 80, recommended: 85, ideal: 90 });
    try {
      const result = await capture(["coverage", "--touched", "--base", "main"], {
        repo,
        script: [ok("x y"), { match: DIFF_MAIN, result: { code: 0, stdout: BOTH_TOUCHED } }],
      });
      const text = result.out.join("\n");
      expect(text).toMatch(/^ladder:\s+nen\/workflow\.json -- minimum 80% \/ recommended 85% \/ ideal 90%/m);
      expect(text).not.toMatch(/^threshold:/m);
      expect(text).toMatch(/^ {2}lines\s+branches\s+band\s+target$/m);
      expect(text).toContain("minimum");
      expect(text).toContain("under-minimum");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// ── fixtures written for one refusal each ───────────────────────────────────

function withProject(project: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "nen-shu-coverage-"));
  mkdirSync(join(dir, "nen"));
  writeFileSync(
    join(dir, "nen", "contract.json"),
    JSON.stringify({ $schema: "nen.contract/v0.1", project }),
  );
  return dir;
}

/** A repository whose lane declares every verb but this one. */
function shuRepoWithout(): string {
  return withProject({
    lanes: { only: { stack: "nextjs", cwd: "." } },
    defaultLane: "only",
    verbs: { only: { build: { exe: "x", argv: ["y"] } } },
  });
}

// ── --touched --from-capture (zheref/nen#250) ───────────────────────────────
// The provenance itself is proved against a real git in
// ./coverage-capture.integration.test.ts; these are the refusals a scripted
// seam can pin, and the argv the form is allowed to start.

describe("--touched --from-capture: the flags and the refusals", () => {
  it("no sidecar: refused at 8 with no document, having spawned only the base check", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main", "--from-capture", "--json"]);
    expect(result.code).toBe(8);
    expect(result.out).toEqual([]);
    expect(result.err.join("\n")).toMatch(/no provenance sidecar at '\.nen\/coverage-capture\/web\.json'/);
    // THE MUTANT: a reuse path that ran the declared tool. Not one argv of it.
    expect(result.seams.calls.map((call): string => [call.command, ...call.args].join(" "))).toEqual([
      baseCheck("main"),
    ]);
  });

  it("a seated 'coverage' is still exit 4 in the declaration's own words", async () => {
    const repo = withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { unsupported: "no coverage tool on this lane" } } },
    });
    try {
      const result = await capture(["coverage", "--touched", "--base", "main", "--from-capture"], { repo });
      expect(result.code).toBe(4);
      expect(result.out.join("\n")).toContain("no coverage tool on this lane");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it.each([
    [["coverage", "--from-capture"], /--from-capture is read only with --touched/],
    [["coverage", "--touched", "--base", "main", "--from-capture", "--dry-run"], /both --dry-run and --from-capture/],
    [["coverage", "--touched", "--base", "main", "--from-capture", "--effort", "e1"], /--effort is not read with --from-capture/],
    [["coverage", "--touched", "--base", "main", "--from-capture", "--stream"], /--stream and --heartbeat are not read with --from-capture/],
    [["coverage", "--touched", "--base", "main", "--from-capture", "--heartbeat", "5"], /--stream and --heartbeat are not read with --from-capture/],
    [["coverage", "--touched", "--base", "main", "--from-capture", "--heartbeat", "0"], /--stream and --heartbeat are not read with --from-capture/],
    [["build", "--from-capture"], /--from-capture is not read by 'shu build'/],
  ])("refuses %j at 2 before anything is spawned", async (argv, message) => {
    const result = await capture(argv);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toMatch(message);
    expect(result.seams.calls).toEqual([]);
  });

  it("certifies the --from-capture form read-only, and only that form", () => {
    expect(
      classifyCommand("nen shu coverage --repo /x --touched --base main --from-capture").classification,
    ).toBe("read-only");
    expect(classifyCommand("nen shu coverage --repo /x --touched --base main").classification).toBe("mutating");
  });
});

// ── Copilot round 2 on zheref/nen#369 ───────────────────────────────────────

describe("--from-capture: containment and operational failures", () => {
  const SIDECAR = JSON.stringify({
    contract: "nen.shu.coverage-capture/v0.1",
    lane: "only",
    verb: "coverage",
    head: "a".repeat(40),
    startedAt: "2026-10-04T00:00:00.000Z",
    fingerprint: "f",
    artifacts: [{ path: "coverage-summary.json", sha256: "0".repeat(64) }],
  });

  function laneRepo(artifacts: readonly string[]): string {
    return withProject({
      lanes: { only: { stack: "nextjs", cwd: "." } },
      defaultLane: "only",
      verbs: { only: { coverage: { exe: "x", argv: ["y"], artifacts } } },
    });
  }

  it("a git that cannot be STARTED for the base check is exit 1, not a bad --base", async () => {
    const result = await capture(["coverage", "--touched", "--base", "main"], {
      script: [{ match: baseCheck("main"), result: { code: -1, spawnFailed: true, stderr: "spawn git ENOENT" } }],
    });
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).not.toMatch(/does not name a commit/);
  });

  it("a git that cannot be STARTED for the fingerprint is exit 1, not a refused capture (8)", async () => {
    const repo = laneRepo(["coverage-summary.json"]);
    try {
      mkdirSync(join(repo, ".nen", "coverage-capture"), { recursive: true });
      writeFileSync(join(repo, ".nen", "coverage-capture", "only.json"), SIDECAR);
      const result = await capture(["coverage", "--touched", "--base", "main", "--from-capture"], {
        repo,
        script: [{ match: HEAD_READ, result: { code: -1, spawnFailed: true, stderr: "spawn git ENOENT" } }],
      });
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).not.toMatch(/--from-capture refused/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a sidecar reached through a symlinked .nen OUT of the tree is unreadable, never read", async () => {
    const repo = laneRepo(["coverage-summary.json"]);
    const outside = mkdtempSync(join(tmpdir(), "nen-outside-"));
    try {
      mkdirSync(join(outside, "coverage-capture"));
      writeFileSync(join(outside, "coverage-capture", "only.json"), SIDECAR);
      symlinkSync(outside, join(repo, ".nen"), "junction");
      const result = await capture(["coverage", "--touched", "--base", "main", "--from-capture"], { repo });
      expect(result.code).toBe(8);
      expect(result.err.join("\n")).toMatch(/provenance sidecar '\.nen\/coverage-capture\/only\.json' cannot be read: .*outside the repository/);
      // Refused before any fingerprint was taken: the external file decided nothing.
      expect(result.seams.calls.map((call): string => [call.command, ...call.args].join(" "))).toEqual([baseCheck("main")]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("every declared artifact is contained first -- one escaping through a symlink is exit 2, never probed", async () => {
    const repo = laneRepo(["out/outside.bin", "coverage-summary.json"]);
    const outside = mkdtempSync(join(tmpdir(), "nen-outside-"));
    try {
      writeFileSync(join(outside, "outside.bin"), "x");
      symlinkSync(outside, join(repo, "out"), "junction");
      const result = await capture(["coverage", "--touched", "--base", "main", "--from-capture"], { repo });
      expect(result.code).toBe(2);
      expect(result.err.join("\n")).toMatch(/project\.verbs\.only\.coverage\.artifacts names 'out\/outside\.bin'.*outside the repository/);
      expect(result.seams.calls.map((call): string => [call.command, ...call.args].join(" "))).toEqual([baseCheck("main")]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});


describe("NN#645 declared coverage exclusions", () => {
  const diff = (base: string): string => `git -c core.quotePath=false diff --name-only -z ${base}...HEAD`;
  async function excludedRun(exclusions: unknown, json = true, dryRun = false): Promise<Captured> {
    const repo = makeTempDir("nen-645-");
    try {
      cpSync(SHU_COVERAGE_REPO, repo, { recursive: true });
      const path = join(repo, "nen", "contract.json");
      const declaration = JSON.parse(readFileSync(path, "utf8")) as { project: { verbs: { web: { coverage: Record<string, unknown> } } } };
      if (exclusions !== undefined) declaration.project.verbs.web.coverage["exclusions"] = exclusions;
      writeFileSync(path, JSON.stringify(declaration));
      return await capture(["coverage", "--touched", "--base", "main", ...(json ? ["--json"] : []), ...(dryRun ? ["--dry-run"] : [])], {
        repo, script: [ok(WEB), { match: diff("main"), result: { code: 0, stdout: "packages/core/src/index.ts\0README.md\0" } }],
      });
    } finally { rmSync(repo, { recursive: true, force: true }); }
  }

  it.each([null, "src/**", [4], [" "], ["=../secret"], ["/src/**"], ["../src/**"], ["C:/src/**"], ["=C:/src"], ["src\\generated"], ["src/./**"], ["src//**"], ["src/line\nbreak"]])("rejects malformed declaration %j before the tool runs", async (value) => {
    const result = await excludedRun(value);
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("coverage.exclusions");
    expect(result.seams.calls).toEqual([]);
  });

  it("keeps an explicitly empty declaration distinct from absence", async () => {
    expect(document(await excludedRun([])).touched).toMatchObject({ exclusions: { declared: true, patterns: [], excluded: [], unmatchedPatterns: [] } });
  });

  it("an entirely declared-excluded change has no unjoined error and no target rows", async () => {
    const result = await excludedRun(["**"]);
    expect(result.code).toBe(0);
    expect(document(result).touched).toMatchObject({ files: [], matched: [], unmatched: [] });
    expect(document(result).targets).toEqual([]);
  });

  it("reports exclusions during a dry run without invoking the tool", async () => {
    const result = await excludedRun(["=README.md"], true, true);
    expect(result.code).toBe(0);
    expect(document(result).touched).toMatchObject({ files: ["packages/core/src/index.ts"], exclusions: { excluded: [{ path: "README.md", patterns: ["=README.md"] }] } });
    expect(result.seams.calls.some((call): boolean => call.command === "pnpm")).toBe(false);
  });

  it("keeps an unrelated source measured when a globstar suffix would otherwise overmatch", async () => {
    const result = await excludedRun(["packages/**/ore/src/index.ts"]);
    expect(result.code).toBe(0);
    expect(document(result).targets.map((row): string => row.name)).toContain("packages/core/src/index.ts");
    expect(document(result).touched).toMatchObject({ exclusions: { excluded: [], unmatchedPatterns: ["packages/**/ore/src/index.ts"] } });
  });

  it("binds exclusions to the actual lane when the declaration changes during base verification", async () => {
    const repo = makeTempDir("nen-645-lane-");
    cpSync(SHU_COVERAGE_REPO, repo, { recursive: true });
    const path = join(repo, "nen", "contract.json");
    const declaration = JSON.parse(readFileSync(path, "utf8")) as { project: { defaultLane: string; verbs: Record<string, { coverage: Record<string, unknown> }> } };
    const web = declaration.project.verbs["web"]!.coverage;
    web["exclusions"] = ["packages/core"];
    declaration.project.verbs["core"] = { coverage: { ...web, exclusions: [], argv: ["--filter", "@placeholder/app", "test:coverage"] } };
    writeFileSync(path, JSON.stringify(declaration));
    const result = await capture(["coverage", "--touched", "--base", "main", "--json"], { repo, script: [
      { match: baseCheck("main"), get result(): { code: number; stdout: string } {
        declaration.project.defaultLane = "core";
        writeFileSync(path, JSON.stringify(declaration));
        return { code: 0, stdout: `${"c".repeat(40)}\n` };
      } },
      ok(CORE), { match: diff("main"), result: { code: 0, stdout: "packages/core/src/index.ts\0" } },
    ] });
    expect(result.code).toBe(0);
    expect(document(result).lane).toBe("core");
    expect(document(result).touched).toMatchObject({ matched: ["packages/core/src/index.ts"], exclusions: { patterns: [], excluded: [] } });
  });

  it("AC-1 removes declared paths from the touched set and names the exclusion", async () => {
    const result = await excludedRun(["=README.md"]);
    expect(result.code).toBe(0);
    expect(document(result).touched).toMatchObject({ files: ["packages/core/src/index.ts"], unmatched: [],
      exclusions: { declared: true, patterns: ["=README.md"], excluded: [{ path: "README.md", patterns: ["=README.md"] }], unmatchedPatterns: [] } });
    expect((await excludedRun(["=README.md"], false)).out.join("\n")).toContain("excluded by declaration: README.md");
  });

  it("AC-2 leaves undeclared exclusions untouched and reports the absence", async () => {
    const result = await excludedRun(undefined);
    expect(result.code).toBe(0);
    expect(document(result).touched).toMatchObject({ files: ["packages/core/src/index.ts", "README.md"], unmatched: ["README.md"],
      exclusions: { declared: false, patterns: [], excluded: [], unmatchedPatterns: [] } });
    expect((await excludedRun(undefined, false)).out.join("\n")).toContain("no exclusion set is declared");
  });

  it("AC-3 reports each exclusion pattern that matches no changed file", async () => {
    const result = await excludedRun(["generated/**", "=README.md"]);
    expect(result.code).toBe(0);
    expect(document(result).touched).toMatchObject({ exclusions: { unmatchedPatterns: ["generated/**"] } });
    expect((await excludedRun(["generated/**"], false)).out.join("\n")).toContain("no changed file matched: generated/**");
  });
});
