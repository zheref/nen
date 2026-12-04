// ============================================================================
// SEEDED FROM bankai-core `cli/src/github/client.ts` (zheref/nen#1, Akatsuki migration P1).
//
// The header below this block is the ORIGINAL's, carried VERBATIM. It is not
// decoration: every WHY in it names a production incident, and a port that
// arrives without the explanation of why a branch exists is a port whose next
// maintainer "simplifies" it back into the bug (the BC-IS-#737 discipline).
// Only file PATHS have been rewritten, because this repository has no `cli/`
// subdirectory -- nen IS the CLI. References to bankai-core's own scripts,
// workflows and clause IDs are left alone: they are accurate statements about
// the system this code came from and where its reasoning is recorded.
//
// CHANGED BEYOND PATHS: the octokit user-agent, which named the other binary.
// ============================================================================
// src/github/client.ts -- the thin octokit wrapper (BC-IS-#736, epic
// BC-IS-#733 Phase 1).
//
// SMALL AND SIDE-EFFECTING ON PURPOSE. Everything here does I/O and nothing here
// decides anything: the methods hand back the JSON GitHub answered with,
// gh-shaped by ./graphql.ts, for ./parse.ts to validate and
// ../gates/predicates.ts to judge. That split is what makes the readiness
// predicates testable without a network, which is the whole reason BC-9 can
// demand real coverage of them.
//
// NO BRANCHING LIVES HERE, and that is a deliberate change from this file's
// first draft (BC-PR-#802 verification, BC-9). The rollup extraction used to
// decide WHICH commit's rollup is read inside a method that could only be
// exercised against a live PR -- "a script/guard with real branching and no
// vitest test" is BC-9's auto-reject. That logic is pure and network-free, so it
// moved to ./graphql.ts where it is driven directly by graphql.test.ts; every
// method below is now a single await plus one extraction call.
//
// THE TOKEN IS PASSED EXPLICITLY. `gh` picks credentials up ambiently -- GH_TOKEN,
// GITHUB_TOKEN, the keyring, a hosts.yml -- and which identity a call ran as
// becomes a property of the environment rather than of the code. This client
// takes the token as an argument; tokenFromEnv() reads exactly the ONE variable
// the caller names and never falls back to another, so a job that forgot to mint
// a token fails loudly instead of quietly running as whatever identity happened
// to be lying around. The App token the machinery mints needs
// `pull-requests: read` AND `checks: read` AND `actions: read` for the
// statusCheckRollup query -- checks:read alone is not enough, because the rollup's
// own checkSuite.workflowRun sub-field needs actions:read too, and the missing
// grant is exactly what broke every sweeper tick before bankai-core#570/#636.
//
// NO VERDICTS LIVE HERE, including the conservative ones. The shell's
// `unresolved_thread_count` falls back to 1 (not-ready) whenever a page cannot
// be established -- "can't confirm zero, so not zero". That is a READINESS
// decision, so it belongs to the gate composition a later phase ports, not to
// the transport: this client exposes one review-thread PAGE and lets the caller
// own both the cursor walk and what an unreadable page means (bankai-core#568).

import { Octokit } from "octokit";
import {
  CHECK_ROLLUP_PAGE_QUERY,
  digPath,
  normalizeCheckRollupPageResponse,
  normalizePullRequestResponse,
  normalizeReviewRequestsPageResponse,
  normalizeReviewThreadsResponse,
  OPEN_PULL_REQUESTS_QUERY,
  PULL_REQUEST_QUERY,
  REVIEW_REQUESTS_PAGE_QUERY,
  REVIEW_THREADS_QUERY,
  type CheckRollupPage,
  type GhPullRequestNode,
  type PullRequestSnapshot,
  type ReviewRequestsPage,
  type ReviewThreadPage,
} from "./graphql.js";
// PORT ADDITION: this binary's own name and version, for the user-agent below.
import { PROGRAM, VERSION } from "../version.js";
import { decodeContentsPayload } from "../gates/base_exclusions.js";

