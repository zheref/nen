// src/github/pr_state.ts -- the PR-state blob ../gates/ready.ts judges, read
// from GitHub (zheref/nen#2, Akatsuki migration P1).
//
// ADOPTED FROM bankai-core `cli/src/ports/pr_ready_gate.ts`'s layer 3
// (`fetch_pr_state`, `unresolved_thread_count`, `copilot_requested_at`). The
// WHYs below are that file's and the shell's, carried across per BC-IS-#737;
// what changed is the TRANSPORT, and the changes are enumerated rather than
// implied.
//
// ── WHY THE TRANSPORT CHANGED, AND WHAT THAT COSTS ──────────────────────────
//
// The original's ONE seam is a `gh` SUBPROCESS, and its header is emphatic that
// this is a harness constraint rather than a style choice: bankai-core#841's
// ledger intercepts `gh`/`git`/`curl` through a PATH shim, so a port speaking
// HTTP directly records nothing and every gh-backed case replays as "only 0 of N
// recorded subprocess call(s) were made".
//
// THAT LEDGER DOES NOT EXIST HERE, and the constraint it imposed does not come
// with it. Nen's D16 rule is the opposite one -- "a binary plus git and gh is
// the whole requirement" (a surface's own CLI is an optional, per-surface
// dependency of `surface install|status` alone, zheref/nen#298), with no jq
// and no shell in an executed path -- and
// ./client.ts already carries an octokit client with an EXPLICIT token
// (tokenFromEnv), which is the property `gh` cannot offer: `gh` picks
// credentials up ambiently, so which identity a readiness read ran as becomes a
// property of the environment rather than of the code.
//
// WHAT IT COSTS, STATED UP FRONT. The shell's call ORDER is part of its
// contract, and this module cannot prove byte-identical `gh` invocations because
// it issues none. The evidence available to it is different and weaker in kind:
// the shadow window (docs/evidence/shadow-window-p1.md) compares VERDICTS
// against the live script on live pull requests. That is the bar §7 sets for P1,
// and it is why the shell stays CON-32's authority until it closes clean.
//
// ── THE FOUR TRANSPORT DIVERGENCES, EACH BOUNDED ────────────────────────────
//
// Every one of them can only ever produce not-ready or unevaluated, never
// `ready`, which is the property that makes them acceptable at all.
//
//  1. A BLANKED PR NODE IS `unevaluated`, NOT `not-ready: mergeable=`. The shell
//     writes `read -r mergeable head <<<"$(gh ...)"`, and `read`'s own status is
//     what `set -e` sees -- so a FAILING gh is silently tolerated, both values
//     end up empty, and the failure surfaces one predicate later as
//     `not-ready: mergeable= (expected MERGEABLE ...)`. A readiness gate that
//     reports "this PR conflicts" when the truth is "the token could not read
//     it" sends the reader to fix the wrong thing, and the pr-state skill's § 4
//     already has the right classification for it: `unevaluated`, never `ready`,
//     never silently omitted, with what would fix it.
//  2. THE GUARD BELOW STILL REFUSES ON `undefined`/`null` -- CORRECTED
//     (zheref/nen#14's fact-check) to refuse for the right reason. This
//     module's own comment used to claim `gh pr view --json statusCheckRollup
//     --jq '.statusCheckRollup'` "prints `null` for a PR whose rollup GitHub
//     answered as null", and that claim was never verified and is FALSE:
//     checked live against zheref/akatsuki-ai#33 (a head commit whose own
//     `statusCheckRollup` GraphQL field genuinely is `null` -- no runs have
//     ever attached to it), `gh pr view --json statusCheckRollup` prints `[]`,
//     not `null`. gh's own flattening already reduces a null-because-no-runs
//     commit rollup to a readable empty array before the shell's `jq -e`
//     guard ever runs, so `fetch_pr_state` succeeds and `evaluate_ready`
//     reaches its `.checks // []` branch on genuinely EMPTY evidence,
//     answering `not-ready: NO checks reported at head (CON-32a)`
//     (bankai-core#671) -- never a refusal. ../github/graphql.ts's
//     `headCommitCheckRollupPage` reproduces that same reduction now: a
//     present-but-null `commit.statusCheckRollup` on an otherwise-resolvable
//     head commit normalizes to `[]`, not `undefined`, so `snapshot.checkRollup`
//     reaching THIS guard as `undefined` means what it says -- the head commit
//     itself, or something above it in the path, could not be resolved at all
//     (a partial-data blank, a permission that truncated the selection). That
//     is the case with no shell-side counterpart to reproduce a specific
//     reason string for -- the shell's OWN `gh pr view --json statusCheckRollup`
//     failing outright is the nearest analogue, and its diagnostic is
//     "the token is very likely missing a required grant", which is exactly
//     the remedy below.
//  3. THE PAGINATION CAP AND THE NULL CURSOR COLLAPSE INTO ONE FALLBACK. The
//     shell, on `hasNextPage=true` with `endCursor: null`, keeps paginating with
//     the literal four-character cursor `null` until it hits MAX_THREAD_PAGES
//     and falls back to a count of 1; on an EMPTY endCursor it falls back
//     immediately. Both reach the same value, so this module falls back at once
//     in both cases. The VALUE is identical; only the number of round trips
//     differs, and there is no ledger here for that to matter to.
//  4. THE `mktemp -d` AND `native_path` BRANCHES HAVE NO COUNTERPART. They exist
//     because the shell must move multi-kilobyte blobs to `jq` through FILES
//     rather than argv (bankai-core#639/#695: Windows caps argv at 32,767 bytes
//     and a busy PR's statusCheckRollup clears that on its own). There is no jq
//     subprocess here, so the bug those branches guard is structurally absent
//     and the diagnostic has no counterpart. Carried from the original's own
//     "WHAT THIS PORT CANNOT REPRODUCE" section.
//
// NO VERDICTS LIVE HERE, including the conservative ones -- except the ONE the
// shell's own `unresolved_thread_count` makes, which is transcribed with its
// reasoning below because it is a COUNT, not a readiness call.

import {
  defaultReviewers,
  latestChecks,
  normalizeReviewers,
  producerScopedChecks,
  roundCheckState,
  type EarlierHeadCheck,
  type RoundPolicy,
} from "../gates/predicates.js";
import { parseCheckRollup } from "./parse.js";
import type { GateIdentities, ReviewerIdentity, RoundCheckProducer } from "../schema/gates.js";
import {
  EMPTY_PRODUCER_CONTEXT,
  GITHUB_ACTIONS_APP_SLUG,
  matchProducer,
  producerContext,
  runNamesPullRequest,
  workflowRunMatches,
  type ProducerContext,
  type RunPullRequest,
  type WorkflowRunEvidence,
} from "../gates/producer.js";
import {
  digPath,
  type CheckRollupPage,
  type PullRequestSnapshot,
  type ReviewRequestsPage,
  type ReviewThreadPage,
} from "./graphql.js";

export interface PrRef {
  readonly owner: string;
  readonly repo: string;
}

/**
 * The narrow slice of ./client.ts this module needs.
 *
 * A STRUCTURAL interface rather than the class, so the tests drive the assembly
 * with stubs and no test in this repository ever reaches GitHub. GitHubClient
 * satisfies it without declaring that it does.
 */
export interface PrStateSource {
  pullRequestSnapshot(repo: PrRef, prNumber: number): Promise<PullRequestSnapshot>;
  reviews(repo: PrRef, prNumber: number): Promise<unknown[]>;
  reviewThreadsPage(
    repo: PrRef,
    prNumber: number,
    cursor: string | null,
  ): Promise<ReviewThreadPage>;
  timeline(repo: PrRef, prNumber: number): Promise<unknown[]>;
  /**
   * Page 2+ of the head commit's check-rollup `contexts` connection.
   * `pullRequestSnapshot` above returns page ONE only -- see
   * PullRequestSnapshot.checkRollupPageInfo's own comment.
   */
  checkRollupPage(repo: PrRef, prNumber: number, cursor: string): Promise<CheckRollupPage>;
  /**
   * Page 2+ of the `reviewRequests` connection. `pullRequestSnapshot` above
   * returns page ONE only -- see PullRequestSnapshot.reviewRequestsPageInfo's
   * own comment.
   */
  reviewRequestsPage(repo: PrRef, prNumber: number, cursor: string): Promise<ReviewRequestsPage>;
  /**
   * The pull request's commits, oldest first, raw (REST `pulls/{n}/commits`,
   * whose `sha` is all this module reads). OPTIONAL: it exists for the
   * bounded earlier-head round-check read (`readEarlierRoundChecks`, below),
   * and a source without it simply reads no history -- which can only ever
   * mean "not counted", the head-only reading every source had before.
   */
  pullRequestCommits?(repo: PrRef, prNumber: number): Promise<unknown[]>;
  /**
   * One commit's check runs, the RAW REST payload of `commits/{sha}/check-runs`
   * for one page -- `{ total_count, check_runs: [...] }`, each run carrying
   * `name`, `status`, `conclusion` and `pull_requests`. Raw so the walk can see
   * `total_count` (a truncated page is an undercount it warns about) and each
   * run's `pull_requests` (a run made for another PR is not this PR's round).
   * OPTIONAL, for the same reason and with the same fail-closed absence as
   * `pullRequestCommits`.
   */
  commitCheckRuns?(repo: PrRef, sha: string): Promise<unknown>;
  /**
   * The GitHub Actions workflow run(s) of ONE check suite, the RAW REST
   * payload of `actions/runs?check_suite_id=` -- `{ total_count,
   * workflow_runs: [...] }`, each run carrying `check_suite_id`, `path`,
   * `event` and `repository.full_name` (zheref/nen#546). Read only for a
   * round check whose reviewer declares a `workflow` producer. OPTIONAL: a
   * source without it reads no workflow evidence, and such a round is then
   * UNVERIFIED -- owed with that reason, never counted by name.
   */
  checkSuiteWorkflowRuns?(repo: PrRef, checkSuiteId: number): Promise<unknown>;
  headWorkflowRuns?(repo: PrRef, sha: string): Promise<unknown[]>;
  /**
   * One page of ONE workflow run's jobs, the RAW REST payload of
   * `actions/runs/{run_id}/jobs?filter=all` -- `{ total_count, jobs: [{ id
   * }] }` (hanten round 1 on #546, Feitan F1). A job's id IS its check run's
   * id, so this is how a check is shown to be the run's own rather than one a
   * token wrote into the same suite. Read only for a run whose file,
   * repository, event and pull request already match. OPTIONAL: without it
   * every workflow-producer round is unverified.
   */
  workflowRunJobs?(repo: PrRef, runId: number, page: number): Promise<unknown>;
  /**
   * One file's UTF-8 text at one commit (REST `contents/{path}?ref=`), or
   * `null` when the file does not exist there (404). Any other failure THROWS.
   * Used by `nen pr ready` to read `nen/gates.json`'s `checks.excluded` at the
   * pull request's BASE (zheref/nen#249, Feitan F1). OPTIONAL: a source
   * without it cannot read the base, and the caller then honours no declared
   * exclusion and says so -- the stricter verdict, never a wider one.
   */
  fileAtRef?(repo: PrRef, path: string, ref: string): Promise<string | null>;
  /**
   * The login the token authenticates as -- the identity RUNNING the gate --
   * for the own-request reading (zheref/nen#240). OPTIONAL, and any failure
   * (an App token has no user) means "unknown": no own-request claim is made.
   */
  viewerLogin?(): Promise<string>;
  /**
   * The four reads of `nen pr ready`'s runner-availability diagnosis
   * (zheref/nen#224), raw: one Actions job, one page of the repository's or
   * an organization's self-hosted runners, and an account's type. OPTIONAL,
   * and their absence -- or any failure -- makes the diagnosis say it could
   * not tell and why; it never touches the verdict. See ../pr/runner_stall.ts.
   */
  actionsJob?(repo: PrRef, jobId: number): Promise<unknown>;
  repoRunnersPage?(repo: PrRef, page: number): Promise<unknown>;
  orgRunnersPage?(org: string, page: number): Promise<unknown>;
  accountType?(login: string): Promise<string>;
  /**
   * The pull request's changed files, raw and paginated (REST
   * `pulls/{n}/files`, which GitHub caps at 3000). Read by the same diagnosis
   * only, to tell whether the PR edits `.github/workflows/**` and so set its own
   * `runs-on` labels (zheref/nen#224, Feitan F2). OPTIONAL, failing closed.
   */
  pullRequestFiles?(repo: PrRef, prNumber: number): Promise<unknown[]>;
  /**
   * The three reads of the version-collision limb (zheref/nen#663), all
   * read-only: one CURSOR page of OPEN pull requests oldest first (the raw
   * GraphQL `pullRequests` connection `{ pageInfo, nodes }`, `cursor` null for
   * the first page -- a query, never a mutation), one
   * branch's LIVE tip SHA (`git/ref/heads/{branch}`), and the merge base of a
   * branch and a commit (`compare/{base}...{head}`). OPTIONAL: a source
   * without one cannot judge an opted-in repository, and the limb is then
   * UNKNOWN naming it -- never clear. See ../pr/version_collision.ts.
   */
  openPullRequestsPage?(repo: PrRef, cursor: string | null): Promise<unknown>;
  branchTip?(repo: PrRef, branch: string): Promise<string>;
  mergeBase?(repo: PrRef, base: string, head: string): Promise<string>;
}

