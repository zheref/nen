// src/wake/command.ts -- `nen wake fire` and `nen wake verify`.
//
// `nen wake verify` is the seam-driven half of the ../wake/detect.ts port: it
// fetches the inputs (open PRs, their workflow runs, their comments) over
// `gh api`, hands them to the pure decision engine, and executes what it
// decided (a redrive, a flag comment) -- but ONLY when `--run` is given.
// DRY-RUN IS THE DEFAULT (review finding): this verb reruns workflows and
// posts comments on GitHub, so despite its name reading as an inspection it
// follows the same CON-38 dry-run-first convention as `nen wake fire --run`
// and `nen label apply --run` rather than being the one write-by-default
// exception.
//
// A FAILED REDRIVE OR A FAILED COMMENT POST NEVER ABORTS THE SWEEP (ported
// from bankai-core#398 and PR #411, both of which this port had silently
// reverted before review): a failing `gh run rerun` falls back to posting a
// human flag instead, and a failing comment POST is a warning, not a thrown
// ToolError -- either would otherwise strand every PR after the failing one
// unscanned. See `postCommentBestEffort` below.
//
// FIDELITY GAP, DISCLOSED RATHER THAN SILENT: the source paginates every one
// of these three fetches with `gh api --paginate`, so a PR list, a run
// history or a comment thread longer than one page is followed in full. This
// port issues ONE page per fetch (`per_page=100` for PRs and comments,
// `per_page=50` for runs -- the source's own page size for runs). That covers
// the overwhelming majority of real invocations and keeps this command a
// single round trip per resource rather than an open-ended paginating loop
// this port has not built and tested; a repository whose open-PR count or
// comment history exceeds one page is under-scanned rather than mis-scanned
// -- the missing rows are simply not examined this tick, which is the same
// direction `MAX_PRS`/`MAX_RUNS_PER_PR` already bound the scan in.
//
// `nen wake fire` is the edge-trigger half the issue names separately: firing
// a wake ALONE on one object by removing and re-applying a label (the
// convention several skills use to re-fire a label-triggered workflow on a
// conflicted PR), then settling with a comment. It follows sync-labels.sh's
// dry-run-first convention (CON-38): nothing is written to GitHub unless
// `--run` is given.

