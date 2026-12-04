// src/pr/mergeunit.test.ts -- `nen pr merge <ref> --release-unit`: the bounded
// merge's gate composition -- pr ready, head pin, pr body-check, release
// unit-check (policy read from the pull request's BASE), and whose-pr.

import { describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import { BANKAI_REPO } from "../schema/fixtures/paths.js";
import type { PrReadyDeps } from "../verbs/pr_ready.js";
import type { PrRef, PrStateSource } from "../github/pr_state.js";
import type { PullRequestSnapshot } from "../github/graphql.js";
import { EXIT_GH_NOT_RUNNABLE, EXIT_GH_REFUSED, MergeUnitUsageError, mergeUnit, runReadyGate } from "./mergeunit.js";
import { manifest, sha, VERSION_FILE, withOptIn } from "./version_collision.testkit.js";
import type { ReleaseUnitEntry } from "../schema/workflow.js";

const HEAD = "cafebabe";
const BASE = "deadbeef";

// A checkout carrying a real nen/gates.json copied from BANKAI_REPO
// (../schema/fixtures/bankai-repo) -- 'pr ready' needs it to resolve
// reviewer identities, and 'zheref/example#9' is judged against sasuke/tenma
// exactly as ../verbs/pr_ready.test.ts's own fixture is. This module's OWN
// concern (release.unitPaths) now comes from the pull request's BASE over
// the GitHub API, never from a local nen/workflow.json, so none is written
// here.
function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "nen-merge-unit-"));
  mkdirSync(join(dir, "nen"), { recursive: true });
  copyFileSync(join(BANKAI_REPO, "nen", "gates.json"), join(dir, "nen", "gates.json"));
  return dir;
}