export interface FetchStateOptions {
  readonly identities: GateIdentities;
  /**
   * The identities AS THE PULL REQUEST'S BASE DECLARES THEM (zheref/nen#372).
   * OPTIONAL: when present it is called ONCE, with the snapshot's
   * `baseRefOid` ("" when GitHub answered none), after the snapshot is read and
   * BEFORE any identity is consulted, and its answer replaces `identities` for
   * the whole of this read -- so the reviewer set, the stall bound, the round
   * caps and the earlier-head reads all follow the base's file, never the
   * head's. The base commit is only known once the snapshot is read, which is
   * why this is a hook rather than a value. It must not throw for a base that
   * cannot be read: it answers the caller's fallback instead.
   */
  readonly identitiesAtBase?: (baseSha: string) => Promise<GateIdentities>;
  /** `--reviewers a,b,c`. EMPTY means "derive the set from the rollup". */
  readonly reviewersCsv: string;
  readonly policy: RoundPolicy;
  /** `--exclude-run`. EMPTY means no carve-out. */
  readonly excludeRun: string;
  readonly maxThreadPages: number;
  /**
   * The check-rollup counterpart of maxThreadPages -- a runaway-loop backstop
   * on fullCheckRollup()'s walk, not an operator-facing knob the shell has:
   * `gh pr view --json statusCheckRollup` paginates this connection INSIDE
   * gh's own client with no configurable cap exposed to the script, so there
   * is no `${...:-N}` default to mirror. 50 (5000 contexts) is chosen to
   * match maxThreadPages's own default for the same reason: large enough that
   * no real rollup should ever hit it, small enough that a server which never
   * reports `hasNextPage:false` cannot loop forever.
   */
  readonly maxRollupPages: number;
  /**
   * The `reviewRequests` counterpart of maxRollupPages -- same runaway-loop
   * backstop, same reasoning, on fullReviewRequests()'s walk (zheref/nen#14's
   * second fact-check: `reviewRequests(first:100)` is now paginated to
   * completion rather than left as an argued-safe cap; see ../github/
   * graphql.ts's PULL_REQUEST_QUERY comment). Defaulted the same as
   * maxRollupPages for the same reason, though in practice this walk should
   * rarely if ever leave page one.
   */
  readonly maxReviewRequestPages: number;
  /**
   * The most EARLIER commits `readEarlierRoundChecks` reads check runs for,
   * per evaluation. OPTIONAL; `EARLIER_COMMIT_READS_DEFAULT` when omitted.
   * A budget, not a correctness bound: hitting it means "not counted", with a
   * warning, never a round nobody saw.
   */
  readonly maxEarlierCommitReads?: number;
}

/**
 * How many earlier commits one evaluation may read check runs for. The walk
 * is newest-first and stops at the first qualifying run per reviewer, so the
 * common shape -- a round-check reviewer that ran on the head before the last
 * push -- costs ONE read; 20 is headroom for a pull request pushed to many
 * times since, and small enough that a token which can list commits but not
 * read their checks cannot spend a rate-limit budget finding that out.
 */
export const EARLIER_COMMIT_READS_DEFAULT = 20;

/**
 * GitHub's ceiling on REST `pulls/{n}/commits`: the listing never returns more
 * than 250 commits, so a listing that long may have left older ones out (L1).
 */
export const PULL_REQUEST_COMMITS_CAP = 250;

/**
 * How many GitHub reads one evaluation may spend on workflow-producer evidence
 * (zheref/nen#546): one per check suite's run lookup, one per page of a run's
 * jobs. Only a name-matching, definitive-SUCCESS round check of a reviewer
 * that declares a `workflow` producer is ever looked up, a suite already read
 * is never read again, and a run whose file, repository, event or pull request
 * cannot match has no jobs read. Hitting the budget leaves the remaining
 * suites UNVERIFIED -- owed -- with a warning naming the round check and how
 * many suites went unread, never counted. A pull request that adds many jobs
 * of the round check's name can spend it, holding only its OWN round owed.
 */
export const WORKFLOW_RUN_READS_MAX = 20;

/** The most pages of one run's jobs read (100 jobs a page). */
const WORKFLOW_RUN_JOB_PAGES_MAX = 5;

/** What a workflow-producer read serves: the declared producers, the PR, a label. */
export interface WorkflowReadScope {
  readonly producers: readonly RoundCheckProducer[];
  readonly pullRequest: RunPullRequest | null;
  /** The round check(s) the read is for, as warnings name them. */
  readonly label: string;
}

/**
 * Look up the GitHub Actions run behind each check suite, for the
 * `workflow`-producer comparison (zheref/nen#546), and -- when the run's
 * file, repository, event and pull request match a declared producer -- its
 * jobs. FAILS CLOSED: a source that cannot read runs, a thrown or unreadable
 * read, a suite with no run naming it, two runs disagreeing about the same
 * suite, or a jobs read that fails or is cut short each leave the evidence
 * incomplete, with a warning saying which and why -- and incomplete evidence
 * is unverified, so the round stays owed. Nothing here can make a check match
 * a producer it does not.
 */
export async function readWorkflowRuns(
  source: PrStateSource,
  repo: PrRef,
  suiteIds: readonly number[],
  scope: WorkflowReadScope,
  known: ReadonlyMap<number, WorkflowRunEvidence> = new Map(),
  budget: { reads: number } = { reads: 0 },
  /**
   * One evaluation's shared walk (hanten round 2, Nobunaga N13): every suite
   * ATTEMPTED -- read, failed or not -- is never read again, and a suite the
   * budget left unread is collected in `unread` for ONE warning at the end,
   * which the walk's owner emits. Absent: this call warns for itself.
   */
  walk?: WorkflowWalk,
): Promise<{ readonly runs: readonly WorkflowRunEvidence[]; readonly warnings: readonly string[] }> {
  const wanted = [...new Set(suiteIds)].filter((id): boolean => !known.has(id) && !(walk?.attempted.has(id) ?? false));
  if (wanted.length === 0) return { runs: [], warnings: [] };
  const read = source.checkSuiteWorkflowRuns;
  const at = `${repo.owner}/${repo.repo}`;
  if (read === undefined) {
    return {
      runs: [],
      warnings: [
        `round-check producer: this GitHub source cannot read workflow runs, so check suite(s) ${wanted.join(", ")} of ${scope.label} on ${at} are unverified and their round checks are not counted`,
      ],
    };
  }
  const runs: WorkflowRunEvidence[] = [];
  const warnings: string[] = [];
  const unread: number[] = [];
  for (const suite of wanted) {
    if (budget.reads >= WORKFLOW_RUN_READS_MAX) {
      if (walk === undefined) unread.push(suite);
      else if (!walk.unread.includes(suite)) walk.unread.push(suite);
      continue;
    }
    budget.reads += 1;
    walk?.attempted.add(suite);
    let payload: unknown;
    try {
      payload = await read.call(source, repo, suite);
    } catch (error) {
      warnings.push(
        `round-check producer: reading the workflow run of check suite ${suite} on ${at} failed (${error instanceof Error ? error.message : String(error)}); it is unverified and its round check is not counted`,
      );
      continue;
    }
    const list = digPath(payload, "workflow_runs");
    const candidates: WorkflowRunEvidence[] = [];
    if (Array.isArray(list)) {
      for (const run of list) {
        const id = digPath(run, "check_suite_id");
        const runId = digPath(run, "id");
        const path = digPath(run, "path");
        const event = digPath(run, "event");
        const repository = digPath(run, "repository", "full_name");
        if (id !== suite) continue;
        if (typeof path !== "string" || path === "" || typeof event !== "string" || event === "") continue;
        if (typeof repository !== "string" || repository === "") continue;
        candidates.push({
          checkSuiteId: suite,
          runId: typeof runId === "number" && Number.isSafeInteger(runId) && runId > 0 ? runId : null,
          path,
          repository,
          event,
          pullRequests: workflowRunPullRequests(run),
          jobIds: null,
        });
      }
    }
    const distinct = new Set(candidates.map((run): string => `${run.runId}\u0000${run.repository}\u0000${run.path}\u0000${run.event}`));
    if (candidates.length === 0 || distinct.size !== 1) {
      warnings.push(
        `round-check producer: check suite ${suite} on ${at} ${candidates.length === 0 ? "names no readable workflow run" : "names workflow runs that disagree"}; it is unverified and its round check is not counted`,
      );
      continue;
    }
    const run = candidates[0]!;
    // Spend no read on a run that cannot be the producer (F5, N8): its jobs
    // matter only when its file, repository, event and pull request match.
    const couldMatch =
      run.runId !== null &&
      runNamesPullRequest(run, scope.pullRequest) &&
      scope.producers.some(
        (producer): boolean => producer.kind === "workflow" && workflowRunMatches(producer, run).verdict === "match",
      );
    if (!couldMatch) {
      runs.push(run);
      continue;
    }
    const jobs = await readRunJobs(source, repo, run.runId!, budget);
    if (jobs.warning !== null) warnings.push(`round-check producer: ${jobs.warning} (run ${run.runId} of check suite ${suite} on ${at}); its round check is unverified and not counted`);
    runs.push({ ...run, jobIds: jobs.ids });
  }
  if (unread.length > 0) warnings.push(budgetWarning(at, scope.label, unread));
  return { runs, warnings };
}