import {
  emit,
  readInteger,
  requireSubcommand,
  requireValue,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { catastrophicShape } from "../schema/pattern.js";
import { GH, must, mustJson, type Seams } from "../seam/exec.js";
import { parseTarget, TargetError, type Target } from "../github/target.js";
import { blockingExit, blocksWrite, type PrivateNameCheck } from "../issue/privacy.js";
import { guardPrivateNames, PRIVATE_NAME_FLAGS, readIgnoreFlag } from "../issue/privacyguard.js";
import {
  decideActions,
  pickSwallowedRuns,
  flagBody,
  hasActiveRun,
  type PlannedAction,
  type StampedComment,
  type WorkflowRun,
} from "./detect.js";

const USAGE = `nen wake verify --repo-slug <owner/name> --now <ISO-8601> --author-pattern <regex> [--pr <number> --run-id <id>] [--max-prs <n>] [--max-runs-per-pr <n>] [--flag-marker <text>] [--redrive-marker <text>] [--run] [--skip-private-name-check] [--private-names-ignore-file <path> [--allow-all-ignored]]
nen wake fire --repo-slug <owner/name> --ref <object-ref> --label <name> [--comment <text>] [--run] [--skip-private-name-check] [--private-names-ignore-file <path> [--allow-all-ignored]]

PRIVATE REPOSITORY NAMES (zheref/nen#363). Both subcommands post caller text
on a pull request or issue: 'fire' its --comment, 'verify' the comments it
composes around --now, --flag-marker and --redrive-marker. Before anything is
written -- and without --run too, so the dry run's verdict is the real run's --
that caller text is checked against the credential's live private repository
list exactly as 'nen issue comment' checks a body ('nen issue --help', PRIVATE
REPOSITORY NAMES; an ordinary-word name only as owner/name, name#N or a URL,
zheref/nen#535): a private repository named in text bound for a PUBLIC or
INTERNAL --repo-slug exits 4 and writes nothing (no label removed, no
workflow redriven, no comment posted); a check that could not run exits 1,
never a pass; a private --repo-slug is not checked. --now must be an ISO-8601
instant (exit 2 otherwise). 'fire' with no
--comment posts no text and runs no check. --skip-private-name-check is the
opt-out, named on stderr every time; --private-names-ignore-file <path> and
--allow-all-ignored work as there. The guard's lines go to stderr, beginning
'nen wake <subcommand>:', and never print the name; --json adds
'privateNameCheck' (null on a 'fire' with no --comment).

verify:
  Scans open pull requests whose author matches --author-pattern for a
  cancelled or never-executed workflow run. A cancelled or action_required
  run (including one triggered by a bot review) is redrivable once for a
  supported review/self-heal event, with no active sibling of its workflow.
  Startup failures and other events get a human flag. Omit --run to preview
  every action without writing. --now is the sweep's own instant (env NOW in the source), read
  once and never the live clock, so a replay is reproducible.
  --author-pattern <regex>  Which PR authors are in scope. Nen carries no
                            repository's agent-login list; this is a required
                            flag rather than a default. It is run against
                            logins GitHub supplies, so a pattern with a
                            potentially exponential-backtracking shape -- an
                            unbounded quantifier over a group that can match
                            one string two ways, e.g. (a+)+ -- is refused at
                            the flag rather than risking a hang partway
                            through the sweep.
  --pr <number> --run-id <id>  Select one run on a named open PR's current
                            head. Required for cancellation recovery. The PR
                            must also match the author pattern and be non-draft
                            and same-repository.
  --flag-marker <text>      The full idempotency-stamp phrase a detect-only
                            flag comment is recognised by (default
                            nen-wake-guard). NOT interoperable at its default
                            with the shell sweep this was ported from -- a
                            migration caller running both against the same
                            repository should set this to that script's own
                            marker phrase (this module's own header comment
                            names it).
  --redrive-marker <text>   The full idempotency-stamp phrase a redrive
                            comment is recognised by (default
                            nen-wake-redrive). Same interoperability note as
                            --flag-marker.
  --max-prs <n>             Default 6. --max-runs-per-pr <n>  Default 3.
  --run                     Without it, nothing is written -- CON-38's
                            dry-run-first convention (scripts/sync-labels.sh);
                            this verb MUTATES GitHub (reruns workflows, posts
                            comments) and stays report-only until --run is
                            given, the same as every other mutating verb here.

fire:
  Fires a wake ALONE on one object by removing then re-applying a label (the
  edge-trigger convention several skills rely on to re-fire a label-triggered
  workflow), then posts a settle comment if --comment is given.
  --ref <object-ref>   <CODE>-<IS|PR>-#<N>; only the number is used against
                       --repo-slug's own numbering.
  --label <name>       The label to remove and re-apply.
  --comment <text>     A settle comment posted after the re-apply.
  --run                Without it, nothing is written -- CON-38's dry-run-first
                       convention (scripts/sync-labels.sh).`;

interface RawRun {
  readonly id: number;
  readonly head_sha?: string;
  readonly head_branch?: string;
  readonly head_repository?: { readonly id: number } | null;
  readonly pull_requests?: readonly { readonly number: number }[];

  readonly conclusion: string | null;
  readonly html_url: string;
  readonly event: string;
  readonly created_at: string;
  readonly workflow_id: number;
  readonly status: string;
}

interface RawComment {
  readonly body?: string | null;
}

interface RawPr {
  readonly number: number;
  readonly state?: string;
  readonly draft: boolean;
  readonly user: { readonly login?: string | null } | null;
  readonly head: { readonly ref: string; readonly sha?: string; readonly repo: { readonly id: number } | null };
  readonly base: { readonly repo: { readonly id: number } | null };
}

function runMatchesPr(run: RawRun, pr: RawPr): boolean {
  return pr.head.sha !== undefined && pr.head.sha === run.head_sha &&
    run.head_branch === pr.head.ref && run.head_repository?.id === pr.head.repo?.id &&
    (run.pull_requests?.length === 0 || run.pull_requests?.some((pull) => pull.number === pr.number) === true);
}

function toRun(raw: RawRun): WorkflowRun {
  return {
    id: String(raw.id),
    conclusion: raw.conclusion,
    htmlUrl: raw.html_url,
    event: raw.event,
    createdAt: raw.created_at,
    workflowId: String(raw.workflow_id),
    status: raw.status,
  };
}

function verify(context: CommandContext): number {
  const repo = requireValue(context.args, "repo-slug", "The owner/name this scan reads over gh api.");
  const now = requireValue(context.args, "now", "Read once per sweep, never the live clock -- so a replay is reproducible.");
  // AN INSTANT, NOTHING ELSE (zheref/nen#363, Nobunaga N1): --now is stamped
  // into every comment this sweep posts, so free text here is free text on a
  // public timeline. Refused at the flag, before any call.
  if (!ISO_INSTANT.test(now) || Number.isNaN(Date.parse(now))) {
    throw new VerbUsageError(`--now takes an ISO-8601 instant such as 2026-09-07T00:00:00Z (got '${now}'); it is stamped into every comment this sweep posts.`);
  }
  const authorPatternRaw = requireValue(
    context.args,
    "author-pattern",
    "Nen carries no repository's agent-login list.",
  );
  let authorPattern: RegExp;
  try {
    authorPattern = new RegExp(authorPatternRaw);
  } catch (error) {
    throw new VerbUsageError(
      `--author-pattern '${authorPatternRaw}' is not a valid regular expression (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  // This pattern is run against `pr.user.login` below -- a string GitHub
  // supplies, which a stranger chose -- so it goes through the same shape guard
  // ../schema/gates.ts's five pattern fields do (zheref/nen#8 item 3). Refused
  // at the FLAG, before a single `gh api` call, because the alternative is a
  // sweep that risks hanging partway through with workflows already redriven.
  const hazard = catastrophicShape(authorPatternRaw);
  if (hazard !== null) {
    throw new VerbUsageError(
      `--author-pattern '${authorPatternRaw}' is refused: '${hazard.fragment}' is ${hazard.why}. It is run against pull-request author logins, so a pattern with a potentially exponential-backtracking shape risks hanging this sweep rather than slowing it. Rewrite it -- a character class rather than a quantified alternation, one quantifier rather than a nested pair.`,
    );
  }
  // TWO FULL MARKER PHRASES, not one marker with a kind word appended: the
  // source stamps a flag with `bankai swallowed-wake-guard` and a redrive
  // with `bankai swallowed-wake-redrive`, and no single shared value can
  // reproduce both (review finding). A migration caller running nen
  // alongside the still-scheduled shell sweep can set these to the source's
  // exact phrases so each recognises the other's stamps.
  const flagMarker = context.args.values["flag-marker"] ?? "nen-wake-guard";
  const redriveMarker = context.args.values["redrive-marker"] ?? "nen-wake-redrive";
  const prNumber = context.args.values["pr"];
  const runId = context.args.values["run-id"];
  if ((prNumber === undefined) !== (runId === undefined) ||
      [prNumber, runId].some((value) => value !== undefined && !/^[1-9][0-9]*$/.test(value))) {
    throw new VerbUsageError("--pr and --run-id must be supplied together as positive integers.");
  }
  const maxPrs = readInteger(context.args, "max-prs", 6);
  const maxRunsPerPr = readInteger(context.args, "max-runs-per-pr", 3);
  // MUTATES GITHUB ONLY WHEN --run IS GIVEN. This is a scan that reruns
  // workflows and posts comments, not an inspection -- every other mutating
  // verb on this branch (`nen wake fire --run`, `nen label apply --run`) is
  // dry-run-first (CON-38, scripts/sync-labels.sh), and a verb whose name
  // reads as verification must not be the one exception that writes by
  // default (review finding).
  const write = context.args.booleans.has("run");
  const dryRun = !write;

  // THE PRIVATE-NAME GUARD (zheref/nen#363), before the first `gh` read and
  // so before any redrive or comment. The caller's text in every comment this
  // sweep can post is --now and the two markers (the stamps carry all three);
  // the rest is nen's own wording and GitHub's own run URL. Run without --run
  // too: the dry run is this verb's default, and it must refuse the same way.
  const ignore = readIgnoreFlag(context);
  const target = wakeTarget(repo);
  const privateNameCheck = guardPrivateNames(
    context,
    target,
    [
      { field: "now", text: now },
      { field: "flag-marker", text: flagMarker },
      { field: "redrive-marker", text: redriveMarker },
    ],
    ignore,
    "nen wake verify",
  );
  if (blocksWrite(privateNameCheck)) {
    // No `now` here: it is one of the checked fields, and a refusal never
    // carries the text it refused (as 'wake fire' leaves out its comment).
    if (context.json) context.io.out(JSON.stringify({ repo, dryRun, scanned: 0, privateNameCheck }, null, 2));
    return blockingExit(privateNameCheck);
  }

  const readPr = (number: string): RawPr => mustJson<RawPr>(context.seams, GH, [
    "api", "--method", "GET", `repos/${repo}/pulls/${number}`,
  ]);
  const prs = prNumber === undefined ? mustJson<RawPr[]>(context.seams, GH, [
    "api", `repos/${repo}/pulls?state=open&per_page=100`,
  ]) : [readPr(prNumber)];

  const scoped = prs.filter((pr): boolean => {
    if (pr.draft || (prNumber !== undefined && pr.state !== "open")) return false;
    if (pr.head.repo === null || pr.base.repo === null || pr.head.repo.id !== pr.base.repo.id) return false;
    return authorPattern.test(pr.user?.login ?? "");
  });

  const results: {
    readonly prNumber: number;
    readonly actions: readonly PlannedAction[];
  }[] = [];
  const warnings: string[] = [];

  let scanned = 0;
  for (const pr of scoped) {
    if (scanned >= maxPrs) break;
    scanned += 1;

    const branchQuery = `branch=${encodeURIComponent(pr.head.ref)}`;
    const readSelected = (id: string): RawRun => mustJson<RawRun>(context.seams, GH, [
      "api", "--method", "GET", `repos/${repo}/actions/runs/${id}`,
    ]);
    const readSiblings = (workflowId: number): RawRun[] => {
      const pages = mustJson<readonly { workflow_runs: readonly RawRun[] }[]>(context.seams, GH, [
        "api", "--method", "GET", "--paginate", "--slurp",
        `repos/${repo}/actions/workflows/${workflowId}/runs?${branchQuery}&per_page=100`,
      ]);
      return pages.flatMap((page) => page.workflow_runs);
    };

    let runs: WorkflowRun[];
    if (runId !== undefined) {
      const selected = readSelected(runId);
      if (String(selected.id) !== runId || !runMatchesPr(selected, pr) || selected.status !== "completed" ||
          !Number.isSafeInteger(selected.workflow_id) || selected.workflow_id < 1 ||
          !pickSwallowedRuns([toRun(selected)]).length) {
        warnings.push(`#${pr.number}: run ${runId} is not a cancelled or never-executed run on the current head.`);
        continue;
      }
      const siblings = readSiblings(selected.workflow_id);
      if (siblings.length >= 1000) {
        warnings.push(`#${pr.number}: GitHub capped the workflow history. Active siblings could not be ruled out.`);
        continue;
      }
      runs = [toRun(selected), ...siblings.filter((run) => run.id !== selected.id).map(toRun)];
    } else {
      const raw = mustJson<{ workflow_runs?: readonly RawRun[] }>(context.seams, GH, [
        "api", "--method", "GET", `repos/${repo}/actions/runs?${branchQuery}&per_page=50`,
      ]);
      runs = (raw.workflow_runs ?? []).map(toRun);
      if (!pickSwallowedRuns(runs).some((run) => run.conclusion !== "cancelled")) continue;
    }

    const commentsPath = `repos/${repo}/issues/${pr.number}/comments?per_page=100`;
    const rawComments = runId === undefined
      ? mustJson<readonly RawComment[]>(context.seams, GH, ["api", "--method", "GET", commentsPath])
      : mustJson<readonly RawComment[][]>(context.seams, GH, [
        "api", "--method", "GET", "--paginate", "--slurp", commentsPath,
      ]).flat();
    const comments: StampedComment[] = rawComments.map((comment): StampedComment => ({
      body: comment.body ?? "",
    }));

    const actions = decideActions({ runs, comments, now, flagMarker, redriveMarker, maxRunsPerPr,
      ...(runId === undefined ? { includeCancelled: false } : { runId }),
    });
    results.push({ prNumber: pr.number, actions });

    if (!write) continue;
    if (prNumber !== undefined) {
      const current = readPr(prNumber);
      if (current.state !== "open" || current.draft || current.head.sha !== pr.head.sha) {
        warnings.push(`#${pr.number}: the PR changed before redrive. Inspect its current head and try again.`);
        continue;
      }
    }
    // A FAILED REDRIVE OR A FAILED COMMENT POST MUST NEVER TAKE THE WHOLE
    // SWEEP DOWN (bankai-core#398/PR #411, ported behaviour): the source uses
    // `seams.run` here rather than `must`, warns, and moves on to the next PR
    // rather than throwing ToolError and stranding every PR after this one
    // unscanned.
    for (const action of actions) {
      if (action.kind === "redrive") {
        if (runId !== undefined) {
          const selected = readSelected(runId);
          const live = readSiblings(Number(action.run.workflowId));
          if (String(selected.id) !== runId || !runMatchesPr(selected, pr) || selected.conclusion !== action.run.conclusion ||
              selected.status !== "completed" || String(selected.workflow_id) !== action.run.workflowId ||
              live.length >= 1000 || hasActiveRun(live.map(toRun), runId, action.run.workflowId)) {
            warnings.push(`#${pr.number}: run ${runId} changed or its workflow has an active sibling. Inspect it before retrying.`);
            continue;
          }
        }
        const rerun = context.seams.run(GH, ["run", "rerun", action.run.id, "--repo", repo]);
        if (rerun.spawnFailed || rerun.code !== 0) {
          warnings.push(`#${pr.number}: gh run rerun ${action.run.id} failed -- falling back to a human flag.`);
          postCommentBestEffort(
            context.seams,
            repo,
            pr.number,
            flagBody({
              flagMarker,
              runId: action.run.id,
              htmlUrl: action.run.htmlUrl,
              now,
              conclusion: action.run.conclusion ?? "",
              note: `Auto-redrive attempted 'gh run rerun ${action.run.id}' and it failed -- needs a human.`,
            }),
            warnings,
          );
          continue;
        }
      }
      if (action.commentBody !== null) {
        postCommentBestEffort(context.seams, repo, pr.number, action.commentBody, warnings);
      }
    }
  }

  const lines: string[] = [`scanned ${scanned} PR(s)${dryRun ? " (dry run)" : ""}`];
  let total = 0;
  for (const result of results) {
    for (const action of result.actions) {
      total += 1;
      lines.push(`#${result.prNumber} run ${action.run.id}: ${action.kind} -- ${action.reason}`);
    }
  }
  if (total === 0) lines.push("no swallowed wakes found");
  for (const warning of warnings) lines.push(`warning: ${warning}`);

  emit(context.io, context.json, { repo, now, dryRun, scanned, results, warnings, privateNameCheck }, lines);
  return 0;
}

