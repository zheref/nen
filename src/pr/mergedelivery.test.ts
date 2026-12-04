// src/pr/mergedelivery.test.ts -- `nen pr merge <ref> --delivery`
// (zheref/nen#286, narrowed by the maintainer's ruling of 2026-10-03, hardened
// by hanten round 1 on NN#286): a run's own pull request into a NON-MAIN,
// UNPROTECTED base. A protected name is refused by ruling (exit 2, document
// still emitted); every base read that fails is "unknown" (exit 1).

import { mergeChild } from "./mergechild.js";
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CriteriaTestSeams as ScriptedSeams } from "../issue/criteria-test-seams.js";
import { type ScriptedCall } from "../seam/scripted.js";
import { BANKAI_REPO } from "../schema/fixtures/paths.js";
import type { PrReadyDeps } from "../verbs/pr_ready.js";
import type { PrStateSource } from "../github/pr_state.js";
import type { PullRequestSnapshot } from "../github/graphql.js";
import { MergeUnitUsageError } from "./mergeunit.js";
import { manifest, sha, VERSION_FILE, withOptIn } from "./version_collision.testkit.js";
import { mergeExit } from "./command.js";
import {
  deliveryExit,
  EXIT_MERGED_OUTSIDE_AUTHORITY,
  EXIT_REFUSED_BY_RULING,
  MERGE_DELIVERY_CONTRACT,
  mergeDelivery,
  runBranchPattern,
  stripHeads,
  type MergeDeliveryReport,
} from "./mergedelivery.js";

const HEAD = "cafebabe";
const BASE_OID = "ba5e".repeat(10);
const INTEGRATION = "opus/kurapika/futon-integration";
const RUN_HEAD = "opus/kurapika/the-change";
const REQUIREMENTS = [{ name: "how to verify", pattern: "## How to verify" }];