/** One evaluation's workflow-producer walk: suites attempted, suites the budget left unread. */
export interface WorkflowWalk {
  readonly attempted: Set<number>;
  readonly unread: number[];
}

export function newWorkflowWalk(): WorkflowWalk {
  return { attempted: new Set(), unread: [] };
}

/** The ONE budget warning of a walk: the round check(s) and every suite left unread. */
export function budgetWarning(at: string, label: string, unread: readonly number[]): string {
  return `round-check producer: the read budget of ${WORKFLOW_RUN_READS_MAX} on ${at} was spent before ${unread.length} check suite(s) of ${label} were read (${unread.join(", ")}); they are unverified and their round checks are not counted`;
}

/** A REST workflow run's `pull_requests[]`: each entry's number and base ref. */
function workflowRunPullRequests(run: unknown): RunPullRequest[] {
  const list = digPath(run, "pull_requests");
  if (!Array.isArray(list)) return [];
  const pulls: RunPullRequest[] = [];
  for (const pull of list) {
    const number = digPath(pull, "number");
    const baseRef = digPath(pull, "base", "ref");
    if (typeof number === "number" && Number.isSafeInteger(number) && number > 0 && typeof baseRef === "string" && baseRef !== "") {
      pulls.push({ number, baseRef });
    }
  }
  return pulls;
}

/** Every job id of one run, or `null` with the reason it could not be read whole. */
async function readRunJobs(
  source: PrStateSource,
  repo: PrRef,
  runId: number,
  budget: { reads: number },
): Promise<{ readonly ids: readonly number[] | null; readonly warning: string | null }> {
  const readJobs = source.workflowRunJobs;
  if (readJobs === undefined) return { ids: null, warning: "this GitHub source cannot read a run's jobs" };
  const ids: number[] = [];
  for (let page = 1; page <= WORKFLOW_RUN_JOB_PAGES_MAX; page += 1) {
    if (budget.reads >= WORKFLOW_RUN_READS_MAX) return { ids: null, warning: `the read budget of ${WORKFLOW_RUN_READS_MAX} was spent before the run's jobs were read whole` };
    budget.reads += 1;
    let payload: unknown;
    try {
      payload = await readJobs.call(source, repo, runId, page);
    } catch (error) {
      return { ids: null, warning: `reading the run's jobs failed (${error instanceof Error ? error.message : String(error)})` };
    }
    const jobs = digPath(payload, "jobs");
    const total = digPath(payload, "total_count");
    if (!Array.isArray(jobs) || typeof total !== "number") return { ids: null, warning: "the run's jobs came back unreadable" };
    for (const job of jobs) {
      const id = digPath(job, "id");
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return { ids: null, warning: "a job of the run carries no readable id" };
      ids.push(id);
    }
    if (ids.length >= total || jobs.length === 0) return { ids, warning: null };
  }
  return { ids: null, warning: `the run has more jobs than ${WORKFLOW_RUN_JOB_PAGES_MAX} pages carry` };
}

/** The declared `workflow` producers, and the round checks they constrain, for a read's scope. */
export function workflowReadScope(identities: GateIdentities, pullRequest: RunPullRequest | null): WorkflowReadScope {
  const constrained = identities.reviewers.filter(
    (reviewer): boolean => reviewer.roundCheckPattern !== null && reviewer.roundCheckProducer?.kind === "workflow",
  );
  return {
    producers: constrained.map((reviewer): RoundCheckProducer => reviewer.roundCheckProducer!),
    pullRequest,
    label: constrained.map((reviewer): string => `'${reviewer.roundCheckPattern!.source}'`).join(", ") || "no round check",
  };
}

/**
 * The check suites at HEAD whose workflow run a declared `workflow` producer
 * needs (zheref/nen#546): a name-matching, COMPLETED, definitive-SUCCESS
 * round check created by GitHub Actions. Nothing else could become a round,
 * so nothing else is looked up -- and a file that declares no workflow
 * producer looks up nothing at all. Every such run is gathered, not only the
 * latest per name (round 2, N10): another run of the same name cannot leave
 * the reviewer's own suite unread.
 */
export function headWorkflowSuitesWanted(identities: GateIdentities, headChecks: readonly unknown[]): number[] {
  const constrained = identities.reviewers.filter(
    (reviewer): boolean => reviewer.roundCheckPattern !== null && reviewer.roundCheckProducer?.kind === "workflow",
  );
  if (constrained.length === 0) return [];
  const parsed = parseCheckRollup(headChecks, "$.checks");
  if (!parsed.ok) return [];
  // EVERY name-matching SUCCESS, never only the latest per name (hanten round
  // 2, Nobunaga N10, Feitan F8): which run is the reviewer's is exactly what
  // the read decides, so reducing first could leave the reviewer's own suite
  // unread behind a later impostor. Newest first, so the budget reaches the
  // most recent runs before older ones.
  const candidates = parsed.value
    .filter(
      (entry): boolean =>
        entry.kind === "check_run" &&
        entry.name !== null &&
        entry.status === "COMPLETED" &&
        entry.conclusion === "SUCCESS" &&
        (entry.appSlug ?? "").toLowerCase() === GITHUB_ACTIONS_APP_SLUG &&
        typeof entry.checkSuiteId === "number" &&
        constrained.some((reviewer): boolean => reviewer.roundCheckPattern!.test(entry.name as string)),
    )
    .sort((left, right): number => compareDesc(left.startedAt ?? "", right.startedAt ?? ""));
  const suites: number[] = [];
  for (const entry of candidates) {
    const suite = (entry as { checkSuiteId: number }).checkSuiteId;
    if (!suites.includes(suite)) suites.push(suite);
  }
  return suites;
}

function compareDesc(left: string, right: string): number {
  return left < right ? 1 : left > right ? -1 : 0;
}

/**
 * `unevaluated` carries a REMEDY, always.
 *
 * The pr-state skill's § 4: "Say what would fix it -- a token scope, an auth, a
 * re-run -- so the reader can act rather than retry blindly." An unevaluated
 * with no remedy is a row that gets retried forever.
 */
export interface StateUnavailable {
  readonly ok: false;
  readonly reason: string;
  readonly remedy: string;
}

export interface StateFetched {
  readonly ok: true;
  readonly state: Record<string, unknown>;
  /** Non-fatal notes (the thread-page cap), for the renderer to surface. */
  readonly warnings: readonly string[];
}

export type FetchedState = StateFetched | StateUnavailable;

/**
 * `unresolved_thread_count REPO PR` -- walks reviewThreads' cursor across pages
 * of 100.
 *
 * WHY THE WALK EXISTS. CON-32(d)'s boundary is "zero unresolved". The single
 * `first(100)`-only query this replaced silently dropped threads 101+, letting
 * the gate declare READY with unresolved threads still open.
 *
 * EVERY failure path yields 1 -- not-ready -- and that is the same conservative
 * "can't confirm zero, so not zero" stance the single-page version took: a
 * failed request, a page whose threads will not parse, and a `hasNextPage=true`
 * page with no usable cursor.
 *
 * The cap itself (default 50 pages = 5000 threads) is purely a runaway-loop
 * backstop against a server that never reports `hasNextPage=false`; hitting it
 * also falls back to not-ready, WITH a warning, rather than returning the
 * partial count.
 */
export async function unresolvedThreadCount(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  maxThreadPages: number,
): Promise<{ readonly count: number; readonly warnings: readonly string[] }> {
  let cursor: string | null = null;
  let total = 0;
  for (let page = 1; ; page += 1) {
    if (page > maxThreadPages) {
      return {
        count: 1,
        warnings: [
          `unresolved_thread_count: hit the ${maxThreadPages}-page pagination cap on ` +
            `${repo.owner}/${repo.repo}#${prNumber} — count may be incomplete, falling back to not-ready.`,
        ],
      };
    }
    let answered: ReviewThreadPage;
    try {
      answered = await source.reviewThreadsPage(repo, prNumber, cursor);
    } catch {
      return { count: 1, warnings: [] };
    }
    // `.nodes[]?` tolerates a missing/non-array `nodes` and yields NOTHING, so
    // the count contribution is 0 -- distinct from a request that failed.
    // `isResolved` is compared to `false` EXPLICITLY: a thread whose resolution
    // could not be read is not counted as unresolved here, and is not counted as
    // resolved either, because the page-level fallbacks above already refuse to
    // confirm zero on a page this module could not establish.
    const nodes = answered.nodes;
    if (Array.isArray(nodes)) {
      total += nodes.filter((node): boolean => digPath(node, "isResolved") === false).length;
    }
    if (answered.hasNextPage !== true) break;
    const next = answered.endCursor;
    // Divergence 3 in the header: an empty or unreadable cursor with more pages
    // outstanding is "cannot confirm zero", exactly as it is in the shell -- by
    // a shorter route to the same value.
    if (typeof next !== "string" || next === "") return { count: 1, warnings: [] };
    cursor = next;
  }
  return { count: total, warnings: [] };
}

/**
 * Result of walking the head commit's check-rollup `contexts` connection to
 * completion. `ok:false` carries a remedy, exactly like StateUnavailable --
 * fetchPrState() returns this branch STRAIGHT THROUGH as its own `ok:false`.
 */
export type CheckRollupOutcome =
  | { readonly ok: true; readonly nodes: readonly unknown[] }
  | { readonly ok: false; readonly reason: string; readonly remedy: string };

/**
 * Walks `contexts`' cursor across pages of 100 so a rollup with MORE than 100
 * contexts is read in full rather than silently truncated at page one.
 *
 * WHY THE WALK EXISTS (zheref/nen#14's fact-check, verified live against
 * zheref/bankai-core#927). `contexts(first:100)` alone -- ../github/
 * graphql.ts's PULL_REQUEST_QUERY before this walk existed -- NEVER
 * PAGINATED. When observed on 2026-08-31, #927's rollup had totalCount 114
 * with hasNextPage true, with the one failing entry ('sasuke / audit')
 * sitting beyond the first 100: this process fed a truncated-but-all-green
 * rollup to parseCheckRollup() and answered `ready` while
 * scripts/pr_ready_gate.sh -- whose `gh pr view --json statusCheckRollup`
 * paginates the identical connection INSIDE gh's own client, invisibly to
 * the shell -- answered `not-ready: required checks reported but are not all
 * green (CON-32a)`. Deterministic across three runs of each side. (The same
 * PR's rollup is a live figure, not a fixed one: re-observed on 2026-09-01 it
 * had grown to totalCount 139, with the failing entry now at position 131 --
 * see docs/evidence/shadow-window-p1.md's "Update 3" section for both
 * readings, dated.) CON-32(a)'s boundary is "every required check green"; a
 * check this process never saw cannot be weighed against it, so reading only
 * page one is a FALSE-GREEN bug, not a completeness nicety.
 *
 * FAILS CLOSED, ALWAYS -- this is the property that makes it safe to compose
 * into a readiness gate at all. Every failure path below -- a thrown fetch, a
 * page whose `nodes` will not even parse as an array, a page whose
 * `hasNextPage` will not even parse as a boolean (zheref/nen#14's SECOND
 * fact-check below), a `hasNextPage:true` page with no usable cursor, or
 * hitting the page cap -- returns `ok:false`, which fetchPrState() surfaces
 * as `unevaluated`. NONE of them return the PARTIAL set collected so far as
 * though it were the whole rollup: a rollup this process could not finish
 * reading is exactly as untrustworthy as one it never started reading, and
 * treating a partial read as complete is the same defect this function
 * exists to close, wearing a different hat. Contrast
 * unresolvedThreadCount() just above, which fails toward `not-ready` (a count
 * of 1) on the SAME shapes of failure -- that is safe there because
 * CON-32(d)'s predicate is a simple non-zero test with no way to be
 * mistakenly green on a fabricated 1. checksAllGreen() has no such backstop:
 * a fabricated PARTIAL array of all-green entries reads as fully green, so
 * this function refuses to fabricate one at all.
 */