/**
 * `--repo-slug` as the guard's target. A slug that is not `owner/name` cannot
 * have its visibility read, so it is a usage error (exit 2) here, before any
 * call -- the same refusal `--target` gives elsewhere.
 */
function wakeTarget(repo: string): Target {
  try {
    return parseTarget(repo);
  } catch (error) {
    if (error instanceof TargetError) {
      throw new VerbUsageError(`--repo-slug takes an owner/name repository slug and '${repo}' is not one.`);
    }
    throw error;
  }
}

/**
 * Post a comment, tolerating a transient failure of the POST itself: by the
 * time this is called the tick already took its real action (a redrive, or
 * deciding to flag), so a failed comment must never take the whole sweep
 * down -- see the caller's own header for the incident this preserves
 * (bankai-core#398/PR #411).
 */
function postCommentBestEffort(
  seams: Seams,
  repo: string,
  prNumber: number,
  body: string,
  warnings: string[],
): void {
  const result = seams.run(GH, ["api", `repos/${repo}/issues/${prNumber}/comments`, "-f", `body=${body}`]);
  if (result.spawnFailed || result.code !== 0) {
    warnings.push(
      `#${prNumber}: the action above this line took effect, but posting its follow-up comment failed -- this tick is not marked, so a later sweep may retry it.`,
    );
  }
}