// A fully-passing PR, exactly ../verbs/pr_ready.test.ts's own `stubSource()`
// fixture: two APPROVED reviews at the head SHA, one green required check, no
// owed round. `zheref/example`'s reviewers/approvers -- `sasuke`, `tenma` --
// are read from GH_TOKEN-less deps below (pr_ready never touches gates.json
// through this path -- see readyDeps()).
function readySource(head: string = HEAD): PrStateSource {
  const snapshot: PullRequestSnapshot = {
    pullRequest: {
      state: "OPEN",
      number: 9,
      mergeable: "MERGEABLE",
      isDraft: false,
      headRefOid: head,
      headRefName: "feature/x",
      baseRefName: "main",
      baseRefOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      author: { login: "someone" },
      labels: [],
      reviewRequests: [],
    },
    defaultBranch: "main",
    defaultBranchOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    checkRollup: [{ name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" }],
    checkRollupPageInfo: { hasNextPage: false, endCursor: null },
    reviewRequests: [],
    reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
  };
  return {
    pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => snapshot,
    reviews: async (): Promise<unknown[]> => [
      { user: { login: "sasuke" }, state: "APPROVED", commit_id: head, submitted_at: "2025-01-01T00:00:00Z" },
      { user: { login: "tenma" }, state: "APPROVED", commit_id: head, submitted_at: "2025-01-01T00:00:00Z" },
    ],
    reviewThreadsPage: async () => ({ nodes: [], hasNextPage: false, endCursor: null }),
    timeline: async (): Promise<unknown[]> => [],
    checkRollupPage: async (): Promise<never> => {
      throw new Error("should not paginate");
    },
    reviewRequestsPage: async (): Promise<never> => {
      throw new Error("should not paginate");
    },
    // Base and default tip coincide in this fixture; their one immutable read
    // supplies both sides of #403's intersection and #372's base identities.
    fileAtRef: async (): Promise<string | null> => readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"),
  };
}

function readyDeps(source: PrStateSource | null): PrReadyDeps {
  return {
    now: (): string => "2025-01-01T00:00:00Z",
    executable: (): string => "/opt/nen/nen-linux-x64",
    openSource: (): { ok: true; source: PrStateSource } | { ok: false; message: string } =>
      source === null ? { ok: false, message: "no usable token" } : { ok: true, source },
    localCheckout: (): null => null,
  };
}

const REQUIREMENTS = [{ name: "how to verify", pattern: "## How to verify" }];
const GOOD_BODY = "## Summary\ndone\n\n## How to verify\nrun the tests\n";

const ORIGIN_CALL: ScriptedCall = {
  match: "git remote get-url origin",
  result: { code: 0, stdout: "https://github.com/zheref/example.git\n" },
};

function prOnceCall(overrides: Partial<{ headRefOid: string; baseRefOid: string; body: string; isCrossRepository: boolean; author: string | null; state: string }> = {}): ScriptedCall {
  return {
    match: "gh pr view 9 --repo zheref/example --json headRefOid,baseRefOid,body,isCrossRepository,author,state",
    result: {
      code: 0,
      stdout: JSON.stringify({
        headRefOid: overrides.headRefOid ?? HEAD,
        baseRefOid: overrides.baseRefOid ?? BASE,
        body: overrides.body ?? GOOD_BODY,
        isCrossRepository: overrides.isCrossRepository ?? false,
        author: overrides.author === null ? null : { login: overrides.author ?? "someone" },
        state: overrides.state ?? "OPEN",
      }),
    },
  };
}

function workflowContentsCall(
  unitPaths: readonly ReleaseUnitEntry[] | null = ["src/unit/**"],
  base: string = BASE,
): ScriptedCall {
  const body = unitPaths === null ? {} : { release: { unitPaths } };
  const content = Buffer.from(JSON.stringify(body)).toString("base64");
  return {
    match: `gh api repos/zheref/example/contents/nen/workflow.json?ref=${base}`,
    result: { code: 0, stdout: JSON.stringify({ content, encoding: "base64" }) },
  };
}

function changedFilesCall(files: readonly { filename: string; previous_filename?: string; status?: string }[] = [{ filename: "src/unit/a.ts" }]): readonly ScriptedCall[] {
  return [
    { match: "gh api --paginate --slurp repos/zheref/example/pulls/9/files", result: { code: 0, stdout: JSON.stringify(files) } },
    { match: "gh api repos/zheref/example/pulls/9", result: { code: 0, stdout: JSON.stringify({ changed_files: files.length }) } },
  ];
}

function treeCall(entries: readonly { path: string; mode: string }[] = [{ path: "src/unit/a.ts", mode: "100644" }], sha: string = HEAD): ScriptedCall {
  return {
    match: `gh api repos/zheref/example/git/trees/${sha}?recursive=1`,
    result: { code: 0, stdout: JSON.stringify({ tree: entries }) },
  };
}

/** The base tree call: same shape as `treeCall`, keyed on `BASE` unless told otherwise. */
function baseTreeCall(entries: readonly { path: string; mode: string }[] = [{ path: "src/unit/a.ts", mode: "100644" }], base: string = BASE): ScriptedCall {
  return treeCall(entries, base);
}

const VIEWER_CALL: ScriptedCall = { match: "gh api user --jq .login", result: { code: 0, stdout: "someone\n" } };

/** Every call a fully-passing run makes, in the order this module makes them. */
function passingScript(): ScriptedCall[] {
  return [ORIGIN_CALL, prOnceCall(), ...changedFilesCall(), workflowContentsCall(), treeCall(), baseTreeCall(), VIEWER_CALL];
}

async function run(
  root: string,
  script: readonly ScriptedCall[],
  overrides: Partial<Parameters<typeof mergeUnit>[0]> = {},
): ReturnType<typeof mergeUnit> {
  return mergeUnit({
    typedRef: "zheref/example#9",
    repoFlag: root,
    requirements: REQUIREMENTS,
    run: false,
    seams: new ScriptedSeams(script),
    root,
    deps: readyDeps(readySource()),
    ...overrides,
  });
}

describe("mergeUnit -- every gate evaluated, every verdict line quoted", () => {
  it.each(["removed", "added", "modified", "renamed", undefined])("enforces BASE deletion-only policy for %s without merging", async (status) => {
    const root = tmpRoot();
    writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ release: { unitPaths: ["changelog.d/"] } }));
    const changed = { filename: "changelog.d/425.md", ...(status === undefined ? {} : { status }), ...(status === "renamed" ? { previous_filename: "changelog.d/old.md" } : {}) };
    const script = [
      ORIGIN_CALL, prOnceCall(), ...changedFilesCall([changed]),
      workflowContentsCall([{ path: "changelog.d/", deleteOnly: true }]),
      treeCall(status === "removed" ? [] : [{ path: "changelog.d/425.md", mode: "100644" }]),
      baseTreeCall([{ path: status === "renamed" ? "changelog.d/old.md" : "changelog.d/425.md", mode: "100644" }]), VIEWER_CALL,
    ];
    const seams = new ScriptedSeams(script);
    const outcome = await run(root, script, { run: status !== "removed", seams });
    expect(outcome.report.unitOk).toBe(status === "removed");
    expect(outcome.report.ran).toBe(false);
    if (status !== "removed") expect(outcome.lines.join("\n")).toContain('outside: "changelog.d/425.md"');
    expect(seams.calls.some((call): boolean => call.command === "gh" && call.args[0] === "pr" && call.args[1] === "merge")).toBe(false);
  });

  it.each([
    { before: "context\npin 1\n", after: "context\npin 2\n", ok: true },
    { before: "context\npin 1\n", after: "pin 2\n", ok: false },
    { before: "context\npin 1\n", after: "context\npin 2\npayload();\n", ok: false },
    { before: "context\npin 1\n", after: null, ok: false },
    { before: "pin " + "1".repeat(65_536) + "\n", after: "pin 2\n", ok: false },
  ])("enforces the BASE's line bound before any merge (ok=$ok)", async ({ before, after, ok }) => {
    const root = tmpRoot();
    // A locally widened policy cannot waive the base's content bound.
    writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ release: { unitPaths: ["README.md"] } }));
    const script: readonly ScriptedCall[] = [
      ORIGIN_CALL, prOnceCall(),
      ...changedFilesCall([{ filename: "README.md" }]),
      workflowContentsCall([{ path: "README.md", lines: ["pin [0-9]+"] }]),
      { match: "gh api repos/zheref/example/compare/deadbeef...cafebabe", result: { code: 0, stdout: '{"merge_base_commit":{"sha":"merge-base"}}' } },
      { match: "gh api repos/zheref/example/contents/README.md?ref=merge-base", result: { code: 0, stdout: JSON.stringify({ content: Buffer.from(before).toString("base64") }) } },
      { match: "gh api repos/zheref/example/contents/README.md?ref=cafebabe", result: { code: after === null ? 1 : 0, stdout: after === null ? "" : JSON.stringify({ content: Buffer.from(after).toString("base64") }), stderr: after === null ? "not found" : "" } },
      treeCall([{ path: "README.md", mode: "100644" }]), baseTreeCall([{ path: "README.md", mode: "100644" }]), VIEWER_CALL,
    ];
    const seams = new ScriptedSeams(script);
    const outcome = await run(root, script, { run: !ok, seams });
    expect(outcome.report.unitOk).toBe(ok);
    expect(outcome.report.ran).toBe(false);
    expect(seams.calls.some((call): boolean => call.command === "gh" && call.args[0] === "pr" && call.args[1] === "merge")).toBe(false);
    if (!ok) expect(outcome.lines.join("\n")).toContain("outside (line-scoped)");
    if (before.length > 65_536) expect(outcome.lines.join("\n")).toContain("line matching exceeded its length bound");
  });

  it("refuses a same-named directory under an exact file string without running gh merge", async () => {
    const root = tmpRoot();
    const script = [
      ORIGIN_CALL, prOnceCall(), ...changedFilesCall([{ filename: "README.md/payload.ts" }]),
      workflowContentsCall(["=README.md"]),
      treeCall([{ path: "README.md/payload.ts", mode: "100644" }]), baseTreeCall([]), VIEWER_CALL,
    ];
    const seams = new ScriptedSeams(script);
    const outcome = await run(root, script, { run: true, seams });
    expect(outcome.report.unitOk).toBe(false);
    expect(outcome.lines.join("\n")).toContain('outside: "README.md/payload.ts"');
    expect(seams.calls.some((call): boolean => call.command === "gh" && call.args[1] === "merge")).toBe(false);
  });

  it("refuses a ref it cannot parse", async () => {
    const root = tmpRoot();
    await expect(
      mergeUnit({
        typedRef: "not-a-ref",
        repoFlag: root,
        requirements: REQUIREMENTS,
        run: false,
        seams: new ScriptedSeams([]),
        root,
        deps: readyDeps(null),
      }),
    ).rejects.toThrow(MergeUnitUsageError);
  });

  it("refuses when --repo's origin names a different repository than the ref (item 7)", async () => {
    const root = tmpRoot();
    const script: readonly ScriptedCall[] = [
      { match: "git remote get-url origin", result: { code: 0, stdout: "https://github.com/someone-else/other.git\n" } },
    ];
    await expect(run(root, script)).rejects.toThrow(/must be the same repository/);
  });

  // zheref/nen#269: `pr ready HA#117` worked and `pr merge HA#117` refused
  // 'HA' as "not an owner/name slug". The code now resolves through --repo's
  // own nen/repos.json by pr ready's own lookup.
  describe("a <CODE>#<n> ref (zheref/nen#269)", () => {
    /** tmpRoot() plus a registry in which EX is this checkout's own repository and OT is another. */
    function codedRoot(): string {
      const root = tmpRoot();
      writeFileSync(
        join(root, "nen", "repos.json"),
        JSON.stringify({
          consumers: [
            { repo: "zheref/example", consumes: [], code: "EX" },
            { repo: "zheref/other", consumes: [], code: "OT" },
          ],
        }),
      );
      return root;
    }

    const commandLines = (seams: ScriptedSeams): string[] =>
      seams.calls.map((call): string => [call.command, ...call.args].join(" "));

    it("resolves the code through --repo's registry and plans exactly what owner/name#n would", async () => {
      const root = codedRoot();
      const outcome = await run(root, passingScript(), { typedRef: "EX#9" });
      expect(outcome.report.ok).toBe(true);
      expect(outcome.report.target).toBe("zheref/example");
      expect(outcome.report.pr).toBe(9);
      expect(outcome.report.mergeArgv).toEqual([
        "pr", "merge", "9", "--repo", "zheref/example", "--merge", "--match-head-commit", HEAD,
      ]);
    });

    it("is case-insensitive about the code, as pr ready is", async () => {
      const root = codedRoot();
      const outcome = await run(root, passingScript(), { typedRef: "ex#9" });
      expect(outcome.report.target).toBe("zheref/example");
    });

    it("REFUSES a code that resolves to a repository other than --repo's origin -- never merges the wrong repo", async () => {
      const root = codedRoot();
      const seams = new ScriptedSeams([ORIGIN_CALL]);
      await expect(
        mergeUnit({ typedRef: "OT#9", repoFlag: root, requirements: REQUIREMENTS, run: true, seams, root, deps: readyDeps(readySource()) }),
      ).rejects.toThrow(/'OT#9' resolves 'OT' to 'zheref\/other' through --repo's own registry, but '--repo' at '.*' has an origin of 'zheref\/example'/);
      // Refused before any gate ran: nothing but the origin read reached a tool.
      expect(commandLines(seams)).toEqual(["git remote get-url origin"]);
    });

    it("refuses an unknown code (a usage error naming the known codes), before any tool is called", async () => {
      const root = codedRoot();
      const seams = new ScriptedSeams([]);
      const error = await mergeUnit({ typedRef: "ZZ#9", repoFlag: root, requirements: REQUIREMENTS, run: false, seams, root, deps: readyDeps(null) }).catch(
        (caught: unknown): unknown => caught,
      );
      expect(error).toBeInstanceOf(MergeUnitUsageError);
      expect((error as Error).message).toMatch(/'ZZ' is not a product code/);
      expect((error as Error).message).toMatch(/Known codes: EX, OT/);
      expect(seams.calls).toEqual([]);
    });

    it("refuses a code when --repo carries no registry, naming the file", async () => {
      const root = tmpRoot();
      await expect(run(root, [], { typedRef: "EX#9" })).rejects.toThrow(/resolved through --repo's own registry, and it could not be read/);
    });

    it("refuses the no-'#' shorthand pr ready accepts -- a merging verb takes only the unambiguous form", async () => {
      const root = codedRoot();
      await expect(run(root, [], { typedRef: "EX9" })).rejects.toThrow(/the '#' required/);
    });
  });

  it("plans (no --run) when every gate passes, and never touches gh's merge endpoint", async () => {
    const root = tmpRoot();
    const outcome = await run(root, passingScript());
    expect(outcome.report.ok).toBe(true);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.judgedHead).toBe(HEAD);
    expect(outcome.report.mergeArgv).toEqual([
      "pr", "merge", "9", "--repo", "zheref/example", "--merge", "--match-head-commit", HEAD,
    ]);
    expect(outcome.lines.join("\n")).toMatch(/pr ready: ready/);
    expect(outcome.lines.join("\n")).toMatch(/head pin: pinned to cafebabe/);
    expect(outcome.lines.join("\n")).toMatch(/plan only \(pass --run to execute\)/);
  });

  it("refuses a live plugin-version collision through its in-process readiness gate (zheref/nen#663, AC-3)", async () => {
    // The base tip already carries the version the head proposes; every check
    // is green and the head is unchanged. Only the live limb refuses.
    const plain = readySource();
    const source: PrStateSource = {
      ...plain,
      fileAtRef: async (_repo, path): Promise<string | null> =>
        path === "nen/gates.json" ? withOptIn(readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8")) : path === VERSION_FILE ? manifest("1.4.0") : null,
      pullRequestFiles: async (): Promise<unknown[]> => [{ filename: "claude/skills/x.md" }],
      // The cursor-paged connection the reader walks: one empty page, the subject not listed.
      openPullRequestsPage: async (): Promise<unknown> => ({ nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }),
      branchTip: async (_repo, branch): Promise<string> => sha(branch === "main" ? "d1" : "e2"),
      mergeBase: async (): Promise<string> => sha("0a"),
    };
    const outcome = await run(tmpRoot(), passingScript(), { deps: readyDeps(source) });
    expect(outcome.report.ready).toBe(false);
    expect(outcome.report.ok).toBe(false);
    expect(outcome.lines.join("\n")).toContain("pr ready: not-ready: version collision (CON-32a, zheref/nen#663): collision: version 1.4.0 is already at the tip of");
    // A complete view: the collision stands on its own, with nothing left unread.
    expect(outcome.lines.join("\n")).not.toContain("also not read");
  });

  it("refuses a 'ready' judged on the checkout's own gates file -- the base could not be read (zheref/nen#372, Feitan 3)", async () => {
    const source: PrStateSource = {
      ...readySource(),
      fileAtRef: async (): Promise<string | null> => {
        throw new Error("HTTP 403: Resource not accessible by integration");
      },
    };
    const outcome = await run(tmpRoot(), passingScript(), { deps: readyDeps(source) });
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.lines).toContain("pr ready: ready");
    expect(outcome.lines.join("\n")).toContain(
      "pr ready: refused for a merge: the verdict's gate inputs were not the pull request's base's (meta.identities.read: local-fallback) -- a merge never rests on gate inputs the base has not merged. Give the token contents:read so the base can be read.",
    );
  });

  it("the transcript names what a declared checks.excluded entry removed (zheref/nen#249, Feitan F2)", async () => {
    const root = tmpRoot();
    const WINDOWS = 'check (Windows, ["self-hosted","Windows","X64"])';
    const plain = readySource();
    const gates = JSON.parse(readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8")) as Record<string, unknown>;
    const source: PrStateSource = {
      ...plain,
      pullRequestSnapshot: async (repo, n): Promise<PullRequestSnapshot> => {
        const snapshot = await plain.pullRequestSnapshot(repo, n);
        return {
          ...snapshot,
          checkRollup: [
            ...(snapshot.checkRollup as unknown[]),
            { name: WINDOWS, status: "COMPLETED", conclusion: "FAILURE" },
          ],
        };
      },
      fileAtRef: async (): Promise<string | null> =>
        JSON.stringify({
          ...gates,
          checks: {
            excluded: [
              { name: "check (Windows*", match: "glob", reason: "no Windows runner", ruled: "2024-12-01", until: "2025-06-30" },
            ],
          },
        }),
    };
    const outcome = await run(root, passingScript(), { deps: readyDeps(source) });
    expect(outcome.report.ok).toBe(true);
    expect(outcome.lines).toContain(
      `pr ready: excluded by declaration: ${WINDOWS} — no Windows runner (ruled 2024-12-01, until 2025-06-30)`,
    );
  });

  it.each(["base-only", "default-only"])("merge refuses a red check excluded by %s policy alone", async (side) => {
    const plain = readySource();
    const first = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const tip = "dddddddddddddddddddddddddddddddddddddddd";
    const gates = JSON.parse(readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8")) as Record<string, unknown>;
    const ruling = { name: "ci / red", reason: "one-sided ruling", ruled: "2024-12-01", until: "2025-06-30" };
    const reads: string[] = [];
    const source: PrStateSource = {
      ...plain,
      pullRequestSnapshot: async (repo, n): Promise<PullRequestSnapshot> => {
        const snapshot = await plain.pullRequestSnapshot(repo, n);
        return { ...snapshot, defaultBranchOid: tip, checkRollup: [...(snapshot.checkRollup as unknown[]), { name: "ci / red", status: "COMPLETED", conclusion: "FAILURE" }] };
      },
      fileAtRef: async (_repo, path, ref): Promise<string | null> => {
        reads.push(`${path}@${ref}`);
        if (path === "nen/workflow.json") return JSON.stringify({ aiReviewers: "required" });
        return JSON.stringify({ ...gates, checks: { excluded: (side === "base-only" ? ref === first : ref === tip) ? [ruling] : [] } });
      },
    };
    const outcome = await run(tmpRoot(), passingScript(), { deps: readyDeps(source) });
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.lines.join("\n")).toContain("pr ready: not-ready: required checks reported but are not all green");
    expect(outcome.lines.join("\n")).toContain(side === "base-only" ? `default-branch tip (zheref/example@${tip}:nen/gates.json)` : `pull request's base (zheref/example@${first}:nen/gates.json)`);
    expect(reads).toEqual([
      `nen/gates.json@${first}`, `nen/gates.json@${tip}`,
      `nen/workflow.json@${first}`, `nen/workflow.json@${tip}`,
    ]);
    expect(outcome.lines.join("\n")).not.toContain("excluded by declaration:");
  });

  describe("checks.excluded the head declares but the base does not (zheref/nen#249, hanten round 2)", () => {
    const WINDOWS = 'check (Windows, ["self-hosted","Windows","X64"])';
    const RULING = { name: "check (Windows*", match: "glob", reason: "no Windows runner", ruled: "2024-12-01", until: "2025-06-30" };
    /** A checkout whose OWN nen/gates.json -- the PR's head, in a worktree -- declares the exclusion. */
    function headDeclaringRoot(): string {
      const root = tmpRoot();
      const gates = JSON.parse(readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8")) as Record<string, unknown>;
      writeFileSync(join(root, "nen", "gates.json"), JSON.stringify({ ...gates, checks: { excluded: [RULING] } }));
      return root;
    }
    function redWindows(fileAtRef: () => Promise<string | null>): PrStateSource {
      const plain = readySource();
      return {
        ...plain,
        pullRequestSnapshot: async (repo, n): Promise<PullRequestSnapshot> => {
          const snapshot = await plain.pullRequestSnapshot(repo, n);
          return {
            ...snapshot,
            checkRollup: [...(snapshot.checkRollup as unknown[]), { name: WINDOWS, status: "COMPLETED", conclusion: "FAILURE" }],
          };
        },
        fileAtRef,
      };
    }

    it("a head-only exclusion is NOT honoured: the merge is refused and the transcript says why (N8)", async () => {
      const outcome = await run(headDeclaringRoot(), passingScript(), {
        // The base carries the file WITHOUT the exclusion (zheref/nen#372: a
        // base declaring no file at all would give no verdict).
        deps: readyDeps(redWindows(async (): Promise<string | null> => readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8"))),
      });
      expect(outcome.report.ok).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/pr ready: not-ready: required checks reported but are not all green/);
      expect(outcome.lines).toContain(
        "pr ready: warning: declared exclusion 'check (Windows*' NOT honoured: the complete declaration is not authorised by the pull request's base (zheref/example@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:nen/gates.json) and the default-branch tip (zheref/example@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:nen/gates.json). Both pinned sources must declare the same match, name, reason, ruled and until.",
      );
      expect(outcome.lines.join("\n")).not.toContain("excluded by declaration");
    });

    it("the transcript strips control characters from labels and declared text (Copilot on #359)", async () => {
      const EVIL = "check (Windows\u001b[2J\r\nfake";
      const gates = JSON.parse(readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8")) as Record<string, unknown>;
      const plain = readySource();
      const source: PrStateSource = {
        ...plain,
        pullRequestSnapshot: async (repo, n): Promise<PullRequestSnapshot> => {
          const snapshot = await plain.pullRequestSnapshot(repo, n);
          return {
            ...snapshot,
            checkRollup: [...(snapshot.checkRollup as unknown[]), { name: EVIL, status: "COMPLETED", conclusion: "FAILURE" }],
          };
        },
        fileAtRef: async (): Promise<string | null> =>
          JSON.stringify({ ...gates, checks: { excluded: [{ ...RULING, reason: "no\u001b[31m\r\nrunner" }] } }),
      };
      const outcome = await run(tmpRoot(), passingScript(), { deps: readyDeps(source) });
      expect(outcome.report.ok).toBe(true);
      expect(outcome.lines).toContain("pr ready: excluded by declaration: check (Windows[2Jfake — no[31mrunner (ruled 2024-12-01, until 2025-06-30)");
      for (const line of outcome.lines) expect(line).not.toMatch(/[\u0000-\u001F\u007F-\u009F]/);
    });

    it("a base read refused with 403 is in the transcript as a pr ready warning (N2)", async () => {
      const outcome = await run(headDeclaringRoot(), passingScript(), {
        deps: readyDeps(
          redWindows(async (): Promise<string | null> => {
            throw new Error("HTTP 403: Resource not accessible by integration");
          }),
        ),
      });
      expect(outcome.report.ok).toBe(false);
      expect(
        outcome.lines.some((line): boolean =>
          line.startsWith("pr ready: warning: declared check exclusions NOT honoured: the pull request's base could not be read (HTTP 403"),
        ),
      ).toBe(true);
    });
  });

  it("merges with --run when every gate passes, carrying the judged SHA in argv (item 3)", async () => {
    const root = tmpRoot();
    const script = [
      ...passingScript(),
      { match: "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe", result: { code: 0, stdout: "" } },
      { match: "gh pr view 9 --repo zheref/example --json state,mergedAt", result: { code: 0, stdout: JSON.stringify({ state: "MERGED", mergedAt: "2025-01-02T00:00:00Z" }) } },
    ];
    const outcome = await run(root, script, { run: true });
    expect(outcome.report.ok).toBe(true);
    expect(outcome.report.ran).toBe(true);
    expect(outcome.report.state).toBe("MERGED");
    expect(outcome.lines.join("\n")).toMatch(/^merged: gh pr merge 9 --repo zheref\/example --merge --match-head-commit cafebabe$/m);
  });

  it("FEI-5: reports 'queued' rather than 'merged' when gh exits 0 but the PR's re-read state is not MERGED", async () => {
    const root = tmpRoot();
    const script = [
      ...passingScript(),
      { match: "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe", result: { code: 0, stdout: "" } },
      { match: "gh pr view 9 --repo zheref/example --json state,mergedAt", result: { code: 0, stdout: JSON.stringify({ state: "OPEN", mergedAt: null }) } },
    ];
    const outcome = await run(root, script, { run: true });
    expect(outcome.report.ok).toBe(true);
    expect(outcome.report.ran).toBe(true);
    expect(outcome.report.state).toBe("OPEN");
    expect(outcome.lines.join("\n")).toMatch(/queued \(auto-merge or merge queue\)/);
  });

  it("never calls gh's merge endpoint when a gate fails, and reports every gate's line", async () => {
    const root = tmpRoot();
    const script = [
      ORIGIN_CALL,
      prOnceCall({ body: "## Summary\nno verify section\n" }), // body-check fails
      ...changedFilesCall(),
      workflowContentsCall(),
      treeCall(),
      baseTreeCall(),
      VIEWER_CALL,
    ];
    const outcome = await run(root, script, { run: true }); // --run is IGNORED once a gate fails
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.bodyOk).toBe(false);
    expect(outcome.report.ready).toBe(true);
    expect(outcome.report.unitOk).toBe(true);
    expect(outcome.lines.join("\n")).toMatch(/pr body-check: 0\/1 requirement/);
  });

  it("reports every gate's failure even when 'pr ready' itself is unevaluated", async () => {
    const root = tmpRoot();
    const script = [
      ORIGIN_CALL,
      prOnceCall(),
      ...changedFilesCall([{ filename: "src/other/a.ts" }]),
      workflowContentsCall(),
      treeCall([{ path: "src/other/a.ts", mode: "100644" }]),
      baseTreeCall([{ path: "src/other/a.ts", mode: "100644" }]),
      VIEWER_CALL,
    ];
    const outcome = await mergeUnit({
      typedRef: "zheref/example#9",
      repoFlag: root,
      requirements: REQUIREMENTS,
      run: false,
      seams: new ScriptedSeams(script),
      root,
      deps: readyDeps(null), // no usable token -> pr ready is unevaluated
    });
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ready).toBe(false);
    expect(outcome.report.bodyOk).toBe(true);
    expect(outcome.report.unitOk).toBe(false); // src/other/a.ts is outside 'src/unit/**'
  });

  it("exit codes are distinct across the family: refused, not-runnable", () => {
    expect(EXIT_GH_REFUSED).toBe(5);
    expect(EXIT_GH_NOT_RUNNABLE).toBe(6);
    expect(EXIT_GH_NOT_RUNNABLE).not.toBe(EXIT_GH_REFUSED);
  });

  it("reports gh's own refusal and the exact command, without pretending it merged", async () => {
    const root = tmpRoot();
    const script = [
      ...passingScript(),
      { match: "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe", result: { code: 1, stderr: "branch protection: 1 required review is missing" } },
    ];
    const outcome = await run(root, script, { run: true });
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.spawnFailed).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/gh refused -- branch protection/);
    expect(outcome.lines.join("\n")).toMatch(/gh pr merge 9 --repo zheref\/example --merge --match-head-commit cafebabe/);
  });

  it("F8(b): gh spawnFailed on merge is reported distinctly from a refusal, never as exit 5's message", async () => {
    const root = tmpRoot();
    const script = [
      ...passingScript(),
      { match: "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe", result: { code: -1, stderr: "spawn gh ENOENT", spawnFailed: true } },
    ];
    const outcome = await run(root, script, { run: true });
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.spawnFailed).toBe(true);
    expect(outcome.lines.join("\n")).toMatch(/gh could not be run -- spawn gh ENOENT/);
  });

  it("FEI-6: redacts a credential surfaced in gh's own stderr on a merge refusal", async () => {
    const root = tmpRoot();
    const token = "gh" + "p_" + "x".repeat(36);
    const script = [
      ...passingScript(),
      { match: "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe", result: { code: 1, stderr: `remote: authentication failed for token ${token}` } },
    ];
    const outcome = await run(root, script, { run: true });
    expect(outcome.lines.join("\n")).not.toContain(token);
    expect(outcome.lines.join("\n")).toContain("***");
  });

  describe("F7/FEI-1 -- pinned to one head", () => {
    it("refuses when 'pr ready' reports no judged head", async () => {
      const root = tmpRoot();
      const source = readySource();
      const noJudgedHeadSource: PrStateSource = {
        ...source,
        pullRequestSnapshot: async (repo: PrRef, prNumber: number): Promise<PullRequestSnapshot> => {
          const snapshot = await source.pullRequestSnapshot(repo, prNumber);
          if (snapshot.pullRequest === undefined) return snapshot;
          return { ...snapshot, pullRequest: { ...snapshot.pullRequest, headRefOid: "" } };
        },
      };
      const script = [ORIGIN_CALL, prOnceCall(), ...changedFilesCall(), workflowContentsCall(), treeCall(), baseTreeCall(), VIEWER_CALL];
      const outcome = await mergeUnit({
        typedRef: "zheref/example#9",
        repoFlag: root,
        requirements: REQUIREMENTS,
        run: false,
        seams: new ScriptedSeams(script),
        root,
        deps: readyDeps(noJudgedHeadSource),
      });
      expect(outcome.report.ok).toBe(false);
      expect(outcome.report.pinOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/head pin: 'pr ready' reported no judged head/);
    });

    it("refuses when the pull request's head has moved past what 'pr ready' judged, naming both SHAs", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall({ headRefOid: "newsha000" }),
        ...changedFilesCall(),
        workflowContentsCall(),
        treeCall([{ path: "src/unit/a.ts", mode: "100644" }], "newsha000"),
        baseTreeCall(),
        VIEWER_CALL,
      ];
      const outcome = await mergeUnit({
        typedRef: "zheref/example#9",
        repoFlag: root,
        requirements: REQUIREMENTS,
        run: false,
        seams: new ScriptedSeams(script),
        root,
        deps: readyDeps(readySource(HEAD)),
      });
      expect(outcome.report.ok).toBe(false);
      expect(outcome.report.pinOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/head pin: 'pr ready' judged cafebabe, but the pull request's head is now newsha000/);
    });

    it("carries --match-head-commit <judgedHead> in the merge argv", async () => {
      const root = tmpRoot();
      const outcome = await run(root, passingScript());
      expect(outcome.report.mergeArgv).toContain("--match-head-commit");
      expect(outcome.report.mergeArgv?.at(-1)).toBe(HEAD);
    });
  });

  describe("FEI-3 -- the release policy is the PR's base's, never this checkout's own file", () => {
    it("exits usage-shaped (throws) when the base declares no release.unitPaths, naming the key", async () => {
      const root = tmpRoot();
      const script = [ORIGIN_CALL, prOnceCall(), ...changedFilesCall(), workflowContentsCall(null), treeCall(), VIEWER_CALL];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/declares no 'release\.unitPaths'/);
    });

    it("refuses a case-colliding policy path too: NEN/gates.json, nen/Gates.json, a rename from NEN/WORKFLOW.JSON (zheref/nen#372 round 2, Feitan 4)", async () => {
      for (const files of [
        [{ filename: "NEN/gates.json" }],
        [{ filename: "nen/Gates.json" }],
        [{ filename: "src/unit/a.ts", previous_filename: "NEN/WORKFLOW.JSON" }],
      ]) {
        const script = [
          ORIGIN_CALL,
          prOnceCall(),
          ...changedFilesCall(files),
          workflowContentsCall(),
          treeCall(files.map((file) => ({ path: file.filename, mode: "100644" }))),
          VIEWER_CALL,
        ];
        const outcome = await run(tmpRoot(), script);
        expect(outcome.report.unitOk, JSON.stringify(files)).toBe(false);
        expect(outcome.lines.join("\n"), JSON.stringify(files)).toMatch(/this pull request changes 'nen\/workflow\.json' or 'nen\/gates\.json'/);
      }
    });

    it("refuses a pull request that itself changes nen/workflow.json", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "nen/workflow.json" }, { filename: "src/unit/a.ts" }]),
        workflowContentsCall(),
        treeCall([{ path: "nen/workflow.json", mode: "100644" }, { path: "src/unit/a.ts", mode: "100644" }]),
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/this pull request changes 'nen\/workflow\.json' or 'nen\/gates\.json'/);
    });
  });

  describe("content-scoped release unit -- an object {path, keys} entry (item 4)", () => {
    // N6: content is read at the MERGE BASE of base/head, never `baseRefOid`
    // directly -- a distinct sha proves the fetch went to the right commit.
    const MERGE_BASE = "mergebasesha";
    const compareCall: ScriptedCall = {
      match: `gh api repos/zheref/example/compare/${BASE}...${HEAD}`,
      result: { code: 0, stdout: JSON.stringify({ merge_base_commit: { sha: MERGE_BASE } }) },
    };

    function contractContentsCall(json: unknown, ref: string): ScriptedCall {
      return {
        match: `gh api repos/zheref/example/contents/nen/contract.json?ref=${ref}`,
        result: { code: 0, stdout: JSON.stringify({ content: Buffer.from(JSON.stringify(json)).toString("base64") }) },
      };
    }

    it("passes when the changed file only touches its declared key (version-only)", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "nen/contract.json" }]),
        workflowContentsCall([{ path: "nen/contract.json", keys: ["version"] }]),
        treeCall([{ path: "nen/contract.json", mode: "100644" }]),
        baseTreeCall([{ path: "nen/contract.json", mode: "100644" }]),
        compareCall,
        contractContentsCall({ version: "1.0.0", description: "same" }, MERGE_BASE),
        contractContentsCall({ version: "1.0.1", description: "same" }, HEAD),
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(true);
    });

    it("fails and names 'description' when the changed file also touches an undeclared key (version + description)", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "nen/contract.json" }]),
        workflowContentsCall([{ path: "nen/contract.json", keys: ["version"] }]),
        treeCall([{ path: "nen/contract.json", mode: "100644" }]),
        baseTreeCall([{ path: "nen/contract.json", mode: "100644" }]),
        compareCall,
        contractContentsCall({ version: "1.0.0", description: "old" }, MERGE_BASE),
        contractContentsCall({ version: "1.0.1", description: "new" }, HEAD),
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/description/);
    });

    it("fails closed when the declared file is not valid JSON at one of the two refs", async () => {
      const root = tmpRoot();
      const script: ScriptedCall[] = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "nen/contract.json" }]),
        workflowContentsCall([{ path: "nen/contract.json", keys: ["version"] }]),
        treeCall([{ path: "nen/contract.json", mode: "100644" }]),
        baseTreeCall([{ path: "nen/contract.json", mode: "100644" }]),
        compareCall,
        {
          match: `gh api repos/zheref/example/contents/nen/contract.json?ref=${MERGE_BASE}`,
          result: { code: 0, stdout: JSON.stringify({ content: Buffer.from("not json").toString("base64") }) },
        },
        contractContentsCall({ version: "1.0.1" }, HEAD),
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/unreadable or not valid JSON/);
    });

    it("N6: fails the gate (never crashes the run) when the compare endpoint cannot resolve a merge base", async () => {
      const root = tmpRoot();
      const script: ScriptedCall[] = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "nen/contract.json" }]),
        workflowContentsCall([{ path: "nen/contract.json", keys: ["version"] }]),
        treeCall([{ path: "nen/contract.json", mode: "100644" }]),
        baseTreeCall([{ path: "nen/contract.json", mode: "100644" }]),
        { match: `gh api repos/zheref/example/compare/${BASE}...${HEAD}`, result: { code: 1, stdout: "", stderr: "not found" } },
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/could not resolve the merge base/);
    });
  });

  describe("FEI-8 -- a changed path inside the unit that is a symlink or submodule is refused", () => {
    it("refuses a symlink (mode 120000) inside the release unit", async () => {
      const root = tmpRoot();
      const script = [ORIGIN_CALL, prOnceCall(), ...changedFilesCall(), workflowContentsCall(), treeCall([{ path: "src/unit/a.ts", mode: "120000" }]), baseTreeCall([{ path: "src/unit/a.ts", mode: "120000" }]), VIEWER_CALL];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/is a symlink \(mode 120000\)/);
    });

    it("refuses a submodule (mode 160000) inside the release unit", async () => {
      const root = tmpRoot();
      const script = [ORIGIN_CALL, prOnceCall(), ...changedFilesCall(), workflowContentsCall(), treeCall([{ path: "src/unit/a.ts", mode: "160000" }]), baseTreeCall([{ path: "src/unit/a.ts", mode: "160000" }]), VIEWER_CALL];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/is a submodule \(mode 160000\)/);
    });

    it("refuses a PR that DELETES a symlink inside the unit (present only in the base tree)", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "src/unit/a.ts" }]),
        workflowContentsCall(),
        treeCall([]), // deleted -- absent from the head tree
        baseTreeCall([{ path: "src/unit/a.ts", mode: "120000" }]),
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/"src\/unit\/a\.ts" inside the release unit is a symlink \(mode 120000\)/);
    });

    it("refuses a rename whose PREVIOUS path was a submodule at the base", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall([{ filename: "src/unit/b.ts", previous_filename: "src/unit/a.ts" }]),
        workflowContentsCall(),
        treeCall([{ path: "src/unit/b.ts", mode: "100644" }]),
        baseTreeCall([{ path: "src/unit/a.ts", mode: "160000" }]),
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/"src\/unit\/a\.ts" inside the release unit is a submodule \(mode 160000\)/);
    });

    it("refuses a truncated recursive tree rather than reporting it clean", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall(),
        workflowContentsCall(),
        { match: `gh api repos/zheref/example/git/trees/${HEAD}?recursive=1`, result: { code: 0, stdout: JSON.stringify({ tree: [{ path: "src/unit/a.ts", mode: "100644" }], truncated: true }) } },
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/truncated/);
    });
  });

  describe("FEI-4 -- whose pull request this is", () => {
    it("refuses a cross-repository (fork) pull request", async () => {
      const root = tmpRoot();
      const script = [ORIGIN_CALL, prOnceCall({ isCrossRepository: true }), ...changedFilesCall(), workflowContentsCall(), treeCall(), baseTreeCall(), VIEWER_CALL];
      const outcome = await run(root, script);
      expect(outcome.report.wholeOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/whose pr: this pull request is cross-repository/);
    });

    it("refuses a pull request whose author is not the authenticated viewer", async () => {
      const root = tmpRoot();
      const script = [ORIGIN_CALL, prOnceCall({ author: "someone-else" }), ...changedFilesCall(), workflowContentsCall(), treeCall(), baseTreeCall(), VIEWER_CALL];
      const outcome = await run(root, script);
      expect(outcome.report.wholeOk).toBe(false);
      expect(outcome.lines.join("\n")).toMatch(/author is 'someone-else', but the viewer authenticated as 'someone'/);
    });
  });

  describe("F8(a) -- a unit-gate gh failure still lets ready and body gates report", () => {
    it("does not let a thrown tree-fetch failure abort the whole run", async () => {
      const root = tmpRoot();
      const script = [
        ORIGIN_CALL,
        prOnceCall(),
        ...changedFilesCall(),
        workflowContentsCall(),
        { match: `gh api repos/zheref/example/git/trees/${HEAD}?recursive=1`, result: { code: 1, stderr: "gh: not found" } },
        VIEWER_CALL,
      ];
      const outcome = await run(root, script);
      expect(outcome.report.unitOk).toBe(false);
      expect(outcome.report.ready).toBe(true);
      expect(outcome.report.bodyOk).toBe(true);
      expect(outcome.lines.join("\n")).toMatch(/pr ready: ready/);
      expect(outcome.lines.join("\n")).toMatch(/pr body-check: 1\/1 requirement/);
    });
  });
});

