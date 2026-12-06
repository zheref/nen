// src/loop/command.ts -- `nen loop slots` and `nen loop iterate`.
//
// Two verbs about two different budgets, which is why they share a family: how
// many efforts may run AT ONCE (slots), and how many times one of them may act
// BEFORE it comes back to a human (iterate). Both are caps a caller agreed to
// and neither is one nen may widen on its own.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  emit,
  requireSubcommand,
  requireValue,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { resolveRepoRoot } from "../repo/root.js";
import { resolveAgainstRepo } from "../cli/inputs.js";
import { parseIzanagiInvocation } from "../parse/izanagi.js";
import { computeSlots, parseEfforts, DEFAULT_CI_CAP, type PlaneReport } from "./slots.js";
import { loadWorkflow, type LocalSlotRule } from "../schema/workflow.js";
import { claimIteration, loopIdSegment, parseLedger, type LoopLedger } from "./ledger.js";
import { readSixthStop } from "../stop/sixth-stop.js";
import { readLocalMerge } from "./integration.js";
import { effortsFromRun, markerForBranch, readinessInProcess, type FromRunReport } from "./fromrun.js";
import { gitCommonDir, locateRunManifest, readRunManifest, runIdSegment } from "../run/manifest.js";
import { readLivePr } from "../run/verify.js";
import { loadRepoRegistry } from "../schema/repos.js";
import { codeFor } from "../repo/resolve.js";
import { parseTarget, type Target } from "../github/target.js";
import type { Effort } from "./slots.js";
import { LOOP_COMMON_DIR, LOOP_LEDGER_DIR, legacyDirs, present, resolveLoopHome } from "./home.js";
import { withLedgerLock, writeLedgerAtomically } from "../ledger/lock.js";

// Where a loop's ledger lives is ./home.ts's: `<git-common-dir>/.nen/loop/`,
// with `<--repo>/.nen/loop/` (`.nen/`, never the committed `nen/`) only outside
// a git repository. Re-exported for the callers that named it here.
export { LOOP_COMMON_DIR, LOOP_LEDGER_DIR };

