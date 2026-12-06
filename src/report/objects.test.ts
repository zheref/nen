// src/report/objects.test.ts -- `objects[]`: the offline read seam's
// validation, the two readiness authorities, and the flags that switch the
// register on.
//
// NO NETWORK, AND THE OFFLINE PATH IS WHY. `--objects-from` exists so the
// register can be exercised without a token, and these tests drive it through
// the real `runFamily` dispatcher with a ScriptedSeams that THROWS on any call
// nobody scripted -- so "the register flags reach no gh unless they must"
// is proved by the fixture rather than asserted in a comment.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFamily, type Io } from "../index.js";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import { reportCommand } from "./command.js";
import {
  checkRunsArgv,
  countChecks,
  issueArgv,
  parseObjects,
  parseVerdictLine,
  redactRoot,
  renderObjects,
  type ReportObject,
} from "./objects.js";
import { viewArgv } from "../pr/fetch.js";
import { listArgv } from "../pr/threads.js";
import { parseTarget } from "../github/target.js";
import type { RollupEntry } from "../github/types.js";
import { defaultDeps, prReady } from "../verbs/pr_ready.js";
import type { PullRequestSnapshot } from "../github/graphql.js";
import type { PrStateSource } from "../github/pr_state.js";
import { makeTempDir } from "../testing/tempdir.js";
import { BANKAI_REPO } from "../schema/fixtures/paths.js";

// THE GATE IS WATCHED, NOT REPLACED: every call still runs the real `nen pr
// ready`, so each test below behaves as it always did -- and a test can say
// the gate was never asked (zheref/nen#639: a MERGED row is not evaluated).
vi.mock("../verbs/pr_ready.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../verbs/pr_ready.js")>();
  return { ...actual, prReady: vi.fn(actual.prReady) };
});

const FIELD = "";
const LOG_FORMAT = `%H${FIELD}%s${FIELD}%an${FIELD}%aI`;
const NOW = new Date("2026-09-20T12:00:00.000Z");
const COVERAGE_REPO = join(process.cwd(), "src", "schema", "fixtures", "shu-coverage-repo");
const TARGET = parseTarget("zheref/nen");
const HEAD_SHA = "7db8de509dfb8623125e9d523220c69d3c8dbad1";

/** The git reads `report data` makes, all answered, and nothing else. */
function script(): ScriptedCall[] {
  return [
    { match: "git rev-parse --verify --quiet main^{commit}", result: { code: 0, stdout: "0123456789abcdef\n" } },
    { match: "git symbolic-ref --short HEAD", result: { code: 0, stdout: "feat/register\n" } },
    { match: `git log main..HEAD --format=${LOG_FORMAT}`, result: { code: 0, stdout: "" } },
    { match: "git diff --name-status main...HEAD", result: { code: 0, stdout: "" } },
    // The context reads (zheref/nen#258): owner/name, the worktree, origin, HEAD.
    { match: "git remote get-url origin", result: { code: 0, stdout: "https://github.com/zheref/nen.git\n" } },
    { match: "git rev-parse --path-format=absolute --git-dir --git-common-dir --show-toplevel", result: { code: 0, stdout: "/w/.git\n/w/.git\n/w\n" } },
    // The ledgers' home (zheref/nen#509): these fixtures are no repository to it, so phases/usage/sessions are read under the root.
    { match: "git rev-parse --path-format=absolute --git-common-dir", result: { code: 128, stderr: "fatal: not a git repository" } },
    { match: "git rev-parse --verify --quiet refs/remotes/origin/feat/register", result: { code: 1, stdout: "" } },
    { match: "git rev-parse --verify --quiet HEAD", result: { code: 0, stdout: "0000000000000000000000000000000000000000\n" } },
  ];
}

interface Captured {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
  readonly seams: ScriptedSeams;
}

async function capture(argv: readonly string[]): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (line): void => void out.push(line),
    err: (line): void => void err.push(line),
  };
  const seams = new ScriptedSeams(script(), { now: (): Date => NOW, platform: "linux" });
  const code = await runFamily(reportCommand, argv, null, false, io, seams);
  return { code, out, err, seams };
}

function objectsFile(rows: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "nen-objects-"));
  const path = join(dir, "objects.json");
  writeFileSync(path, JSON.stringify(rows), "utf8");
  return path;
}

const PR_ROW: Record<string, unknown> = {
  kind: "pr",
  number: 87,
  title: "feat(report): the register",
  url: "https://github.com/zheref/hatsu/pull/87",
  state: "OPEN",
  labels: ["hatsu:severity/high"],
  head: "2a6539c0000000000000000000000000000000aa",
  mergeStateStatus: "CLEAN",
  checks: { total: 4, green: 4, red: 0, pending: 0 },
  threads: { total: 7, unresolved: 0 },
  reviewRequests: ["copilot-pull-request-reviewer[bot]"],
  linked: [85],
  readiness: { verdict: "ready", reason: "ready", source: "check" },
};

const ISSUE_ROW = {
  kind: "issue",
  number: 85,
  title: "The report register",
  url: "https://github.com/zheref/hatsu/issues/85",
  state: "OPEN",
  labels: [],
  linked: [87],
  readiness: null,
};

describe("parseObjects -- the read seam", () => {
  it("re-emits every row in the CONTRACT's key order, whatever order the file spelled them", () => {
    const shuffled = { readiness: null, linked: [87], labels: [], state: "OPEN", url: "u", title: "t", number: 85, kind: "issue" };
    const rows = parseObjects([shuffled, PR_ROW], "objects.json");
    expect(Object.keys(rows[0] as object)).toEqual([
      "kind",
      "number",
      "title",
      "url",
      "state",
      "labels",
      "linked",
      "readiness",
      "notes",
    ]);
    expect(Object.keys(rows[1] as object)).toEqual([
      "kind",
      "number",
      "title",
      "url",
      "state",
      "labels",
      "head",
      "mergeStateStatus",
      "checks",
      "threads",
      "reviewRequests",
      "linked",
      "readiness",
      "ledger",
      "notes",
    ]);
  });

  it("refuses BY ROW INDEX, naming the field", () => {
    expect(() => parseObjects([ISSUE_ROW, { ...PR_ROW, head: 12 }], "o.json")).toThrow(
      /'o\.json': row 1 has 'head' of type a number, not a string/,
    );
    expect(() => parseObjects([{ ...ISSUE_ROW, number: 0 }], "o.json")).toThrow(
      /row 0 has 'number' of a number, not a positive whole number/,
    );
    expect(() => parseObjects([{ ...ISSUE_ROW, kind: "epic" }], "o.json")).toThrow(
      /row 0 has 'kind' of 'epic' -- it is 'pr' or 'issue'/,
    );
    expect(() => parseObjects([{ ...PR_ROW, checks: { total: 4, green: 4, red: 0 } }], "o.json")).toThrow(
      /row 0 has 'checks\.pending' of nothing, not a whole count/,
    );
    expect(() => parseObjects([{ ...PR_ROW, labels: ["ok", 3] }], "o.json")).toThrow(
      /row 0 has 'labels' that is not a list of strings/,
    );
    expect(() => parseObjects("not a list", "o.json")).toThrow(/is not a JSON array of object rows/);
  });

  it("refuses an ISSUE carrying a readiness -- CON-32 is a statement about a pull request", () => {
    expect(() =>
      parseObjects([{ ...ISSUE_ROW, readiness: { verdict: "ready", reason: "r", source: "check" } }], "o.json"),
    ).toThrow(/row 0 is an issue carrying a 'readiness'/);
  });

  it("refuses a readiness whose `source` is not one of the two authorities", () => {
    expect(() =>
      parseObjects([{ ...PR_ROW, readiness: { verdict: "ready", reason: "r", source: "guessed" } }], "o.json"),
    ).toThrow(/row 0 has 'readiness\.source' of 'guessed'/);
  });
});