export async function fullCheckRollup(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  firstPageNodes: readonly unknown[],
  firstPageInfo: { readonly hasNextPage: unknown; readonly endCursor: unknown },
  maxRollupPages: number,
): Promise<CheckRollupOutcome> {
  let nodes: readonly unknown[] = firstPageNodes;
  let hasNextPage: unknown = firstPageInfo.hasNextPage;
  let cursor: unknown = firstPageInfo.endCursor;
  for (let page = 2; ; page += 1) {
    // FAIL-OPEN, CLOSED (zheref/nen#14's second fact-check, independent probe
    // against this exported function, 2026-09-01). The loop used to read as
    // `hasNextPage === true`, which is true ONLY for the boolean `true` --
    // every other value, including `false`, ended the walk. That is correct
    // for a genuine `false` (nothing more to page), but the SAME test also
    // fires on `undefined` (a page whose `contexts.nodes` parsed fine while
    // its `pageInfo.hasNextPage` did not -- a partial-data null a level
    // deeper than `nodes` itself) and on any other non-boolean GitHub might
    // one day answer (a stray string, a number): both silently ENDED THE WALK
    // and returned `ok:true` with whatever had been collected so far, which is
    // the identical false-green shape `Update 3`'s fix closed one layer down
    // -- a truncated rollup presented as the whole one. Proven live, AGAINST
    // THE PRE-FIX CODE -- a historical observation, not something a reader
    // can re-derive by running this probe at this HEAD, because the fix right
    // here is what changed the answer: an independent probe against the
    // then-exported `fullCheckRollup()` with a stubbed `hasNextPage:
    // undefined` returned `{"ok":true,"count":200}` where a well-formed
    // `hasNextPage: false` control returned the complete set. The identical
    // probe run against this function AFTER the fix below no longer returns
    // that result -- it returns `ok:false` (unreadable-cursor) instead.
    // ../github/graphql.ts's own comment on `PullRequestSnapshot.
    // checkRollupPageInfo` already stated the invariant this enforces --
    // "an unreadable `hasNextPage` must not become `false` and end the walk
    // early" -- the code just did not honor it. `false`, and ONLY `false`,
    // ends the walk; anything else -- including the entry call from
    // fetchPrState() below, which now hands this function every page-info it
    // receives rather than pre-filtering on `=== true` -- fails CLOSED here,
    // for the same reason a thrown fetch or an unparseable `nodes` does two
    // guards below: a rollup this process could not confirm complete is
    // exactly as untrustworthy as one it never started reading.
    if (hasNextPage === false) break;
    if (hasNextPage !== true) {
      return {
        ok: false,
        reason:
          `the check rollup for ${repo.owner}/${repo.repo}#${prNumber} reported an unreadable ` +
          `hasNextPage (${describeUnreadable(hasNextPage)}) instead of the boolean true or false`,
        remedy:
          "Retry the read; a well-formed page reports hasNextPage as a boolean, never undefined " +
          "or another type. Refusing to end the walk on an unreadable flag rather than treating " +
          "the contexts read so far as the complete set.",
      };
    }
    if (page > maxRollupPages) {
      return {
        ok: false,
        reason:
          `the check rollup for ${repo.owner}/${repo.repo}#${prNumber} hit the ` +
          `${maxRollupPages}-page pagination cap before hasNextPage went false`,
        remedy:
          "Raise maxRollupPages, or investigate why this PR's head commit reports so many " +
          "check-rollup contexts; refusing to evaluate readiness on a partial rollup rather than " +
          "treating the contexts read so far as the complete set.",
      };
    }
    // Divergence-3-shaped fallback (see this module's header): `hasNextPage`
    // true with an unreadable cursor means more contexts exist and cannot be
    // reached. Never treat the contexts already collected as the whole set.
    if (typeof cursor !== "string" || cursor === "") {
      return {
        ok: false,
        reason:
          `the check rollup for ${repo.owner}/${repo.repo}#${prNumber} reported more pages ` +
          "(hasNextPage=true) but no usable cursor",
        remedy: "Retry the read; a transient partial-data response can leave the cursor blank.",
      };
    }
    let answered: CheckRollupPage;
    try {
      answered = await source.checkRollupPage(repo, prNumber, cursor);
    } catch (error) {
      return {
        ok: false,
        reason:
          `fetching page ${page} of the check rollup for ${repo.owner}/${repo.repo}#${prNumber} ` +
          `failed: ${error instanceof Error ? error.message : String(error)}`,
        remedy:
          "Retry the read; the token is very likely missing a required grant. checks:read alone " +
          "is not enough: the rollup's own checkSuite.workflowRun sub-field needs actions:read too.",
      };
    }
    if (!Array.isArray(answered.nodes)) {
      return {
        ok: false,
        reason:
          `page ${page} of the check rollup for ${repo.owner}/${repo.repo}#${prNumber} came back ` +
          "unreadable (a non-array or missing `nodes`)",
        remedy:
          "Retry the read; the token is very likely missing a required grant. checks:read alone " +
          "is not enough: the rollup's own checkSuite.workflowRun sub-field needs actions:read too.",
      };
    }
    nodes = nodes.concat(answered.nodes);
    hasNextPage = answered.hasNextPage;
    cursor = answered.endCursor;
  }
  return { ok: true, nodes };
}

/** A short, safe-to-interpolate description of a value that failed a type check. */
function describeUnreadable(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  return `${typeof value} ${JSON.stringify(value)}`;
}

/**
 * Result of walking the `reviewRequests` connection to completion. `ok:false`
 * carries a remedy, exactly like CheckRollupOutcome -- fetchPrState() returns
 * this branch STRAIGHT THROUGH as its own `ok:false`.
 */
export type ReviewRequestsOutcome =
  | { readonly ok: true; readonly nodes: readonly unknown[] }
  | { readonly ok: false; readonly reason: string; readonly remedy: string };

/**
 * Walks `reviewRequests`' cursor across pages of 100, to completion, with the
 * SAME fail-closed discipline as fullCheckRollup() just above -- structurally
 * the identical function, against a different connection.
 *
 * WHY THE WALK EXISTS (zheref/nen#14's second fact-check, 2026-09-01).
 * `reviewRequests(first:100)` was the LAST unpaginated verdict input:
 * ../github/pr_state.ts's `requests` array feeds ../gates/predicates.ts's
 * pendingRounds() limb (i), so a dropped 101st+ requested reviewer would hide
 * a pending round -- structurally the identical false-green shape the
 * `contexts` bug was. The PRIOR disposition ("GitHub's platform-level limit
 * on requestable reviewers makes this safe") was itself asserted with no
 * citation and no test -- the exact failure mode this whole fact-check exists
 * to close, one layer up. Rather than re-assert a safety argument, this walks
 * the connection to completion, exactly like `contexts`.
 *
 * FAILS CLOSED, ALWAYS, for the identical reason fullCheckRollup() does:
 * pendingRounds() has no backstop against a fabricated PARTIAL request list
 * reading as "nobody is owed a round" -- an entry this process never saw
 * cannot be weighed, so a rollup -- sorry, a review-request list -- this
 * process could not finish reading is exactly as untrustworthy as one it
 * never started reading. See fullCheckRollup()'s own header for the full
 * shape of that argument; every failure path below mirrors it precisely,
 * including honoring `hasNextPage === false` as the ONLY value that ends the
 * walk (an unreadable or non-boolean `hasNextPage` fails closed rather than
 * being read as "done").
 */
export async function fullReviewRequests(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  firstPageNodes: readonly unknown[],
  firstPageInfo: { readonly hasNextPage: unknown; readonly endCursor: unknown },
  maxReviewRequestPages: number,
): Promise<ReviewRequestsOutcome> {
  let nodes: readonly unknown[] = firstPageNodes;
  let hasNextPage: unknown = firstPageInfo.hasNextPage;
  let cursor: unknown = firstPageInfo.endCursor;
  for (let page = 2; ; page += 1) {
    if (hasNextPage === false) break;
    if (hasNextPage !== true) {
      return {
        ok: false,
        reason:
          `the review requests for ${repo.owner}/${repo.repo}#${prNumber} reported an unreadable ` +
          `hasNextPage (${describeUnreadable(hasNextPage)}) instead of the boolean true or false`,
        remedy:
          "Retry the read; a well-formed page reports hasNextPage as a boolean, never undefined " +
          "or another type. Refusing to end the walk on an unreadable flag rather than treating " +
          "the requests read so far as the complete set.",
      };
    }
    if (page > maxReviewRequestPages) {
      return {
        ok: false,
        reason:
          `the review requests for ${repo.owner}/${repo.repo}#${prNumber} hit the ` +
          `${maxReviewRequestPages}-page pagination cap before hasNextPage went false`,
        remedy:
          "Raise maxReviewRequestPages, or investigate why this PR reports so many requested " +
          "reviewers; refusing to evaluate readiness on a partial list rather than treating the " +
          "requests read so far as the complete set.",
      };
    }
    if (typeof cursor !== "string" || cursor === "") {
      return {
        ok: false,
        reason:
          `the review requests for ${repo.owner}/${repo.repo}#${prNumber} reported more pages ` +
          "(hasNextPage=true) but no usable cursor",
        remedy: "Retry the read; a transient partial-data response can leave the cursor blank.",
      };
    }
    let answered: ReviewRequestsPage;
    try {
      answered = await source.reviewRequestsPage(repo, prNumber, cursor);
    } catch (error) {
      return {
        ok: false,
        reason:
          `fetching page ${page} of the review requests for ${repo.owner}/${repo.repo}#${prNumber} ` +
          `failed: ${error instanceof Error ? error.message : String(error)}`,
        remedy: "Retry the read; the token is very likely missing a required grant (pull-requests:read).",
      };
    }
    if (!Array.isArray(answered.nodes)) {
      return {
        ok: false,
        reason:
          `page ${page} of the review requests for ${repo.owner}/${repo.repo}#${prNumber} came back ` +
          "unreadable (a non-array or missing `nodes`)",
        remedy: "Retry the read; the token is very likely missing a required grant (pull-requests:read).",
      };
    }
    nodes = nodes.concat(answered.nodes);
    hasNextPage = answered.hasNextPage;
    cursor = answered.endCursor;
  }
  return { ok: true, nodes };
}