// The GraphQL wire shape is ./graphql.ts's alone (see its header), but these
// three are part of this module's published surface and are re-exported so a
// consumer needs one import, not two.
export { digPath } from "./graphql.js";
export type {
  CheckRollupPage,
  GhPullRequestNode,
  PullRequestSnapshot,
  ReviewRequestsPage,
  ReviewThreadPage,
};

export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
}

export type TokenResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly message: string };

// Read the App/PAT token from the ONE environment variable the caller names.
//
// Returned, never thrown, and never defaulted: an absent token is an expected
// operational condition (a workflow that forgot the `with: token:`), and the
// caller must be able to report it as itself rather than as an authentication
// error 40 lines later.
export function tokenFromEnv(
  envVarName: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): TokenResult {
  const raw = env[envVarName];
  if (raw === undefined) {
    return {
      ok: false,
      message: `${envVarName} is not set -- this client never picks a token up ambiently the way gh does, so the caller must mint one and name the variable it lives in`,
    };
  }
  if (raw.trim() === "") {
    return {
      ok: false,
      message: `${envVarName} is set but empty -- an empty token authenticates as nobody, and an unauthenticated read of a private repo 404s in a way that reads like a deleted PR`,
    };
  }
  // PORT CORRECTION, carried from the recorded disposition on zheref/nen#7's
  // review thread (src/github/client.ts:103, Copilot; acknowledged by the
  // maintainer, deferred to the readiness-core PR that adopts this module).
  //
  // The seed VALIDATED with `raw.trim()` and RETURNED `raw`, so a token pasted
  // with a trailing newline -- the ordinary shape of a `gh auth token > file`
  // or a copied secret -- passed the emptiness check and then reached octokit's
  // `Authorization: token <value>\n` header intact. GitHub answers that with a
  // 401, or with a 404 on a private repository, and BOTH read like a deleted PR
  // or a missing grant rather than like whitespace. The failure is silent in the
  // direction that costs the most time: everything about the call looks right.
  //
  // Trimming here rather than at the call sites, and RETURNING the trimmed value
  // rather than trimming inside GitHubClient, because this function is already
  // the ONE place the raw environment is read -- a second trim at a consumer
  // would leave `result.token` and the value actually sent to GitHub as two
  // different strings, which is the same class of gap in a smaller costume.
  //
  // It cannot widen anything: a value that survives `raw.trim() !== ""` is
  // non-empty after trimming, and a token's own alphabet contains no whitespace.
  return { ok: true, token: raw.trim() };
}

export interface GitHubClientOptions {
  readonly baseUrl?: string;
  // PORT ADDITION (zheref/nen#2's review record, finding 4): octokit's own
  // `request.fetch` hook, threaded straight through. Its ONE purpose is
  // ./client.test.ts -- every network method on this class (`reviews`,
  // `timeline`, the two `graphql()` calls) had zero test coverage precisely
  // because there was no seam to drive them without a live token and a live
  // PR, and two of the four (`timeline`, `defaultBranch` on the GraphQL side)
  // are load-bearing for readiness: `timeline` is the ONLY source of
  // `stall_requested_at`, so a silent regression there kills the whole
  // round-stalled conjunct, and both fail CONSERVATIVELY (the gate stays
  // shut), which is exactly the direction a `ready`-side check can never
  // catch. Never used in production; `createClient()` never sets it.
  readonly request?: { readonly fetch?: unknown };
}

export class GitHubClient {
  private readonly octokit: Octokit;