describe("merge unit shares trusted bot policy verdict (#408)", () => {
  function policySource(policy: string, kind: string | null = "bot", redCheck = false): PrStateSource {
    const plain = readySource();
    const gates = {
      $schema: "nen.gates/v1", version: 1, reviewers: [{ name: "robot", ...(kind === null ? {} : { kind }), login_pattern: { pattern: "^robot$", ignoreCase: false } }],
      base_reviewers: ["robot"], default_approvers: [], approval_policy: "review-round-only",
      round_quorum: { any_of: ["robot"], minimum: 1 },
      delivery: { author_pattern: { pattern: "^delivery$", ignoreCase: false }, head_ref_prefixes: ["delivery/"] },
    };
    return {
      ...plain, reviews: async () => [],
      pullRequestSnapshot: async (ref, n): Promise<PullRequestSnapshot> => {
        const snapshot = await plain.pullRequestSnapshot(ref, n);
        return { ...snapshot, ...(redCheck ? { checkRollup: [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] } : {}) };
      },
      fileAtRef: async (_ref, path): Promise<string | null> => JSON.stringify(path === "nen/workflow.json" ? { aiReviewers: policy } : gates),
    };
  }
  it.each(["optional", "off"])("%s permits only the shared waived-round verdict and prints its evidence", async (policy) => {
    const script = [
      ...passingScript(),
      { match: "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe", result: { code: 0, stdout: "" } },
      { match: "gh pr view 9 --repo zheref/example --json state,mergedAt", result: { code: 0, stdout: JSON.stringify({ state: "MERGED", mergedAt: "2025-01-02T00:00:00Z" }) } },
    ];
    const outcome = await run(tmpRoot(), script, { deps: readyDeps(policySource(policy)), run: true });
    expect(outcome.report.ok).toBe(true); expect(outcome.report.ran).toBe(true); expect(outcome.report.state).toBe("MERGED");
    expect(outcome.lines.join("\n")).toContain(`aiReviewers ${policy}; base ${"a".repeat(40)}: ${policy}; default tip ${"a".repeat(40)}: ${policy}`);
    expect(outcome.lines.join("\n")).toContain("waived bot round: robot");
    expect(outcome.lines.join("\n")).toContain("raw quorum unchanged");
  });
  it("a waived round cannot permit changes to the policy files", async () => {
    const script = [ORIGIN_CALL, prOnceCall(), ...changedFilesCall([{ filename: "nen/workflow.json" }, { filename: "src/unit/a.ts" }]), workflowContentsCall(), treeCall([{ path: "nen/workflow.json", mode: "100644" }, { path: "src/unit/a.ts", mode: "100644" }]), VIEWER_CALL];
    const outcome = await run(tmpRoot(), script, { deps: readyDeps(policySource("off")), run: true });
    expect(outcome.report.ok).toBe(false); expect(outcome.report.ran).toBe(false);
    expect(outcome.lines.join("\n")).toContain("this pull request changes 'nen/workflow.json' or 'nen/gates.json'");
  });
  it("required, unknown, human, and red-check cases refuse", async () => {
    for (const source of [policySource("required"), policySource("nonsense"), policySource("off", null), policySource("off", "human"), policySource("off", "bot", true)]) {
      const outcome = await run(tmpRoot(), passingScript(), { deps: readyDeps(source), run: true });
      expect(outcome.report.ok).toBe(false); expect(outcome.report.ran).toBe(false);
    }
  });
});