const created: string[] = [];
afterAll((): void => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function tmpRoot(workflow: unknown = null): string {
  const dir = mkdtempSync(join(tmpdir(), "nen-merge-delivery-"));
  created.push(dir);
  mkdirSync(join(dir, "nen"), { recursive: true });
  copyFileSync(join(BANKAI_REPO, "nen", "gates.json"), join(dir, "nen", "gates.json"));
  if (workflow !== null) writeFileSync(join(dir, "nen", "workflow.json"), JSON.stringify(workflow));
  return dir;
}

/** ./mergeunit.test.ts's own passing fixture, with the base set to the integration branch. */
function readySource(head: string = HEAD, baseOid: string = BASE_OID): PrStateSource {
  const snapshot: PullRequestSnapshot = {
    pullRequest: {
      state: "OPEN",
      number: 9,
      mergeable: "MERGEABLE",
      isDraft: false,
      headRefOid: head,
      headRefName: RUN_HEAD,
      baseRefName: INTEGRATION,
      baseRefOid: baseOid,
      author: { login: "someone" },
      labels: [],
      reviewRequests: [],
    },
    defaultBranch: "main",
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
    // The base carries the same nen/gates.json the checkout does
    // (zheref/nen#372): a base that declared none would give no verdict.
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

const ORIGIN_CALL: ScriptedCall = {
  match: "git remote get-url origin",
  result: { code: 0, stdout: "https://github.com/zheref/example.git\n" },
};

interface PrFields {
  headRefOid: string;
  baseRefOid: unknown;
  baseRefName: unknown;
  headRefName: unknown;
  body: string;
  author: string;
  isCrossRepository: boolean;
}

const PR_VIEW = "gh pr view 9 --repo zheref/example --json headRefOid,baseRefOid,baseRefName,headRefName,body,isCrossRepository,author,state,closingIssuesReferences,url";

function prOnceCall(overrides: Partial<PrFields> = {}): ScriptedCall {
  return {
    match: PR_VIEW,
    result: {
      code: 0,
      stdout: JSON.stringify({
        headRefOid: overrides.headRefOid ?? HEAD,
        baseRefOid: "baseRefOid" in overrides ? overrides.baseRefOid : BASE_OID,
        baseRefName: "baseRefName" in overrides ? overrides.baseRefName : INTEGRATION,
        headRefName: "headRefName" in overrides ? overrides.headRefName : RUN_HEAD,
        body: overrides.body ?? "## How to verify\nrun it\n",
        isCrossRepository: overrides.isCrossRepository ?? false,
        author: { login: overrides.author ?? "someone" },
        state: "OPEN",
        closingIssuesReferences: [],
        url: "https://github.com/zheref/example/pull/9",
      }),
    },
  };
}

function defaultBranchCall(name: string | null = "main"): ScriptedCall {
  return {
    match: "gh repo view zheref/example --json defaultBranchRef",
    result: { code: 0, stdout: JSON.stringify({ defaultBranchRef: name === null ? null : { name } }) },
  };
}

/** `nen/workflow.json` at one ref; `null` = the read fails. */
function workflowAt(ref: string, workflow: unknown = { branch: { base: "main" } }): ScriptedCall {
  const match = `gh api repos/zheref/example/contents/nen/workflow.json?ref=${encodeURIComponent(ref)}`;
  if (workflow === null) return { match, result: { code: 1, stderr: "HTTP 404: Not Found" } };
  const content = Buffer.from(JSON.stringify(workflow)).toString("base64");
  return { match, result: { code: 0, stdout: JSON.stringify({ content, encoding: "base64" }) } };
}

function protectionCalls(base: string = INTEGRATION, isProtected: unknown = false, rules: unknown = []): ScriptedCall[] {
  return [
    { match: `gh api repos/zheref/example/branches/${encodeURIComponent(base)}`, result: { code: 0, stdout: JSON.stringify({ name: base, protected: isProtected }) } },
    { match: `gh api repos/zheref/example/rules/branches/${encodeURIComponent(base)}`, result: { code: 0, stdout: JSON.stringify(rules) } },
  ];
}

function chainMatch(base: string = INTEGRATION): string {
  return `gh pr list --repo zheref/example --head ${base} --state open --limit 1000 --json number,baseRefName,autoMergeRequest`;
}

function chainCall(base: string = INTEGRATION, entries: unknown = []): ScriptedCall {
  return { match: chainMatch(base), result: { code: 0, stdout: JSON.stringify(entries) } };
}

const VIEWER_CALL: ScriptedCall = { match: "gh api user --jq .login", result: { code: 0, stdout: "someone\n" } };

function baseRereadCall(base: unknown = INTEGRATION): ScriptedCall {
  return { match: "gh pr view 9 --repo zheref/example --json baseRefName", result: { code: 0, stdout: JSON.stringify({ baseRefName: base }) } };
}

const MERGE_MATCH = "gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe";
const MERGE_CALL: ScriptedCall = { match: MERGE_MATCH, result: { code: 0, stdout: "" } };

function stateCall(baseRefName: unknown = INTEGRATION): ScriptedCall {
  return {
    match: "gh pr view 9 --repo zheref/example --json state,mergedAt,baseRefName",
    result: { code: 0, stdout: JSON.stringify({ state: "MERGED", mergedAt: "2025-01-02T00:00:00Z", baseRefName }) },
  };
}

/** The changed-file reads the policy-files gate makes (zheref/nen#372, Feitan 3). */
function filesCalls(files: readonly { filename: string; previous_filename?: string }[] = [{ filename: "src/a.ts" }]): ScriptedCall[] {
  return [
    { match: "gh api --paginate --slurp repos/zheref/example/pulls/9/files", result: { code: 0, stdout: JSON.stringify([files]) } },
    { match: "gh api repos/zheref/example/pulls/9", result: { code: 0, stdout: JSON.stringify({ changed_files: files.length }) } },
  ];
}

type Slot = "pr" | "default" | "baseWorkflow" | "defaultWorkflow" | "chain" | "viewer";

/** Every read a fully-passing plan makes, each replaceable (or droppable, with `null`) by name. */
function script(overrides: Partial<Record<Slot, ScriptedCall | null>> & { protection?: ScriptedCall[]; files?: ScriptedCall[] } = {}): ScriptedCall[] {
  const pick = (slot: Slot, fallback: ScriptedCall): ScriptedCall[] => {
    const value = overrides[slot];
    if (value === null) return [];
    return [value ?? fallback];
  };
  return [
    ORIGIN_CALL,
    ...pick("pr", prOnceCall()),
    ...pick("default", defaultBranchCall()),
    ...pick("baseWorkflow", workflowAt(BASE_OID)),
    ...pick("defaultWorkflow", workflowAt("main")),
    ...(overrides.protection ?? protectionCalls()),
    ...pick("chain", chainCall()),
    ...pick("viewer", VIEWER_CALL),
    ...(overrides.files ?? filesCalls()),
  ];
}

async function run(
  root: string,
  calls: readonly ScriptedCall[],
  overrides: Partial<Parameters<typeof mergeDelivery>[0]> = {},
): ReturnType<typeof mergeDelivery> {
  return mergeDelivery({
    typedRef: "zheref/example#9",
    repoFlag: root,
    requirements: REQUIREMENTS,
    requireHead: null,
    run: false,
    seams: new ScriptedSeams(calls),
    root,
    deps: readyDeps(readySource()),
    ...overrides,
  });
}

/** The adapter's REAL mapping (round 2, N9): ../pr/command.ts's exported `mergeExit` behind `deliveryExit`. */
function exitOf(report: MergeDeliveryReport): number {
  return deliveryExit(report, mergeExit);
}

/** A protected-name base: the reads before the refusal, nothing after it. */
function refusedScript(base: string, baseWorkflow: unknown = { branch: { base: "main" } }, defaultWorkflow: unknown = { branch: { base: "main" } }): ScriptedCall[] {
  return [
    ORIGIN_CALL,
    prOnceCall({ baseRefName: base }),
    defaultBranchCall(),
    workflowAt(BASE_OID, baseWorkflow),
    workflowAt("main", defaultWorkflow),
    ...protectionCalls(stripHeads(base)),
  ];
}

describe("mergeDelivery -- refused by ruling (exit 2, the document still emitted)", () => {
  it("refuses the default branch before any other gate, handing over 'nen pr ready' before 'gh pr merge'", async () => {
    const outcome = await run(tmpRoot(), refusedScript("main"));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.baseOk).toBe(false);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.mergeArgv).toBeNull();
    expect(outcome.report.contract).toBe(MERGE_DELIVERY_CONTRACT);
    expect(outcome.report.gates.map((gate) => gate.name)).toEqual(["base"]);
    expect(exitOf(outcome.report)).toBe(EXIT_REFUSED_BY_RULING);
    const text = outcome.lines.join("\n");
    expect(text).toMatch(/^base: 'main' is the repository's default branch \('main'\)/m);
    expect(text).toMatch(/'pr ready' was NOT evaluated/);
    const check = text.indexOf("nen pr ready 9 --gh-repo zheref/example --require-head cafebabe");
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(text.indexOf("gh pr merge 9 --repo zheref/example --merge --match-head-commit cafebabe"));
    expect(outcome.lines.at(-1)).toMatch(/^nen pr merge: refused by ruling -- not merged \(exit 2\)\. Per the maintainer's merge-authority ruling of 2026-09-30/);
  });

  it("strips refs/heads/ before comparing (F7)", async () => {
    const outcome = await run(tmpRoot(), refusedScript("refs/heads/main"));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.base).toBe("main");
  });

  it("refuses this checkout's branch.base", async () => {
    const outcome = await run(tmpRoot({ branch: { base: "trunk" } }), refusedScript("trunk"));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.lines[0]).toMatch(/this checkout's nen\/workflow\.json branch\.base \('trunk'\)/);
  });

  it("refuses a head that edits branch.base to dodge it: the base commit's branch.base still matches", async () => {
    // The checkout is the head, edited to name another branch; the base commit
    // still says 'trunk', which is this PR's base.
    const outcome = await run(tmpRoot({ branch: { base: "dodged" } }), refusedScript("trunk", { branch: { base: "trunk" } }));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.lines[0]).toMatch(/^base: 'trunk' is the base commit's nen\/workflow\.json branch\.base \('trunk'\) --/);
  });

  it("refuses the default branch's own branch.base (F7)", async () => {
    const outcome = await run(tmpRoot(), refusedScript("trunk", {}, { branch: { base: "trunk" } }));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.defaultBranchBase).toBe("trunk");
    expect(outcome.lines[0]).toMatch(/the default branch's nen\/workflow\.json branch\.base \('trunk'\)/);
  });

  it("still refuses the default branch when the base-commit file is unreadable", async () => {
    const outcome = await run(tmpRoot(), refusedScript("main", null));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.baseCommitBase).toBeNull();
  });

  it("refuses a base GitHub reports protected (F2)", async () => {
    const outcome = await run(tmpRoot(), script({ protection: protectionCalls(INTEGRATION, true), chain: null, viewer: null }));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.baseProtected).toBe(true);
    expect(outcome.lines[0]).toMatch(/a protected branch \(GitHub branch protection\)/);
  });

  it("refuses a base a ruleset targets, counting DISTINCT rulesets (F2, round 2 N2): 4 rules from 1 ruleset", async () => {
    const rules = ["deletion", "non_fast_forward", "pull_request", "required_status_checks"].map((type) => ({ type, ruleset_id: 42 }));
    const outcome = await run(tmpRoot(), script({ protection: protectionCalls(INTEGRATION, false, rules), chain: null, viewer: null }));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.baseRulesets).toBe(1);
    expect(outcome.lines[0]).toMatch(/targeted by 4 rule\(s\) from 1 ruleset\(s\)/);
  });

  it("refuses an auto-merge chain from the base into a protected name (F4), naming it", async () => {
    const outcome = await run(tmpRoot(), script({ chain: chainCall(INTEGRATION, [{ number: 12, baseRefName: "main", autoMergeRequest: { enabledAt: "x" } }]), viewer: null }));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.lines[0]).toMatch(/is the head of #12 into 'main' with auto-merge enabled/);
  });

  it("judges each auto-merge target like a base: a protected release/1.x is refused (round 2, N6)", async () => {
    const outcome = await run(
      tmpRoot(),
      script({
        chain: chainCall(INTEGRATION, [{ number: 14, baseRefName: "release/1.x", autoMergeRequest: { enabledAt: "x" } }]),
        protection: [...protectionCalls(), ...protectionCalls("release/1.x", true)],
        viewer: null,
      }),
    );
    expect(outcome.report.refused).toBe(true);
    expect(outcome.lines[0]).toMatch(/#14 into 'release\/1\.x' \(a protected branch \(GitHub branch protection\)\) with auto-merge enabled/);
  });

  it("an auto-merge target whose protection cannot be read is unknown, exit 1 (round 2, N6)", async () => {
    const outcome = await run(
      tmpRoot(),
      script({
        chain: chainCall(INTEGRATION, [{ number: 14, baseRefName: "release/1.x", autoMergeRequest: { enabledAt: "x" } }]),
        protection: [...protectionCalls(), { match: "gh api repos/zheref/example/branches/release%2F1.x", result: { code: 1, stderr: "HTTP 403" } }],
      }),
    );
    expect(outcome.report.refused).toBe(false);
    expect(outcome.report.baseOk).toBe(false);
    expect(exitOf(outcome.report)).toBe(1);
    expect(outcome.lines[0]).toMatch(/auto-merge target 'release\/1\.x' of #14/);
  });

  it("reads every open pull request on the chain, past gh's default 30 (Copilot round 1)", async () => {
    const entries = Array.from({ length: 31 }, (_, index) => ({ number: 100 + index, baseRefName: "other/integration", autoMergeRequest: null }));
    entries.push({ number: 131, baseRefName: "main", autoMergeRequest: { enabledAt: "x" } as never });
    const outcome = await run(tmpRoot(), script({ chain: chainCall(INTEGRATION, entries), viewer: null }));
    expect(outcome.report.refused).toBe(true);
    expect(outcome.lines[0]).toMatch(/#131 into 'main'/);
  });

  it("refuses as unknown (exit 1) a chain list that fills --limit, whose completeness cannot be proven", async () => {
    const entries = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, baseRefName: "other/integration", autoMergeRequest: null }));
    const outcome = await run(tmpRoot(), script({ chain: chainCall(INTEGRATION, entries) }));
    expect(outcome.report.refused).toBe(false);
    expect(outcome.report.baseOk).toBe(false);
    expect(exitOf(outcome.report)).toBe(1);
    expect(outcome.lines[0]).toMatch(/its --limit of 1000, so the list may be cut off/);
  });

  it("an auto-merge entry with no baseRefName is UNREAD -- exit 1, not a refusal by ruling (Copilot round 1)", async () => {
    const outcome = await run(tmpRoot(), script({ chain: chainCall(INTEGRATION, [{ number: 15, autoMergeRequest: { enabledAt: "x" } }]) }));
    expect(outcome.report.refused).toBe(false);
    expect(outcome.report.baseOk).toBe(false);
    expect(exitOf(outcome.report)).toBe(1);
    expect(outcome.lines[0]).toMatch(/auto-merge pull request #15 answered no base branch name/);
  });

  it("lets a chain through when its auto-merge is off or its target is unprotected", async () => {
    const outcome = await run(
      tmpRoot(),
      script({
        chain: chainCall(INTEGRATION, [
          { number: 12, baseRefName: "main", autoMergeRequest: null },
          { number: 13, baseRefName: "other/integration", autoMergeRequest: { enabledAt: "x" } },
        ]),
        protection: [...protectionCalls(), ...protectionCalls("other/integration")],
      }),
    );
    expect(outcome.report.refused).toBe(false);
    expect(outcome.report.ok).toBe(true);
  });
});