const USAGE = `nen loop slots -- how many concurrency slots each plane has free.

usage:
  nen loop slots --efforts <path.json> --local-cap <n> [--ci-cap <n>] [--repo <path>] [--json]
  nen loop slots --from-run <run-id> --target <owner/name> --local-cap <n>
                 [--ci-cap <n>] [--prompt-gate G2|G4] [--repo <path>] [--json]

The efforts file is a JSON array of
  {"id": "...", "plane": "ci"|"local", "prOpen": bool, "ready": bool, "prompted": bool,
   "merged": bool, "stacked": bool}
('merged' and 'stacked' are optional, absent reads false). A local effort with
no PR and 'merged: true' is a local integration (no sub-PR) and frees under
every rule; with no PR and not merged it holds.

A CI slot frees when the PR OPENS -- something else drives it from there. When
a LOCAL slot frees is --repo's nen/workflow.json 'idle.localSlotFrees' under a
declared idle profile, else 'monitor.localSlotFrees', else the default (HR-5);
the two keys stating different values is refused. One of a closed set:
  ready+prompted  (the default) the PR is READY and the human has been
                  PROMPTED, because nothing else is behind a locally-authored PR
  merged          only once the PR has merged
  stacked-open    a PR open and stacked onto another effort's branch frees (the
                  stack's owner drives it); every other effort as ready+prompted
The rule in force and where it came from are printed ('local slot frees: ...')
and carried by --json as 'localSlotFrees': { rule, source }. A
nen/workflow.json that is present and will not load is exit 1, never the
default. The two budgets are counted separately and never traded against each
other.

--from-run BUILDS the efforts document instead of reading one (HR-5): the run's
manifest ('nen run start') names the efforts -- its delivery PRs; integration
and release PRs hold no slot -- and every field is read, none typed: prOpen and
merged from the PR's live state, ready from 'nen pr ready' in process, prompted
from a durable receipt for its effort, live head and --prompt-gate. A
verified sixth-stop record can free a not-ready delivery with only rounds owed.
A same-head repair hold prevents that release. A delivery is stacked when its
base is another recorded delivery PR's head branch. A PR closed without a merge frees its slot. Anything that could not be
read keeps its effort HELD and is listed under 'unread'. A CLAIMED effort
(the manifest's 'claims[]') whose issue has no delivery PR yet holds a local
slot too; one the run parked at or after its latest claim frees it. A claim's
optional 'fork' is its full commit id at branch creation. With one recorded
integration PR branch, a changed tip frees only when Git proves the fork is
its ancestor and the tip is an ancestor of that integration branch off its
first-parent chain. A tip caught up along the integration branch stays held. Local
proof requires Git 2.44 or later and uses the selected repository without
replacement objects or lazy fetching. Missing forks, missing or ambiguous
integration branches, and unreadable Git facts stay held under 'unread'. A manifest
with no 'claims' key counts its PRs only and says 'claims: not recorded'; claim
rows that will not read are exit 1 with no local slot reported free -- could
not look, never nothing claimed. --from-run and --efforts are refused
together: during a run no field is caller-typed. A manifest still at the
legacy path is read in place, never moved; stderr names the 'nen run verify'
line that moves it (zheref/nen#522).

--local-cap is REQUIRED. It used to default to 7, and that default was removed
(issue #52): a concurrency guard must be chosen, not inherited -- every real
caller's own policy was far stricter, and a forgotten flag silently WIDENED the
guard, the dangerous direction for a safety cap to fail toward.

--ci-cap defaults to ${DEFAULT_CI_CAP}: the ported loop's own CI budget, which every known
caller runs unchanged, so an omission errs tight rather than loose.

Exit 1 when either budget is fully occupied, so a caller can stop starting work
without re-reading the report.

nen loop iterate -- izanagi's cap, enforced ACROSS a loop.

usage:
  nen loop iterate --id <id> --line "<task> until <condition> up to <N>"
                   [--release <why>] [--repo <path>] [--json]

'parse izanagi' refuses an invocation with no 'up to <N>', and then never sees
iteration 2; 'watch until --max-iterations' is a different, optional bound on
izanami's read-only loop. So the count of how many times the MUTATING task had
actually run lived only in the caller's own head (issue #47). This verb is the
backstop: CLAIM each iteration before performing it, and the cap is enforced by
the claim being refused rather than by anyone remembering.

  --id <id>       The caller's own label for this loop. One path segment
                  ([A-Za-z0-9._-], no '..'); anything else is REFUSED rather
                  than sanitised, because two ids mangled to one segment would
                  silently share a cap between two loops.
  --line "<...>"  The invocation, restated on EVERY claim and parsed by the
                  izanagi grammar (so the cap is grammar here too). A claim
                  whose line differs from the running one is refused, naming
                  both: a cap a caller can raise by re-typing the line with a
                  bigger N is not a cap.
  --release <why> End the loop instead of claiming -- the condition became
                  true, or a gate ended it. Releasing twice is not an error;
                  claiming after a release is.

The ledger is '<git-common-dir>/${LOOP_COMMON_DIR}/<id>.json' -- git rev-parse
--git-common-dir of --repo, one home shared by the main checkout and every
linked worktree, so removing an effort worktree never resets a cap. Only when
--repo is not inside a git repository is it '${LOOP_LEDGER_DIR}/<id>.json' under
--repo; a --repo that does not exist is refused (exit 2). Claims run under the
shared ledger lock and write atomically, so parallel claims never lose a count.
Every claim also writes '<id>.opened' beside the ledger; a missing
ledger beside that marker is a LOST ledger, refused, never iteration 1. A
ledger an older build left at '<git-common-dir>/nen/loop/<id>.json', at
'${LOOP_LEDGER_DIR}/<id>.json' under --repo, or under any other checkout
'git worktree list' names, is moved to the common-dir home once, on the first
read, and reported.

Exit 0 on a claim or a release; exit 1 when the cap is REACHED -- an answer,
not a failure: izanagi's cap is grammar rather than a default precisely so that
reaching it is a decision to bring to a human, never a bound to raise and
re-run. Exit 2 for a malformed id, a malformed line, a changed line, a claim
after a release, an unreadable ledger, a lost ledger ('ledger lost'), a ledger
in more than one home, a --repo that does not exist, or a git that cannot name the common directory or list
the worktrees.`;