describe("parseVerdictLine", () => {
  it("reads an anchored verdict word and never one found inside prose", () => {
    expect(parseVerdictLine("ready")).toEqual({ verdict: "ready", reason: "ready" });
    expect(parseVerdictLine("not-ready: two checks are red")?.verdict).toBe("not-ready");
    // The word inside a sentence is NOT a verdict: this is the substring
    // accident the anchoring exists to refuse.
    expect(parseVerdictLine("this readiness run is still deciding")).toBeNull();
    expect(parseVerdictLine("## Summary\nnot-ready: one thread is unresolved")?.reason).toBe(
      "not-ready: one thread is unresolved",
    );
  });
});

describe("countChecks", () => {
  const run = (name: string, conclusion: string | null, startedAt: string): RollupEntry => ({
    kind: "check_run",
    name,
    status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
    conclusion: conclusion as never,
    startedAt,
    completedAt: null,
    detailsUrl: null,
  });

  it.each([
    ["CANCELLED after SUCCESS", "SUCCESS", "CANCELLED", { green: 0, red: 1, pending: 0 }],
    ["all attempts cancelled", "CANCELLED", "CANCELLED", { green: 0, red: 1, pending: 0 }],
    ["an in-flight rerun after SUCCESS", "SUCCESS", null, { green: 0, red: 0, pending: 1 }],
    ["SUCCESS after CANCELLED", "CANCELLED", "SUCCESS", { green: 1, red: 0, pending: 0 }],
  ] as const)("#728: counts %s by the latest attempt", (_case, first, latest, expected) => {
    expect(countChecks([
      run("build", first, "2026-09-20T09:00:00Z"),
      run("build", latest, "2026-09-20T10:00:00Z"),
    ])).toEqual({ total: 1, ...expected });
  });

  it("counts the LATEST run per name, and never folds a missing conclusion into green", () => {
    const counted = countChecks([
      run("build", "FAILURE", "2026-09-20T09:00:00Z"),
      run("build", "SUCCESS", "2026-09-20T10:00:00Z"),
      run("lint", null, "2026-09-20T10:00:00Z"),
      run("test", "SKIPPED", "2026-09-20T10:00:00Z"),
      run("audit", "TIMED_OUT", "2026-09-20T10:00:00Z"),
    ]);
    expect(counted).toEqual({ total: 4, green: 2, red: 1, pending: 1 });
  });
});

describe("nen report data --objects-from", () => {
  it("appends `objects` at the END of the key order, filled from the file", async () => {
    const captured = await capture([
      "report",
      "data",
      "--repo",
      COVERAGE_REPO,
      "--base",
      "main",
      "--objects-from",
      objectsFile([ISSUE_ROW, PR_ROW]),
      "--json",
    ]);
    expect(captured.code).toBe(0);
    const document = JSON.parse(captured.out.join("\n")) as Record<string, unknown>;
    // `objects` is still the last of the v0.13 keys; the derived context
    // (zheref/nen#258) is new information appended after it.
    const keys = Object.keys(document);
    expect(keys.slice(keys.indexOf("objects"))).toEqual([
      "objects", "worktree", "effortStage", "gate", "stageClass", "turnNumber",
      "generatedAtLocal", "generatedDateLocal", "timeZone", "sessions",
    ]);
    const objects = document["objects"] as ReportObject[];
    // The rows round-trip WHOLE, field for field -- not merely in order. The
    // reader adds only `notes` and, on a PR, the offline ledger row naming why
    // no ledger comment was read; every field the file carried comes back as-is.
    const offlineLedger = "ledger comments were not read from GitHub (offline objects file)";
    expect(objects).toEqual([
      { ...ISSUE_ROW, notes: [] },
      {
        ...PR_ROW,
        notes: [],
        ledger: { state: "not-read", verdict: "could-not-read", reason: offlineLedger, url: null, line: `could-not-read: ${offlineLedger}` },
      },
    ]);
    // And no gh call was made: the offline path is offline.
    expect(captured.seams.calls.every((call): boolean => call.command === "git")).toBe(true);
  });

  it("is `[]` when no register flag is given -- the v0.11 document, byte for byte", async () => {
    const captured = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--json"]);
    expect(captured.code).toBe(0);
    expect((JSON.parse(captured.out.join("\n")) as Record<string, unknown>)["objects"]).toEqual([]);
    expect(captured.out.join("\n")).not.toMatch(/gh /);
  });

  it("refuses a file whose rows are malformed, at exit 2, before anything is printed", async () => {
    const captured = await capture([
      "report",
      "data",
      "--repo",
      COVERAGE_REPO,
      "--base",
      "main",
      "--objects-from",
      objectsFile([ISSUE_ROW, { ...PR_ROW, threads: { total: 7 } }]),
      "--json",
    ]);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/row 1 has 'threads\.unresolved' of nothing/);
    expect(captured.out).toEqual([]);
  });

  it("refuses mixing the file with the live flags -- one authority per run", async () => {
    const captured = await capture([
      "report",
      "data",
      "--repo",
      COVERAGE_REPO,
      "--base",
      "main",
      "--objects-from",
      objectsFile([]),
      "--backlog",
    ]);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/Give one or the other/);
  });

  it("refuses --prs without --target, and a non-numeric --prs entry, at exit 2", async () => {
    const noTarget = await capture(["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--prs", "87"]);
    expect(noTarget.code).toBe(2);
    expect(noTarget.err.join("\n")).toMatch(/--target owner\/name is required/);
    const bad = await capture([
      "report",
      "data",
      "--repo",
      COVERAGE_REPO,
      "--base",
      "main",
      "--target",
      "zheref/hatsu",
      "--prs",
      "87,eighty-eight",
    ]);
    expect(bad.code).toBe(2);
    expect(bad.err.join("\n")).toMatch(/--prs takes a comma-separated list/);
  });

  it("refuses a malformed --target as a typo (exit 2), not as a failure", async () => {
    const captured = await capture([
      "report",
      "data",
      "--repo",
      COVERAGE_REPO,
      "--base",
      "main",
      "--target",
      "not-a-slug",
      "--backlog",
    ]);
    expect(captured.code).toBe(2);
  });
});