/** `YYYY-MM-DDTHH:MM[:SS[.fff]]` and a zone (`Z` or `±HH:MM`). */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function fire(context: CommandContext): number {
  const repo = requireValue(context.args, "repo-slug", "The owner/name to fire against.");
  const refToken = requireValue(context.args, "ref", "The object to fire the wake on.");
  const numberMatch = /#(\d+)$/.exec(refToken);
  if (numberMatch === null) {
    throw new VerbUsageError(`--ref '${refToken}' does not carry a '#<N>' -- expected object notation <CODE>-<IS|PR>-#<N>.`);
  }
  const number = numberMatch[1];
  if (number === undefined) {
    throw new VerbUsageError(`--ref '${refToken}' does not carry a '#<N>' -- expected object notation <CODE>-<IS|PR>-#<N>.`);
  }
  const label = requireValue(context.args, "label", "The label removed then re-applied to edge-trigger the wake.");
  const comment = context.args.values["comment"] ?? null;
  const run = context.args.booleans.has("run");

  // THE PRIVATE-NAME GUARD (zheref/nen#363), on the settle comment -- the one
  // caller text this subcommand writes -- before the label is removed, so a
  // hit leaves the object exactly as it was. Without --comment there is no
  // text, no check, and the guard's flags would be read by nothing, so they
  // are refused (exit 2) rather than ignored.
  let privateNameCheck: PrivateNameCheck | null = null;
  if (comment === null) {
    const given = [
      ...PRIVATE_NAME_FLAGS.values.filter((flag): boolean => context.args.values[flag] !== undefined),
      ...PRIVATE_NAME_FLAGS.booleans.filter((flag): boolean => context.args.booleans.has(flag)),
    ];
    if (given.length > 0) {
      throw new VerbUsageError(
        `--${given.join(", --")} ${given.length === 1 ? "is" : "are"} read by 'wake fire' only with --comment: without one it posts no text, so the private-name guard does not run and the flag would be ignored.`,
      );
    }
  } else {
    const ignore = readIgnoreFlag(context);
    privateNameCheck = guardPrivateNames(context, wakeTarget(repo), [{ field: "comment", text: comment }], ignore, "nen wake fire");
    if (blocksWrite(privateNameCheck)) {
      if (context.json) context.io.out(JSON.stringify({ repo, number, label, run, fired: false, privateNameCheck }, null, 2));
      return blockingExit(privateNameCheck);
    }
  }

  const lines = [
    `${run ? "" : "(dry run) "}remove label '${label}' from ${repo}#${number}`,
    `${run ? "" : "(dry run) "}re-apply label '${label}' to ${repo}#${number}`,
  ];
  if (comment !== null) lines.push(`${run ? "" : "(dry run) "}post settle comment on ${repo}#${number}`);
  if (!run) lines.push("nothing written -- pass --run to fire for real.");

  if (run) {
    must(context.seams, GH, ["issue", "edit", number, "--repo", repo, "--remove-label", label]);
    must(context.seams, GH, ["issue", "edit", number, "--repo", repo, "--add-label", label]);
    if (comment !== null) {
      must(context.seams, GH, ["api", `repos/${repo}/issues/${number}/comments`, "-f", `body=${comment}`]);
    }
  }

  emit(context.io, context.json, { repo, number, label, comment, run, privateNameCheck }, lines);
  return 0;
}

export const wakeCommand: Command = {
  exits: [
    { verb: "wake fire", code: 4, meaning: "a private repository named in text bound for a PUBLIC target; nothing written (the private-name guard)" },
    { verb: "wake verify", code: 4, meaning: "a private repository named in text bound for a PUBLIC target; nothing written (the private-name guard)" },
  ],
  name: "wake",
  subcommands: ["fire", "verify"],
  summary: "Fire or verify a wake: redrive/flag a swallowed run, or edge-trigger a re-apply.",
  usage: USAGE,
  flags: {
    values: [
      "repo-slug",
      "now",
      "author-pattern",
      "pr",
      "run-id",
      "flag-marker",
      "redrive-marker",
      "max-prs",
      "max-runs-per-pr",
      "ref",
      "label",
      "comment",
      ...PRIVATE_NAME_FLAGS.values,
    ],
    booleans: ["run", ...PRIVATE_NAME_FLAGS.booleans],
  },
  run(context: CommandContext): number {
    const subcommand = requireSubcommand("wake", context.args, ["fire", "verify"]);
    return subcommand === "verify" ? verify(context) : fire(context);
  },
};

export type { Seams };