function print(context: CommandContext, report: PlaneReport): void {
  context.io.out(
    `${report.plane}: ${report.occupied}/${report.cap} occupied, ${report.free} free${report.binding ? "  <- BINDING" : ""}`,
  );
  for (const entry of report.holding) context.io.out(`    ${entry.id}: ${entry.why}`);
}

export const loopCommand: Command = {
  exits: [
    { verb: "loop iterate", code: 2, meaning: "also: the loop's count cannot be established -- a lost ledger, a ledger in two homes, an unreadable ledger, or a git that cannot name the common dir; never retried as a typo" },
  ],
  name: "loop",
  subcommands: ["slots", "iterate"],
  summary: "Count the concurrency budgets, and enforce izanagi's iteration cap.",
  usage: USAGE,
  flags: { values: ["prompt-gate","efforts", "ci-cap", "local-cap", "id", "line", "release", "from-run", "target"], booleans: [] },
  run(context: CommandContext): number | Promise<number> {
    const subcommand = requireSubcommand("loop", context.args, ["slots", "iterate"]);
    if (subcommand === "iterate") {
      for (const flag of ["from-run", "target", "prompt-gate"]) {
        if (context.args.values[flag] !== undefined) throw new VerbUsageError(`--${flag} is not read by 'loop iterate'; only 'loop slots' takes it. A flag accepted and ignored is worse than one refused.`);
      }
      return iterate(context);
    }
    const fromRun = context.args.values["from-run"];
    if (context.args.values["prompt-gate"] !== undefined && (fromRun === undefined || !["G2", "G4"].includes(context.args.values["prompt-gate"]!))) throw new VerbUsageError("--prompt-gate G2|G4 is read only with --from-run.");
    const path = context.args.values["efforts"];
    if (fromRun !== undefined && path !== undefined) {
      throw new VerbUsageError("--from-run and --efforts are refused together: under a run the efforts document is built from the manifest and live reads, and no field of it is caller-typed (HR-5).");
    }
    if (fromRun === undefined && context.args.values["target"] !== undefined) {
      throw new VerbUsageError("--target is read only with --from-run, where it names the repository the run's PRs live in.");
    }
    if (fromRun === undefined && path === undefined) throw new VerbUsageError("--efforts <path.json> or --from-run <run-id> is required.");

    // Required, no default (issue #52). The old default of 7 sat more than
    // three times looser than every real caller's own stated policy of 2, so a
    // forgotten flag silently widened a concurrency guard -- the dangerous
    // direction for a safety cap. Refused BEFORE the efforts file is read: a
    // wrong invocation is exit 2 territory, and it should not be masked by
    // whatever the file happens to contain.
    const localCapRaw = requireValue(
      context.args,
      "local-cap",
      "The old default of 7 was removed (issue #52): a concurrency guard must be chosen, not inherited. Pass the local-plane cap your own policy states, e.g. --local-cap 2.",
    );

    const caps = {
      ci: Number(context.args.values["ci-cap"] ?? DEFAULT_CI_CAP),
      local: Number(localCapRaw),
    };
    if (!Number.isInteger(caps.ci) || !Number.isInteger(caps.local)) {
      throw new VerbUsageError("--ci-cap and --local-cap take integers.");
    }

  // RESOLVED OUTSIDE THE TRY (Copilot, PR #197). A malformed `--repo` throws a
  // RepoRootError, which ../index.ts maps to the usage exit 2 it is -- but only
  // if it is allowed to propagate. Inside the read's own catch it became exit 1
  // under a "could not read --efforts" message about a file nobody had a path to
  // yet, which is the wrong code and the wrong sentence at once.
    const root = resolveRepoRoot({ repoFlag: context.repoFlag });
    if (fromRun !== undefined) return slotsFromRun(context, root, fromRun, caps);
    let parsed;
    try {
      const full = resolveAgainstRepo(root, path as string);
      parsed = parseEfforts(readFileSync(full, "utf8").replace(/\r\n/g, "\n"));
    } catch (error) {
      context.io.err(`nen: could not read --efforts '${path as string}': ${String(error)}`);
      return 1;
    }
    if (parsed.errors.length > 0) {
      for (const error of parsed.errors) context.io.err(`nen: ${error}`);
      return 1;
    }
    return countAndReport(context, root, parsed.efforts, caps, null);
  },
};