describe("renderObjects", () => {
  it("says WHICH authority answered each readiness, and names the absence of a register", () => {
    expect(renderObjects([])[0]).toMatch(/objects: none \(no --target/);
    const lines = renderObjects(parseObjects([ISSUE_ROW, PR_ROW], "o.json")).join("\n");
    expect(lines).toContain("IS #85  OPEN  The report register");
    expect(lines).toContain("[ready (check)]");
    expect(lines).toContain("checks 4/4 green, 0 red, 0 pending  threads 0/7 unresolved");
    expect(lines).toContain("linked: #87");
  });
});

// ── the LIVE path (Nobunaga N1, N2, N5; Feitan F1, F4) ─────────────────────
//
// Every `gh` call is scripted, and ScriptedSeams throws on one nobody wrote --
// so the number of calls this path makes is pinned by construction, and a
// register that reached for the network somewhere new is a red test rather
// than a surprise on a live run.

const PR_VIEW = {
  number: 217,
  headRefOid: "7db8de509dfb8623125e9d523220c69d3c8dbad1",
  baseRefName: "main",
  headRefName: "feat/x",
  author: { login: "zheref" },
  labels: [{ name: "nen:severity/high" }, { name: "nen:lane/cli" }],
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  isDraft: false,
  body: "Closes #215 and refs #220.",
  url: "https://github.com/zheref/nen/pull/217",
  title: "feat(pr): review threads",
  state: "OPEN",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-09-20T10:00:00Z", completedAt: null, detailsUrl: null },
    { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-09-20T10:00:00Z", completedAt: null, detailsUrl: null },
  ],
  reviewRequests: [{ login: "copilot-pull-request-reviewer" }],
};

function viewCall(overrides: Record<string, unknown> = {}): ScriptedCall {
  return {
    match: `gh ${viewArgv(TARGET, 217).join(" ")}`,
    result: { code: 0, stdout: JSON.stringify({ ...PR_VIEW, ...overrides }) },
  };
}

function threadsCall(nodes: readonly unknown[]): ScriptedCall {
  return {
    match: `gh ${listArgv(TARGET, 217).join(" ")}`,
    result: {
      code: 0,
      stdout: JSON.stringify({
        data: { repository: { pullRequest: { headRefOid: "7db8de50", reviewThreads: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } },
      }),
    },
  };
}

function checkRunsCall(runs: readonly unknown[]): ScriptedCall {
  return {
    match: `gh ${checkRunsArgv(TARGET, HEAD_SHA).join(" ")}`,
    result: { code: 0, stdout: JSON.stringify({ check_runs: runs }) },
  };
}

const THREAD_NODES = [
  { id: "T1", isResolved: true, path: "a.ts", line: 1, comments: { nodes: [{ author: { login: "a" }, body: "b", url: "u" }] } },
  { id: "T2", isResolved: false, path: "b.ts", line: 2, comments: { nodes: [{ author: { login: "a" }, body: "b", url: "u" }] } },
];

function readinessRun(over: Record<string, unknown> = {}): unknown {
  return {
    name: "readiness",
    status: "completed",
    conclusion: "SUCCESS",
    started_at: "2026-09-20T10:00:00Z",
    output: { title: "Readiness", summary: "ready", text: null },
    ...over,
  };
}

async function live(argv: readonly string[], calls: readonly ScriptedCall[]): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (line): void => void out.push(line),
    err: (line): void => void err.push(line),
  };
  const seams = new ScriptedSeams([...script(), ...calls, { match: "gh api repos/zheref/nen/pulls/217", result: { code: 1, stderr: "ledger read unavailable in readiness fixture" } }], { now: (): Date => NOW, platform: "linux" });
  const code = await runFamily(reportCommand, argv, null, false, io, seams);
  return { code, out, err, seams };
}

const LIVE_PR = [
  "report",
  "data",
  "--repo",
  COVERAGE_REPO,
  "--base",
  "main",
  "--target",
  "zheref/nen",
  "--prs",
  "217",
  "--json",
];