describe("mergeDelivery -- a base nobody could establish is a failed gate (exit 1)", () => {
  async function expectUnknown(calls: readonly ScriptedCall[], pattern: RegExp, root: string = tmpRoot()): Promise<void> {
    const outcome = await run(root, calls);
    expect(outcome.report.refused).toBe(false);
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.baseOk).toBe(false);
    expect(outcome.report.mergeArgv).toBeNull();
    expect(exitOf(outcome.report)).toBe(1);
    expect(outcome.lines.filter((line) => line.startsWith("base: ")).join("\n")).toMatch(pattern);
  }

  it("the pull-request fetch fails", async () => {
    await expectUnknown([ORIGIN_CALL, { match: PR_VIEW, result: { code: 1, stderr: "HTTP 502" } }, defaultBranchCall(), workflowAt("main"), VIEWER_CALL, ...filesCalls()], /could not fetch the pull request/);
  });

  it("defaultBranchRef is null", async () => {
    await expectUnknown(script({ default: defaultBranchCall(null), defaultWorkflow: null }), /answered no default branch/);
  });

  it("the default branch read fails", async () => {
    await expectUnknown(
      script({ default: { match: "gh repo view zheref/example --json defaultBranchRef", result: { code: 1, stderr: "HTTP 502" } }, defaultWorkflow: null }),
      /could not read the repository's default branch/,
    );
  });

  it("the base commit's nen/workflow.json cannot be read", async () => {
    await expectUnknown(script({ baseWorkflow: workflowAt(BASE_OID, null) }), /at the pull request's base commit .* -- the configured base is unknown/);
  });

  it("the base commit's 'branch' is not an object", async () => {
    await expectUnknown(script({ baseWorkflow: workflowAt(BASE_OID, { branch: "main" }) }), /the configured base is unknown/);
  });

  it("the base commit's 'branch.base' is not a string", async () => {
    await expectUnknown(script({ baseWorkflow: workflowAt(BASE_OID, { branch: { base: 7 } }) }), /the configured base is unknown/);
  });

  it("the default branch's nen/workflow.json cannot be read (F7)", async () => {
    await expectUnknown(script({ defaultWorkflow: workflowAt("main", null) }), /at the default branch \('main'\)/);
  });

  it("GitHub's protection cannot be read (F2)", async () => {
    await expectUnknown(
      script({ protection: [{ match: `gh api repos/zheref/example/branches/${encodeURIComponent(INTEGRATION)}`, result: { code: 1, stderr: "HTTP 403" } }] }),
      /could not read GitHub's protection/,
    );
  });

  it("the rules answer is not a list (F2)", async () => {
    await expectUnknown(script({ protection: protectionCalls(INTEGRATION, false, { message: "nope" }) }), /rules for .* are not a list/);
  });

  it("the auto-merge chain cannot be listed (F4)", async () => {
    await expectUnknown(script({ chain: { match: chainMatch(), result: { code: 1, stderr: "HTTP 502" } } }), /could not list the open pull requests whose head is/);
  });

  it("an empty baseRefName (F5)", async () => {
    await expectUnknown(script({ pr: prOnceCall({ baseRefName: "" }), protection: [], chain: null }), /answered no base branch name/);
  });

  it("a missing baseRefName (F5)", async () => {
    await expectUnknown(script({ pr: prOnceCall({ baseRefName: undefined }), protection: [], chain: null }), /answered no base branch name/);
  });

  it("a baseRefOid that is not a SHA (N4)", async () => {
    await expectUnknown(script({ pr: prOnceCall({ baseRefOid: "basebase" }), baseWorkflow: null }), /baseRefOid 'basebase' is not a commit SHA/);
  });
});