  constructor(token: string, options: GitHubClientOptions = {}) {
    this.octokit = new Octokit({
      auth: token,
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.request === undefined ? {} : { request: options.request }),
      // PORT CHANGE: the original names the other binary. Composed from
      // ../version.ts rather than written as a literal, so a rate-limit
      // investigation can tell WHICH build of nen made a call and the string
      // cannot drift from the version `nen --version` reports.
      userAgent: `${PROGRAM}/${VERSION}`,
    });
  }

  // ONE round trip, all three slices: the PR node, the head commit's check
  // rollup, and the pending review requests.
  //
  // THIS is the method that makes "one round trip" true. The three accessors
  // below are conveniences and each pays for its own request -- an earlier
  // draft's comment claimed one trip served all three while pullRequest() and
  // checkRollup() separately issued the SAME full query, which is two
  // (BC-PR-#802 verification). A caller that needs more than one slice must use
  // this method; a caller that needs exactly one may use the accessor.
  async pullRequestSnapshot(
    repo: RepoRef,
    prNumber: number,
  ): Promise<PullRequestSnapshot> {
    const response: unknown = await this.octokit.graphql(PULL_REQUEST_QUERY, {
      owner: repo.owner,
      name: repo.repo,
      pr: prNumber,
    });
    return normalizePullRequestResponse(response);
  }

  // The PR node, gh-shaped, for parsePullRequest(). `undefined` when the
  // response carried no PR node at all -- which the parser reports as its own
  // error rather than this client guessing at (bankai-core#568).
  //
  // Costs its own round trip; use pullRequestSnapshot() when the rollup or the
  // review requests are wanted too.
  async pullRequest(
    repo: RepoRef,
    prNumber: number,
  ): Promise<GhPullRequestNode | undefined> {
    return (await this.pullRequestSnapshot(repo, prNumber)).pullRequest;
  }

  // `statusCheckRollup.contexts.nodes` of the head commit, raw. `undefined` when
  // the PR has no commits or no rollup at all -- which parseCheckRollup() turns
  // into the EMPTY array, a state that is never green (bankai-core#671).
  //
  // Costs its own round trip; see pullRequestSnapshot().
  async checkRollup(repo: RepoRef, prNumber: number): Promise<unknown> {
    return (await this.pullRequestSnapshot(repo, prNumber)).checkRollup;
  }

  // The PENDING review requests, gh-shaped, for parseReviewRequests().
  //
  // IT HAS TO EXIST (bankai-core#564). A ReviewRequest is the ONLY pre-post
  // footprint a non-check reviewer has: Copilot is not a check run, so until it
  // posts, a pending request is the whole of the evidence that a round is owed,
  // and it is what pendingRounds()' limb (i) turns on. The query has always
  // selected `reviewRequests`, but nothing extracted it -- so the list the gate
  // needs most could not be fetched at all, and the gate would have read `ready`
  // in exactly the window #564 was filed about.
  //
  // READ THE HAZARD BEFORE USING THIS ALONE. `undefined` here is ambiguous in a
  // way the other two slices are not: parseReviewRequests() maps it to `[]`
  // (`.review_requests // []`, the shell's own reading), and an empty request
  // list means NO round is owed via pendingRounds()' limb (i) -- so a response
  // that was blanked entirely reads as "nobody owes anything", which is the
  // permissive direction. The rollup does not have this problem, because its
  // empty array is never green (bankai-core#671). The ONE authority on whether
  // the response was readable at all is `snapshot.pullRequest`, so the
  // composition phase must gate on parsePullRequest() succeeding before it
  // trusts this list -- recorded as a binding obligation in ./parse.ts, since
  // deciding what a blank response MEANS is a verdict and no verdicts live here.
  //
  // Costs its own round trip; see pullRequestSnapshot().
  async reviewRequests(repo: RepoRef, prNumber: number): Promise<unknown> {
    return (await this.pullRequestSnapshot(repo, prNumber)).reviewRequests;
  }

  // REST, not GraphQL, and that is not a preference: reviews are read over REST
  // because `commit_id` is the field CON-16's current-head rule turns on, and
  // gh's GraphQL-backed `pr view --json reviews` does not expose it. Paginated
  // through octokit so a PR with more than 30 rounds is not silently truncated.
  async reviews(repo: RepoRef, prNumber: number): Promise<unknown[]> {
    return await this.octokit.paginate(
      "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews",
      { owner: repo.owner, repo: repo.repo, pull_number: prNumber, per_page: 100 },
    );
  }

  // The pull request's COMMITS, oldest first, paginated, raw (GitHub serves at
  // most 250). Read by ../github/pr_state.ts's readEarlierRoundChecks() only:
  // under the `bounded` round policy a round-check reviewer's completed run on
  // an EARLIER commit of the pull request counts as its round (maintainer
  // ruling 2026-09-29, option B), and the head's rollup cannot show one.
  // Raw, like timeline(): which commits matter and what an unreadable list
  // means are the caller's readings, not this module's.
  async pullRequestCommits(repo: RepoRef, prNumber: number): Promise<unknown[]> {
    return await this.octokit.paginate("GET /repos/{owner}/{repo}/pulls/{pull_number}/commits", {
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
      per_page: 100,
    });
  }

  // ONE commit's check runs, one page of 100, as the RAW payload
  // `{ total_count, check_runs }` -- the per-commit read of the same walk. ONE
  // page on purpose: the walk's budget is one request per commit, and a run
  // this page did not carry can only go uncounted, never be counted wrongly;
  // `total_count` is passed through so the walk can say when that happened.
  // Each run carries `pull_requests`, which is how the walk tells this pull
  // request's run from a stacked one's. Needs `checks:read`, the grant the
  // head rollup already needs.
  async commitCheckRuns(repo: RepoRef, sha: string): Promise<unknown> {
    const response = await this.octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/check-runs", {
      owner: repo.owner,
      repo: repo.repo,
      ref: sha,
      per_page: 100,
    });
    return response.data;
  }

  // A workflow that stopped before starting jobs may have no rollup context.
  async headWorkflowRuns(repo: RepoRef, sha: string): Promise<unknown[]> {
    const runs = await this.octokit.paginate("GET /repos/{owner}/{repo}/actions/runs", {
      owner: repo.owner,
      repo: repo.repo,
      head_sha: sha,
      per_page: 100,
    });
    // GitHub caps a filtered search at 1,000 results.
    if (runs.length >= 1000) throw new Error("head workflow run search reached GitHub's result limit");
    return runs;
  }

  // The GitHub Actions workflow run(s) behind ONE check suite, REST
  // `actions/runs?check_suite_id=`, as the RAW payload `{ total_count,
  // workflow_runs }` (zheref/nen#546). Read only for a round check whose
  // reviewer declares a `workflow` producer, so a repository that declares
  // none makes no such call -- and needs no `actions:read` for it.
  async checkSuiteWorkflowRuns(repo: RepoRef, checkSuiteId: number): Promise<unknown> {
    const response = await this.octokit.request("GET /repos/{owner}/{repo}/actions/runs", {
      owner: repo.owner,
      repo: repo.repo,
      check_suite_id: checkSuiteId,
      per_page: 5,
    });
    return response.data;
  }

  // ONE page of a workflow run's jobs, every attempt (`filter=all`), as the
  // RAW payload `{ total_count, jobs }` (hanten round 1 on #546, Feitan F1):
  // a job's id is its check run's id, which is how a round check is shown to
  // be the run's own. Read only for a run that already matches a declared
  // `workflow` producer and this pull request; the caller pages and budgets.
  async workflowRunJobs(repo: RepoRef, runId: number, page: number): Promise<unknown> {
    const response = await this.octokit.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs", {
      owner: repo.owner,
      repo: repo.repo,
      run_id: runId,
      filter: "all",
      per_page: 100,
      page,
    });
    return response.data;
  }

  // ONE file's text at ONE commit, REST `contents/{path}?ref={sha}` -- the
  // same route ../release/unitcheck.ts's `fetchJsonAtRef` takes through `gh`
  // for `nen/workflow.json` (Feitan FEI-3), on this client's own token. Read by
  // `nen pr ready` for `nen/gates.json`'s `checks.excluded` AT THE PULL
  // REQUEST'S BASE (zheref/nen#249, Feitan F1). `null` ONLY for a 404 (the
  // file is not there); every other failure throws, so the caller can tell
  // "the base declares nothing" from "the base could not be read". The base64
  // body is validated before decoding, for fetchJsonAtRef's reason:
  // `Buffer.from(..., "base64")` silently drops bytes outside the alphabet.
  // Needs `contents:read`.
  async fileAtRef(repo: RepoRef, path: string, ref: string): Promise<string | null> {
    let data: unknown;
    try {
      // Each segment encoded on its own and the slashes kept, as
      // fetchJsonAtRef does: a `{path}` template parameter would encode the
      // slash itself (`nen%2Fgates.json`).
      const encodedPath = path
        .split("/")
        .map((segment): string => encodeURIComponent(segment))
        .join("/");
      const response = await this.octokit.request(`GET /repos/{owner}/{repo}/contents/${encodedPath}`, {
        owner: repo.owner,
        repo: repo.repo,
        ref,
      });
      data = response.data;
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404) {
        // A contents 404 alone may mean the commit itself was unreadable.
        // Confirm that immutable object on this same explicit token first.
        await this.octokit.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
          owner: repo.owner, repo: repo.repo, commit_sha: ref,
        });
        if (/No commit found/i.test(String((error as { message?: unknown }).message))) throw error;
        return null;
      }
      throw error;
    }
    return decodeContentsPayload(data, path, ref);
  }

  // The issue TIMELINE, paginated, raw.
  //
  // IT HAS TO EXIST, and REST is the only place it does. `reviewRequests`
  // carries no timestamp -- a pending request says WHO owes a round and never
  // WHEN it was asked for -- so the stall bound (`round stalled — requested N
  // min ago and never posted`) has nothing to compute from without the
  // `review_requested` timeline events. The shell reads the same endpoint for
  // the same reason.
  //
  // Raw and unfiltered, deliberately: WHICH events matter, how they are ordered
  // and what an unreadable one means for readiness are all readings, and no
  // verdicts live in this module. ../gates/ready.ts's caller does the selecting.
  async timeline(repo: RepoRef, prNumber: number): Promise<unknown[]> {
    return await this.octokit.paginate("GET /repos/{owner}/{repo}/issues/{issue_number}/timeline", {
      owner: repo.owner,
      repo: repo.repo,
      issue_number: prNumber,
      per_page: 100,
    });
  }

  // ONE Actions job, raw (`GET actions/jobs/{job_id}`) -- its `labels` are the
  // `runs-on` labels a runner must carry, its `status` whether a runner has
  // picked it up. A check run's id IS its job's id, read off `detailsUrl`.
  // Read by `nen pr ready`'s runner-availability diagnosis only
  // (zheref/nen#224); every failure throws, and the caller says why. Needs
  // `actions:read`, the grant the rollup already needs.
  async actionsJob(repo: RepoRef, jobId: number): Promise<unknown> {
    const response = await this.octokit.request("GET /repos/{owner}/{repo}/actions/jobs/{job_id}", {
      owner: repo.owner,
      repo: repo.repo,
      job_id: jobId,
    });
    return response.data;
  }

  // ONE page of the repository's self-hosted runners, raw
  // (`{ total_count, runners }`), page numbers from 1. The walk -- and what a
  // short or unreadable page means -- is ../pr/runner_stall.ts's, so a
  // truncated list fails CLOSED there rather than reading as "no runner".
  // Needs the repository ADMINISTRATION read permission (classic: `repo` on an
  // admin's token); a 403 is the caller's to name (zheref/nen#224).
  async repoRunnersPage(repo: RepoRef, page: number): Promise<unknown> {
    const response = await this.octokit.request("GET /repos/{owner}/{repo}/actions/runners", {
      owner: repo.owner,
      repo: repo.repo,
      per_page: 100,
      page,
    });
    return response.data;
  }

  // The same page of an ORGANIZATION's self-hosted runners, for a repository
  // whose owner is an organization (zheref/nen#224). Needs the organization
  // "Self-hosted runners" read permission (classic: `admin:org`).
  async orgRunnersPage(org: string, page: number): Promise<unknown> {
    const response = await this.octokit.request("GET /orgs/{org}/actions/runners", {
      org,
      per_page: 100,
      page,
    });
    return response.data;
  }

  // An account's `type` -- `User` or `Organization` (`GET /users/{username}`,
  // public) -- so the diagnosis reads organization runners only where an
  // organization pool can exist, and never reads a 404 from the org endpoint
  // as "the pool is empty" (zheref/nen#224).
  async accountType(login: string): Promise<string> {
    const response = await this.octokit.request("GET /users/{username}", { username: login });
    const type = (response.data as { type?: unknown }).type;
    if (typeof type !== "string" || type === "") throw new Error(`GET /users/${login} answered no type`);
    return type;
  }

  // The pull request's CHANGED FILES, paginated, raw (`pulls/{n}/files`;
  // GitHub serves at most 3000). Read by `nen pr ready`'s runner diagnosis
  // only, to tell whether the PR edits its own workflows (zheref/nen#224,
  // Feitan F2); the cap and what an unreadable list means are the caller's.
  // Needs `pull_requests:read`.
  async pullRequestFiles(repo: RepoRef, prNumber: number): Promise<unknown[]> {
    return await this.octokit.paginate("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
      per_page: 100,
    });
  }

  // ONE page of the repository's OPEN pull requests, oldest first, by CURSOR
  // (GraphQL `pullRequests(states: OPEN, first: 100, after: $cursor,
  // orderBy: CREATED_AT ASC)`; zheref/nen#663 round 2, N1) -- the connection
  // `{ pageInfo, nodes }`, raw. A cursor names a position, so a row closed or
  // reopened between page reads cannot shift another out of the walk the way
  // an offset page can. The walk, its cap and what a malformed page means are
  // ../pr/version_collision.ts's. A query, so a read; needs
  // `pull_requests:read`.
  async openPullRequestsPage(repo: RepoRef, cursor: string | null): Promise<unknown> {
    const response: unknown = await this.octokit.graphql(OPEN_PULL_REQUESTS_QUERY, {
      owner: repo.owner,
      name: repo.repo,
      cursor,
    });
    return digPath(response, "repository", "pullRequests");
  }

  // ONE branch's LIVE tip commit (REST `git/ref/heads/{branch}`), never a
  // snapshot's `baseRefOid` -- the collision limb compares against the tip
  // as it is now (zheref/nen#663). Each segment encoded on its own and the
  // slashes kept, as fileAtRef does, so `feature/a` is `heads/feature/a`.
  // Throws unless GitHub answers a 40-hex commit SHA. Needs `contents:read`.
  async branchTip(repo: RepoRef, branch: string): Promise<string> {
    const encoded = branch
      .split("/")
      .map((segment): string => encodeURIComponent(segment))
      .join("/");
    const response = await this.octokit.request(`GET /repos/{owner}/{repo}/git/ref/heads/${encoded}`, {
      owner: repo.owner,
      repo: repo.repo,
    });
    const sha = digSha((response.data as { object?: unknown }).object);
    if (sha === null) throw new Error(`GET git/ref/heads/${branch} answered no commit SHA`);
    return sha;
  }

  // The MERGE BASE of a branch and a commit (REST `compare/{base}...{head}`,
  // `merge_base_commit.sha`) -- where a pull request's version came from,
  // so a child that inherited it is told from one that proposed it
  // (zheref/nen#663). One page of one commit: only the merge base is read.
  // Throws unless GitHub answers a 40-hex commit SHA. Needs `contents:read`.
  async mergeBase(repo: RepoRef, base: string, head: string): Promise<string> {
    const encode = (name: string): string =>
      name
        .split("/")
        .map((segment): string => encodeURIComponent(segment))
        .join("/");
    const response = await this.octokit.request(`GET /repos/{owner}/{repo}/compare/${encode(base)}...${encode(head)}`, {
      owner: repo.owner,
      repo: repo.repo,
      per_page: 1,
    });
    const sha = digSha((response.data as { merge_base_commit?: unknown }).merge_base_commit);
    if (sha === null) throw new Error(`GET compare/${base}...${head} answered no merge base`);
    return sha;
  }

  // The login of the identity this token authenticates as (`GET /user`) --
  // the identity RUNNING the gate, which `pr ready`'s own-request reading
  // compares a pending request's requester against (zheref/nen#240). An App
  // installation token has no user and this throws; the caller then makes no
  // own-request claim.
  async viewerLogin(): Promise<string> {
    const response = await this.octokit.request("GET /user");
    const login = (response.data as { login?: unknown }).login;
    if (typeof login !== "string" || login === "") throw new Error("GET /user answered no login");
    return login;
  }

  // ONE page of review threads, raw, with its cursor.
  //
  // The walk is the caller's, deliberately: CON-32(d)'s boundary is "zero
  // unresolved", a single first(100) query silently drops threads 101+, and what
  // an unreadable page MEANS for readiness is a verdict this module does not
  // make.
  async reviewThreadsPage(
    repo: RepoRef,
    prNumber: number,
    cursor: string | null = null,
  ): Promise<ReviewThreadPage> {
    const response: unknown = await this.octokit.graphql(REVIEW_THREADS_QUERY, {
      owner: repo.owner,
      name: repo.repo,
      pr: prNumber,
      cursor,
    });
    return normalizeReviewThreadsResponse(response);
  }

  // Page 2+ of the head commit's check-rollup `contexts` connection.
  //
  // pullRequestSnapshot() above returns page ONE of this same connection;
  // `contexts(first:100)` alone silently truncated a rollup past its 100th
  // entry, which is the false-green defect ../github/graphql.ts's
  // CHECK_ROLLUP_PAGE_QUERY and ../github/pr_state.ts's fullCheckRollup()
  // exist to close (zheref/nen#14's fact-check, zheref/bankai-core#927). The
  // walk -- and what an unreadable page means for readiness -- is the
  // caller's, exactly like reviewThreadsPage() above: no verdicts live here.
  async checkRollupPage(
    repo: RepoRef,
    prNumber: number,
    cursor: string,
  ): Promise<CheckRollupPage> {
    const response: unknown = await this.octokit.graphql(CHECK_ROLLUP_PAGE_QUERY, {
      owner: repo.owner,
      name: repo.repo,
      pr: prNumber,
      cursor,
    });
    return normalizeCheckRollupPageResponse(response);
  }

  // Page 2+ of the `reviewRequests` connection.
  //
  // pullRequestSnapshot() above returns page ONE of this same connection;
  // `reviewRequests(first:100)` alone was the LAST unpaginated verdict input
  // (zheref/nen#14's second fact-check, 2026-09-01) -- see ../github/
  // graphql.ts's PULL_REQUEST_QUERY comment and ../github/pr_state.ts's
  // fullReviewRequests(). The walk -- and what an unreadable page means for
  // readiness -- is the caller's, exactly like checkRollupPage() above: no
  // verdicts live here.
  async reviewRequestsPage(
    repo: RepoRef,
    prNumber: number,
    cursor: string,
  ): Promise<ReviewRequestsPage> {
    const response: unknown = await this.octokit.graphql(REVIEW_REQUESTS_PAGE_QUERY, {
      owner: repo.owner,
      name: repo.repo,
      pr: prNumber,
      cursor,
    });
    return normalizeReviewRequestsPageResponse(response);
  }
}

/** `object.sha` when it is a full 40-hex commit SHA, else `null`. */
function digSha(object: unknown): string | null {
  const sha = typeof object === "object" && object !== null ? (object as { sha?: unknown }).sha : undefined;
  return typeof sha === "string" && /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

export function createClient(
  token: string,
  options: { readonly baseUrl?: string } = {},
): GitHubClient {
  // NEVER passes `request` -- see GitHubClientOptions's own comment. The
  // production entry point mints a client that always speaks real HTTP.
  return new GitHubClient(token, options);
}