describe("the live register", () => {
  it("reads one pull request whole, with readiness from the head's own check run", async () => {
    const captured = await live(LIVE_PR, [viewCall(), checkRunsCall([readinessRun()]), threadsCall(THREAD_NODES)]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    expect(Object.keys(row)).toEqual([
      "kind",
      "number",
      "title",
      "url",
      "state",
      "labels",
      "head",
      "mergeStateStatus",
      "checks",
      "threads",
      "reviewRequests",
      "linked",
      "readiness",
      "ledger",
      "notes",
    ]);
    expect(row["labels"]).toEqual(["nen:severity/high", "nen:lane/cli"]);
    expect(row["mergeStateStatus"]).toBe("CLEAN");
    expect(row["checks"]).toEqual({ total: 2, green: 1, red: 1, pending: 0 });
    expect(row["threads"]).toEqual({ total: 2, unresolved: 1 });
    expect(row["reviewRequests"]).toEqual(["copilot-pull-request-reviewer"]);
    // `linked` is back-filled from the body's closing keywords and bare refs.
    expect(row["linked"]).toEqual([215, 220]);
    expect(row["readiness"]).toEqual({ verdict: "ready", reason: "ready", source: "check" });
    expect(row["notes"]).toEqual([]);
  });

  it("KEEPS THE ROW when the rollup will not validate, and names the degradation (N2)", async () => {
    // The original reproducer was an in-flight run whose `conclusion` came
    // back as "", which deleted the whole pull request the caller had named,
    // at exit 0, with an empty register. Since #304 that "" is read as unset
    // (the next test), so an unknown NON-empty conclusion stands in for a
    // rollup that will not validate.
    const captured = await live(LIVE_PR, [
      viewCall({
        statusCheckRollup: [
          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-09-20T10:00:00Z", completedAt: null, detailsUrl: null },
          { __typename: "CheckRun", name: "flight", status: "IN_PROGRESS", conclusion: "NOT_A_CONCLUSION", startedAt: "2026-09-20T10:00:00Z", completedAt: null, detailsUrl: null },
        ],
      }),
      checkRunsCall([readinessRun()]),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code).toBe(0);
    const objects = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects;
    // THE ROW SURVIVES...
    expect(objects).toHaveLength(1);
    const row = objects[0] as unknown as Record<string, unknown>;
    expect(row["number"]).toBe(217);
    // ...its unreadable field degrades, and the unknown conclusion is counted
    // red by the lenient path (an empty one would be pending), never green...
    expect(row["checks"]).toEqual({ total: 2, green: 1, red: 1, pending: 0 });
    // ...and the degradation is named in the row AND on stderr.
    expect((row["notes"] as string[])[0]).toMatch(/check rollup did not validate/);
    expect(captured.err.join("\n")).toMatch(/check rollup did not validate/);
    // Everything else is untouched.
    expect(row["readiness"]).toEqual({ verdict: "ready", reason: "ready", source: "check" });
  });

  it("reads a pending run's empty conclusion as pending, with no degradation (#304)", async () => {
    const captured = await live(LIVE_PR, [
      viewCall({
        statusCheckRollup: [
          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-09-20T10:00:00Z", completedAt: null, detailsUrl: null },
          { __typename: "CheckRun", name: "flight", status: "IN_PROGRESS", conclusion: "", startedAt: "2026-09-20T10:00:00Z", completedAt: null, detailsUrl: null },
        ],
      }),
      checkRunsCall([readinessRun()]),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    expect(row["checks"]).toEqual({ total: 2, green: 1, red: 0, pending: 1 });
    expect((row["notes"] as string[]).join(" ")).not.toMatch(/check rollup did not validate/);
    expect(captured.err.join("\n")).not.toMatch(/check rollup did not validate/);
  });

  it("degrades the thread counts to 0/0 and says they mean 'not read'", async () => {
    const captured = await live(LIVE_PR, [
      viewCall(),
      checkRunsCall([readinessRun()]),
      {
        match: `gh ${listArgv(TARGET, 217).join(" ")}`,
        result: { code: 1, stderr: "HTTP 502\n" },
      },
    ]);
    expect(captured.code).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    expect(row["threads"]).toEqual({ total: 0, unresolved: 0 });
    expect((row["notes"] as string[]).join(" ")).toMatch(/mean 'not read' rather than 'none'/);
  });

  it("REFUSES rather than losing an object the caller named", async () => {
    const captured = await live(LIVE_PR, [
      { match: `gh ${viewArgv(TARGET, 217).join(" ")}`, result: { code: 1, stderr: "HTTP 404: Not Found\n" } },
    ]);
    // Exit 1, not a short register at exit 0: a field may degrade, an OBJECT
    // may not go missing.
    expect(captured.code).toBe(1);
    expect(captured.err.join("\n")).toMatch(/Refusing to publish a register that silently leaves out an object you asked for/);
  });
});

describe("a pull request that is no longer open is not evaluated (zheref/nen#639)", () => {
  beforeEach(() => {
    vi.mocked(prReady).mockClear();
  });

  const rowOf = (captured: Captured): Record<string, unknown> =>
    (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
  const checkRunCalls = (captured: Captured): number =>
    captured.seams.calls.filter((call): boolean => call.args.join(" ").includes("/check-runs")).length;

  it("gives a MERGED row the state verdict, with no check-run read and no gate call", async () => {
    // No check-runs answer is scripted: a read would throw.
    const captured = await live(LIVE_PR, [viewCall({ state: "MERGED", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }), threadsCall(THREAD_NODES)]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = rowOf(captured);
    expect(row["state"]).toBe("MERGED");
    expect(row["readiness"]).toEqual({
      verdict: "merged",
      reason: "merged — not evaluated: CON-32 readiness is a statement about an open pull request",
      source: "state",
    });
    expect(row["notes"]).toEqual([]);
    expect(checkRunCalls(captured)).toBe(0);
    expect(vi.mocked(prReady)).not.toHaveBeenCalled();
    expect(captured.err.join("\n")).not.toMatch(/readiness gate|mergeable/);
  });

  it("gives a CLOSED row the closed verdict, the same way, whatever case GitHub spells it in", async () => {
    // No head SHA either: a row that is not evaluated has no readiness to miss.
    const captured = await live(LIVE_PR, [viewCall({ state: "closed", headRefOid: null }), threadsCall(THREAD_NODES)]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    expect(rowOf(captured)["notes"]).toEqual([]);
    expect(rowOf(captured)["readiness"]).toEqual({
      verdict: "closed",
      reason: "closed without merging — not evaluated: CON-32 readiness is a statement about an open pull request",
      source: "state",
    });
    expect(checkRunCalls(captured)).toBe(0);
    expect(vi.mocked(prReady)).not.toHaveBeenCalled();
  });

  it("still asks the gate about an OPEN row (the watch sees a real call)", async () => {
    const captured = await live(LIVE_PR, [viewCall(), checkRunsCall([]), threadsCall(THREAD_NODES)]);
    expect(captured.code).toBe(0);
    expect(checkRunCalls(captured)).toBe(1);
    expect(vi.mocked(prReady)).toHaveBeenCalledTimes(1);
  });

  it("links neither a hex colour nor the pull request's own number", async () => {
    const captured = await live(LIVE_PR, [
      viewCall({ state: "MERGED", body: '<span style="color:#000000">tint</span> This is #217 in the stack. Closes #591.' }),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    expect(rowOf(captured)["linked"]).toEqual([591]);
    expect(captured.out.join("\n")).not.toMatch(/#0\b/);
  });
});

describe("readiness, and which authority answered it", () => {
  const withRuns = async (runs: readonly unknown[]): Promise<Captured> =>
    live(LIVE_PR, [viewCall(), checkRunsCall(runs), threadsCall(THREAD_NODES)]);

  const readinessOf = (captured: Captured): unknown =>
    ((JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>)["readiness"];

  it("takes the LATEST run of that name, never the first the array carries (N5)", async () => {
    const captured = await withRuns([
      readinessRun({ started_at: "2026-09-20T09:00:00Z", output: { summary: "ready" } }),
      readinessRun({ started_at: "2026-09-20T11:00:00Z", output: { summary: "not-ready: one thread is unresolved" } }),
    ]);
    expect(readinessOf(captured)).toEqual({
      verdict: "not-ready",
      reason: "not-ready: one thread is unresolved",
      source: "check",
    });
  });

  it("refuses a run that is still IN PROGRESS, and falls through (F1)", async () => {
    const captured = await withRuns([readinessRun({ status: "in_progress", conclusion: null })]);
    expect(readinessOf(captured)).toBeNull();
    expect(captured.err.join("\n")).toMatch(/is 'in_progress', not 'completed'/);
  });

  it("accepts a verdict ONLY from a run that concluded SUCCESS (F1, Copilot #221)", async () => {
    // An ALLOWLIST, not a denylist: the first cut listed the terminal
    // failures, and an absent/null/empty/unfamiliar conclusion stringified to
    // "" -- in no denylist -- so a malformed run saying `ready` was trusted.
    for (const conclusion of ["FAILURE", "CANCELLED", "NEUTRAL", "", null, undefined, "SOMETHING_NEW"]) {
      const captured = await withRuns([readinessRun({ conclusion, output: { summary: "ready" } })]);
      expect(readinessOf(captured), `conclusion ${String(conclusion)} published a verdict`).toBeNull();
      expect(captured.err.join("\n")).toMatch(/not SUCCESS -- only a run that succeeded may publish a readiness verdict/);
    }
    // And SUCCESS still does.
    const good = await withRuns([readinessRun({ conclusion: "SUCCESS", output: { summary: "ready" } })]);
    expect(readinessOf(good)).toEqual({ verdict: "ready", reason: "ready", source: "check" });
  });

  it("never reads output.TITLE as a verdict -- 'Ready to merge' is not a verdict (F1)", async () => {
    const captured = await withRuns([
      readinessRun({ output: { title: "Ready to merge", summary: "See the job log.", text: null } }),
    ]);
    expect(readinessOf(captured)).toBeNull();
    expect(captured.err.join("\n")).toMatch(/names no verdict line/);
  });

  it("is null WITH THE REASON when neither authority can be read", async () => {
    const captured = await live(LIVE_PR, [
      viewCall(),
      { match: `gh ${checkRunsArgv(TARGET, HEAD_SHA).join(" ")}`, result: { code: 1, stderr: "HTTP 403\n" } },
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code).toBe(0);
    // No check run readable, and the in-process gate has no token here.
    expect(readinessOf(captured)).toBeNull();
    expect(captured.err.join("\n")).toMatch(/objects: the readiness gate/);
  });
});

describe("computed readiness uses the real in-process gate (zheref/nen#220)", () => {
  // Only the transport is replaced. A preassembled `source: "computed"` row
  // would pass even if objects.ts stopped calling prReady, or ignored its
  // verdict. Both gate outcomes below must travel through the production gate.
  it.each(["MERGEABLE", "CONFLICTING"])("computes %s without a readiness check, and never combines authorities", async (mergeable) => {
    const root = makeTempDir("nen-objects-computed-");
    const gates = readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8");
    mkdirSync(join(root, "nen"));
    writeFileSync(join(root, "nen", "gates.json"), gates);
    const base = "b".repeat(40);
    const snapshot = vi.fn(async (): Promise<PullRequestSnapshot> => ({
      pullRequest: {
        // main's gate fails closed on a missing state (51de9900): an open PR
        // must say OPEN, or the computed authority is unevaluated.
        state: "OPEN",
        number: 217, mergeable, isDraft: false, headRefOid: HEAD_SHA,
        headRefName: "feature/report", baseRefName: "main", baseRefOid: base,
        author: { login: "someone" }, labels: [], reviewRequests: [],
      },
      defaultBranch: "main", defaultBranchOid: base,
      checkRollup: [{ name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" }],
      checkRollupPageInfo: { hasNextPage: false, endCursor: null },
      reviewRequests: [], reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
    }));
    const source: PrStateSource = {
      pullRequestSnapshot: snapshot,
      reviews: async () => [
        { user: { login: "sasuke" }, state: "APPROVED", commit_id: HEAD_SHA, submitted_at: NOW.toISOString() },
        { user: { login: "tenma" }, state: "APPROVED", commit_id: HEAD_SHA, submitted_at: NOW.toISOString() },
      ],
      reviewThreadsPage: async () => ({ nodes: [], hasNextPage: false, endCursor: null }),
      timeline: async () => [],
      checkRollupPage: async () => { throw new Error("the check rollup has no second page"); },
      reviewRequestsPage: async () => { throw new Error("the review requests have no second page"); },
      fileAtRef: async (_repo, path) => path === "nen/gates.json" ? gates : null,
    };
    const opened = vi.spyOn(defaultDeps, "openSource").mockReturnValue({ ok: true, source });
    const argv = LIVE_PR.map((arg) => arg === COVERAGE_REPO ? root : arg);
    try {
      const computed = await live(argv, [viewCall(), checkRunsCall([]), threadsCall(THREAD_NODES)]);
      expect(computed.code, computed.err.join("\n")).toBe(0);
      const rows = (JSON.parse(computed.out.join("\n")) as { objects: ReportObject[] }).objects;
      const readiness = rows[0]?.readiness;
      expect(rows).toHaveLength(1);
      expect(readiness?.source).toBe("computed");
      expect(readiness?.verdict).toBe(mergeable === "MERGEABLE" ? "ready" : "not-ready");
      expect(readiness?.reason).toMatch(mergeable === "MERGEABLE" ? /^ready$/ : /^not-ready: mergeable=CONFLICTING/);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened).toHaveBeenCalledWith("GH_TOKEN");
      expect(snapshot).toHaveBeenCalledTimes(1);
      expect(snapshot).toHaveBeenCalledWith({ owner: "zheref", repo: "nen", number: 217, typed: "217" }, 217);

      opened.mockClear();
      snapshot.mockClear();
      opened.mockImplementation(() => { throw new Error("a check verdict must never open the computed gate"); });
      const checked = await live(argv, [viewCall(), checkRunsCall([readinessRun()]), threadsCall(THREAD_NODES)]);
      expect(checked.code, checked.err.join("\n")).toBe(0);
      const checkedRows = (JSON.parse(checked.out.join("\n")) as { objects: ReportObject[] }).objects;
      expect(checkedRows).toHaveLength(1);
      expect(checkedRows[0]?.readiness).toEqual({ verdict: "ready", reason: "ready", source: "check" });
      expect(opened).not.toHaveBeenCalled();
      expect(snapshot).not.toHaveBeenCalled();
    } finally {
      opened.mockRestore();
    }
  });
});

describe("--backlog", () => {
  const BACKLOG = ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--target", "zheref/nen", "--backlog", "--json"];

  function openPage(items: readonly unknown[]): ScriptedCall {
    return {
      match: "gh api --method GET repos/zheref/nen/issues?state=open&per_page=100&page=1",
      result: { code: 0, stdout: JSON.stringify(items) },
    };
  }

  it("splits pull_request rows from issues, and back-fills each issue's linked PRs", async () => {
    const captured = await live(BACKLOG, [
      openPage([
        { number: 215, title: "pr threads", labels: [{ name: "nen:severity/high" }], state: "open", html_url: "https://github.com/zheref/nen/issues/215", body: "" },
        { number: 220, title: "reports and reviewers", labels: [], state: "open", html_url: "https://github.com/zheref/nen/issues/220", body: "" },
        { number: 217, title: "the PR", labels: [], state: "open", html_url: "https://github.com/zheref/nen/pull/217", body: "", pull_request: { url: "x" } },
      ]),
      viewCall(),
      checkRunsCall([readinessRun()]),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const objects = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects;
    // Issues first, ascending, then the pull requests -- a stated order, so
    // two reads of an unchanged repository produce a register you can diff.
    expect(objects.map((row): string => `${row.kind}#${row.number}`)).toEqual(["issue#215", "issue#220", "pr#217"]);
    const issue = objects[0] as unknown as Record<string, unknown>;
    expect(issue["state"]).toBe("OPEN");
    expect(issue["labels"]).toEqual(["nen:severity/high"]);
    // The PR's body closes #215 and refs #220, so BOTH issues carry it back.
    expect(issue["linked"]).toEqual([217]);
    expect((objects[1] as unknown as Record<string, unknown>)["linked"]).toEqual([217]);
    expect(issue["readiness"]).toBeNull();
    expect(issue["notes"]).toEqual([]);
  });

  it("reads a named issue on its own through the issues endpoint", async () => {
    const captured = await live(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--target", "zheref/nen", "--issues", "215", "--json"],
      [
        {
          match: `gh ${issueArgv(TARGET, 215).join(" ")}`,
          result: { code: 0, stdout: JSON.stringify({ number: 215, title: "pr threads", labels: [], state: "open", html_url: "u", body: "" }) },
        },
      ],
    );
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const objects = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects;
    expect(objects).toHaveLength(1);
    expect(objects[0]?.kind).toBe("issue");
  });

  it("REFUSES when an issue the caller named cannot be read", async () => {
    const captured = await live(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--target", "zheref/nen", "--issues", "215"],
      [{ match: `gh ${issueArgv(TARGET, 215).join(" ")}`, result: { code: 1, stderr: "HTTP 404\n" } }],
    );
    expect(captured.code).toBe(1);
    expect(captured.err.join("\n")).toMatch(/--issues named/);
  });
});

describe("the human rendering (Feitan F4)", () => {
  it("strips control characters from GitHub-controlled text, and --json keeps them", () => {
    const hostile = `${String.fromCharCode(27)}[2Kerased${String.fromCharCode(7)}`;
    const rows = parseObjects(
      [{ ...PR_ROW, title: hostile, state: `OPEN${hostile}`, notes: [`note ${hostile}`] }],
      "o.json",
    );
    const rendered = renderObjects(rows).join("\n");
    // The terminal never sees the escape...
    expect(rendered).not.toContain(String.fromCharCode(27));
    expect(rendered).not.toContain(String.fromCharCode(7));
    expect(rendered).toContain("erased");
    // ...and the document still holds the real bytes, for the consumer that
    // is about to compare or store the field.
    expect((rows[0] as { title: string }).title).toBe(hostile);
  });
});

// ── the degraded readers, one branch at a time (Nobunaga N1) ───────────────
//
// Every reader on the live path has a fallback, and a fallback nobody has run
// is a fallback nobody knows the shape of. These drive each one through the
// real dispatcher rather than calling it directly, so what is pinned is what a
// caller would see.

describe("every field degrades on its own", () => {
  it("survives a `gh pr view` payload in which almost nothing is the right type", async () => {
    const captured = await live(LIVE_PR, [
      viewCall({
        number: "217",
        headRefOid: null,
        title: 42,
        url: null,
        state: undefined,
        mergeStateStatus: null,
        labels: "not-a-list",
        reviewRequests: [{ name: "zheref/reviewers" }, { neither: true }, "nonsense"],
        body: null,
        statusCheckRollup: null,
      }),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    // The NUMBER falls back to the one the caller asked for, which is the only
    // value that can be trusted when the payload cannot.
    expect(row["number"]).toBe(217);
    expect(row["title"]).toBe("");
    expect(row["url"]).toBe("");
    expect(row["state"]).toBe("");
    expect(row["mergeStateStatus"]).toBe("UNKNOWN");
    expect(row["labels"]).toEqual([]);
    // A team request has `name` and no `login`; the third two are neither.
    expect(row["reviewRequests"]).toEqual(["zheref/reviewers"]);
    expect(row["linked"]).toEqual([]);
    // No head SHA means no readiness -- a verdict is the one thing that must
    // not be computed from a degraded read -- and it says so.
    expect(row["readiness"]).toBeNull();
    expect((row["notes"] as string[]).join(" ")).toMatch(/head SHA could not be read/);
    // And NO check-run call was made, because there was no SHA to ask about:
    // an unscripted call here would have thrown.
    expect(row["checks"]).toEqual({ total: 0, green: 0, red: 0, pending: 0 });
  });

  it("counts a lenient rollup by conclusion, then by legacy state, and pends what it cannot read", async () => {
    const captured = await live(LIVE_PR, [
      viewCall({
        statusCheckRollup: [
          // Unreadable `conclusion` -- the case that used to delete the row.
          { __typename: "CheckRun", name: "flight", conclusion: "" },
          { __typename: "CheckRun", name: "ok", conclusion: "SUCCESS" },
          { __typename: "CheckRun", name: "skipped", conclusion: "SKIPPED" },
          { __typename: "CheckRun", name: "bad", conclusion: "FAILURE" },
          { __typename: "CheckRun", name: "queued", conclusion: "QUEUED" },
          // A legacy StatusContext carries `state`, never `conclusion`.
          { __typename: "StatusContext", context: "legacy-green", state: "SUCCESS" },
          { __typename: "StatusContext", context: "legacy-waiting", state: "PENDING" },
          { __typename: "StatusContext", context: "legacy-bad", state: "ERROR" },
          // A word nen has never heard of is pending, never green.
          { __typename: "CheckRun", name: "novel", conclusion: "SOMETHING_NEW" },
          "not even an object",
        ],
      }),
      checkRunsCall([readinessRun()]),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    // green: ok, skipped, legacy-green. red: bad, legacy-bad, novel.
    // pending: flight, queued, legacy-waiting, the non-object.
    expect(row["checks"]).toEqual({ total: 10, green: 3, red: 3, pending: 4 });
  });

  it("takes a check-runs answer that is not JSON, or carries no list, as no check run", async () => {
    const captured = await live(LIVE_PR, [
      viewCall(),
      { match: `gh ${checkRunsArgv(TARGET, HEAD_SHA).join(" ")}`, result: { code: 0, stdout: "<html>not json" } },
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    // It falls through to the gate, which has no token here, so null with the
    // gate's own reason -- never a verdict invented from an unreadable answer.
    expect(row["readiness"]).toBeNull();
  });

  it("takes a check-runs answer with no `readiness` run as nothing to read", async () => {
    const captured = await live(LIVE_PR, [
      viewCall(),
      checkRunsCall([{ name: "build", status: "completed", conclusion: "SUCCESS" }]),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    expect(row["readiness"]).toBeNull();
    // No complaint about a check run that simply is not there: a repository
    // that publishes none is the ordinary case, not a degradation. The one
    // note is the GATE's reason for the null readiness (Nobunaga N7), with the
    // checkout's absolute path kept off the row.
    const notes = row["notes"] as string[];
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^the readiness gate produced no report for zheref\/nen#217/);
    expect(notes.join("\n")).not.toMatch(/check run/);
    expect(notes.join("\n")).not.toContain(COVERAGE_REPO);
    // The SAME form on every platform: the remainder of a redacted path is
    // written with '/' whatever separator the gate's host used.
    expect(notes[0]).toContain("'<repo>/nen/gates.json'");
    expect(notes[0]).not.toMatch(/<repo>\\/);
  });
});

describe("the read seam's remaining refusals", () => {
  const bad = (over: Record<string, unknown>): (() => unknown) => (): unknown =>
    parseObjects([{ ...PR_ROW, ...over }], "o.json");

  it("refuses a `linked` that is not a list of whole numbers", () => {
    expect(bad({ linked: [85, 1.5] })).toThrow(/has 'linked' that is not a list of whole numbers/);
    expect(bad({ linked: "85" })).toThrow(/has 'linked' that is not a list of whole numbers/);
  });

  it("refuses a `readiness` that is a list, and one missing its verdict or reason", () => {
    expect(bad({ readiness: ["ready"] })).toThrow(/which is neither null nor a verdict object/);
    expect(bad({ readiness: { verdict: "ready", source: "check" } })).toThrow(
      /without a string 'verdict' and 'reason'/,
    );
  });

  it("refuses a `notes` that is there and is not a list of strings, and accepts an absent one", () => {
    expect(bad({ notes: "one note" })).toThrow(/has 'notes' that is not a list of strings/);
    expect(bad({ notes: [1, 2] })).toThrow(/has 'notes' that is not a list of strings/);
    // Absent is the empty list: a row written before this field existed is a
    // valid row.
    const without = { ...PR_ROW };
    delete (without as Record<string, unknown>)["notes"];
    expect((parseObjects([without], "o.json")[0] as { notes: readonly string[] }).notes).toEqual([]);
  });

  it("refuses a `checks` that is not an object of counts, and a negative count", () => {
    expect(bad({ checks: [4, 4, 0, 0] })).toThrow(/not an object of counts/);
    expect(bad({ checks: { total: 4, green: -1, red: 0, pending: 0 } })).toThrow(
      /has 'checks\.green' of a number, not a whole count/,
    );
  });

  it("refuses a row that is not an object at all, naming its index", () => {
    expect(() => parseObjects([PR_ROW, null], "o.json")).toThrow(/row 1 is null, not an object/);
    expect(() => parseObjects([["pr", 87]], "o.json")).toThrow(/row 0 is a list of 2, not an object/);
  });

  // zheref/nen#639: registers published before the reference pattern was
  // tightened carry `linked: [0]` from a hex colour. They still load.
  it("leaves a non-positive `linked` entry out with a note, and still loads the file", () => {
    const [pr, issue] = parseObjects([{ ...PR_ROW, linked: [0, 85] }, { ...ISSUE_ROW, linked: [87, 0] }], "o.json") as ReportObject[];
    expect(pr?.linked).toEqual([85]);
    expect(pr?.notes).toEqual(["linked[] carried 0, which numbers no issue or pull request; left out"]);
    expect(issue?.linked).toEqual([87]);
    expect(issue?.notes).toEqual(["linked[] carried 0, which numbers no issue or pull request; left out"]);
    expect(renderObjects([pr as ReportObject]).join("\n")).not.toMatch(/#0\b/);
  });

  it("leaves a row's own number out of its `linked`, silently, as the live path does", () => {
    const [pr, issue] = parseObjects([{ ...PR_ROW, linked: [85, 87] }, { ...ISSUE_ROW, linked: [85, 87] }], "o.json") as ReportObject[];
    expect(pr?.linked).toEqual([85]);
    expect(pr?.notes).toEqual([]);
    expect(issue?.linked).toEqual([87]);
    expect(issue?.notes).toEqual([]);
  });

  it("accepts `source: \"state\"` on a MERGED or CLOSED row and refuses it on an OPEN one", () => {
    const merged = { verdict: "merged", reason: "merged — not evaluated: CON-32 readiness is a statement about an open pull request", source: "state" };
    expect(parseObjects([{ ...PR_ROW, state: "MERGED", readiness: merged }], "o.json")[0]?.readiness).toEqual(merged);
    const closed = { verdict: "closed", reason: "closed without merging — not evaluated: CON-32 readiness is a statement about an open pull request", source: "state" };
    expect(parseObjects([{ ...PR_ROW, state: "CLOSED", readiness: closed }], "o.json")[0]?.readiness).toEqual(closed);
    expect(bad({ state: "OPEN", readiness: merged })).toThrow(/row 0 has 'readiness.source' 'state' on a pull request whose state is 'OPEN'/);
    expect(bad({ state: "open", readiness: merged })).toThrow(/'state' on a pull request whose state is 'open'/);
  });

  it("refuses a `state` source on an empty or unknown state, and one whose verdict is not the state's", () => {
    const merged = { verdict: "merged", reason: "merged — not evaluated", source: "state" };
    expect(bad({ state: "", readiness: merged })).toThrow(/row 0 has 'readiness.source' 'state' on a pull request whose state is ''/);
    expect(bad({ state: "DRAFT", readiness: merged })).toThrow(/whose state is 'DRAFT'/);
    expect(bad({ state: "MERGED", readiness: { ...merged, verdict: "ready" } })).toThrow(
      /'state' with verdict 'ready' on a MERGED pull request, whose state verdict is 'merged'/,
    );
    expect(bad({ state: "CLOSED", readiness: merged })).toThrow(/with verdict 'merged' on a CLOSED pull request, whose state verdict is 'closed'/);
  });

  it("shows the state verdict, with a note, on a retained MERGED or CLOSED row carrying an older verdict", () => {
    const stale = { verdict: "not-ready", reason: "not-ready: mergeable=UNKNOWN (expected MERGEABLE)", source: "computed" };
    const [merged] = parseObjects([{ ...PR_ROW, state: "MERGED", readiness: stale }], "o.json") as ReportObject[];
    expect(merged?.readiness).toEqual({
      verdict: "merged",
      reason: "merged — not evaluated: CON-32 readiness is a statement about an open pull request",
      source: "state",
    });
    expect(merged?.notes).toEqual([
      "readiness 'not-ready: mergeable=UNKNOWN (expected MERGEABLE)' was read before this pull request was merged; the merged state is shown instead",
    ]);
    const [closed] = parseObjects([{ ...PR_ROW, state: "CLOSED", readiness: { verdict: "ready", reason: "", source: "check" } }], "o.json") as ReportObject[];
    expect(closed?.readiness).toEqual({
      verdict: "closed",
      reason: "closed without merging — not evaluated: CON-32 readiness is a statement about an open pull request",
      source: "state",
    });
    expect(closed?.notes).toEqual(["readiness 'ready' was read before this pull request was closed; the closed state is shown instead"]);
    // A retained row with NO readiness is settled too.
    const [unreadMerged, unreadClosed] = parseObjects(
      [{ ...PR_ROW, state: "MERGED", readiness: null }, { ...PR_ROW, number: 88, state: "CLOSED", readiness: null }],
      "o.json",
    ) as ReportObject[];
    expect(unreadMerged?.readiness).toMatchObject({ verdict: "merged", source: "state" });
    expect(unreadMerged?.notes).toEqual(["no readiness was retained for this merged pull request; the merged state is shown"]);
    expect(unreadClosed?.readiness).toMatchObject({ verdict: "closed", source: "state" });
    expect(unreadClosed?.notes).toEqual(["no readiness was retained for this closed pull request; the closed state is shown"]);
    expect(parseObjects([{ ...PR_ROW, readiness: null }], "o.json")[0]?.readiness).toBeNull();
    // An OPEN row's verdict is the file's, untouched.
    expect(parseObjects([{ ...PR_ROW, readiness: stale }], "o.json")[0]?.readiness).toEqual(stale);
  });
});

// ── Copilot #221: the register's remaining holes ──────────────────────────

describe("--prs / --issues take POSITIVE numbers (thread …ctb)", () => {
  it("refuses 0 at the boundary, before any call", async () => {
    for (const flag of ["--prs", "--issues"]) {
      const captured = await capture([
        "report",
        "data",
        "--repo",
        COVERAGE_REPO,
        "--base",
        "main",
        "--target",
        "zheref/nen",
        flag,
        "0",
      ]);
      expect(captured.code, `${flag} 0 was accepted`).toBe(2);
      expect(captured.err.join("\n")).toMatch(/which is not an object: GitHub numbers issues and pull requests from 1/);
      // Nothing was read: no gh call is scripted, and an unscripted one throws.
      expect(captured.seams.calls.every((call): boolean => call.command === "git")).toBe(true);
    }
  });

  it("names every offending entry in a list, not just the first", async () => {
    const captured = await capture([
      "report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--target", "zheref/nen", "--prs", "0,87,0",
    ]);
    expect(captured.code).toBe(2);
    expect(captured.err.join("\n")).toMatch(/numbers that are not an object/);
  });
});

describe("the check-runs read is paginated (thread …ctf)", () => {
  function page(runs: readonly unknown[], pageNumber: number): ScriptedCall {
    return {
      match: `gh ${checkRunsArgv(TARGET, HEAD_SHA, pageNumber).join(" ")}`,
      result: { code: 0, stdout: JSON.stringify({ check_runs: runs }) },
    };
  }

  /** 100 filler runs, so the first page comes back FULL and the walk goes on. */
  const FULL_PAGE = Array.from({ length: 100 }, (_, index): unknown => ({
    name: `filler-${index}`,
    status: "completed",
    conclusion: "SUCCESS",
    started_at: "2026-09-20T08:00:00Z",
  }));

  it("finds a newer readiness run that is not on the first page", async () => {
    // The defect: page one carries an OLD readiness run, page two the current
    // one -- and reading one page published the stale verdict as though it
    // were the head's own.
    const captured = await live(LIVE_PR, [
      viewCall(),
      page([...FULL_PAGE.slice(0, 99), readinessRun({ started_at: "2026-09-20T09:00:00Z", output: { summary: "ready" } })], 1),
      page([readinessRun({ started_at: "2026-09-20T11:00:00Z", output: { summary: "not-ready: a thread is unresolved" } })], 2),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    expect(row["readiness"]).toEqual({
      verdict: "not-ready",
      reason: "not-ready: a thread is unresolved",
      source: "check",
    });
  });

  it("stops at the first SHORT page, without asking for one more", async () => {
    // A second page is not scripted, so requesting one would throw.
    const captured = await live(LIVE_PR, [viewCall(), page([readinessRun()], 1), threadsCall(THREAD_NODES)]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
  });

  it("FAILS CLOSED to the gate when a later page cannot be read", async () => {
    const captured = await live(LIVE_PR, [
      viewCall(),
      page(FULL_PAGE, 1),
      { match: `gh ${checkRunsArgv(TARGET, HEAD_SHA, 2).join(" ")}`, result: { code: 1, stderr: "HTTP 502\n" } },
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    // A partial set is as untrustworthy as none for a question decided by
    // recency, so the check-run route is abandoned rather than answered from.
    expect(row["readiness"]).toBeNull();
  });
});

describe("every degraded field is named (threads …ctk and …ctq)", () => {
  it("names each coerced PR field in notes[] and on stderr", async () => {
    const captured = await live(LIVE_PR, [
      viewCall({
        title: 42,
        url: { href: "x" },
        state: ["OPEN"],
        mergeStateStatus: 7,
        labels: "not-a-list",
        reviewRequests: [{ login: "ok" }, { neither: true }],
      }),
      checkRunsCall([readinessRun()]),
      threadsCall(THREAD_NODES),
    ]);
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    const notes = (row["notes"] as string[]).join("\n");
    for (const field of ["title", "url", "state", "mergeStateStatus", "labels", "reviewRequests"]) {
      expect(notes, `'${field}' was coerced without saying so`).toContain(`'${field}'`);
    }
    // And the operator watching the run sees the same lines.
    expect(captured.err.join("\n")).toMatch(/'title' was not a string/);
    // A row with missing GitHub data no longer looks complete.
    expect(row["title"]).toBe("");
    expect(row["reviewRequests"]).toEqual(["ok"]);
  });

  it("requires the object NUMBER to be a positive whole number (Copilot #221 round 2)", async () => {
    // `typeof value === "number"` admitted 0, -1, 1.5, NaN and Infinity --
    // none of which GitHub numbers an object with, and every one of which
    // would become this row's identity: the key `linked[]` points at and the
    // key a reader looks it up by. The CLI boundary refuses exactly this
    // shape on `--prs`; so does the payload now.
    for (const number of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "217"]) {
      const captured = await live(LIVE_PR, [
        viewCall({ number }),
        checkRunsCall([readinessRun()]),
        threadsCall(THREAD_NODES),
      ]);
      expect(captured.code, captured.err.join("\n")).toBe(0);
      const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
      // It falls back to the number the invocation named...
      expect(row["number"], `number ${String(number)} was published as the row's identity`).toBe(217);
      // ...and says so, in the row and on stderr.
      expect((row["notes"] as string[]).join("\n")).toMatch(/'number' was not a positive whole number/);
      expect(captured.err.join("\n")).toMatch(/'number' was not a positive whole number/);
    }
  });

  it("stays quiet about a field that is legitimately absent", async () => {
    // A pull request with no body carries `body: null`, which is not a
    // degradation -- only a value of the WRONG TYPE is announced.
    const captured = await live(LIVE_PR, [viewCall({ body: null }), checkRunsCall([readinessRun()]), threadsCall(THREAD_NODES)]);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    expect(row["notes"]).toEqual([]);
  });

  it("gives an ISSUE row the same field-by-field contract as a pull request", async () => {
    // It used to be a cast: a `labels` that was not a list THREW on `.map`,
    // taking the whole verb down over a display field.
    const captured = await live(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--target", "zheref/nen", "--issues", "215", "--json"],
      [
        {
          match: `gh ${issueArgv(TARGET, 215).join(" ")}`,
          result: {
            code: 0,
            stdout: JSON.stringify({
              number: "215",
              title: null,
              html_url: 9,
              state: { open: true },
              labels: [{ name: "ok" }, { name: 7 }, "nonsense"],
            }),
          },
        },
      ],
    );
    expect(captured.code, captured.err.join("\n")).toBe(0);
    const row = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects[0] as unknown as Record<string, unknown>;
    // The row SURVIVES, keyed by the number the caller named...
    expect(row["number"]).toBe(215);
    // ...a non-string label name is dropped rather than published as a
    // non-string under a key the contract says is a list of strings...
    expect(row["labels"]).toEqual(["ok"]);
    // ...and every coercion is named, in the row and on stderr.
    const notes = (row["notes"] as string[]).join("\n");
    expect(notes).toContain("'number'");
    expect(notes).toContain("'html_url'");
    expect(notes).toContain("'state'");
    expect(notes).toMatch(/2 of 3 'labels'/);
    expect(captured.err.join("\n")).toMatch(/zheref\/nen#215: 'html_url' was not a string/);
  });

  it("leaves a backlog row with no numeric number out, naming it on stderr", async () => {
    const captured = await live(
      ["report", "data", "--repo", COVERAGE_REPO, "--base", "main", "--target", "zheref/nen", "--backlog", "--json"],
      [
        {
          match: "gh api --method GET repos/zheref/nen/issues?state=open&per_page=100&page=1",
          result: {
            code: 0,
            stdout: JSON.stringify([
              { number: 215, title: "ok", labels: [], state: "open", html_url: "u" },
              { title: "no number at all", labels: [], state: "open", html_url: "u" },
            ]),
          },
        },
      ],
    );
    expect(captured.code).toBe(0);
    const objects = (JSON.parse(captured.out.join("\n")) as { objects: ReportObject[] }).objects;
    // The number is the identity every other field is keyed by, and it is the
    // one field there is no degrading around.
    expect(objects.map((row): number => row.number)).toEqual([215]);
    expect(captured.err.join("\n")).toMatch(/carried no numeric 'number' and could not be identified/);
  });
});

describe("redactRoot is separator-agnostic (NN-PR-#365, Windows)", () => {
  it("redacts a win32 root in either spelling and writes the remainder with '/'", () => {
    const root = "C:\\runner\\work\\repo";
    expect(redactRoot("looked for at 'C:\\runner\\work\\repo\\nen\\gates.json'", root)).toBe("looked for at '<repo>/nen/gates.json'");
    expect(redactRoot("looked for at 'C:/runner/work/repo/nen/gates.json'", root)).toBe("looked for at '<repo>/nen/gates.json'");
  });

  it("leaves a POSIX path the same shape, and a line without the root untouched", () => {
    expect(redactRoot("at '/home/u/repo/nen/gates.json'", "/home/u/repo")).toBe("at '<repo>/nen/gates.json'");
    expect(redactRoot("no path here", "/home/u/repo")).toBe("no path here");
  });
});