/**
 * The `created_at` of the LATEST `review_requested` timeline event naming a
 * given reviewer, or "".
 *
 * PORT CHANGE (§3): the original matches `/copilot/i`, a persona written into
 * the binary. The reviewer is now the caller's, and the match is that
 * reviewer's DECLARED login pattern -- which for a file whose reviewer names
 * equal their login patterns is the identical test.
 *
 * ANY failure yields "" (no stall verdict, still owed) -- never a guess, and
 * never an exception that would cost the caller its verdict.
 */
export async function requestedAt(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  loginPattern: RegExp,
  // The timeline read, shareable so one `fetchPrState` reads it once (N11).
  readTimeline: () => Promise<unknown[]> = (): Promise<unknown[]> => source.timeline(repo, prNumber),
): Promise<string> {
  let events: unknown[];
  try {
    events = await readTimeline();
  } catch {
    return "";
  }
  const matching = events.filter((event): boolean => {
    if (digPath(event, "event") !== "review_requested") return false;
    const login = digPath(event, "requested_reviewer", "login");
    return loginPattern.test(typeof login === "string" ? login : "");
  });
  if (matching.length === 0) return "";
  // `sort_by(.created_at) | last` -- a stable sort by the raw value, then the
  // last. An absent created_at sorts first, as jq's null does.
  const sorted = [...matching].sort((a, b): number => {
    const left = timestampOf(a);
    const right = timestampOf(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const created = digPath(sorted[sorted.length - 1], "created_at");
  // `.created_at // empty` -- absent yields nothing at all, i.e. "".
  return typeof created === "string" && created !== "" ? created : "";
}

/** One `review_requested` timeline event: who was asked, and who asked. */
export interface TimelineRequest {
  readonly reviewer: string;
  /** The requester's login (`actor`), `null` when the event names none. */
  readonly actor: string | null;
  readonly createdAt?: string;
}

/**
 * Every `review_requested` event naming a reviewer, in timeline order -- the
 * REQUESTED rounds `round_policy.maxRounds` caps, and who made each request
 * (zheref/nen#240). A request for a team (no `requested_reviewer`) names no
 * reviewer and is skipped. `null` when the timeline could not be read: an
 * unread count is never "nothing requested".
 */
export async function reviewRequestEvents(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  readTimeline: () => Promise<unknown[]> = (): Promise<unknown[]> => source.timeline(repo, prNumber),
): Promise<TimelineRequest[] | null> {
  let events: unknown[];
  try {
    events = await readTimeline();
  } catch {
    return null;
  }
  if (!Array.isArray(events)) return null;
  const requests: TimelineRequest[] = [];
  for (const event of events) {
    if (digPath(event, "event") !== "review_requested") continue;
    const login = digPath(event, "requested_reviewer", "login");
    if (typeof login !== "string" || login === "") continue;
    const actor = digPath(event, "actor", "login");
    const createdAt = timestampOf(event);
    requests.push({ reviewer: login, actor: typeof actor === "string" && actor !== "" ? actor : null, ...(createdAt === "" ? {} : { createdAt }) });
  }
  return requests;
}

/** The identity running the gate, or `null` when the source cannot say. */
async function gateIdentity(source: PrStateSource): Promise<string | null> {
  if (source.viewerLogin === undefined) return null;
  try {
    return await source.viewerLogin();
  } catch {
    return null;
  }
}

function timestampOf(event: unknown): string {
  const value = digPath(event, "created_at");
  return typeof value === "string" ? value : "";
}

/** One round-check reviewer the earlier-head read is looking for. */
export interface EarlierRoundCheckWanted {
  readonly reviewer: string;
  readonly pattern: RegExp;
  /** The reviewer's declared producer (zheref/nen#546); absent or null: any. */
  readonly producer?: RoundCheckProducer | null;
}

/**
 * BOUNDED, EARLIER-HEAD ROUND CHECKS (maintainer ruling 2026-09-29, option B).
 *
 * `bounded` (zheref/nen#214, the default) accepts a reviewer's REVIEW posted
 * at any earlier head of the pull request. For a reviewer whose CHECK IS ITS
 * ROUND -- it posts a review only when it has findings -- the same fact is a
 * definitive-SUCCESS run of that check on an earlier commit THAT GITHUB LISTS
 * AGAINST THIS pull request, and the head rollup cannot show it: Cursor Bugbot
 * runs once per pull request here (zheref/nen#279 ran it on 2851d2e, then 7cee8a5 was
 * pushed; zheref/nen#278 ran it on 0a77992, then faaa4ff). This reads it.
 *
 * WHAT QUALIFIES -- the three filters, each from a finding in Nobunaga's
 * review of E7, each confirmed live:
 *   * SUCCESS ONLY (C1). Bugbot's NEUTRAL is "found N issues" OR "cancelled
 *     because a newer commit was pushed" -- zheref/nen#281 had no review and
 *     its cancelled NEUTRAL on cc7a948 read as a round. Findings always come
 *     with a posted review, which the review limb counts; a non-SUCCESS run
 *     is skipped and the walk KEEPS LOOKING, so a newest cancelled run cannot
 *     hide an older clean one.
 *   * A RUN GITHUB LISTS AGAINST THIS PULL REQUEST (H1, F4). Stacked pull
 *     requests share commits -- #278's commit list carries #274's four -- so a
 *     run is counted only when one of its REST `pull_requests[]` entries is
 *     THIS pull request: its `number` AND its base repository (2851d2e's lists
 *     #279 of zheref/nen). A number alone is not an identity -- #7 of another
 *     base repository is another pull request. A run naming only OTHER pull requests is skipped silently: it is
 *     correctly not this PR's round. A run naming NONE (GitHub leaves the list
 *     empty for a fork's pull request, and once a pull request is merged) is
 *     not counted either, with a warning, because nothing attributes it.
 *   * A COMPLETED, name-matched run of a WANTED reviewer's pattern.
 *
 * THE CALL BUDGET, stated because it is the point:
 *   * ZERO calls unless the caller hands it at least one wanted reviewer --
 *     and `fetchPrState` wants one only under `bounded`, only for a declared
 *     round-check reviewer that is configured for this PR or a `round_quorum`
 *     member (the latter only while the quorum is not already met by rounds
 *     known without history), has posted no review, and is NOT already
 *     settled at head (its latest head run neither a SUCCESS nor in flight).
 *   * ONE commit listing (octokit-paginated; GitHub serves at most 250).
 *   * Then ONE check-run read per earlier commit (one page of 100), NEWEST
 *     FIRST -- the run sought is most often on the head before the last push
 *     -- STOPPING the moment every wanted reviewer has a qualifying run, and
 *     in any case after `maxCommitReads` commits.
 *
 * FAILS CLOSED, and closed means NOT COUNTED. A thrown listing, a thrown or
 * unreadable check-run read, and a walk cut off by the budget each end the
 * walk with a warning naming what happened; the runs found BEFORE that point
 * are kept, because each is real evidence read in full, and no failure can
 * manufacture one. The two page limits (L1) are UNDERCOUNTS, so they warn and
 * carry on rather than refuse: a listing of 250 commits may be GitHub's cap
 * (older commits unread), and a commit whose `total_count` exceeds the runs
 * one page carried may hold an unread run. Nothing here can make a reviewer
 * have a round it did not have -- the predicates re-check every run.
 */
export async function readEarlierRoundChecks(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  headSha: string,
  wanted: readonly EarlierRoundCheckWanted[],
  maxCommitReads: number,
  knownWorkflowRuns: ReadonlyMap<number, WorkflowRunEvidence> = new Map(),
  workflowBudget: { reads: number } = { reads: 0 },
  /** The pull request a workflow producer's run must name (Feitan F2). */
  pullRequest: RunPullRequest | null = null,
  /**
   * The evaluation's shared workflow walk (round 2, N13). Absent: this walk
   * owns one and emits its single budget warning itself.
   */
  sharedWalk?: WorkflowWalk,
): Promise<{
  readonly checks: readonly EarlierHeadCheck[];
  readonly warnings: readonly string[];
  readonly commitReads: number;
  /** Workflow runs looked up for `workflow`-producer candidates (#546). */
  readonly workflowRuns?: readonly WorkflowRunEvidence[];
}> {
  const none = { checks: [], warnings: [], commitReads: 0 };
  if (wanted.length === 0 || headSha === "") return none;
  const at = `${repo.owner}/${repo.repo}#${prNumber}`;
  const names = wanted.map((entry): string => entry.reviewer).join(", ");
  const listCommits = source.pullRequestCommits;
  const readRuns = source.commitCheckRuns;
  if (listCommits === undefined || readRuns === undefined) {
    return {
      ...none,
      warnings: [
        `earlier-head round checks for ${names} were not read on ${at}: this GitHub source cannot list a pull request's commits, so only the head's checks were weighed`,
      ],
    };
  }

  let commits: unknown[];
  try {
    commits = await listCommits.call(source, repo, prNumber);
  } catch (error) {
    return {
      ...none,
      warnings: [
        `earlier-head round checks for ${names} were not read on ${at}: listing the pull request's commits failed (${error instanceof Error ? error.message : String(error)}), so none were counted`,
      ],
    };
  }
  const warnings: string[] = [];
  const listed = Array.isArray(commits) ? commits : [];
  if (listed.length >= PULL_REQUEST_COMMITS_CAP) {
    warnings.push(
      `earlier-head round checks: ${at} listed ${listed.length} commits, GitHub's cap for this listing; any older commit was not read, so a run on one is not counted`,
    );
  }
  const shas: string[] = [];
  for (const commit of listed) {
    const sha = digPath(commit, "sha");
    if (typeof sha === "string" && sha !== "" && sha !== headSha && !shas.includes(sha)) shas.push(sha);
  }
  shas.reverse(); // REST lists oldest first; the run sought is most often recent.

  const remaining = [...wanted];
  const found: EarlierHeadCheck[] = [];
  const workflowRuns = new Map(knownWorkflowRuns);
  const lookedUp: WorkflowRunEvidence[] = [];
  const walk = sharedWalk ?? newWorkflowWalk();
  let commitReads = 0;
  for (const sha of shas) {
    if (remaining.length === 0) break;
    if (commitReads >= maxCommitReads) {
      warnings.push(
        `earlier-head round checks: stopped after ${maxCommitReads} earlier commit(s) of ${at} without a qualifying run for ${remaining.map((entry): string => entry.reviewer).join(", ")}; not counted`,
      );
      break;
    }
    commitReads += 1;
    let payload: unknown;
    try {
      payload = await readRuns.call(source, repo, sha);
    } catch (error) {
      warnings.push(
        `earlier-head round checks: reading the check runs of ${sha.slice(0, 7)} on ${at} failed (${error instanceof Error ? error.message : String(error)}); the walk stopped and nothing further was counted`,
      );
      break;
    }
    const runs = digPath(payload, "check_runs");
    if (!Array.isArray(runs)) {
      warnings.push(
        `earlier-head round checks: the check runs of ${sha.slice(0, 7)} on ${at} came back unreadable; the walk stopped and nothing further was counted`,
      );
      break;
    }
    const total = digPath(payload, "total_count");
    if (typeof total === "number" && total > runs.length) {
      warnings.push(
        `earlier-head round checks: ${sha.slice(0, 7)} on ${at} has ${total} check runs and one page carried ${runs.length}; a run on the rest was not read, so it is not counted`,
      );
    }
    for (const entry of [...remaining]) {
      let unattributed = false;
      const attributed = runs.filter((candidate): boolean => {
        const name = digPath(candidate, "name");
        const status = digPath(candidate, "status");
        const conclusion = digPath(candidate, "conclusion");
        if (
          typeof name !== "string" ||
          !entry.pattern.test(name) ||
          typeof status !== "string" ||
          status.toUpperCase() !== "COMPLETED" ||
          typeof conclusion !== "string" ||
          conclusion.toUpperCase() !== "SUCCESS"
        ) {
          return false;
        }
        const listed = runPullRequests(candidate);
        if (listed.length === 0) {
          unattributed = true;
          return false;
        }
        return listed.some((pull): boolean => pull.number === prNumber && isRepository(pull.baseRepoUrl, pull.baseRepoName, repo));
      });
      // zheref/nen#546: with a declared producer, the attributed run must ALSO
      // be that producer's. A same-name run from another producer, or one
      // whose producer cannot be read, is passed over WITH a warning and the
      // walk keeps looking -- so an impersonating run on a newer commit
      // cannot hide the reviewer's own clean run on an older one, and cannot
      // stand in for it either. No producer declared: the first attributed
      // run, exactly as before.
      let run: unknown;
      let evidence: Pick<EarlierHeadCheck, "appSlug" | "appId" | "checkSuiteId" | "checkRunId"> = {};
      for (const candidate of attributed) {
        const appSlug = digPath(candidate, "app", "slug");
        const appId = digPath(candidate, "app", "id");
        const suite = digPath(candidate, "check_suite", "id");
        const checkRunId = digPath(candidate, "id");
        const candidateEvidence = {
          // The REST check run's own id: a workflow run's job id (Feitan F1).
          ...(typeof checkRunId === "number" && Number.isSafeInteger(checkRunId) && checkRunId > 0 ? { checkRunId } : {}),
          ...(typeof appSlug === "string" && appSlug !== "" ? { appSlug } : {}),
          ...(typeof appId === "number" && Number.isSafeInteger(appId) && appId > 0 ? { appId } : {}),
          ...(typeof suite === "number" && Number.isSafeInteger(suite) && suite > 0 ? { checkSuiteId: suite } : {}),
        };
        const producer = entry.producer ?? null;
        if (
          producer?.kind === "workflow" &&
          (candidateEvidence.appSlug ?? "").toLowerCase() === GITHUB_ACTIONS_APP_SLUG &&
          candidateEvidence.checkSuiteId !== undefined &&
          !workflowRuns.has(candidateEvidence.checkSuiteId) &&
          !walk.attempted.has(candidateEvidence.checkSuiteId)
        ) {
          const looked = await readWorkflowRuns(
            source,
            repo,
            [candidateEvidence.checkSuiteId],
            { producers: [producer], pullRequest, label: `'${entry.pattern.source}'` },
            workflowRuns,
            workflowBudget,
            walk,
          );
          warnings.push(...looked.warnings);
          for (const evidenceRun of looked.runs) {
            workflowRuns.set(evidenceRun.checkSuiteId, evidenceRun);
            lookedUp.push(evidenceRun);
          }
        }
        const verdict = matchProducer(producer, candidateEvidence, { workflowRuns, pullRequest });
        if (verdict.verdict === "match") {
          run = candidate;
          evidence = candidateEvidence;
          break;
        }
        warnings.push(
          `earlier-head round checks: a successful '${String(digPath(candidate, "name"))}' run for ${entry.reviewer} on ${sha.slice(0, 7)} of ${at} was not counted: ${verdict.detail}`,
        );
      }
      if (run === undefined) {
        if (unattributed) {
          warnings.push(
            `earlier-head round checks: a successful run for ${entry.reviewer} on ${sha.slice(0, 7)} of ${at} names no pull request (a fork's pull request, or one already merged), so it cannot be attributed to this one and is not counted`,
          );
        }
        continue;
      }
      found.push({
        sha,
        name: digPath(run, "name") as string,
        status: "COMPLETED",
        conclusion: "SUCCESS",
        ...evidence,
      });
      remaining.splice(remaining.indexOf(entry), 1);
    }
  }
  if (sharedWalk === undefined && walk.unread.length > 0) {
    warnings.push(budgetWarning(`${repo.owner}/${repo.repo}`, wanted.map((entry): string => `'${entry.pattern.source}'`).join(", "), walk.unread));
  }
  return { checks: found, warnings, commitReads, ...(lookedUp.length === 0 ? {} : { workflowRuns: lookedUp }) };
}

/**
 * A REST check run's `pull_requests[]` -- each entry's `number` and its BASE
 * repository -- dropping any entry with no readable number. `[]` when the
 * list is absent or unreadable.
 */
function runPullRequests(
  run: unknown,
): { readonly number: number; readonly baseRepoUrl: unknown; readonly baseRepoName: unknown }[] {
  const list = digPath(run, "pull_requests");
  if (!Array.isArray(list)) return [];
  const pulls: { number: number; baseRepoUrl: unknown; baseRepoName: unknown }[] = [];
  for (const pull of list) {
    const number = digPath(pull, "number");
    if (typeof number !== "number") continue;
    pulls.push({
      number,
      baseRepoUrl: digPath(pull, "base", "repo", "url"),
      baseRepoName: digPath(pull, "base", "repo", "name"),
    });
  }
  return pulls;
}

/**
 * Is a `pull_requests[]` entry's base repository THIS pull request's
 * repository? (Nobunaga's delta review of E7, finding F4.) A pull request
 * NUMBER alone is not an identity: a check run lists pull requests by their
 * base repository, and #7 in a fork's or another repository's list is a
 * different pull request. REST carries the base repository as `{ id, name,
 * url }` with no owner field -- `url` is `https://api.github.com/repos/<owner>
 * /<name>` (or a GHES host's `.../api/v3/repos/...`) -- so the owner and name
 * are read from that path's `/repos/{owner}/{name}` suffix and `name` must
 * agree with it. Compared case-insensitively, as GitHub names are. Anything
 * unreadable is NOT this repository: the entry fails closed, i.e. not counted.
 */
function isRepository(url: unknown, name: unknown, repo: PrRef): boolean {
  if (typeof url !== "string" || typeof name !== "string") return false;
  const match = /\/repos\/([^/]+)\/([^/]+?)\/?$/.exec(url);
  if (match === null) return false;
  const owner = (match[1] ?? "").toLowerCase();
  const path = (match[2] ?? "").toLowerCase();
  const wanted = repo.repo.toLowerCase();
  return owner === repo.owner.toLowerCase() && path === wanted && name.toLowerCase() === wanted;
}

/**
 * Which round-check reviewers the earlier-head read is worth making for --
 * the narrowing that keeps `readEarlierRoundChecks` at zero calls on almost
 * every evaluation. `[]` under `strict` (only the head counts there), and for
 * each declared reviewer with a `round_check_pattern`, it is wanted only when
 * ALL of these hold:
 *   * it can matter: it is in the configured reviewer set, or a member of the
 *     file's `round_quorum`;
 *   * the head does not already settle it: its latest head run is neither a
 *     definitive SUCCESS (already a round) nor in flight (work in progress
 *     supersedes history, and keeps an enrolled reviewer owed) -- a SKIPPED
 *     or unsuccessful head run leaves it unsettled;
 *   * it has posted no review this pull request, which under `bounded` is
 *     already its round -- a read that could only confirm what is known;
 *   * if it matters ONLY as a quorum member (it is not configured), the
 *     quorum is not already met by members whose round is known without
 *     history -- a posted review, or a completed run at head. Only a
 *     configured reviewer can be OWED; a quorum-only member is sought solely
 *     to reach `minimum`, and once that is reached its history changes no
 *     verdict (zheref/nen#274: Copilot's review met the quorum, and three
 *     reads chasing Bugbot's history found nothing that mattered).
 * All but the first are read-AVOIDANCE, not verdicts: getting one wrong could
 * only skip a read, i.e. count nothing. The known-round count leaves out a
 * CON-40 delivery-holistic-pass member, whose review alone is not always its
 * round, so it can only ever undercount -- which means one more read, never a
 * skipped one that mattered.
 */
export function earlierRoundCheckWanted(
  identities: GateIdentities,
  policy: RoundPolicy,
  configured: readonly string[],
  headChecks: readonly unknown[],
  reviews: readonly unknown[],
  producerCtx: ProducerContext = EMPTY_PRODUCER_CONTEXT,
): EarlierRoundCheckWanted[] {
  if (policy !== "bounded") return [];
  const parsed = parseCheckRollup(headChecks, "$.checks");
  if (!parsed.ok) return [];
  const latest = latestChecks(parsed.value);
  const quorum = identities.roundQuorum ?? null;
  const members = quorum?.anyOf ?? [];
  const posted = (reviewer: ReviewerIdentity): boolean =>
    reviews.some((review): boolean => {
      const author = digPath(review, "author");
      return (
        typeof author === "string" &&
        reviewer.loginPattern.test(author) &&
        digPath(review, "state") !== "PENDING" &&
        typeof digPath(review, "commit_id") === "string"
      );
    });
  const completedAtHead = (reviewer: ReviewerIdentity): boolean =>
    reviewer.roundCheckPattern !== null &&
    roundCheckState(
      producerScopedChecks(reviewer, parsed.value, latest, producerCtx),
      reviewer.roundCheckPattern,
      reviewer.roundCheckProducer ?? null,
      producerCtx,
    ).state === "completed";
  const knownRounds = members.filter((name): boolean => {
    const reviewer = identities.reviewer(name);
    return (
      reviewer !== undefined &&
      !reviewer.deliveryHolisticPass &&
      (posted(reviewer) || completedAtHead(reviewer))
    );
  }).length;
  const quorumAlreadyMet = quorum !== null && knownRounds >= quorum.minimum;

  const wanted: EarlierRoundCheckWanted[] = [];
  for (const reviewer of identities.reviewers) {
    const pattern = reviewer.roundCheckPattern;
    if (pattern === null) continue;
    const isConfigured = configured.includes(reviewer.name);
    if (!isConfigured && !members.includes(reviewer.name)) continue;
    if (!isConfigured && quorumAlreadyMet) continue;
    // Producer-aware (zheref/nen#546): an impersonating SUCCESS at head is
    // not `completed`, so it cannot suppress the read of the real one.
    // Producer-SCOPED reduction too (Nobunaga N2): a later impostor of the
    // same name cannot hide the reviewer's own run in flight.
    const atHead = roundCheckState(
      producerScopedChecks(reviewer, parsed.value, latest, producerCtx),
      pattern,
      reviewer.roundCheckProducer ?? null,
      producerCtx,
    ).state;
    if (atHead === "completed" || atHead === "pending") continue;
    if (posted(reviewer)) continue;
    wanted.push({ reviewer: reviewer.name, pattern, producer: reviewer.roundCheckProducer ?? null });
  }
  return wanted;
}

/** `(.login // .name // "")` -- gh's own flattening of a review request. */
function requestLogin(entry: unknown): string {
  if (typeof entry === "string") return entry;
  const login = digPath(entry, "login");
  if (typeof login === "string" && login !== "") return login;
  const name = digPath(entry, "name");
  if (typeof name === "string" && name !== "") return name;
  return "";
}

/**
 * `fetch_pr_state REPO PR [REVIEWERS] [POLICY] [EXCLUDE_RUN]`, over octokit.
 *
 * Assembles exactly the shape ../gates/ready.ts's `evaluateReady` reads, with
 * the two persona-named fields renamed per §3 (`copilot_policy` ->
 * `round_policy`, `copilot_requested_at` -> `stall_requested_at`); the rename is
 * recorded in that module's header.
 *
 * THE TOKEN NEEDS pull-requests:read AND checks:read AND actions:read. The
 * missing `checks:read` grant is exactly what broke every sweeper tick before
 * bankai-core#570, and `checks:read` ALONE is still not enough:
 * statusCheckRollup's own `checkSuite.workflowRun` sub-field needs
 * `actions:read` too (bankai-core#636). Both failure shapes are caught below and
 * named.
 */
export async function fetchPrState(
  source: PrStateSource,
  repo: PrRef,
  prNumber: number,
  options: FetchStateOptions,
): Promise<FetchedState> {
  const snapshot = await source.pullRequestSnapshot(repo, prNumber);
  const node = snapshot.pullRequest;
  if (node === undefined) {
    // Divergence 1 in the header. The response carried no pull-request node at
    // all: a 404 the API answered as partial data, or a permission that blanked
    // it. Never `not-ready`, because it is not a fact about the pull request.
    return {
      ok: false,
      reason: `the response carried no pull request for ${repo.owner}/${repo.repo}#${prNumber}`,
      remedy:
        "Check the number names a pull request in that repository, and that the token can read " +
        "it (a private repository read without pull-requests:read answers 404, which is " +
        "indistinguishable from a deleted PR).",
    };
  }

  if (node.state !== "OPEN" && node.state !== "MERGED" && node.state !== "CLOSED") {
    return { ok: false, reason: "the pull request state is missing or unrecognised", remedy: "Ask GitHub again; readiness requires an explicit OPEN, MERGED or CLOSED state." };
  }

  if (node.state === "MERGED" || node.state === "CLOSED") {
    if ((node.state === "MERGED" || node.mergeCommitOid !== null && node.mergeCommitOid !== undefined) && (typeof node.mergeCommitOid !== "string" || !/^[0-9a-f]{40}$/i.test(node.mergeCommitOid))) return { ok: false, reason: "terminal pull request has no valid full merge commit SHA", remedy: "Ask GitHub again; a merged PR must name its merge commit." };
    // Terminal reporting remains available if gate configuration cannot be read.
    // Attribution uses the recorded PR base declaration, not proof of merge-time policy.
    let approvalPolicyRead = options.identitiesAtBase === undefined;
    const warnings: string[] = [];
    if (options.identitiesAtBase !== undefined) {
      try {
        await options.identitiesAtBase(typeof node.baseRefOid === "string" ? node.baseRefOid : "");
        approvalPolicyRead = true;
      } catch {
        warnings.push("human merge approval could not be confirmed: base gate configuration unread");
      }
    }
    return { ok: true, warnings, state: {
      pr_state: node.state, merge_commit: node.mergeCommitOid, head_sha: node.headRefOid,
      base_sha: node.baseRefOid,
      merged_by: authorLogin(node.mergedBy), merged_by_type: digPath(node.mergedBy, "__typename"),
      approval_policy_read: approvalPolicyRead,
    } };
  }

  // CON-42/1's draft clause (zheref/nen#331) reads `isDraft`, and an answer
  // that is not a boolean is never read as "not a draft" (Feitan F4): GraphQL
  // types it `Boolean!`, so anything else is not a fact about the PR.
  if (typeof node.isDraft !== "boolean") {
    return {
      ok: false,
      reason: `the response carried no boolean isDraft for ${repo.owner}/${repo.repo}#${prNumber}, so a draft cannot be ruled out`,
      remedy: "Ask again; GitHub's GraphQL always answers isDraft, so a missing one is a degraded read.",
    };
  }

  // Divergence 2 in the header, CORRECTED. `snapshot.checkRollup` reaching
  // here as `undefined` no longer includes "the head commit's own rollup is
  // null" -- ../github/graphql.ts's headCommitCheckRollupPage() now reduces
  // that case to `[]`, matching gh's own flattening, so it never arrives here
  // at all. Only a head commit (or something above it) that this process
  // could not resolve reaches this branch, which is the SAME
  // missing-permission signature `gh pr view --json statusCheckRollup`
  // itself fails loudly on. Refuse rather than evaluate readiness on it -- an
  // empty rollup and an unread one are different facts, and only one of them
  // is a finding about the pull request.
  if (snapshot.checkRollup === undefined || snapshot.checkRollup === null) {
    return {
      ok: false,
      reason: `the check rollup could not be read for ${repo.owner}/${repo.repo}#${prNumber}`,
      remedy:
        "The token is very likely missing a required grant. checks:read alone is not enough: the " +
        "rollup's own checkSuite.workflowRun sub-field needs actions:read too. Refusing to judge " +
        "readiness on unreadable checks data rather than reporting an EMPTY rollup, which is a " +
        "different finding with a different remedy.",
    };
  }

  // The identities this read applies: the BASE's when the caller asked for
  // them (zheref/nen#372), resolved here because `baseRefOid` is only known
  // now, and before anything below consults a reviewer.
  const identities =
    options.identitiesAtBase === undefined
      ? options.identities
      : await options.identitiesAtBase(typeof node.baseRefOid === "string" ? node.baseRefOid : "");

  // FALSE-GREEN DEFECT, FIXED (zheref/nen#14's fact-check on
  // zheref/bankai-core#927). `snapshot.checkRollup` is PAGE ONE ONLY --
  // `contexts(first:100)` with no cursor, capped at exactly the 100 entries
  // GitHub answers first. Reading it alone here is what used to let a
  // rollup's 101st-and-beyond entries (any of which may be the one FAILING
  // context) go completely unweighed: when observed on 2026-08-31, #927's
  // rollup had totalCount 114 with hasNextPage true, and the only failing
  // entry ('sasuke / audit') sat at position 101+, so this process answered
  // `ready` on a truncated, all-green-so-far view while
  // scripts/pr_ready_gate.sh -- whose `gh pr view --json statusCheckRollup`
  // paginates the identical connection inside gh's own client -- answered
  // `not-ready: required checks reported but are not all green (CON-32a)`.
  // checksAllGreen() has no backstop against a fabricated partial array
  // reading as fully green, so the walk below MUST complete before
  // parseCheckRollup() ever sees this data, and MUST fail closed (this whole
  // function returning `unevaluated`, never a partial `ready`) if it cannot.
  //
  // THE GUARD BELOW READS `!== false`, NOT `=== true` (zheref/nen#14's SECOND
  // fact-check, independent probe against the real exported fullCheckRollup(),
  // 2026-09-01). `=== true` used to mean an unreadable or non-boolean
  // `hasNextPage` -- `undefined` (a page whose `contexts.nodes` parsed but
  // whose `pageInfo.hasNextPage` did not), or any other non-boolean value --
  // skipped the walk ENTIRELY, silently treating page one as the whole
  // rollup: the identical false-green shape this whole block exists to close,
  // one call earlier. `false`, and only `false`, is now the one value that
  // skips the walk; every other value -- including `true`, unchanged -- is
  // handed to fullCheckRollup(), whose own first check (see its header) is
  // exactly this same `hasNextPage === false` / `!== true` distinction, so an
  // unreadable flag fails CLOSED there rather than being read as "done" here.
  let checkRollupNodes: readonly unknown[] = Array.isArray(snapshot.checkRollup)
    ? snapshot.checkRollup
    : [];
  if (snapshot.checkRollupPageInfo.hasNextPage !== false) {
    const full = await fullCheckRollup(
      source,
      repo,
      prNumber,
      checkRollupNodes,
      snapshot.checkRollupPageInfo,
      options.maxRollupPages,
    );
    if (!full.ok) {
      return { ok: false, reason: full.reason, remedy: full.remedy };
    }
    checkRollupNodes = full.nodes;
  }

  const mergeable = typeof node.mergeable === "string" ? node.mergeable : "";
  const head = typeof node.headRefOid === "string" ? node.headRefOid : "";

  // Reviews over REST, flattened to the gate's own shape. REST throughout,
  // because `commit_id` is the field CON-16's current-head rule turns on and the
  // GraphQL-backed `pr view --json reviews` does not expose it.
  let reviews: unknown[] = [];
  try {
    reviews = (await source.reviews(repo, prNumber)).map(
      (review): Record<string, unknown> => ({
        author: digPath(review, "user", "login") ?? null,
        state: digPath(review, "state") ?? null,
        commit_id: digPath(review, "commit_id") ?? null,
        submitted_at: digPath(review, "submitted_at") ?? null,
      }),
    );
  } catch {
    // `|| reviews='[]'` -- the shell's own degradation. An unreadable review
    // list is NOT an approval and NOT a round at head, so every reviewer stays
    // owed and the gate stays shut.
    reviews = [];
  }

  // THE LAST UNPAGINATED VERDICT INPUT, CLOSED (zheref/nen#14's second
  // fact-check, 2026-09-01). `snapshot.reviewRequests` is PAGE ONE ONLY --
  // `reviewRequests(first:100)` with no cursor -- and it feeds
  // pendingRounds() limb (i) via `requests` below, so a truncated 101st+
  // entry is the identical false-green shape the check-rollup pagination
  // above closes; see ../github/graphql.ts's PULL_REQUEST_QUERY comment for
  // why the prior "GitHub limits this" disposition was corrected rather than
  // kept. Same guard shape as checkRollupPageInfo just above: `!== false`,
  // never `=== true`, so an unreadable/non-boolean hasNextPage is handed to
  // fullReviewRequests() to fail CLOSED rather than being read as "done"
  // here.
  let reviewRequestNodes: readonly unknown[] = Array.isArray(snapshot.reviewRequests)
    ? snapshot.reviewRequests
    : [];
  if (snapshot.reviewRequestsPageInfo.hasNextPage !== false) {
    const full = await fullReviewRequests(
      source,
      repo,
      prNumber,
      reviewRequestNodes,
      snapshot.reviewRequestsPageInfo,
      options.maxReviewRequestPages,
    );
    if (!full.ok) {
      return { ok: false, reason: full.reason, remedy: full.remedy };
    }
    reviewRequestNodes = full.nodes;
  }

  // The PENDING review requests, flattened to bare logins exactly as
  // `fetch_pr_state` does. A request naming NOBODY stays in the list as "" --
  // transcribed, because dropping it here would silently remove the only
  // pre-post footprint an un-posted round has (bankai-core#564), and because
  // ./parse.ts is the layer that gets to call an unnamed request unreadable.
  const requests: string[] = reviewRequestNodes.map(requestLogin);

  const threads = await unresolvedThreadCount(source, repo, prNumber, options.maxThreadPages);

  // The reviewer set, resolved from the rollup only when the caller named none.
  // Reads the FULLY PAGINATED rollup, never `snapshot.checkRollup` (page one
  // alone) -- see the pagination block above.
  const parsedChecks = parseCheckRollup(checkRollupNodes, "$.checks");
  const reviewers =
    options.reviewersCsv !== ""
      ? options.reviewersCsv
      : // `|| checks='[]'` -- the shell degrades an unreducible rollup to the
        // base set rather than failing the fetch.
        defaultReviewers(identities, parsedChecks.ok ? parsedChecks.value : []).join(",");

  // The stall timestamp, ONLY when a request for the reviewer the stall bound
  // applies to is actually pending. No pending request means no bound to
  // compute and no timeline call to make.
  //
  // PORT CHANGE (§3): "the reviewer the bound applies to" is the file's
  // `bounded_policy_exempt` one -- the reviewer nothing re-requests after a
  // final push, which is precisely the reviewer a pending request can go stale
  // on. The original tested `/copilot/i`.
  // ONE timeline read per evaluation, shared by the stall bound and the
  // request counts (N11): the second reader gets the first's answer -- or its
  // failure -- rather than paying another paginated walk.
  let timelineRead: Promise<unknown[]> | undefined;
  const readTimeline = (): Promise<unknown[]> => (timelineRead ??= source.timeline(repo, prNumber));
  let stallRequestedAt = "";
  const exempt: ReviewerIdentity | undefined = identities.reviewers.find(
    (reviewer): boolean =>
      reviewer.boundedPolicyExempt &&
      requests.some((login): boolean => reviewer.loginPattern.test(login)),
  );
  if (exempt !== undefined) {
    stallRequestedAt = await requestedAt(source, repo, prNumber, exempt.loginPattern, readTimeline);
  }

  // zheref/nen#240: the requested rounds, read only when the file states
  // `round_policy.minRounds` or `.maxRounds` -- a repository that states
  // neither makes no extra call and gets the state it got before.
  const roundCapsDeclared =
    (identities.minRounds ?? null) !== null || (identities.maxRounds ?? null) !== null;
  // The same events carry who made each request, which the own-request
  // reading needs only while a request is PENDING -- so a PR with none makes
  // neither read for it (zheref/nen#240, criterion 4).
  const pendingRequests = requests.length > 0;
  const requestEvents =
    roundCapsDeclared || pendingRequests ? await reviewRequestEvents(source, repo, prNumber, readTimeline) : undefined;
  const requestedLogins = roundCapsDeclared
    ? requestEvents === undefined || requestEvents === null
      ? null
      : requestEvents.map((event): string => event.reviewer)
    : undefined;
  const runningIdentity = pendingRequests ? await gateIdentity(source) : null;
  const requestWarnings =
    requestedLogins === null
      ? [
          "the pull request's timeline could not be read, so the review rounds requested of each reviewer are not counted against round_policy.maxRounds (zheref/nen#240)",
        ]
      : [];

  // Option B of the 2026-09-29 ruling: under `bounded`, a round-check
  // reviewer's completed run on an EARLIER commit of this pull request. A
  // SEPARATE field -- `checks` stays the head's rollup, byte for byte, for
  // CON-32(a), enrolment and every other reader -- and zero calls on every
  // evaluation the narrowing above rules out (see readEarlierRoundChecks).
  // WHICH earlier-head round checks to read. Under `bounded` the verdict
  // counts them (option B of the 2026-09-29 ruling). Under `strict` the
  // verdict never does -- `reviewerRound`'s earlier-head limb is bounded-only
  // -- but the rounds-owed row's pending-request reading (zheref/nen#240,
  // criterion 4) asks whether an owed reviewer had a round at ANY head, and
  // for a check-only reviewer that is an earlier run (Copilot on
  // zheref/nen#388). So under strict they are read ONLY for a reviewer with a
  // review request PENDING that the bounded rule would want read -- no call
  // otherwise -- and only the detail text uses them.
  // zheref/nen#546: the workflow run behind each head round check whose
  // reviewer declares a `workflow` producer -- ZERO calls for a file that
  // declares none, so every existing configuration reads exactly as before.
  const workflowBudget = { reads: 0 };
  const workflowDeclared = identities.reviewers.some(
    (reviewer): boolean => reviewer.roundCheckProducer?.kind === "workflow",
  );
  // The pull request a workflow producer's run must name (Feitan F2).
  const judgedPullRequest: RunPullRequest | null =
    typeof node.baseRefName === "string" && node.baseRefName !== "" ? { number: prNumber, baseRef: node.baseRefName } : null;
  const workflowWalk = newWorkflowWalk();
  const workflowScope = workflowReadScope(identities, judgedPullRequest);
  const headWorkflow = await readWorkflowRuns(
    source,
    repo,
    headWorkflowSuitesWanted(identities, checkRollupNodes),
    workflowScope,
    new Map(),
    workflowBudget,
    workflowWalk,
  );
  const headProducerCtx = producerContext(headWorkflow.runs, judgedPullRequest);
  const headWorkflowRuns = headProducerCtx.workflowRuns;
  const boundedWanted = earlierRoundCheckWanted(
    identities,
    "bounded",
    normalizeReviewers(reviewers),
    checkRollupNodes,
    reviews,
    headProducerCtx,
  );
  const earlierWanted =
    options.policy === "bounded"
      ? boundedWanted
      : boundedWanted.filter((wanted): boolean => {
          const pattern = identities.reviewer(wanted.reviewer)?.loginPattern;
          return pattern !== undefined && requests.some((login): boolean => pattern.test(login));
        });
  const earlier = await readEarlierRoundChecks(
    source,
    repo,
    prNumber,
    head,
    earlierWanted,
    options.maxEarlierCommitReads ?? EARLIER_COMMIT_READS_DEFAULT,
    headWorkflowRuns,
    workflowBudget,
    judgedPullRequest,
    workflowWalk,
  );
  // ONE budget warning for the whole evaluation (N13).
  const budgetWarnings =
    workflowWalk.unread.length === 0 ? [] : [budgetWarning(`${repo.owner}/${repo.repo}`, workflowScope.label, workflowWalk.unread)];
  const workflowRuns = [...headWorkflow.runs, ...(earlier.workflowRuns ?? [])];
  const required = snapshot.requiredCheckContexts;
  let requiredWorkflowRuns: readonly unknown[] | null = [];
  if (required != null && required.length > 0) {
    try {
      requiredWorkflowRuns = await source.headWorkflowRuns?.(repo, head) ?? null;
    } catch {
      requiredWorkflowRuns = null;
    }
  }

  return {
    ok: true,
    warnings: [...threads.warnings, ...headWorkflow.warnings, ...earlier.warnings, ...budgetWarnings, ...requestWarnings],
    state: {
      pr_state: node.state,
      merge_commit: node.mergeCommitOid,
      mergeable,
      // CON-42/1's draft clause (zheref/nen#331): a draft is never ready.
      is_draft: node.isDraft,
      head_sha: head,
      ...(snapshot.headObservedAt === undefined ? {} : { head_observed_at: snapshot.headObservedAt }),
      // The FULLY PAGINATED rollup -- see the pagination block above. Never
      // `snapshot.checkRollup`, which is page one only.
      checks: checkRollupNodes,
      ...(required === undefined ? {} : {
        required_check_contexts: required,
        required_workflow_runs: requiredWorkflowRuns,
      }),
      reviews,
      review_requests: requests,
      unresolved_threads: threads.count,
      reviewers,
      round_policy: options.policy,
      stall_requested_at: stallRequestedAt === "" ? null : stallRequestedAt,
      exclude_run_id: options.excludeRun === "" ? null : options.excludeRun,
      // Earlier-head round-check runs (option B, 2026-09-29), `[]` when none
      // were wanted, none were found, or the read failed closed.
      // Producer evidence (zheref/nen#546) rides on each entry, snake-cased
      // like the rest of the blob, and only when it was read.
      earlier_round_checks: earlier.checks.map(serializeEarlierCheck),
      // zheref/nen#546: the workflow run behind each check suite a
      // `workflow`-producer round check came from. ABSENT unless a reviewer
      // declares a workflow producer, so every other blob is unchanged.
      ...(workflowDeclared
        ? {
            // The pull request a run must name (Feitan F2): read with base_ref.
            pr_number: prNumber,
            round_check_workflow_runs: workflowRuns.map((run): Record<string, unknown> => ({
              check_suite_id: run.checkSuiteId,
              run_id: run.runId,
              path: run.path,
              repository: run.repository,
              event: run.event,
              pull_requests: run.pullRequests.map((pull): Record<string, unknown> => ({ number: pull.number, base_ref: pull.baseRef })),
              job_ids: run.jobIds,
            })),
          }
        : {}),
      // zheref/nen#240: every `review_requested` login, or `null` when the
      // timeline could not be read. ABSENT when no round cap is declared.
      ...(requestedLogins === undefined ? {} : { review_requested_logins: requestedLogins }),
      // zheref/nen#240 criterion 4: who made each review request, and who is
      // running the gate. ABSENT unless a request is pending; `null` when it
      // could not be read, which makes no own-request claim.
      ...(pendingRequests ? { review_request_events: requestEvents ?? null, gate_identity: runningIdentity } : {}),
      // The CON-40 delivery evidence. EVERY absent field reads as "not a
      // delivery PR" rather than as unreadable -- isDeliveryPr() requires
      // author, base_ref and default_branch NON-EMPTY -- so a degraded read
      // falls back to the ordinary at-head rounds rather than to a wider gate.
      author: authorLogin(node.author),
      author_type: digPath(node.author, "__typename"),
      base_ref: typeof node.baseRefName === "string" ? node.baseRefName : "",
      // The base's tip commit (zheref/nen#249, Feitan F1): where `pr ready`
      // reads `checks.excluded`. "" when GitHub answered none, which honours
      // no declared exclusion.
      base_sha: typeof node.baseRefOid === "string" ? node.baseRefOid : "",
      head_ref: typeof node.headRefName === "string" ? node.headRefName : "",
      labels: labelNames(node.labels),
      // READ, never assumed to be the conventional trunk name, so a repository
      // that renames its default branch is not silently mis-gated.
      default_branch: snapshot.defaultBranch ?? "",
      default_branch_sha: snapshot.defaultBranchOid ?? "",
    },
  };
}

/** One earlier-head run as the blob carries it (../gates/ready.ts reads it). */
function serializeEarlierCheck(check: EarlierHeadCheck): Record<string, unknown> {
  return {
    sha: check.sha,
    name: check.name,
    status: check.status,
    conclusion: check.conclusion,
    ...(check.appSlug === undefined || check.appSlug === null ? {} : { app_slug: check.appSlug }),
    ...(check.appId === undefined || check.appId === null ? {} : { app_id: check.appId }),
    ...(check.checkSuiteId === undefined || check.checkSuiteId === null ? {} : { check_suite_id: check.checkSuiteId }),
    ...(check.checkRunId === undefined || check.checkRunId === null ? {} : { check_run_id: check.checkRunId }),
  };
}

/** `(.author.login // "")`, tolerating gh's bare-string spelling. */
function authorLogin(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const login = digPath(raw, "login");
  return typeof login === "string" ? login : "";
}

/** `[.labels[].name]`, tolerating the already-flattened spelling. */
function labelNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((label): string => {
    if (typeof label === "string") return label;
    const name = digPath(label, "name");
    return typeof name === "string" ? name : "";
  });
}