describe("mergeDelivery -- criteria coverage and closing links (zheref/nen#479 AC-3, #483 AC-1)", () => {
  const ISSUE = "## Acceptance criteria\n\n- AC-1: lists rows\n- AC-2: exits 2 unread\n";
  const issueCall = (body: string | null): ScriptedCall => ({
    match: "gh api repos/zheref/example/issues/12",
    result: { code: 0, stdout: JSON.stringify({ number: 12, title: "t", state: "open", labels: [], ...(body === null ? {} : { body }) }) },
  });
  const verify = (rows: string): string => `## How to verify\n\nCloses zheref/example#12\n\n| Criterion | Coverage | Evidence |\n|---|---|---|\n${rows}`;

  it("a closing issue's criteria all satisfied with evidence: both gates pass", async () => {
    const body = verify("| AC-1 | satisfied | a.test.ts |\n| AC-2 | partial | b.test.ts |\n");
    const outcome = await run(tmpRoot(), [...script({ pr: prOnceCall({ body }) }), issueCall(ISSUE)]);
    expect(outcome.report.criteriaOk, outcome.lines.join("\n")).toBe(true);
    expect(outcome.report.linksOk).toBe(true);
    expect(outcome.report.ok).toBe(true);
    expect(outcome.lines).toContain("criteria: 2 criterion row(s) across 1 closing issue(s), 0 blocking");
  });

  it("a row reading contradicts refuses the merge, quoting the row, whatever the readiness verdict says", async () => {
    const body = verify("| AC-1 | satisfied | a.test.ts |\n| AC-2 | contradicts | b.test.ts |\n");
    const outcome = await run(tmpRoot(), [...script({ pr: prOnceCall({ body }) }), issueCall(ISSUE)]);
    expect(outcome.report.ready).toBe(true);
    expect(outcome.report.criteriaOk).toBe(false);
    expect(outcome.report.ok).toBe(false);
    expect(exitOf(outcome.report)).toBe(1);
    expect(outcome.lines).toContain("  BLOCKING zheref/example#12/AC-2: contradicts -- row line 8: | AC-2 | contradicts | b.test.ts |");
  });

  it("a criterion with no row, and a row reading missing, refuse by id", async () => {
    const outcome = await run(tmpRoot(), [...script({ pr: prOnceCall({ body: verify("| AC-1 | missing | none yet |\n") }) }), issueCall(ISSUE)]);
    expect(outcome.report.criteriaOk).toBe(false);
    expect(outcome.lines).toContain("  BLOCKING zheref/example#12/AC-1: missing -- row line 7: | AC-1 | missing | none yet |");
    expect(outcome.lines).toContain("  BLOCKING zheref/example#12/AC-2: missing-row (no verify row names AC-2)");
  });

  it("a control character in a quoted verify row reaches no transcript line raw (Feitan F2 on #526)", async () => {
    const body = verify("| AC-1 | missing | x \u001b[2K\u001b[1A\u001b]8;;https://evil.example\u0007 |\n| AC-2 | satisfied | b |\n");
    const outcome = await run(tmpRoot(), [...script({ pr: prOnceCall({ body }) }), issueCall(ISSUE)]);
    expect(outcome.report.criteriaOk).toBe(false);
    const blocking = outcome.lines.filter((line): boolean => line.includes("AC-1: missing"));
    expect(blocking.length).toBe(1);
    for (const line of outcome.lines) expect(line).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  it("a closing issue that cannot be read fails both gates, never passes them", async () => {
    const outcome = await run(tmpRoot(), [...script({ pr: prOnceCall({ body: verify("| AC-1 | satisfied | a |\n") }) }), { match: "gh api repos/zheref/example/issues/12", result: { code: 1, stderr: "HTTP 502" } }]);
    expect(outcome.report.criteriaOk).toBe(false);
    expect(outcome.report.linksOk).toBe(false);
    expect(outcome.lines.some((line): boolean => /^criteria: .*could not look is never covered/.test(line))).toBe(true);
  });
});

describe("mergeDelivery -- a non-main base, every gate reused", () => {
  it("prints the plan without --run, in --release-unit's transcript shape", async () => {
    const outcome = await run(tmpRoot(), script());
    expect(outcome.report.ok).toBe(true);
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.base).toBe(INTEGRATION);
    expect(outcome.report.baseCommitBase).toBe("main");
    expect(outcome.report.defaultBranchBase).toBe("main");
    expect(outcome.report.baseProtected).toBe(false);
    expect(outcome.report.baseRulesets).toBe(0);
    expect(outcome.report.bodyOk).toBe(true);
    expect(outcome.report.gates.map((gate) => gate.name)).toEqual(["base", "pr ready", "head pin", "pr body-check", "criteria", "closing links", "whose pr", "policy files"]);
    expect(outcome.lines).toContain("policy files: changes neither 'nen/workflow.json' nor 'nen/gates.json'");
    expect(outcome.lines.at(-1)).toBe(`plan only (pass --run to execute): gh ${MERGE_MATCH.slice(3)}`);
    expect(exitOf(outcome.report)).toBe(0);
  });

  it("refuses a pull request that changes nen/gates.json or nen/workflow.json -- the policy it is judged by (zheref/nen#372, Feitan 3)", async () => {
    for (const files of [
      [{ filename: "nen/gates.json" }],
      [{ filename: "src/a.ts" }, { filename: "nen/workflow.json" }],
      [{ filename: "nen/elsewhere.json", previous_filename: "nen/gates.json" }],
      // Case-insensitively (round 2, Feitan 4).
      [{ filename: "NEN/gates.json" }],
      [{ filename: "nen/Gates.json" }],
      [{ filename: "Nen/workflow.json" }],
      [{ filename: "src/a.ts", previous_filename: "NEN/GATES.JSON" }],
    ]) {
      const outcome = await run(tmpRoot(), script({ files: filesCalls(files) }));
      expect(outcome.report.ok, JSON.stringify(files)).toBe(false);
      expect(outcome.report.mergeArgv).toBeNull();
      expect(outcome.lines.join("\n"), JSON.stringify(files)).toMatch(/^policy files: this pull request changes .* -- refused\. The policy a merge is judged against must not be the policy this same merge is changing\.$/m);
      expect(exitOf(outcome.report)).toBe(1);
    }
  });

  it("a changed-file list that cannot be read is a failed policy gate, never a pass", async () => {
    const outcome = await run(tmpRoot(), script({ files: [{ match: "gh api --paginate --slurp repos/zheref/example/pulls/9/files", result: { code: 1, stderr: "HTTP 502" } }] }));
    expect(outcome.report.ok).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/^policy files: the changed files could not be read in full .* -- refused\.$/m);
  });

  it("refuses a live plugin-version collision through its in-process readiness gate (zheref/nen#663, AC-3)", async () => {
    // The base tip already carries the version the head proposes; every check
    // is green and the head is unchanged. Only the live limb refuses.
    const plain = readySource();
    const source: PrStateSource = {
      ...plain,
      // The default tip, opted in, is a commit GitHub names.
      pullRequestSnapshot: async (repo, n): Promise<PullRequestSnapshot> => ({ ...(await plain.pullRequestSnapshot(repo, n)), defaultBranchOid: sha("d1") }),
      fileAtRef: async (_repo, path): Promise<string | null> =>
        path === "nen/gates.json" ? withOptIn(readFileSync(join(BANKAI_REPO, "nen", "gates.json"), "utf8")) : path === VERSION_FILE ? manifest("1.4.0") : null,
      pullRequestFiles: async (): Promise<unknown[]> => [{ filename: "claude/skills/x.md" }],
      // The cursor-paged connection the reader walks: one empty page, the subject not listed.
      openPullRequestsPage: async (): Promise<unknown> => ({ nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }),
      branchTip: async (_repo, branch): Promise<string> => sha(branch === "main" ? "d1" : "e2"),
      mergeBase: async (): Promise<string> => sha("0a"),
    };
    const outcome = await run(tmpRoot(), script(), { deps: readyDeps(source) });
    expect(outcome.report.ready).toBe(false);
    expect(outcome.report.ok).toBe(false);
    expect(outcome.lines.join("\n")).toContain("pr ready: not-ready: version collision (CON-32a, zheref/nen#663): collision: version 1.4.0 is already at the tip of");
    // A complete view: the collision stands on its own, with nothing left unread.
    expect(outcome.lines.join("\n")).not.toContain("also not read");
  });

  it("refuses a 'ready' judged on the checkout's own gates file (zheref/nen#372, Feitan 3)", async () => {
    const source: PrStateSource = {
      ...readySource(),
      fileAtRef: async (): Promise<string | null> => {
        throw new Error("HTTP 403");
      },
    };
    const outcome = await run(tmpRoot(), script(), { deps: readyDeps(source) });
    expect(outcome.report.ready).toBe(false);
    expect(outcome.report.ok).toBe(false);
    expect(outcome.lines).toContain("pr ready: refused for a merge: the verdict's gate inputs were not the pull request's base's (meta.identities.read: local-fallback) -- a merge never rests on gate inputs the base has not merged. Give the token contents:read so the base can be read.");
  });

  it("refuses a head ref outside the run form of branch.template (F1)", async () => {
    const outcome = await run(tmpRoot(), script({ pr: prOnceCall({ headRefName: "feature/x" }) }));
    expect(outcome.report.wholeOk).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/head 'feature\/x' is not in the run form of branch\.template '\{model\}\/\{persona\}\/\{descriptor\}'/);
  });

  it("addresses a slash-bearing base as ONE encoded path component (Copilot round 1)", async () => {
    const seams = new ScriptedSeams(script());
    const root = tmpRoot();
    const outcome = await mergeDelivery({
      typedRef: "zheref/example#9",
      repoFlag: root,
      requirements: REQUIREMENTS,
      requireHead: null,
      run: false,
      seams,
      root,
      deps: readyDeps(readySource()),
    });
    expect(outcome.report.ok).toBe(true);
    const lines = seams.calls.map((call) => [call.command, ...call.args].join(" "));
    expect(lines).toContain("gh api repos/zheref/example/branches/opus%2Fkurapika%2Ffuton-integration");
    expect(lines).toContain("gh api repos/zheref/example/rules/branches/opus%2Fkurapika%2Ffuton-integration");
    expect(lines.some((line) => line.includes("branches/opus/kurapika"))).toBe(false);
  });

  it("a base-commit branch.template with no {descriptor} is UNREADABLE: the whose gate fails, exit 1 (Copilot round 1)", async () => {
    const outcome = await run(tmpRoot(), script({ baseWorkflow: workflowAt(BASE_OID, { branch: { base: "main", template: "runs/fixed" } }) }));
    expect(outcome.report.refused).toBe(false);
    expect(outcome.report.wholeOk).toBe(false);
    expect(outcome.report.ok).toBe(false);
    expect(exitOf(outcome.report)).toBe(1);
    expect(outcome.lines.join("\n")).toMatch(/branch\.template at the pull request's base commit could not be read/);
  });

  it("refuses a pull request that answers no headRefName (round 2, N5)", async () => {
    const outcome = await run(tmpRoot(), script({ pr: prOnceCall({ headRefName: undefined }) }));
    expect(outcome.report.wholeOk).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/whose pr: the pull request answered no head branch name -- refused\./);
  });

  it("refuses a malformed local nen/workflow.json as usage, before any gh call (round 2, N5)", async () => {
    const root = tmpRoot();
    writeFileSync(join(root, "nen", "workflow.json"), "{ not json");
    await expect(run(root, [ORIGIN_CALL])).rejects.toThrow(MergeUnitUsageError);
  });

  it("reads the template from the base commit (F1)", async () => {
    const outcome = await run(
      tmpRoot(),
      script({ pr: prOnceCall({ headRefName: "runs/the-change" }), baseWorkflow: workflowAt(BASE_OID, { branch: { base: "main", template: "runs/{descriptor}" } }) }),
    );
    expect(outcome.report.ok).toBe(true);
  });

  it("refuses a pull request the viewer did not author", async () => {
    const outcome = await run(tmpRoot(), script({ pr: prOnceCall({ author: "someone-else" }) }));
    expect(outcome.report.wholeOk).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/whose pr: this pull request's author is 'someone-else'/);
  });

  it("is not ready when 'pr ready' is not -- the verdict line is quoted", async () => {
    const outcome = await run(tmpRoot(), script(), { deps: readyDeps(null) });
    expect(outcome.report.ready).toBe(false);
    expect(outcome.lines.some((line) => line.startsWith("pr ready: "))).toBe(true);
  });

  it("refuses when GitHub's head is not the head 'pr ready' judged", async () => {
    const outcome = await run(tmpRoot(), script({ pr: prOnceCall({ headRefOid: "0badf00d" }) }));
    expect(outcome.report.pinOk).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/head pin: 'pr ready' judged cafebabe, but the pull request's head is now 0badf00d/);
  });

  it("honours --require-head: a match pins, a mismatch refuses", async () => {
    const root = tmpRoot();
    const matched = await run(root, script(), { requireHead: "cafebab" });
    expect(matched.report.ok).toBe(true);
    expect(matched.lines.join("\n")).toMatch(/head pin: --require-head cafebab matches/);
    const mismatched = await run(root, script(), { requireHead: "1234567" });
    expect(mismatched.report.ok).toBe(false);
    expect(mismatched.report.pinOk).toBe(false);
  });

  it("refuses a malformed --require-head before any call", async () => {
    await expect(run(tmpRoot(), [], { requireHead: "not-a-sha" })).rejects.toThrow(MergeUnitUsageError);
  });

  it("fails the body gate on a body that misses a requirement", async () => {
    const outcome = await run(tmpRoot(), script(), { requirements: [{ name: "summary", pattern: "## Summary" }] });
    expect(outcome.report.bodyOk).toBe(false);
  });
});