/**
 * When a local slot frees, with where the rule came from, or null with the
 * reason printed (exit 1). Under a declared idle profile its own
 * `idle.localSlotFrees` is read first (delivery round on zheref/nen#498,
 * reading 5: Hatsu's catalogue row owns the key there), then
 * `monitor.localSlotFrees`, then the default.
 */
function readLocalRule(context: CommandContext, root: string): { rule: LocalSlotRule; source: string; key: string } | null {
  try {
    const loaded = loadWorkflow(root);
    const idle = loaded.workflow.idle ?? null;
    if (loaded.present && idle !== null && idle.localSlotFrees !== null) {
      return { rule: idle.localSlotFrees, source: `${loaded.path}: idle.localSlotFrees`, key: "idle.localSlotFrees" };
    }
    return {
      rule: loaded.workflow.monitor.localSlotFrees,
      source: loaded.present && loaded.workflow.monitor.localSlotFreesDeclared
        ? `${loaded.path}: monitor.localSlotFrees`
        : "default (neither idle.localSlotFrees nor monitor.localSlotFrees declared)",
      key: "monitor.localSlotFrees",
    };
  } catch (error) {
    // A POLICY THAT WILL NOT LOAD IS NOT "NO POLICY": counting under the
    // default would free slots the repository's own rule holds.
    context.io.err(`nen: could not read nen/workflow.json for the local slot rule: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function countAndReport(
  context: CommandContext,
  root: string,
  efforts: readonly Effort[],
  caps: { ci: number; local: number },
  fromRun: FromRunReport | null,
): number {
  const localRule = readLocalRule(context, root);
  if (localRule === null) return 1;
  const computed = computeSlots(efforts, caps, localRule.rule, localRule.key);
  // CLAIM ROWS THAT WILL NOT READ FREE NO SLOT (zheref/nen#521). How many
  // efforts the run claimed is unknown, so no local slot can be reported free:
  // the plane reads `free: 0`, binding, and the exit is 1 -- could not look,
  // never "nothing claimed".
  const claimsUnread = fromRun?.claimsUnread ?? null;
  const counted = claimsUnread === null ? computed : { ...computed, local: { ...computed.local, free: 0, binding: true } };
  const localSlotFrees = { rule: localRule.rule, source: localRule.source };
  const report = fromRun === null ? { ...counted, localSlotFrees } : { ...counted, localSlotFrees, fromRun };
  if (context.json) {
    context.io.out(JSON.stringify(report, null, 2));
  } else {
    context.io.out(`local slot frees: ${localRule.rule} (${localRule.source})`);
    if (fromRun !== null) {
      context.io.out(`from run ${fromRun.run}: ${fromRun.efforts.length} effort(s)`);
      for (const effort of fromRun.efforts) context.io.out(`    ${effort.id}: ${effort.facts}`);
      if (fromRun.notEfforts.length > 0) context.io.out(`not efforts (integration/release): ${fromRun.notEfforts.map((n): string => `#${n}`).join(", ")}`);
      if (fromRun.closedUnmerged.length > 0) context.io.out(`closed unmerged: ${fromRun.closedUnmerged.map((n): string => `#${n}`).join(", ")}`);
      for (const row of fromRun.unread) context.io.out(`unread ${row.pr === null ? row.issue : `#${row.pr}`}: ${row.reason} -- held`);
      if (fromRun.parkedClaims.length > 0) context.io.out(`parked claims (no slot): ${fromRun.parkedClaims.join(", ")}`);
      if (fromRun.claims === "not-recorded") context.io.out("claims: not recorded in the manifest -- only its PRs are counted");
      if (claimsUnread !== null) context.io.out(`claims unread: ${claimsUnread} -- could not look; no local slot is reported free`);
    }
    print(context, report.ci);
    print(context, report.local);
    if (report.done.length > 0) context.io.out(`freed: ${report.done.join(", ")}`);
  }
  if (claimsUnread !== null) context.io.err(`nen: run ${fromRun?.run ?? "?"}'s claim rows could not be read (${claimsUnread}); no local slot is reported free.`);
  return report.ci.binding || report.local.binding ? 1 : 0;
}

/**
 * The product code --repo's nen/repos.json assigns `slug`, or null. Only used
 * to match a `<CODE>#<N>` claim to an `<owner/name>#<N>` row (./fromrun.ts
 * `sameIssue`); a registry that is absent or will not load leaves the two
 * forms unmatched -- two efforts, the conservative count -- never a refusal.
 */
function repoCodeFor(root: string, slug: string): string | null {
  try {
    return codeFor(loadRepoRegistry(root), slug);
  } catch {
    return null;
  }
}

/** `loop slots --from-run`: the efforts document built from the manifest and live reads (./fromrun.ts). */
async function slotsFromRun(context: CommandContext, root: string, id: string, caps: { ci: number; local: number }): Promise<number> {
  if (runIdSegment(id) === null) throw new VerbUsageError(`--from-run '${id}' is not a run id ([A-Za-z0-9._-], no '..').`);
  const targetRaw = requireValue(context.args, "target", "It names the repository the run's PRs live in.");
  let target: Target;
  try {
    target = parseTarget(targetRaw);
  } catch (error) {
    throw new VerbUsageError(error instanceof Error ? error.message : String(error));
  }
  let manifest;
  try {
    // A COUNTER NEVER MOVES A FILE (zheref/nen#522 AC-2): a manifest still at a
    // legacy path is read where it is and the move left to a 'nen run' verb,
    // which prints it under --dry-run and makes it, at 0600, without.
    const located = locateRunManifest(gitCommonDir(context.seams, root), id, { dryRun: true });
    if (located.migratedFrom !== null) {
      context.io.err(`nen: read run manifest '${id}' in place at ${located.migratedFrom}; not moved to ${located.path} -- 'nen run verify --id ${id} --target ${target.slug}' moves it (--dry-run prints the move).`);
    }
    manifest = readRunManifest(located.readPath);
    if (manifest === null) {
      context.io.err(`nen: no run '${id}' at ${located.path} -- nothing to count from. A run nobody started is not a run with every slot free.`);
      return 1;
    }
  } catch (error) {
    context.io.err(`nen: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (manifest.repo.toLowerCase() !== target.slug.toLowerCase()) {
    throw new VerbUsageError(`--target ${target.slug} is not run '${id}''s repository ${manifest.repo}; its PR numbers name PRs there.`);
  }
  const built = await effortsFromRun(manifest, {
    localMerge: (branch, fork, integration) => readLocalMerge(context.seams, root, branch, fork, integration),
    readPr: (pr) => readLivePr(context.seams, target, pr),
    readiness: (pr, head) => readinessInProcess(target.slug, pr, root, head),
    marker: (branch, identity) => markerForBranch(context.seams, root, branch, identity),
    sixthStop: (identity, repairOnly) => readSixthStop(context.seams, root, identity, target.slug, repairOnly),
    promptGate: context.args.values["prompt-gate"],
    repoCode: repoCodeFor(root, manifest.repo),
  });
  return countAndReport(context, root, built.efforts, caps, built);
}

/**
 * `nen loop iterate` -- claim one iteration against the invocation's own cap.
 *
 * THE READ, THE DECISION AND THE WRITE ARE THREE STEPS, and the decision is the
 * one with no filesystem in it (./ledger.ts's `claimIteration`). That split is
 * what lets the branches that must never be reachable by accident -- raising a
 * cap mid-loop, re-entering a released loop -- be tested as data rather than as
 * a sequence of temp directories.
 */
function iterate(context: CommandContext): number {
  const id = requireValue(
    context.args,
    "id",
    "It is this loop's own label, and the name of the ledger that carries its count between invocations.",
  );
  const segment = loopIdSegment(id);
  if (segment === null) {
    throw new VerbUsageError(
      `--id '${id}' is not usable as a ledger name. It must be 1-100 characters of [A-Za-z0-9._-], start with a letter or digit, and contain no '..'. It is REFUSED rather than sanitised: two ids mangled to one segment would silently share a cap between two loops, which is the failure this verb exists to prevent.`,
    );
  }

  const line = requireValue(
    context.args,
    "line",
    "The invocation is restated on EVERY claim, not just the first, so nen can refuse a claim whose line differs from the running one -- a cap a caller can raise by re-typing it with a bigger N is not a cap.",
  );
  const parsed = parseIzanagiInvocation(line);
  if (!parsed.ok) {
    throw new VerbUsageError(
      `--line is not an izanagi invocation: ${parsed.error.message}${parsed.error.correctedLine === null ? "" : ` Try: '${parsed.error.correctedLine}'`}`,
    );
  }

  const release = context.args.values["release"] ?? null;
  if (release !== null && release.trim() === "") {
    throw new VerbUsageError(
      "--release takes the reason the loop ended -- the condition became true, a gate ended it, the caller abandoned it. An empty reason records that a loop stopped and not why, which is the half a later reader needs.",
    );
  }

  const root = resolveRepoRoot({ repoFlag: context.repoFlag });
  const home = resolveLoopHome(root, context.seams);
  const path = join(home.dir, `${segment}.json`);
  const marker = join(home.dir, `${segment}.opened`);
  const legacyPaths = legacyDirs(root, home, context.seams).map((dir): string => join(dir, `${segment}.json`));
  // ONE CLAIM AT A TIME (Feitan, delivery round on zheref/nen#498). The
  // ledger lives in the git common dir every worktree shares, so two claims
  // from two checkouts race on one file: locate -> claim -> write runs under
  // the shared ledger lock, and the ledger is written through a temp file and
  // a rename, so N parallel claims leave `iterations === N` (or are refused
  // past the cap) and a reader never sees a torn ledger.
  const { located, result } = withLedgerLock(
    path,
    () => {
      const found = locateLedger(context, legacyPaths, path, marker, id);
      const claimed = claimIteration(found.ledger, {
        id,
        line: line.trim(),
        task: parsed.value.task,
        condition: parsed.value.condition,
        cap: parsed.value.cap,
        now: context.seams.now().toISOString(),
        release: release === null ? null : release.trim(),
      });
      if (claimed.ok) {
        // THE MARKER FIRST, THEN THE LEDGER. A marker without a ledger is the
        // lost-ledger refusal, the safe direction; a ledger without a marker
        // would be a loop whose loss later reads as a fresh start.
        writeMarker(marker, claimed.ledger);
        writeLedgerAtomically(path, claimed.ledger);
      }
      return { located: found, result: claimed };
    },
    { waitMs: LOOP_LOCK_WAIT_MS, warn: (text: string): void => context.io.err(text) },
  );
  const existing = located.ledger;
  const migratedFrom = located.migratedFrom;

  if (!result.ok) {
    if (result.error.kind === "usage") throw new VerbUsageError(result.error.message);
    // THE CAP IS EXIT 1, NOT 2. It is an ANSWER about a loop that ran, not a
    // complaint about how the caller typed it: the invocation was well-formed
    // and nen did exactly what the caller asked, which was to stop here.
    for (const chunk of result.error.message.split("\n")) context.io.err(`nen: ${chunk}`);
    if (context.json) {
      context.io.out(
        JSON.stringify(
          {
            contract: existing?.contract ?? "nen.loop.iterate/v1",
            id,
            claimed: false,
            capReached: true,
            cap: existing?.cap ?? parsed.value.cap,
            iterations: existing?.iterations ?? 0,
            released: existing?.released ?? false,
            durable: home.durable,
            migratedFrom,
          },
          null,
          2,
        ),
      );
    }
    return 1;
  }

  const ledger = result.ledger;
  const lines = result.released
    ? [`released ${ledger.id} after ${ledger.iterations}/${ledger.cap} iteration(s): ${ledger.releaseReason ?? ""}`]
    : [
        `iteration ${ledger.iterations}/${ledger.cap} -- ${ledger.task} until ${ledger.condition}`,
        `  ${ledger.cap - ledger.iterations} remaining after this one; ledger ${path}`,
      ];
  emit(
    context.io,
    context.json,
    {
      contract: ledger.contract,
      id: ledger.id,
      claimed: !result.released,
      capReached: false,
      task: ledger.task,
      condition: ledger.condition,
      cap: ledger.cap,
      iterations: ledger.iterations,
      remaining: ledger.cap - ledger.iterations,
      released: ledger.released,
      releaseReason: ledger.releaseReason,
      startedAt: ledger.startedAt,
      lastAt: ledger.lastAt,
      path,
      durable: home.durable,
      marker,
      migratedFrom,
    },
    lines,
  );
  return 0;
}

/**
 * The ledger at `path`, or null when there is none.
 *
 * AN UNREADABLE OR UNRECOGNISED LEDGER IS A REFUSAL, never a fresh start. A
 * loop whose count nen cannot read is a loop with an unknown number of writes
 * behind it, and beginning again from 1 would hand out a whole cap's worth more.
 */
function readLedger(path: string): LoopLedger | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // ONLY "IT IS NOT THERE" MEANS "NO LEDGER" (Copilot, PR #185). A blanket
    // catch read EACCES, EPERM, EISDIR and every transient IO failure as "this
    // loop has not begun", which restarts the count -- handing out a whole
    // fresh cap on exactly the machine that could not read how much of the old
    // one was spent. That is the one direction this verb must never fail in,
    // and it flatly contradicted the paragraph above it.
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      throw new VerbUsageError(
        `the ledger at ${path} could not be read (${code ?? String(error)}). Refusing rather than treating it as a loop that never began: a fresh start here would hand out a whole cap's worth of iterations on the one machine that cannot tell how much of the old cap was already spent.`,
      );
    }
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new VerbUsageError(
      `the ledger at ${path} is not readable JSON (${error instanceof Error ? error.message : String(error)}). Refusing rather than starting the count again: a loop whose count nen cannot read has an unknown number of writes behind it, and beginning at 1 would hand out a whole cap's worth more. Read it, then delete it if the loop is genuinely finished.`,
    );
  }
  const ledger = parseLedger(value);
  if (ledger === null) {
    throw new VerbUsageError(
      `the file at ${path} is not a '${"nen.loop.iterate/v1"}' ledger. Refusing rather than overwriting it: something else owns that path, or it was written by a build with a different ledger shape.`,
    );
  }
  return ledger;
}