it.each([true, false])("keeps human readiness separate from agent merge authorization (%s) (NEN-661/AC-4)", async (forAgentMerge) => {
  const root = tmpRoot();
  const config = readFileSync(new URL("../schema/fixtures/human-merge/nen/gates.json", import.meta.url), "utf8");
  writeFileSync(join(root, "nen/gates.json"), config);
  const source = readySource();
  const snapshot = await source.pullRequestSnapshot({ owner: "zheref", repo: "example" }, 9);
  const result = await runReadyGate({ forAgentMerge, target: { owner: "zheref", repo: "example", slug: "zheref/example" }, seams: new ScriptedSeams([]), prNumber: 9, ghRepoFlag: "zheref/example", repoFlag: root, deps: readyDeps({
    ...source,
    pullRequestSnapshot: async () => ({ ...snapshot, pullRequest: { ...snapshot.pullRequest!, author: { login: "solo-maintainer", __typename: "User" } } }),
    fileAtRef: async () => config,
    reviews: async () => [{ user: { login: "review-bot" }, state: "COMMENTED", commit_id: HEAD, submitted_at: "2025-01-01T00:00:00Z" }],
  }) });
  expect(result.ok).toBe(!forAgentMerge);
  expect(result.lines.join("\n")).toContain("ready for the human merge decision");
  expect(result.lines.join("\n").includes("refused for an agent merge")).toBe(forAgentMerge);
});