describe("mergeDelivery -- under --run", () => {
  it("merges after the base re-read, and reports merged on a MERGED re-read into the gated base", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall(), MERGE_CALL, stateCall()], { run: true });
    expect(outcome.report.ok).toBe(true);
    expect(outcome.report.ran).toBe(true);
    expect(outcome.report.mergedBase).toBe(INTEGRATION);
    expect(outcome.report.rereadBase).toBe(INTEGRATION);
    expect(outcome.report.outsideAuthority).toBe(false);
    expect(outcome.report.gates.at(-1)).toEqual({ name: "base (re-read)", ok: true, lines: [`base (re-read): still '${INTEGRATION}'`] });
    expect(outcome.lines.at(-1)).toBe(`merged: gh ${MERGE_MATCH.slice(3)}`);
    expect(exitOf(outcome.report)).toBe(0);
  });

  it("is exit 7 when GitHub reports the merge landed in a protected name (F3)", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall(), MERGE_CALL, stateCall("main")], { run: true });
    expect(outcome.report.ran).toBe(true);
    expect(outcome.report.outsideAuthority).toBe(true);
    expect(outcome.report.ok).toBe(false);
    expect(exitOf(outcome.report)).toBe(EXIT_MERGED_OUTSIDE_AUTHORITY);
    expect(outcome.lines.at(-1)).toMatch(/MERGED INTO 'main' WITHOUT AUTHORITY .* Tell the maintainer now \(exit 7\)/);
  });

  it("R2: is exit 7 'authority unconfirmed' when the post-merge re-read fails (round 2, N1) -- never 0", async () => {
    const outcome = await run(
      tmpRoot(),
      [...script(), baseRereadCall(), MERGE_CALL, { match: "gh pr view 9 --repo zheref/example --json state,mergedAt,baseRefName", result: { code: 1, stderr: "HTTP 502" } }],
      { run: true },
    );
    expect(outcome.report.ran).toBe(true);
    expect(outcome.report.outsideAuthority).toBe(true);
    expect(outcome.report.ok).toBe(false);
    expect(exitOf(outcome.report)).toBe(EXIT_MERGED_OUTSIDE_AUTHORITY);
    expect(outcome.lines.at(-1)).toMatch(/AUTHORITY UNCONFIRMED/);
  });

  it("R3: is exit 7 when a QUEUED merge (state OPEN) reports a base of main (round 2, N1)", async () => {
    const queued: ScriptedCall = {
      match: "gh pr view 9 --repo zheref/example --json state,mergedAt,baseRefName",
      result: { code: 0, stdout: JSON.stringify({ state: "OPEN", mergedAt: null, baseRefName: "main" }) },
    };
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall(), MERGE_CALL, queued], { run: true });
    expect(outcome.report.state).toBe("OPEN");
    expect(outcome.report.mergedBase).toBe("main");
    expect(outcome.report.outsideAuthority).toBe(true);
    expect(exitOf(outcome.report)).toBe(EXIT_MERGED_OUTSIDE_AUTHORITY);
    expect(outcome.lines.at(-1)).toMatch(/ACCEPTED \(state 'OPEN'\) INTO 'main' WITHOUT AUTHORITY/);
  });

  it("a queued merge into the gated base is exit 0, reported queued", async () => {
    const queued: ScriptedCall = {
      match: "gh pr view 9 --repo zheref/example --json state,mergedAt,baseRefName",
      result: { code: 0, stdout: JSON.stringify({ state: "OPEN", mergedAt: null, baseRefName: INTEGRATION }) },
    };
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall(), MERGE_CALL, queued], { run: true });
    expect(outcome.report.outsideAuthority).toBe(false);
    expect(exitOf(outcome.report)).toBe(0);
    expect(outcome.lines.at(-1)).toMatch(/^queued \(auto-merge or merge queue\)/);
  });

  it("is exit 7 when the merged base cannot be confirmed (F3/F5)", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall(), MERGE_CALL, stateCall("")], { run: true });
    expect(outcome.report.outsideAuthority).toBe(true);
    expect(outcome.lines.at(-1)).toMatch(/MERGED INTO AN UNCONFIRMED BASE/);
  });

  it("appends a failed 'base (re-read)' gate when the re-read fails (N7): ran false, mergeArgv null", async () => {
    const outcome = await run(tmpRoot(), [...script(), { match: "gh pr view 9 --repo zheref/example --json baseRefName", result: { code: 1, stderr: "HTTP 502" } }], {
      run: true,
    });
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.mergeArgv).toBeNull();
    expect(outcome.report.baseOk).toBe(false);
    expect(outcome.report.gates.at(-1)).toMatchObject({ name: "base (re-read)", ok: false });
    expect(exitOf(outcome.report)).toBe(1);
  });

  it("an empty base on the re-read is a failed gate (F5)", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall("")], { run: true });
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.baseOk).toBe(false);
    expect(outcome.lines.join("\n")).toMatch(/no base branch name on the re-read/);
  });

  it("refuses by ruling a retarget onto the trunk between the gates and the merge", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall("refs/heads/main")], { run: true });
    expect(outcome.report.refused).toBe(true);
    expect(outcome.report.rereadBase).toBe("main");
    const text = outcome.lines.join("\n");
    expect(text).toMatch(/the gates judged base 'opus\/kurapika\/futon-integration', and the pull request has since been retargeted onto 'main'/);
    expect(text).toMatch(/'pr ready' passed at cafebabe; the base moved/);
    expect(text).not.toMatch(/'pr ready' was NOT evaluated/);
    expect(outcome.report.baseOk).toBe(false);
    expect(outcome.report.ready).toBe(true);
    expect(outcome.report.gates.at(-1)?.name).toBe("base (re-read)");
    expect(exitOf(outcome.report)).toBe(2);
  });

  it("does not merge when the base moved to another non-main branch (N7)", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall("other/integration")], { run: true });
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.rereadBase).toBe("other/integration");
    expect(outcome.report.baseOk).toBe(false);
    expect(outcome.report.gates.at(-1)).toMatchObject({ name: "base (re-read)", ok: false });
  });

  it("maps gh refusing the merge to exit 5", async () => {
    const outcome = await run(tmpRoot(), [...script(), baseRereadCall(), { match: MERGE_MATCH, result: { code: 1, stderr: "protected branch" } }], { run: true });
    expect(outcome.report.ran).toBe(false);
    expect(outcome.report.mergeArgv).not.toBeNull();
    expect(exitOf(outcome.report)).toBe(5);
  });
});