interface Located {
  readonly ledger: LoopLedger | null;
  /** The worktree-local path the ledger was moved from on this read, or null. */
  readonly migratedFrom: string | null;
}

/**
 * Find the ledger for one id, applying the migration and the lost-ledger rule.
 *
 * In order: a ledger in the durable home AND at any old worktree-local path,
 * or at more than one old path, is refused (nen never picks which count is
 * true); a ledger at exactly one old path -- under --repo or under any other
 * checkout of the repository -- is moved to the durable home once and
 * reported; a ledger at neither, beside an existing `.opened` marker, is LOST
 * and refused; a ledger at neither with no marker is a loop that never began.
 */
function locateLedger(
  context: CommandContext,
  legacyPaths: readonly string[],
  path: string,
  marker: string,
  id: string,
): Located {
  const here = present(path, "ledger");
  const legacy = legacyPaths.filter((candidate): boolean => candidate !== path && present(candidate, "ledger"));
  if ((here && legacy.length > 0) || legacy.length > 1) {
    const homes = [...(here ? [path] : []), ...legacy];
    throw new VerbUsageError(
      `loop '${id}' has a ledger in ${homes.length} homes at once:\n${homes.map((home): string => `  ${home}`).join("\n")}\nRefusing rather than choosing which count is true. Keep the one that carries the loop's real count, delete the others, and claim again.`,
    );
  }
  const legacyPath = legacy[0];
  if (legacyPath !== undefined) {
    // Read (and so validate) BEFORE moving: an unrecognised file at the old
    // path is refused where it stands, never carried into the durable home.
    const moved = readLedger(legacyPath);
    if (moved === null) {
      throw new VerbUsageError(`the loop ledger at ${legacyPath} vanished while it was being read for migration. Refusing rather than counting from nothing; claim again.`);
    }
    // The marker goes down WITH the move, not on the next successful claim: a
    // migrated loop already at its cap is refused before any claim writes one,
    // and its later loss must still read as lost rather than as a fresh loop.
    writeMarker(marker, moved);
    moveLedger(legacyPath, path, moved);
    context.io.err(`nen: migrated loop ledger '${id}' from ${legacyPath} to ${path} (the durable git-common-dir home; this happens once).`);
    return { ledger: moved, migratedFrom: legacyPath };
  }
  // A ledger that vanished between the lstat above and the read is absent,
  // and goes through the lost-ledger rule like any other absence.
  const ledger = here ? readLedger(path) : null;
  if (ledger === null) {
    if (present(marker, "loop marker")) {
      throw new VerbUsageError(
        `ledger lost: loop '${id}' was opened under this repository (${marker}) but its ledger at ${path} is gone. Refusing rather than starting at iteration 1: the iterations it spent are unknown, and a fresh count would hand out a whole cap's worth more. Restore the ledger, or end the loop by hand and begin a new one under its own --id.`,
      );
    }
    return { ledger: null, migratedFrom: null };
  }
  return { ledger, migratedFrom: null };
}

function moveLedger(from: string, to: string, ledger: LoopLedger): void {
  try {
    mkdirSync(dirname(to), { recursive: true });
    try {
      renameSync(from, to);
    } catch (error) {
      // A worktree on another filesystem from its git directory cannot rename
      // across; copy then remove, in that order, so a failure leaves a copy.
      if ((error as NodeJS.ErrnoException | null)?.code !== "EXDEV") throw error;
      writeLedgerAtomically(to, ledger);
      unlinkSync(from);
    }
  } catch (error) {
    throw new VerbUsageError(
      `the loop ledger at ${from} could not be moved to its durable home ${to} (${(error as NodeJS.ErrnoException | null)?.code ?? String(error)}). Refusing rather than counting from either copy: check both paths, keep the one with the loop's real count, and claim again.`,
    );
  }
}

function writeMarker(path: string, ledger: LoopLedger): void {
  mkdirSync(dirname(path), { recursive: true });
  // Written once: an existing marker already says what it needs to.
  try {
    writeFileSync(path, `${ledger.id} opened ${ledger.startedAt}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") throw error;
  }
}

/** How long a claim waits for another claim on the same loop before refusing. */
const LOOP_LOCK_WAIT_MS = 10_000;