describe("helpers", () => {
  it("mergeExit / deliveryExit: the real mapping (round 2, N9)", () => {
    const base = { ok: false, ran: false, spawnFailed: false, mergeArgv: null as readonly string[] | null };
    expect(mergeExit({ ...base, ok: true })).toBe(0);
    expect(mergeExit(base)).toBe(1);
    expect(mergeExit({ ...base, mergeArgv: ["pr", "merge"] })).toBe(5);
    expect(mergeExit({ ...base, mergeArgv: ["pr", "merge"], spawnFailed: true })).toBe(6);
    const report = { refused: false, outsideAuthority: false, ...base } as unknown as MergeDeliveryReport;
    expect(deliveryExit({ ...report, refused: true }, mergeExit)).toBe(2);
    expect(deliveryExit({ ...report, outsideAuthority: true, ran: true }, mergeExit)).toBe(7);
    expect(deliveryExit({ ...report, mergeArgv: ["pr", "merge"] }, mergeExit)).toBe(5);
  });

  it("runBranchPattern: three non-empty segments for the default template", () => {
    const pattern = runBranchPattern("{model}/{persona}/{descriptor}");
    expect(pattern.test("opus/kurapika/x")).toBe(true);
    expect(pattern.test("opus/kurapika")).toBe(false);
    expect(pattern.test("opus//x")).toBe(false);
    expect(pattern.test("a/b/c/d")).toBe(false);
    expect(runBranchPattern("runs.{descriptor}").test("runsXy")).toBe(false);
  });

  it("stripHeads", () => {
    expect(stripHeads("refs/heads/main")).toBe("main");
    expect(stripHeads("main")).toBe("main");
  });
});

describe("explicit trusted child autonomy (#570)", () => {
  const head = "c".repeat(40);
  const policy = { branch: { base: "main" }, childAutonomy: { enabled: true, allowedBases: [INTEGRATION], allowedActors: ["someone"], allowedAuthors: ["someone"], humanGatedBases: ["release/human"] } };
  const initial = (base = INTEGRATION, localPolicy: unknown = policy, reviewDecision = ""): ScriptedCall[] => {
    const standard = prOnceCall({ headRefOid: head, baseRefName: base, headRefName: "child/independent" });
    const pr = {
      match: `${standard.match},isDraft,reviewDecision`,
      result: { stdout: JSON.stringify({ ...JSON.parse(standard.result.stdout ?? "{}"), isDraft: false, reviewDecision }) },
    };
    return script({ pr, baseWorkflow: workflowAt(BASE_OID, localPolicy), defaultWorkflow: workflowAt("main", localPolicy), protection: protectionCalls(base), chain: chainCall(base) });
  };
  const fresh = (options: { head?: string; baseOid?: string; workflow?: unknown; default?: string; protected?: boolean; isDraft?: boolean; reviewDecision?: string; chain?: unknown } = {}): ScriptedCall[] => [
    { match: "gh pr view 9 --repo zheref/example --json baseRefName,baseRefOid,headRefOid,state,isDraft,reviewDecision", result: { stdout: JSON.stringify({ baseRefName: INTEGRATION, baseRefOid: options.baseOid ?? BASE_OID, headRefOid: options.head ?? head, state: "OPEN", isDraft: options.isDraft ?? false, reviewDecision: options.reviewDecision ?? "" }) } },
    defaultBranchCall(options.default ?? "main"), workflowAt(BASE_OID, options.workflow ?? policy), workflowAt("main", options.workflow ?? policy), ...protectionCalls(INTEGRATION, options.protected ?? false), VIEWER_CALL, chainCall(INTEGRATION, options.chain),
  ];
  const child = async (root: string, calls: ScriptedCall[], source: PrStateSource | null = readySource(head)): Promise<Awaited<ReturnType<typeof mergeChild>>> => mergeChild({ typedRef: "zheref/example#9", repoFlag: root, requirements: REQUIREMENTS, requireHead: head, run: true, seams: new ScriptedSeams(calls), root, deps: readyDeps(source) });
  const commonDirCall = (commonDir: string): ScriptedCall => ({
    match: "git rev-parse --path-format=absolute --git-common-dir",
    result: { stdout: `${commonDir}\n` },
  });
  it("pins the merge and records child outcomes in one shared ledger from two worktrees", async () => {
    const root = tmpRoot(policy);
    const secondRoot = tmpRoot(policy);
    const commonDir = tmpRoot();
    const calls = [...initial(), ...fresh(), commonDirCall(commonDir), { match: `gh pr merge 9 --repo zheref/example --merge --match-head-commit ${head}`, result: {} }, stateCall()];
    const outcome = await child(root, calls);
    const secondOutcome = await child(secondRoot, calls);
    expect(outcome.report.ok, outcome.lines.join("\n")).toBe(true); expect(outcome.report.state).toBe("MERGED");
    expect(secondOutcome.report.ok, secondOutcome.lines.join("\n")).toBe(true);
    const ledger = JSON.parse(readFileSync(join(commonDir, ".nen/child-merges.json"), "utf8"));
    expect(ledger.records).toHaveLength(4);
    expect(ledger.records.at(-1)).toMatchObject({ repo: "zheref/example", pr: 9, base: INTEGRATION, judgedSha: head, verdict: "merged" });
    expect(existsSync(join(root, ".nen/child-merges.json"))).toBe(false);
    expect(existsSync(join(secondRoot, ".nen/child-merges.json"))).toBe(false);
  });
  it.each([
    [{ code: 1, stderr: "transport failed" }, "merge not confirmed: gh exited nonzero"],
    [{ code: -1, spawnFailed: true }, "merge command could not start"],
  ] as const)("records an outcome when GitHub did not confirm the merge", async (result, verdict) => {
    const root = tmpRoot(policy);
    const commonDir = tmpRoot();
    const outcome = await child(root, [
      ...initial(), ...fresh(), commonDirCall(commonDir),
      { match: `gh pr merge 9 --repo zheref/example --merge --match-head-commit ${head}`, result },
    ]);
    expect(outcome.report.ok).toBe(false);
    expect(outcome.report.ran).toBe(false);
    const ledger = JSON.parse(readFileSync(join(commonDir, ".nen/child-merges.json"), "utf8"));
    expect(ledger.records.map((record: { verdict: string }) => record.verdict)).toEqual(["ready: prepared for head-matched merge", verdict]);
  });
  it("records accepted merge attempts whose confirmation response is unreadable", async () => {
    const root = tmpRoot(policy);
    const commonDir = tmpRoot();
    const outcome = await child(root, [
      ...initial(), ...fresh(), commonDirCall(commonDir),
      { match: `gh pr merge 9 --repo zheref/example --merge --match-head-commit ${head}`, result: {} },
      { ...stateCall(), result: { stdout: "null" } },
    ]);
    expect(outcome.report).toMatchObject({ ok: false, ran: true, outsideAuthority: true });
    const ledger = JSON.parse(readFileSync(join(commonDir, ".nen/child-merges.json"), "utf8"));
    expect(ledger.records.at(-1)).toMatchObject({ verdict: "merge authority unconfirmed: unreadable" });
  });
  it("refuses default and declared human-gated bases before any merge", async () => {
    for (const base of ["main", "release/human"]) {
      const root = tmpRoot(policy); const calls = new ScriptedSeams(initial(base));
      const outcome = await mergeChild({ typedRef: "zheref/example#9", repoFlag: root, requirements: REQUIREMENTS, requireHead: head, run: true, seams: calls, root, deps: readyDeps(readySource(head)) });
      expect(outcome.report.refused).toBe(true); expect(outcome.lines.join(" ")).toContain(base); expect(calls.calls.some((call) => call.args[0] === "pr" && call.args[1] === "merge")).toBe(false);
    }
  });
  it("denied actor or author and unreadable durable intent never merge", async () => {
    for (const kind of ["actor", "author", "ledger"] as const) {
      const selected = kind === "actor" ? {...policy,childAutonomy:{...policy.childAutonomy,allowedActors:["different"]}} : kind === "author" ? {...policy,childAutonomy:{...policy.childAutonomy,allowedAuthors:["different"]}} : policy;
      const root=tmpRoot(selected);
      if (kind === "ledger") { mkdirSync(join(root,".nen"),{recursive:true}); writeFileSync(join(root,".nen/child-merges.json"),"invalid JSON"); }
      const seams=new ScriptedSeams([...initial(INTEGRATION,selected),...(kind === "ledger" ? [...fresh(), commonDirCall(root)] : [])]);
      const outcome=await mergeChild({typedRef:"zheref/example#9",repoFlag:root,requirements:REQUIREMENTS,requireHead:head,run:true,seams,root,deps:readyDeps(readySource(head))});
      expect(outcome.report.ok,outcome.lines.join("\n")).toBe(false); expect(outcome.report.ran).toBe(false);
      expect(seams.calls.some(call=>call.args[0] === "pr" && call.args[1] === "merge")).toBe(false);
    }
  });
  it("absent opt-in, non-Ready, moved head, fresh policy revocation/default changes and protection never merge", async () => {
    const disabled = { ...policy, childAutonomy: { ...policy.childAutonomy, enabled: false } };
    const cases = [
      { local: {}, calls: [...initial()] },
      { local: policy, calls: [...initial(INTEGRATION, {})] },
      { local: policy, calls: [...initial(), ...fresh({ head: "d".repeat(40) })] },
      { local: policy, calls: [...initial(), ...fresh({ workflow: disabled })] },
      { local: policy, calls: [...initial(), ...fresh({ default: INTEGRATION })] },
      { local: policy, calls: [...initial(), ...fresh({ protected: true })] },
      { local: policy, calls: [...initial()], source: null },
    ];
    for (const entry of cases) {
      const root = tmpRoot(entry.local); const seams = new ScriptedSeams(entry.calls);
      const outcome = await mergeChild({ typedRef: "zheref/example#9", repoFlag: root, requirements: REQUIREMENTS, requireHead: head, run: true, seams, root, deps: readyDeps("source" in entry ? entry.source ?? null : readySource(head)) });
      expect(outcome.report.ok, outcome.lines.join("\n")).toBe(false); expect(outcome.report.ran).toBe(false);
      expect(seams.calls.some((call) => call.args[0] === "pr" && call.args[1] === "merge")).toBe(false);
    }
  });
  it.each([
    ["draft added after Ready", { isDraft: true }, "child PR is a draft"],
    ["changes requested after Ready", { reviewDecision: "CHANGES_REQUESTED" }, "GitHub reports changes requested"],
    ["new required approval", { reviewDecision: "REVIEW_REQUIRED" }, "required review is outstanding"],
    ["base commit advanced", { baseOid: "b".repeat(40) }, "child head/state/base identity changed"],
    ["parent armed to auto-merge", { chain: [{ number: 10, baseRefName: "main", autoMergeRequest: {} }] }, "auto-merge would carry the child"],
  ] as const)("refuses a %s before attempting the merge", async (_name, change, reason) => {
    const result = await child(tmpRoot(policy), [...initial(), ...fresh(change)]);
    expect(result.report.ran).toBe(false);
    expect(result.lines.join("\n")).toContain(reason);
  });
  it("refuses a GitHub review hold already present in the plan", async () => {
    const result = await child(tmpRoot(policy), initial(INTEGRATION, policy, "CHANGES_REQUESTED"));
    expect(result.report.ran).toBe(false);
    expect(result.report.gates).toContainEqual(expect.objectContaining({ name: "child hold", ok: false }));
  });
  it("requires Ready on the same base commit used to authorize the child", async () => {
    const result = await child(tmpRoot(policy), initial(), readySource(head, "b".repeat(40)));
    expect(result.report.ran).toBe(false);
    expect(result.lines.join("\n")).toContain("readiness was not judged against the pinned base commit");
  });
  it("refuses a configured approval revoked after the first Ready result", async () => {
    const source = readySource(head);
    let reads = 0;
    const result = await child(tmpRoot(policy), [...initial(), ...fresh()], {
      ...source,
      reviews: async () => {
        const reviews = await source.reviews({ owner: "zheref", repo: "example" }, 9);
        return ++reads === 1 ? reviews : [];
      },
    });
    expect(result.report.ran).toBe(false);
    expect(result.report.gates).toContainEqual(expect.objectContaining({ name: "pr ready (re-read)", ok: false }));
  });
  it("rereads the checkout's human-gated branch.base before preparing the ledger", async () => {
    const root = tmpRoot(policy);
    const source = readySource(head);
    const result = await child(root, [...initial(), ...fresh()], {
      ...source,
      pullRequestSnapshot: async (...args) => {
        writeFileSync(join(root, "nen", "workflow.json"), JSON.stringify({ ...policy, branch: { base: INTEGRATION } }));
        return source.pullRequestSnapshot(...args);
      },
    });
    expect(result.report.ran).toBe(false);
    expect(result.lines.join("\n")).toContain("current child base is declared human-gated");
  });
});
