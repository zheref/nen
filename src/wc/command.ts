// src/wc/command.ts -- `nen wc classify` (tensho §2's working-copy table),
// `nen wc squash` (aka's residue: fold a branch's commits into one before it
// is pushed), and -- zheref/nen#227 -- `nen wc catch-up` (./catchup.ts) and
// `nen wc publish` (./publish.ts), so no skill hand-rolls a rebase or a push;
// and -- zheref/nen#241 -- `nen wc worktrees` and `nen wc swap` (./swap.ts),
// so no skill hand-rolls a worktree swap with raw checkout and stash; and --
// zheref/nen#299 -- `nen wc worktree` (./worktree.ts), one detached worktree at
// a fixed path with the core-to-worktree copy; and -- zheref/nen#551 -- `nen
// wc ahead` (./ahead.ts), the commits and diff stat beyond a named reviewed head.

import { stage } from "./stage.js";
import { AHEAD_EXIT, aheadGitArgv, aheadGitEnv, gitFloorRefusal, readAhead, refuseOptionRef, renderAhead } from "./ahead.js";
import { runPrune } from "./prune.js";
import { ancestryReader, computeOverlap, readEffortFiles, renderOverlap, withDeclared } from "./overlap.js";
import { assertRepoRoot } from "../repo/root.js";
import {
  emit,
  requireRepoFlag,
  requireSubcommand,
  refuseExtraPositionals,
  requireValue,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { readTextFile, splitList } from "../cli/inputs.js";
import { GIT } from "../seam/exec.js";
import { plainLine } from "../cli/plain.js";
import { SchemaError } from "../schema/errors.js";
import { loadWorkflow, trailerAdmitted, trailerRefusal, WORKFLOW_FILE, type LoadedWorkflow } from "../schema/workflow.js";
import { addedNote, admittedAdditions, injectedMessage, readBack, sentTrailers } from "../commit/readback.js";
import {
  collectStripSidecar,
  COMPOSED_KEYS_ENV,
  composedKeysEnv,
  STRIP_RUN_ENV,
  confirmStripped,
  discardStripSidecar,
  prepareStripSidecar,
  stripFailureHint,
  strippedMessage,
  STRIPPED_EXIT,
  writtenExit,
} from "../commit/strip.js";
import { CATCH_UP_CONTRACT, catchUp, renderConflicts, type RequestedStrategy } from "./catchup.js";
import { renderCommand } from "./mechanical.js";
import { EXIT_ALL_MECHANICAL, loadMechanical, renderClassification } from "./mechanical.js";
import { classifyWorkingCopy, readWorkingCopyState } from "./classify.js";
import { messageFileRefusals } from "./messagefile.js";
import { looksLikeRefspecOrForce, PUBLISH_CONTRACT, publish } from "./publish.js";
import { baseNameRefusal, performSquash, planSquash, type FoldedCommit, type SquashBase } from "./squash.js";
import {
  listWorktrees,
  PARK_REF,
  STATE_FILE,
  swap,
  SWAP_CONTRACT,
  SwapRefusal,
  swapReturn,
  swapStatus,
  WORKTREES_CONTRACT,
  type SwapOutcome,
} from "./swap.js";
import { copyPathRefusal, foldName, KEY_FILE, manageWorktree, MANIFEST_CONTRACT, MANIFEST_FILE, nameRefusal, WORKTREE_CONTRACT, WORKTREES_DIR } from "./worktree.js";
import { runMerge } from "./merge.js";

const SQUASH_CONTRACT = "nen.wc.squash/v1";

const USAGE = `nen wc stage --repo <path> [--dry-run] [--json] -- <paths...>
  Stage literal repository-relative paths, including tracked deletions. Absent
  untracked paths are reported as skipped and do not abort other staging; a
  gitignored path is refused at exit 2 before anything is staged. Exit 0
  staged, 3 nothing-to-stage (every path absent and untracked), 2 usage, 1 a
  git failure. --json: nen.wc.stage/v1 {verdict, paths, skipped}. To stage
  the whole triaged tree instead, see 'nen stage list'.

nen wc ahead --repo <path> --of <reviewed-head> [--head <ref>] [--json]
  How far a branch has moved beyond a NAMED reviewed head, read from the
  clone with no fetch: --of resolved to its full commit id, --head (default
  HEAD) likewise, then 'git merge-base --is-ancestor', 'git rev-list --count
  <of>..<head>' and 'git diff --numstat <of> <head>'. Verdict: ahead <n>
  (n > 0 commits beyond the reviewed head, with the diff stat) | even (the
  reviewed head IS the head: nothing new to review) | diverged (the reviewed
  head is not an ancestor -- a force-push, a rebase, a reset; never a count)
  | unreadable (the clone does not hold one of the refs as a commit, or git
  could not answer, an ambiguous short id, or a SHALLOW clone saying "not an
  ancestor"; never zero, never "nothing new"). Every git call runs with
  --no-lazy-fetch and GIT_NO_LAZY_FETCH=1, and the ambient GIT_DIR/
  GIT_WORK_TREE/... scrubbed, so --repo is the repository read and a partial
  clone never fetches. Needs git >= 2.45: an older git refuses
  --no-lazy-fetch and the verdict is unreadable, naming the floor. A PARTIAL
  clone missing the blobs the line counts need keeps its count and file
  count, with insertions/deletions null and reason saying why; any other
  numstat failure is unreadable. Only 'even' means nothing
  new: diverged and unreadable need their own branch in the caller (a
  rebased branch with new content is real change). An 'ahead' with files 0
  is commits whose net tree change is empty; whether that is reviewable is
  the caller's judgement. Writes nothing.
  --json: { verdict, of, reviewedHead, head, headSha, ahead, files,
  insertions, deletions, reason }; reviewedHead/headSha are full ids or null
  when unresolved; ahead/files/insertions/deletions are null unless ahead or
  even; reason says why there is no count, or why an ahead's line counts
  are null. Exit 0 ahead, 3 even, 1 diverged,
  2 unreadable (the verdict still printed) or usage (--of missing, a ref
  starting with '-', --repo not a git checkout, another verb's flag).

nen wc overlap --efforts <a,b,...> --repo <path> [--base <ref>] [--always-overlaps <paths>] [--declared <file>] [--json]
  File disjointness of parallel efforts, computed: each effort's changed paths
  are 'git diff --name-only <base>...<effort>' (the merge-base diff), --base
  defaulting to origin/<nen/workflow.json branch.base>. nen/workflow.json's
  alwaysOverlaps list, plus --always-overlaps (comma-separated; an entry ending
  in '/' is a directory prefix), names paths every delivery touches sooner or
  later -- a manifest version, the CHANGELOG, generated mirrors -- each counted
  as touched by EVERY effort. --declared names a JSON object of effort ->
  paths it declares before authoring; they stand in for a diff that cannot be
  read yet and are added to one that can. Verdict: disjoint | stack(<a> <- <b>
  ...) when any path is shared, in the chain git holds when the branches
  contain one another (order: chain), else in the --efforts order (order:
  given) | unknown (an effort with neither a readable diff nor declared paths
  -- never read as "touches nothing"). Exit 0 disjoint, 1 stack or unknown.

nen wc prune --repo <path> --plan <file> [--dry-run | --run] [--json]
  An explicit JSON array, processed in order. Default: dry run, no fetch,
  deletion, global prune or GC. --run acts ONLY on listed targets.
  Items: worktree{path,base}, local-branch{ref,base},
  remote-branch{remote,ref,base}, remote-ref{remote,ref,base}, host-link{path},
  each with its named kind field. Refs and bases are full refs/heads/... or
  refs/remotes/...; remote-ref means a stale LOCAL tracking ref, never HEAD.
  Bases must already be available locally; fetch missing objects separately.
  Relative plan/worktree/link paths resolve against --repo. Host links are
  readlink-only, never removed. Current/primary, locked, dirty (ignored too),
  unmerged and protected-base resources refuse at exit 2. Never force-remove
  a worktree or branch. Worktree, local-branch and tracking-ref removals are unsupported:
  preview and --run both refuse existing targets (absent refs report missing),
  retaining directories, registrations, refs and branch configuration. No writer-quiescence or checkout-serialization
  boundary is available; a snapshot or reversible move is not that guarantee.
  Remote branch deletion freezes one configured endpoint and supported auth/
  transport settings in memory; relative filesystem URLs become absolute.
  Observation and leased deletion use an isolated bare context with no live
  remotes, URL rewrites or includes. Helpers/tilde paths/embedded URL credentials refuse; filesystem,
  file, HTTP(S), SSH and Git URLs are supported. No auth secrets are copied
  into scratch files. Other Git settings are not inherited by transport.
  A moved tip fails its exact observed OID lease. A remote-ref names its
  configured remote and validates fetch mappings, but existing refs refuse:
  no fetch-authority serialization boundary exists. Duplicate destructive
  targets refuse the whole plan before writes; previews never promise an
  unsupported removal.
  --json: nen.wc.prune/v1 with dryRun, items (one status/message per item),
  measuredBytes and freedBytes (logical file bytes), bytesBasis, and
  physicalFreedBytes:null. Supported ref removals reclaim zero measured file
  bytes; uncertain writes report null. Unsupported local removals report zero
  freedBytes and null measuredBytes. No physical-capacity claim or object GC.
  Ref removals and previews report zero; an uncertain write reports null.
  Exit 0: successful/missing/preview; 2: refusal; 1: any failed operation.

nen wc classify -- where the current working copy sits, tensho's own table.
nen wc squash -- fold every commit on this branch since --onto into ONE.
nen wc catch-up -- bring this branch up to date with its base; stop on a conflict.
nen wc publish -- push this branch, under its own name, to its upstream's remote; never a force, never the trunk.
nen wc worktrees -- every checkout of this project: branch, dirt, distance, last commit.
nen wc swap -- bring a worktree's committed tree into the core checkout, and put core back.
nen wc worktree -- one detached worktree at a fixed path, at origin/<base>'s tip; files copied in from core.
nen wc merge -- merge a local feature branch into a named local integration branch with --no-ff.

merge:
  nen wc merge --repo <path> --into <branch> [--from <branch>] [--allow-main] [--dry-run] [--json]

  --into         the local integration branch that receives the merge.
  --from         the feature/effort branch to merge; default HEAD's branch.
  --allow-main   permit merging into the trunk (branch.base, default main).
                 Valid only when lifecycle.mode is mvp-local. mvp-vibe and
                 production refuse the flag. Without it, merging into the
                 trunk is refused at exit 2.
  --dry-run      print the checkout and merge lines; run neither.
  --json         nen.wc.merge/v1 { contract, verdict, into, from, trunk,
                 dryRun, sha, reason }.

Mechanism: refuse a dirty tree, refuse --allow-main unless lifecycle.mode
is mvp-local, refuse the trunk unless --allow-main, then
'git checkout <into>' and 'git merge --no-ff --no-edit <from>'. A conflict
stops with the merge in progress. Exit 0 merged/planned, 1 conflict or git
failure, 2 usage or a refused trunk/dirty tree.

classify:
  nen wc classify --repo <path> [--base main]

  --base   the PR's target base -- default 'main'. This is where the checkout
           would be cut from, and what a dirty trunk must move off of.

Reports one of: must-move (on the trunk, dirty), on-branch-dirty (on a branch
with uncommitted work -- whether it is the SAME effort as the branch's
existing commits is a judgement this verb hands you evidence for, never
decides), on-branch-clean (nothing to commit). Exits 0 for any of those three
-- this is a report, not a guard. A git command that FAILS (a --base that
does not resolve, an unreadable status) is never folded into one of the three
cases as an empty/zero reading; it is reported as an error on stderr and
exits non-zero instead, in both plain and --json invocations.

A DETACHED HEAD IS CLASSIFIED LIKE ANY OTHER WORKING COPY, not refused: the
classification is decided by trunk-or-not and dirty-or-not, and a detached
HEAD answers both (it is standing on no branch, so it is never the trunk).
'branch' is then null in --json and the text output reads
'branch: (detached HEAD at <short sha>)'. A worktree added with --detach, a
bisect and a rebase step are all ordinary working copies. The one refusal
left is a HEAD that names no branch AND resolves to no commit -- a repository
with no commits yet, where there is nothing to classify.

squash:
  nen wc squash --repo <path> --onto <ref> --message-file <file>
               [--base <branch>] [--dry-run] [--json]

  --onto           the ref this branch is built on top of (e.g. 'main' or
                    'origin/main'). Every commit 'git merge-base <onto> HEAD'
                    finds between there and HEAD is folded; --onto must be an
                    ancestor of HEAD.
  --base           the base branch whose published commits are never folded
                    -- default ${WORKFLOW_FILE}'s branch.base ('main' when
                    the file is absent). Must be the SHORT branch name
                    'git check-ref-format --branch' returns unchanged -- not
                    'refs/heads/main', not '@{-1}' -- because the guard builds
                    'origin/<base>' and '<base>' from it (exit 2 for --base;
                    exit 1 for a policy value, naming the file). Checked
                    against whichever of the two resolve, with no fetch.
  --message-file    a file holding the new commit's whole message, validated
                    to the SAME shape 'nen commit format' enforces: a
                    Conventional Commits header (<=72 characters, no trailing
                    punctuation), and trailers as 'Key: value' lines in the
                    message's final paragraph. An attribution trailer this
                    repository's ${WORKFLOW_FILE} does not admit is refused,
                    exactly as 'nen commit format' refuses one typed on the
                    command line. When commits.allowedAttributionTrailers
                    lists agent keys, the message must carry at least one
                    of them (case-insensitive); missing it is exit 2 before
                    reset or commit, naming the keys and policy source.
  --dry-run         print the commits that would fold and the message; spawns
                    neither 'git reset' nor 'git commit'.

REFUSES, every one of them BEFORE a single write, all at exit 2: a dirty
working tree (every uncommitted/untracked path named); --onto not an
ancestor of HEAD (what 'git merge-base' found instead, quoted); any commit in
the range already reachable from this branch's upstream (@{upstream},
fetched first through the seam) -- squashing published history is refused
outright; any commit in the range already on the BASE ('origin/<base>' or
'<base>') -- what a catch-up merge of the base brings in, every one named
with the ref it is on (zheref/nen#251); refused rather than excluded, because
a fold that skipped them would still flatten the merge; a --message-file that
fails the shape above (every reason named). --dry-run reaches the same
verdict the real call would. No commits to fold is NOT a refusal: exit 0,
one line (it says the base check was NOT performed), nothing moves. One
unpublished commit is rewritten with the supplied message under the same
publication and agent-trailer guards.

MECHANISM: 'git reset --soft <merge-base>' then 'git commit -F
<message-file>' (with --allow-empty when exactly one commit is reworded, so
an empty commit is reworded rather than dropped, and with that commit's
author and author date kept through GIT_AUTHOR_NAME/EMAIL/DATE), both through the seam, in
that order, only once every refusal above has passed. Never touches a remote except the read-only fetch
the upstream check above makes, never pushes, never force-anything.

THEN THE FOLDED COMMIT IS READ BACK (zheref/nen#273), exactly as 'nen
commit write' reads its own: the message file through 'git interpret-trailers
--parse --unfold --no-divider' before the reset, the folded commit through 'git cat-file
commit <sha>' and the same parser after. An added key the policy refuses, or
one ending in -by or -with that commits.allowedAttributionTrailers does not
admit (with no ${WORKFLOW_FILE} too), and a refused key the message itself
carried, are INJECTED -- exit 3, every key named with its source and rule, the
commit LEFT IN PLACE, never amended ('git -C <repo> reset --soft ORIG_HEAD' restores the
unsquashed commits). An added key nothing refuses is a 'note:' line, exit
unchanged. ${WORKFLOW_FILE} is therefore loaded ONCE, before the message is
judged and before anything moves, on every squash: a malformed one is exit 1
even with --base and no trailer.

A HOOK-INJECTED KEY IS STRIPPED ONLY WHERE THE REPOSITORY OPTS IN
(zheref/nen#594), exactly as 'nen commit write' does: the fold's 'git commit'
runs with ${COMPOSED_KEYS_ENV} set to the message file's keys and
${STRIP_RUN_ENV} to a fresh run id, and a commit-msg hook regenerated from a
non-empty commits.stripInjected removes a listed key a hook added from the
trailer block, naming it in <git dir>/nen-stripped-trailers.<run id>; this
verb reads and deletes its own run's file after the fold, and reports a key
the fold really lacks as stripped. Neither variable is ever exported by
hand. Without
the opt-in a hook-injected refused key is a refusal with no sanctioned way
around it. The strip never removes a key the message carried, never admits
a refused key, never amends.

Exits: 0 squashed, dry run, or nothing to squash; 1 a git failure or a
policy nen cannot read; 2 every refusal above; 3 squashed, and a hook
injected a refused trailer; 4 squashed, and the commit-msg hook stripped a
hook-injected key (3 wins over 4, 4 over 0). 4 is a COMMITTED outcome, as 0
and 3 are: never retry it.

--json's contract is '${SQUASH_CONTRACT}': { contract, onto, mergeBase,
folded: [sha, ...], newSha, dryRun, base, baseRefs: [ref, ...], injected:
[key, ...], stripped: [key, ...] }. folded is oldest-first; newSha is null
for a dry run and for 'nothing to squash'; injected and stripped are null
whenever nothing was written (not checked, never []).
baseRefs are the refs the base check ran against; EMPTY means the check was
NOT performed (neither ref resolves, or nothing to squash), never that it
passed. Text output is one line per folded commit (sha and subject), a line
naming the base check, then the new commit -- or, for a dry run, the message
that would have been committed.

catch-up:
  nen wc catch-up --repo <path> --base <ref> [--strategy rebase|merge|auto]
                  [--trailer "Key: alias"] [--abort] [--dry-run] [--json]

  --base <ref>      the base branch: validated by 'git check-ref-format
                    --branch' and refused at exit 2 when git rejects it or it
                    is shaped like an option, a refspec or a force -- before
                    any fetch, --dry-run included; then fetched with the
                    refspec in full ('refs/heads/<ref>:refs/remotes/origin/<ref>').
  --strategy        rebase, merge, or auto (default). auto REBASES when no
                    commit of this branch is on its @{upstream} -- the same
                    detection 'wc squash' uses -- and MERGES otherwise,
                    because a rebase rewrites what somebody else may hold.
  --trailer         explicit agent identity, 'Key: alias'; required for a
                    merge and its continuation, not for rebase or abort. The
                    key must be one commits.allowedAttributionTrailers admits
                    and the policy does not refuse (trailerAdmitted and
                    trailerRefusal, the checks the commit read-back
                    behind commit write and wc squash uses); with no nen/workflow.json, an explicit
                    Key-Agent. The merge commit reads 'Merge origin/<base>'
                    with the trailer below it.
  --abort           back out an in-progress rebase or merge ('git rebase
                    --abort' / 'git merge --abort') and stop; refused when
                    none is in progress.
  --dry-run         print the strategy and the git line; run neither.

Refuses a dirty tree at exit 2. Already up to date is exit 0 and noOp:
true. ON A CONFLICT nen picks no side: the tree is left exactly as git left
it, every conflicted path is reported with OUR side (always this branch's,
whichever index stage holds it -- 2 on a merge, 3 on a rebase) and THEIR
side (always the base's), capped, '(binary, N bytes)' for a blob with a
NUL, and the abort line is printed, at exit 1 (3 when every path is
mechanical -- see CONFLICT CLASSES below).
RESUMING is the same command on the same tree: once the resolutions are
staged, re-run 'nen wc catch-up' with the same --base, --strategy and merge
--trailer, and it
finds the rebase or merge in progress (git rebase --show-current-patch /
MERGE_HEAD) and
continues it -- 'git rebase --continue' under GIT_EDITOR=true, or 'git -c
trailer.ifexists=replace commit --cleanup=strip --no-edit --trailer <Key:
alias>' (git's '# Conflicts:' comment lines dropped, and a same-key trailer
the paused merge carried replaced, so exactly one identity remains) --
reporting resumed: true; unmerged paths or leftover
conflict markers still staged are reported as conflicted[] again at exit 1
and nothing is continued over them. Only a rebase stopped ON A PATCH is
continued: one paused at a 'break' or a failed 'exec' line is refused at
exit 2 naming 'git rebase --continue' / '--abort', and only --abort acts on
it; a probe git does not answer is refused at exit 2 too.

CONFLICT CLASSES (zheref/nen#326). On a stop, every conflicted path is
classed manifest, changelog, mirror or other by nen/contract.json's
'mechanical' block -- read from the working tree, and only when something
conflicted:

  "mechanical": {
    "manifests": ["package.json", ".claude-plugin/plugin.json"],
    "changelog": ["CHANGELOG.md"],
    "mirrors": [{ "paths": ["surfaces/codex/**"],
                  "regenerate": ["nen", "surface", "mirror", "generate", ...] }]
  }

Globs take '*', '**' and '?'; a path two globs match is the first class's
(manifest, changelog, then each mirror in order). A mirror glob covering the
whole tree (any glob of only '*' and '/': '*', '**', '***', '*/**')
and any glob reaching nen/contract.json itself are
refused when the file is read. A DELETE/MODIFY conflict (one side's stage
missing) on a manifest or changelog is 'other': whether the file should
exist is a judgement. A mirror's deletion stays a mirror's.

The text output counts each class and lists, per class, the paths and the
commands a caller runs, from the working tree's root ('run from <root>';
every git step also carries 'git -C <root>', and the declared regenerate
argv runs from there too). Every path is a literal, root-anchored pathspec
(':(top,literal)<path>'), so 'x*.md' never reaches 'xa.md'. 'git add' for a
manifest (the version is a release decision nen does not make) and the
changelog (both sides kept); for a mirror, the base's side checked out
('--theirs' on a merge, '--ours' on a rebase; for a path already staged with
a leftover marker, 'MERGE_HEAD' on a merge and 'HEAD' on a rebase) or 'git
rm' where the base deleted it, the declared 'regenerate' argv exactly as
declared, then 'git add -A' over the mirror's globs. A token with a tab or
newline is shown in $'...' form rather than dropped. NONE OF IT IS RUN: nen
still picks no side and resolves nothing.

When EVERY conflicted path is in the declared set the stop exits 3 instead
of 1. EXIT 1 NO LONGER COVERS EVERY CONFLICT: a caller that treats 1 as
"conflict" must also treat 3 as one. One 'other' path, no 'mechanical'
block, or a contract nen cannot read is the ordinary exit 1 with every path
reported as before. Resuming is unchanged: stage the resolutions and re-run
the same command; it continues the rebase or merge and pushes nothing.

Exits: 0 caught up, resumed, aborted, dry run or noOp; 1 a conflict with
any 'other' path, or a git failure; 2 every refusal above; 3 a conflict
whose every path is mechanical -- still a conflict, nothing continued.

--json's contract is '${CATCH_UP_CONTRACT}': { contract, base, strategy
(the one that ran), before, after (null on a dry run or a conflict),
behindBefore, aheadBefore, noOp, conflicted: [{ path, class, ours, theirs }],
resumed, aborted, dryRun, declaration (not-read | absent | declared |
unreadable), declarationError, classes: { manifest, changelog, mirror,
other }, mechanical, resolve: [{ class, globs, paths, cwd, note, steps:
[argv, ...] }], cwd (the working tree's root) }.

publish:
  nen wc publish --repo <path> [--set-upstream] [--remote <name>] [--dry-run]
                 [--json]

  --set-upstream    explicitly retarget tracking to <remote>/<branch>
                    afterwards -- REPLACING an upstream of another name
                    (the only way past the refusal below), or one on
                    another remote than --remote names.
  --remote <name>   where a branch with NO upstream goes (default origin),
                    and where --set-upstream takes a branch whose upstream
                    it replaces (default origin when this repository has
                    one, else the upstream's remote). Must be a remote 'git
                    remote' lists. Without --set-upstream it is refused when
                    a same-name upstream names another remote, and the
                    refusal names '--set-upstream --remote <name>'.
  --dry-run         print the push line; push nothing.

Pushes the CURRENT branch, UNDER ITS OWN NAME: 'git push [-u] <remote> --
refs/heads/<branch>:refs/heads/<branch>', the refspec in full so no branch
NAME can change what the push does. The destination is ALWAYS the branch's
own name (zheref/nen#271): an upstream that names ANOTHER branch -- a
stacked branch tracking its base, a branch cut from origin/main that still
tracks it -- is a fact to report, never a place to push. Without
--set-upstream it is refused at exit 2 before any fetch, naming the branch,
the upstream and the route; with --set-upstream the push goes to
<remote>/<branch>, its fast-forward judged against that ref when the remote
has it, and -u replaces the upstream (retargetedUpstream: true).

When no upstream is configured, the first push sets tracking automatically.
Without --remote, a branch.<b>.pushRemote or branch.<b>.remote naming another
remote than origin is refused at exit 2: pass --remote <name> to choose.
Both keys are read; remote.pushDefault is not, because the push always
names its remote. A configured upstream still counts after its
remote-tracking ref is pruned.
A same-name upstream whose branch the remote no longer has is pushed back
there with its tracking kept (ahead: null); an upstream of another name is
replaced only by explicit --set-upstream.

The remote, in this order: no upstream -- --remote, else origin; a
same-name upstream kept -- the upstream's remote; --set-upstream replacing
the upstream -- --remote, else origin when it exists, else the upstream's
remote (a branch cut from upstream/main in a fork goes to origin, the fork).
An upstream that is gone from its remote ('couldn't find remote ref') is
ahead: null and said so, not a failure; any other fetch failure is exit 1.

Refused at exit 2 as well: a detached HEAD; the trunk
(${WORKFLOW_FILE}'s branch.base, and main/master regardless, compared with
a leading '+' and 'refs/heads/' taken off); a branch name 'git
check-ref-format --branch' rejects, or one shaped like a refspec or a
force even where git accepts it ('+main' is a branch git will hold and a
force push once it sits in an argv); any argument that looks like a
refspec or a force (a positional, '+', ':', --force); a --remote this
repository does not have, or one that contradicts a same-name upstream
without --set-upstream; a first publish without --remote whose
branch.<b>.pushRemote or branch.<b>.remote names another remote; and
configured tracking git cannot resolve (branch.<b>.merge set but no
upstream), named by its cause -- branch.<b>.remote unset, or a fetch
mapping that no longer covers the branch. A git that rejects '--end-of-options' on the
fetch (older than 2.24) is refused at exit 2 naming its version -- the
guard is never dropped. When the ref the push moves exists and the local
branch is not a fast-forward of it the push would need a force, and this
verb never forces: needsForce: true, nothing pushed, nothing retracked,
exit 1.

Every git call drops GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR,
GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT and GIT_CONFIG_KEY_<n>/VALUE_<n>
(among others -- USAGE lists them; GIT_CONFIG_GLOBAL/SYSTEM/NOSYSTEM pass
through) and sets GIT_TERMINAL_PROMPT=0: an HTTPS remote with no credential
helper fails at exit 1 instead of prompting.

--json's contract is '${PUBLISH_CONTRACT}': { contract, branch, remote,
destination, upstreamBefore, ahead, needsForce, pushed, dryRun,
retargetedUpstream } -- destination is always branch; retargetedUpstream
is true only when --set-upstream replaced the upstream with
<remote>/<branch> (on --dry-run, would).

worktrees:
  nen wc worktrees --repo <path> [--base main] [--json]

  --repo    ANY checkout of the project -- core or one of its worktrees; the
            core checkout is resolved through 'git rev-parse --git-common-dir'.
  --base    the branch the distance column is measured against, as
            origin/<base> -- default 'main'.

One row per worktree, core first (a prunable one is skipped): a 'core' / 'in'
mark (in = the worktree core is currently holding), the branch or
'(detached)', the uncommitted-path count (untracked included), +ahead/-behind
against origin/<base> ('?' when that range does not resolve), the short HEAD,
the last commit's subject and age, and the path. Read-only; exit 0.

--json's contract is '${WORKTREES_CONTRACT}': { contract, core, base, swap
(the swap record, or null), worktrees: [{ path, mark, branch, head, dirty,
ahead, behind, lastSubject, lastAge }] }.

swap:
  nen wc swap <worktree path | branch | worktree dir name> --repo <path>
              [--take] [--json]
  nen wc swap --return --repo <path> [--json]
  nen wc swap --status --repo <path> [--json]

  <target>   a worktree's path (a relative one resolves against --repo), its
             branch, or its directory name; a name matching two worktrees is
             refused -- pass the path.
  --take     move the BRANCH, not just the commit: the worktree is detached at
             the same commit and core checks the branch out, so a commit made in
             core lands on it. Without it (VIEW, the default) core checks out
             the worktree's HEAD DETACHED and the worktree keeps its branch.
  --return   put core back on its home branch (or detached home commit) and
             restore its parked work; after a take, hand the branch back.
  --status   print the recorded swap, or 'no swap active'.

ONLY COMMITTED WORK TRAVELS: a target worktree with uncommitted changes is
refused. A swap while one is active keeps the FIRST home and picks up the
target's newer commits. A dirty core VIEWING the same commit as the target is
promoted to a take IN PLACE by '<target> --take', its edits kept.

CORE'S OWN WORK IS PARKED, NEVER STASHED -- the stash stack is shared by every
worktree and every session. Uncommitted work in core (untracked included,
ignored never) is written through a temporary index into a commit pinned at
${PARK_REF}, and only then is core cleared ('reset --hard' + 'clean -fd',
never -x). --return restores modified, new and deleted paths exactly, nothing
staged, and drops the ref. The swap record is <common git dir>/${STATE_FILE},
never in the tree. After a swap, any changed project.pbxproj,
Package.resolved, Podfile.lock or Cartfile.resolved is named: the IDE may ask
to reload or re-resolve packages.

EXIT CODES: 0 done. 2 refused before anything moved -- an unknown or
ambiguous target, core itself, no swap to return from, --take on a detached
worktree, a bad argument, not a checkout, ${PARK_REF} still pinned by an
interrupted swap with no swap recorded, or another swap holding the lock
(<common git dir>/${STATE_FILE}.lock). 3 a tree is dirty -- the target on a
swap, core on --return or a re-swap, or a submodule dirty inside core (a park
holds the superproject only) -- every path listed on stderr (and in
'dirty' under --json); nothing moved, and nothing is committed, discarded or
stashed on anyone's behalf. 1 a git step failed part-way; the message says
where, and the parked commit is still pinned.

--json's contract is '${SWAP_CONTRACT}': { contract, action (swap | promote |
return | status), core, coreBranch, head, active, target, branch, mode (view |
take), home, homeSha, parked, reloadHints: [path, ...], dirty ({ checkout,
paths } on exit 3, else null) }. After --return, active is false and the
other fields describe the swap that was undone.

worktree:
  nen wc worktree --repo <path> --name <name> (--base <branch> | --pr <n> --head <sha>)
                  [--copy-from-core <path>]... [--dry-run] [--json]

  --repo            ANY checkout of the project; core (the checkout whose .git
                    is the common git directory) is resolved through 'git
                    rev-parse --git-common-dir'.
  --name            one plain path segment; the worktree is
                    $HOME/.nen/worktrees/<repo-key>/<name>, outside the
                    repository so IDEs recognise it as a git checkout. An
                    already-created <core>/${WORKTREES_DIR}/<name> is kept.
                    No trailing '.', no ':', no
                    '~<digit>', no reserved device name (CON, PRN, AUX, NUL,
                    COM1-9, LPT1-9, with or without an extension).
  --base            the branch whose fetched tip the worktree stands at, as
                    origin/<base>: a short name 'git check-ref-format
                    --branch' returns unchanged, never shaped like an option,
                    a refspec or a force.
  --pr / --head     fetch refs/pull/<n>/head from origin and require that it
                    matches the full lowercase 40-character pinned commit.
                    Mutually exclusive with --base. Metadata (open/closed,
                    trust and forks) is the caller's responsibility.
                    A unique scratch ref isolates the fetch from FETCH_HEAD;
                    it is removed before any worktree move or copy.
  --copy-from-core  a repo-relative path copied FROM CORE into the worktree;
                    repeatable. Its segments obey --name's platform rules.
                    Only this flag names the list today: reading
                    nen/contract.json's project.fromCore[] is a follow-up.
  --dry-run         fetch nothing (the tip is read as last fetched), write
                    nothing; print the state and every planned action.
                    For a PR, print the fetch and detached placement plan.
                    Remote head verification stays pending. If the pinned
                    commit or a required tree is absent, tree/overwrite checks also
                    stay pending; the printed state is conditional on them.
                    PR dry runs require Git >= 2.45 to disable lazy fetch.
                    All PR reads and placement disable replacement objects.

--onto, --message-file, --strategy, --abort and --set-upstream are refused
here, as --name and --copy-from-core are on every other subcommand.

THE STATE TABLE, at the managed path, DETACHED at the verified
PR pin or base tip. With --base, the tip is fetched ('git fetch --end-of-options origin
refs/heads/<base>:refs/remotes/origin/<base>', after 'git remote get-url
origin' proves there is an origin -- no origin is a refusal, dry or real --
with no '+': a rewound trunk fails
the fetch rather than moving the worktree backwards; a failed fetch asks 'git
ls-remote --exit-code' whether the branch exists -- absent is a refusal, any
other failure exit 1):
  absent                               -> 'git worktree add --detach'   created
  present, clean, detached at the tip  -> nothing                        reused
  present, clean, anywhere else        -> 'git checkout --detach <tip>' moved
    -- refused instead when the move would overwrite an IGNORED, untracked
       file the tip tracks (git does that silently); the paths are listed
  present, dirty                       -> refused, every path listed; NEVER
                                          reset, cleaned, stashed or discarded
  present and not this project's worktree -- a stray directory, a symlink, a
  directory beside a sibling registration ('<name>2' never matches '<name>'),
  or a symlinked parent directory       -> refused
  registered, its directory gone       -> that ONE registration dropped ('git
                                          worktree remove --force' on its own
                                          path), then created         recreated
    -- refused instead when the registration is LOCKED
A repository-wide 'git worktree prune' is never run. A --name that differs
from a registration under the chosen parent only by case or Unicode
normalisation is refused, naming the existing spelling.

THE COPY. Names are compared FOLDED: NFC on every platform, and case-folded
on darwin and win32. Each --copy-from-core path is proven before a byte
moves. In core: every ancestor a real directory (a symlinked segment is
refused); a regular file, not a symlink; tracked under no spelling;
gitignored. At the tip, from its tree ('git ls-tree'), before anything is
created or moved -- so under --dry-run too: not tracked, and no ancestor
tracked as a symlink, a submodule or a file. In the worktree, on a real run:
no ancestor and no leaf a symlink (an untracked symlink at the destination
is refused like a tracked one); the leaf, when present, a regular file;
nothing tracked there under any spelling ('git ls-files', read whole);
gitignored; the destination directory resolving inside the worktree. The
bytes are staged in the worktree's own git directory (outside the tree) and
renamed into place; after the rename the file there must be the one
written, by device and inode, in a directory still inside the worktree --
otherwise exit 1, and a copy that landed outside the tree is unlinked.

RETENTION. Each copy is recorded -- its path and an HMAC-SHA256 of its bytes
under a random 32-byte per-worktree key (${KEY_FILE}, mode 0600, created on
first use) -- in <worktree git dir>/${MANIFEST_FILE}
(${MANIFEST_CONTRACT}), outside the tree. A later run that no longer names a
recorded copy REMOVES it only when it is untracked, still ignored, a regular
file, and its bytes verify -- and unlinks only the file it hashed (device and
inode re-checked). Anything else is KEPT, listed with its reason (edited
since copy, not a regular file, tracked at the tip, not ignored, unverifiable
record), and never deleted. A still-named path whose core source was
deleted is refused as copy-source, so stop naming it to retire its copy. A
still-named entry the run does not get to re-copy stays recorded. A v0.1
record's entries are kept as unverifiable and the record is rewritten. A
real run first sweeps a crashed run's staged bytes and half-written record
from the worktree git dir (only regular files of those two exact name
shapes). --dry-run lists everything and removes nothing.

Every git call runs with GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE,
GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_COMMON_DIR,
GIT_NAMESPACE, GIT_CEILING_DIRECTORIES, GIT_DISCOVERY_ACROSS_FILESYSTEM,
GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT, GIT_EXEC_PATH, GIT_PREFIX,
GIT_LITERAL_PATHSPECS, GIT_GLOB_PATHSPECS, GIT_NOGLOB_PATHSPECS,
GIT_ICASE_PATHSPECS and every GIT_CONFIG_KEY_<n>/GIT_CONFIG_VALUE_<n>
removed from its environment. GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM and
GIT_CONFIG_NOSYSTEM are kept: they are the user's own choice of config files. Paths
are compared through realpathSync.native. Whether core's own ignore rules
cover the worktree's path is said ('core-ignore:'), never assumed.

Exits: 0 the worktree stands at the tip with every named file copied, or
the dry-run plan; 2 every refusal above and every bad argument, the reason
on stderr (the paths it is about one per line after it) -- a refusal before
the state step changed nothing but the fetched ref, and a copy refusal after
it leaves the worktree where it reached ('reached'); 1 a git step or a write
that failed part-way, the message saying which, and NO --json document.

--json's contract is '${WORKTREE_CONTRACT}': { contract, core, name, path, base,
tip, fetched, optional pr/pinnedHead/verificationPending for PR plans, state (created | reused | moved | recreated | refused), reached
(created | reused | moved | recreated, or null when refused before the state
step), dryRun, headBefore, head, dropped, coreIgnored, copies: [{ path, action
(copied | would-copy) }], removed: [{ path, action (removed | would-remove) }],
kept: [{ path, reason (edited since copy | not a regular file | tracked at the
tip | not ignored | unverifiable record) }], refusal:
null | { kind, reason, paths } }. Under --dry-run state is what WOULD happen
and fetched is false. On a refusal the document is still printed, with state
'refused' and head null; refusal.kind is one of not-a-checkout, base, pr, head-mismatch,
home, ambiguous, name-alias, parent-symlink, symlink, stray, locked, not-root, dirty,
would-overwrite-ignored, copy-source, copy-destination.`;

function printFoldedCommits(context: CommandContext, folded: readonly FoldedCommit[]): void {
  for (const commit of folded) context.io.out(`  ${commit.sha} ${commit.subject}`);
}

function squashJson(
  onto: string,
  mergeBase: string,
  folded: readonly FoldedCommit[],
  newSha: string | null,
  dryRun: boolean,
  base: string,
  baseRefs: readonly string[],
  injected: readonly string[] | null = null,
  stripped: readonly string[] | null = null,
): Readonly<Record<string, unknown>> {
  return {
    contract: SQUASH_CONTRACT,
    onto,
    mergeBase,
    folded: folded.map((commit): string => commit.sha),
    newSha,
    dryRun,
    base,
    baseRefs,
    // zheref/nen#273: keys a hook added to the written commit that the policy
    // refuses. null when nothing was written (a dry run, nothing to squash) --
    // not checked, never rendered as [].
    injected,
    // zheref/nen#594: keys the commit-msg hook stripped under
    // commits.stripInjected, confirmed absent from the fold. APPENDED LAST;
    // null when nothing was written, for `injected`'s reason.
    stripped,
  };
}

/** A base name squash can guard with, or the refusal: the refspec/force shape first (./publish.ts's own test), then git's verdict. */
function squashBaseRefusal(context: CommandContext, root: string, name: string, what: string): string | null {
  if (looksLikeRefspecOrForce(name)) {
    return `${what} '${name}' looks like a refspec or a force option (a leading '+' or '-', or a ':'), not a branch name. Nothing was reset or committed.`;
  }
  return baseNameRefusal(context.seams, root, name, what);
}

/** The base check's own line: which refs it ran against, or that it did NOT run -- never silence read as clean. */
function baseCheckLine(base: SquashBase, baseRefs: readonly string[]): string {
  return baseRefs.length > 0
    ? `base check: none of the folded commits is on ${baseRefs.join(" or ")} (${base.source})`
    : `base check: NOT performed -- neither origin/${base.name} nor ${base.name} resolves here (${base.source})`;
}

function squash(context: CommandContext): number {
  // Usage lists --repo unbracketed: omitting it is refused by name at exit 2
  // -- this verb RESETS and COMMITS whatever repository it is pointed at, so
  // a silent cwd default is exactly the retargeting ../repo/root.ts's header
  // warns about (zheref/nen#28).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the working tree being squashed -- this verb resets the branch and commits."),
  });
  const onto = requireValue(context.args, "onto", "The ref this branch is built on top of.");
  const messageFilePath = requireValue(
    context.args,
    "message-file",
    "The file holding the new commit's whole message.",
  );
  const dryRun = context.args.booleans.has("dry-run");

  // THE MESSAGE FILE IS CHECKED FIRST, before any git call: it has no git
  // dependency and no side effect, so validating it first means a caller
  // with an obviously-broken file never pays for a fetch that could not have
  // helped them.
  const messageText = readTextFile(
    messageFilePath,
    root,
    "It is the message the folded commit will carry -- a squash reads no other source for it.",
  );
  // THE POLICY, LOADED ONCE, BEFORE THE MESSAGE IS JUDGED AND BEFORE
  // ANYTHING MOVES (zheref/nen#273; hanten N8). The message's trailers are
  // judged under it, `branch.base` is read from it below, and the written
  // commit is read back against it after the fold -- so a policy nen cannot
  // read stops the squash HERE, at exit 1 (the invocation was correct, the
  // repository's own file is not), even with --base and no trailer: after the
  // reset it would be a check that could not run over a commit that already
  // exists.
  let policy: LoadedWorkflow;
  try {
    policy = loadWorkflow(root);
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    context.io.err(
      `nen: ${error.message}. This repository's ${WORKFLOW_FILE} states which attribution trailers a commit may carry and names the base whose published commits a squash never folds, and nen will not squash under a policy it could not read. Run 'nen schema check' for the whole file's verdict.`,
    );
    return 1;
  }
  const shapeRefusals = messageFileRefusals(root, messageText, policy, { requireAgentTrailer: true });
  if (shapeRefusals.length > 0) {
    throw new VerbUsageError(
      [
        `--message-file '${messageFilePath}' does not have the shape 'nen commit format' enforces:`,
        ...shapeRefusals.map((reason): string => `  - ${reason}`),
      ].join("\n"),
    );
  }

  // THE BASE WHOSE PUBLISHED COMMITS ARE NEVER FOLDED (zheref/nen#251): --base
  // when given, otherwise the workflow's branch.base, the same key 'wc
  // publish' reads for the trunk. Either name must be a CANONICAL SHORT
  // branch name (./squash.ts's baseNameRefusal): the guard builds refs from
  // it, and a spelling that resolves nothing would read as "not performed"
  // while the squash went ahead. The refspec/force shape is refused first, so
  // no name reaches git as an option. A policy that will not load is exit 1,
  // on the argument the message-file block above makes.
  let base: SquashBase;
  const baseFlag = context.args.values["base"];
  if (baseFlag !== undefined) {
    const refused = squashBaseRefusal(context, root, baseFlag, "--base");
    if (refused !== null) throw new VerbUsageError(refused);
    base = { name: baseFlag, source: "--base" };
  } else {
    base = {
      name: policy.workflow.branch.base,
      source: policy.present ? `${WORKFLOW_FILE}'s branch.base` : `branch.base's default -- no ${WORKFLOW_FILE}`,
    };
    // THE POLICY'S NAME IS HELD TO GIT'S RULE TOO. The schema admits names git
    // rejects as branches ('main/', 'foo//bar'); both refs built from one
    // would answer "absent" and the base guard would silently not run. Exit 1,
    // not 2, on the argument above: the invocation was right, the repository's
    // own file is not (review finding on zheref/nen#253).
    const refused = squashBaseRefusal(context, root, base.name, base.source);
    if (refused !== null) {
      context.io.err(
        `nen: ${refused} This repository's ${WORKFLOW_FILE} names the base whose published commits a squash never folds, and nen will not squash with that guard unable to run. Fix branch.base, or pass --base.`,
      );
      return 1;
    }
  }

  const plan = planSquash(context.seams, root, onto, base);
  if (plan.kind === "refused") {
    throw new VerbUsageError(plan.reason);
  }

  if (plan.kind === "nothing-to-squash") {
    if (context.json) {
      context.io.out(JSON.stringify(squashJson(plan.onto, plan.mergeBase, plan.folded, null, dryRun, base.name, []), null, 2));
    } else {
      context.io.out(
        // baseRefs is [] here, and [] is always said out loud -- on the SAME
        // line, since this case's contract is one line (review finding on
        // zheref/nen#253).
        `nothing to squash: ${plan.folded.length} commit(s) since 'git merge-base ${onto} HEAD' (${plan.mergeBase}) -- no commits to rewrite; base check: NOT performed.`,
      );
    }
    return 0;
  }

  if (dryRun) {
    if (context.json) {
      context.io.out(
        JSON.stringify(squashJson(plan.onto, plan.mergeBase, plan.folded, null, true, base.name, plan.baseRefs), null, 2),
      );
    } else {
      context.io.out(`would fold ${plan.folded.length} commit(s) onto ${plan.mergeBase} (--onto ${onto}):`);
      printFoldedCommits(context, plan.folded);
      context.io.out(baseCheckLine(base, plan.baseRefs));
      context.io.out("message:");
      for (const line of messageText.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n")) {
        context.io.out(`  ${line}`);
      }
    }
    return 0;
  }

  // THE SENT TRAILERS, BY GIT'S OWN PARSER (zheref/nen#273, hanten N2), asked
  // before the reset: a git that cannot parse stops the squash with nothing
  // moved, and the read-back below compares like with like.
  const sent = sentTrailers(context.seams, root, messageText);
  // THE STRIP SIDECAR (../commit/strip.ts; zheref/nen#594): a fresh run id
  // names this run's own sidecar, resolved BEFORE the reset -- a git that
  // cannot name the git dir stops the squash with nothing moved.
  const sidecar = prepareStripSidecar(context.seams, root);
  let newSha: string;
  try {
    newSha = performSquash(context.seams, root, plan.mergeBase, messageFilePath, {
      allowEmpty: plan.folded.length === 1,
      ...(plan.folded.length === 1 && plan.folded[0] !== undefined ? { preserveAuthorOf: plan.folded[0].sha } : {}),
      env: composedKeysEnv(sent, sidecar),
      failureHint: (gitStderr): string => stripFailureHint(policy, gitStderr),
    });
  } catch (error) {
    discardStripSidecar(sidecar.path);
    throw error;
  }
  const reported = collectStripSidecar(sidecar.path);
  // THE READ-BACK (../commit/readback.ts): the trailers the folded commit
  // actually carries, against the ones the message file did and the policy
  // loaded above. Never an amend.
  const back = readBack(context.seams, root, newSha, sent, policy);
  const admitted = admittedAdditions(back);
  if (admitted.length > 0) context.io.err(`nen: note: ${addedNote(newSha, admitted)}`);
  const stripped = confirmStripped(reported, back.written);
  if (context.json) {
    context.io.out(
      JSON.stringify(
        squashJson(plan.onto, plan.mergeBase, plan.folded, newSha, false, base.name, plan.baseRefs, back.injected, stripped),
        null,
        2,
      ),
    );
  } else {
    printFoldedCommits(context, plan.folded);
    context.io.out(baseCheckLine(base, plan.baseRefs));
    context.io.out(`squashed into ${newSha}`);
  }
  // EXIT 4 (zheref/nen#594): said whatever the exit, since 3 wins over it.
  if (stripped.length > 0) context.io.err(`nen wc: ${strippedMessage(newSha, stripped)}`);
  // EXIT 3: the fold happened, and a hook put a refused trailer on it. Not 1
  // (nothing failed to run) and not 2 (no refusal before the write fired).
  if (back.findings.length > 0) {
    context.io.err(
      `nen wc: ${injectedMessage(newSha, back.findings, policy, `'${renderCommand(["git", "-C", root, "reset", "--soft", "ORIG_HEAD"])}' restores the unsquashed commits; the fold changed no file`)}`,
    );
  }
  return writtenExit(back.findings.length, stripped.length);
}

const STRATEGIES: readonly RequestedStrategy[] = ["rebase", "merge", "auto"];

function doCatchUp(context: CommandContext): number {
  // --repo unbracketed: this verb rebases or merges whatever tree it is
  // pointed at (zheref/nen#28's rule).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the working tree being caught up -- this verb rebases or merges the current branch."),
  });
  const base = requireValue(context.args, "base", "The base branch this one is caught up to, fetched as origin/<base>.");
  const strategyRaw = context.args.values["strategy"] ?? "auto";
  if (!STRATEGIES.includes(strategyRaw as RequestedStrategy)) {
    throw new VerbUsageError(`--strategy '${strategyRaw}' is not one of ${STRATEGIES.join(", ")}.`);
  }
  const trailer = context.args.values["trailer"];
  if (trailer !== undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*: [^\r\n\0]+$/.test(trailer)) throw new VerbUsageError("--trailer must be one Key: alias line.");
    if (!trailer.slice(trailer.indexOf(":") + 1).trim()) throw new VerbUsageError("--trailer requires a nonempty agent identity.");
    const loaded = loadWorkflow(root);
    const commits = loaded.workflow.commits;
    const key = trailer.slice(0, trailer.indexOf(":"));
    if (!(loaded.present ? trailerAdmitted(commits, key) : /^[A-Za-z0-9][A-Za-z0-9-]*-Agent$/i.test(key))) throw new VerbUsageError("--trailer must name a repository-declared attribution key (or an explicit Key-Agent when nen/workflow.json is absent), not an unrelated footer.");
    const refusal = trailerRefusal(commits, key);
    if (refusal !== null) throw new VerbUsageError(refusal);
  }
  const outcome = catchUp(context.seams, root, {
    trailer,
    base,
    strategy: strategyRaw as RequestedStrategy,
    dryRun: context.args.booleans.has("dry-run"),
    abort: context.args.booleans.has("abort"),
    declaration: () => loadMechanical(root),
  });
  if (outcome.kind === "refused") throw new VerbUsageError(outcome.reason);
  const { report, lines, classified } = outcome;
  const classification = classified === null
    ? []
    : renderClassification(
        classified.classification,
        classified.read,
        report.conflicted.filter((conflict): boolean => conflict.class === "other").map((conflict): string => conflict.path),
      );
  emit(context.io, context.json, report, [...lines, ...renderConflicts(report.conflicted), ...classification]);
  if (report.conflicted.length === 0) return 0;
  // EXIT 3 ONLY WHEN EVERY PATH IS IN THE DECLARED SET (zheref/nen#326); one
  // 'other', or no declaration read, is the ordinary stop.
  return report.mechanical ? EXIT_ALL_MECHANICAL : 1;
}

function doPublish(context: CommandContext): number {
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It is the working tree whose current branch is pushed."),
  });
  // ANYTHING AFTER THE SUBCOMMAND IS A REFSPEC SOMEBODY MEANT, and this verb
  // takes none: it pushes the current branch, by name, and nothing else.
  const extra = [...context.args.positionals.slice(2), ...context.args.passthrough];
  const suspicious = extra.find((token): boolean => looksLikeRefspecOrForce(token)) ?? extra[0];
  if (suspicious !== undefined) {
    throw new VerbUsageError(
      `'${suspicious}' looks like a refspec or a force option, and 'wc publish' takes neither: it pushes the CURRENT branch by name, to the remote its upstream names, and never rewrites what is there. Drop it.`,
    );
  }
  let base: string;
  try {
    base = loadWorkflow(root).workflow.branch.base;
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    context.io.err(`nen: ${error.message}. This repository's ${WORKFLOW_FILE} names the trunk this verb refuses to push, and nen will not publish under a policy it could not read. Run 'nen schema check' for the whole file's verdict.`);
    return 1;
  }
  const outcome = publish(context.seams, root, {
    base,
    setUpstream: context.args.booleans.has("set-upstream"),
    dryRun: context.args.booleans.has("dry-run"),
    remote: context.args.values["remote"] ?? null,
  });
  if (outcome.kind === "refused") throw new VerbUsageError(outcome.reason);
  emit(context.io, context.json, outcome.report, outcome.lines);
  return outcome.report.needsForce ? 1 : 0;
}

/** Run a swap-family call, turning its refusal into the family's exit 2. */
function swapCall<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof SwapRefusal) throw new VerbUsageError(error.message);
    throw error;
  }
}

function extraPositionals(context: CommandContext): string[] {
  return [...context.args.positionals.slice(2), ...context.args.passthrough];
}

function doWorktrees(context: CommandContext): number {
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It names any checkout of the project whose worktrees are listed."),
  });
  const extra = extraPositionals(context);
  if (extra.length > 0) throw new VerbUsageError(`'wc worktrees' takes no positional argument; got '${extra[0]}'.`);
  const base = context.args.values["base"] ?? "main";
  const { report, lines } = swapCall(() => listWorktrees(context.seams, root, base));
  emit(context.io, context.json, report, lines);
  return 0;
}

function doSwap(context: CommandContext): number {
  // --repo unbracketed: this verb checks out, parks and clears whatever
  // project it is pointed at (zheref/nen#28's rule).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It names any checkout of the project whose core checkout is swapped."),
  });
  if (context.args.values["base"] !== undefined) {
    throw new VerbUsageError("--base is not read by 'wc swap'; it measures 'wc worktrees'' distance column. A flag accepted and ignored is worse than one refused.");
  }
  const take = context.args.booleans.has("take");
  const back = context.args.booleans.has("return");
  const status = context.args.booleans.has("status");
  const targets = extraPositionals(context);
  if (back && status) throw new VerbUsageError("--return and --status are two different questions; ask one.");
  if ((back || status) && take) throw new VerbUsageError(`--take moves a branch INTO core; it has no meaning with --${back ? "return" : "status"}.`);
  if ((back || status) && targets.length > 0) {
    throw new VerbUsageError(`--${back ? "return" : "status"} takes no target; got '${targets[0]}'.`);
  }
  if (targets.length > 1) throw new VerbUsageError(`one target only; got ${targets.map((token): string => `'${token}'`).join(", ")}.`);

  let outcome: SwapOutcome;
  if (back) outcome = swapCall(() => swapReturn(context.seams, root));
  else if (status) outcome = swapCall(() => swapStatus(context.seams, root));
  else {
    const target = targets[0];
    if (target === undefined || target.trim() === "") {
      throw new VerbUsageError("'wc swap' needs a target -- a worktree path, a branch or a worktree directory name -- or --return / --status.");
    }
    outcome = swapCall(() => swap(context.seams, root, target, take));
  }

  if (outcome.kind === "dirty") {
    if (context.json) context.io.out(JSON.stringify(outcome.report, null, 2));
    context.io.err(`nen wc: ${outcome.message}`);
    for (const path of outcome.report.dirty?.paths ?? []) context.io.err(path);
    return 3;
  }
  emit(context.io, context.json, outcome.report, outcome.lines);
  return 0;
}

/** Flags another wc subcommand reads, refused on `wc worktree` rather than accepted and ignored (Nobunaga N6). */
const NOT_WORKTREE_VALUES: readonly string[] = ["onto", "message-file", "strategy"];
const NOT_WORKTREE_BOOLEANS: readonly string[] = ["abort", "set-upstream"];

function doWorktree(context: CommandContext): number {
  // --repo unbracketed: this verb adds, moves and drops a worktree of whatever
  // project it is pointed at (zheref/nen#28's rule).
  const root = assertRepoRoot({
    repoFlag: requireRepoFlag(context, "It names any checkout of the project whose core holds the worktree."),
  });
  const foreignValue = NOT_WORKTREE_VALUES.find((flag): boolean => context.args.values[flag] !== undefined);
  const foreignBoolean = NOT_WORKTREE_BOOLEANS.find((flag): boolean => context.args.booleans.has(flag));
  const foreign = foreignValue ?? foreignBoolean;
  if (foreign !== undefined) {
    throw new VerbUsageError(`--${foreign} is not read by 'wc worktree'. A flag accepted and ignored is worse than one refused.`);
  }
  const extra = extraPositionals(context);
  if (extra.length > 0) throw new VerbUsageError(plainLine(`'wc worktree' takes no positional argument; got '${extra[0]}'.`));
  const name = requireValue(context.args, "name", "The worktree's directory name under $HOME/.nen/worktrees/<repo-key>/, or under the legacy <core>/.nen/worktrees/ when that checkout already exists.");
  const prText = context.args.values["pr"];
  const head = context.args.values["head"];
  const base = context.args.values["base"];
  if (prText !== undefined || head !== undefined) {
    if (base !== undefined) throw new VerbUsageError("--pr/--head and --base are mutually exclusive.");
    if (prText === undefined || !/^[1-9][0-9]*$/.test(prText) || !Number.isSafeInteger(Number(prText))) {
      throw new VerbUsageError("--pr must be a positive safe integer and must be paired with --head.");
    }
    if (head === undefined || !/^[0-9a-f]{40}$/.test(head)) {
      throw new VerbUsageError("--head must be a full 40-character lowercase commit SHA and must be paired with --pr.");
    }
  } else if (base === undefined) {
    throw new VerbUsageError("Name --base <branch> or --pr <number> --head <full-sha>.");
  }
  // Every refusal below echoes the caller's own text, stripped (Feitan F7).
  const nameProblem = nameRefusal(name);
  if (nameProblem !== null) throw new VerbUsageError(nameProblem);
  const copyFromCore = context.args.lists["copy-from-core"] ?? [];
  for (const path of copyFromCore) {
    const problem = copyPathRefusal(path);
    if (problem !== null) throw new VerbUsageError(problem);
  }
  // Two spellings the filesystem folds together are one path named twice.
  const folded = copyFromCore.map((path): string => foldName(path, context.seams.platform));
  const duplicate = copyFromCore.find((_, index): boolean => folded.indexOf(folded[index] ?? "") !== index);
  if (duplicate !== undefined) throw new VerbUsageError(plainLine(`--copy-from-core '${duplicate}' is named twice (allowing for case and Unicode normalisation where the filesystem folds them); name each path once.`));

  const outcome = manageWorktree(context.seams, root, {
    name,
    ...(base === undefined ? { pr: Number(prText), head: head! } : { base }),
    copyFromCore,
    dryRun: context.args.booleans.has("dry-run"),
  });
  if (outcome.kind === "refused") {
    if (context.json) context.io.out(JSON.stringify(outcome.report, null, 2));
    context.io.err(plainLine(`nen wc: ${outcome.message}`));
    for (const path of outcome.report.refusal?.paths ?? []) context.io.err(`    ${plainLine(path)}`);
    return 2;
  }
  emit(context.io, context.json, outcome.report, outcome.lines.map((line): string => plainLine(line)));
  return 0;
}

const SWAP_ONLY_BOOLEANS: readonly string[] = ["take", "return", "status"];

/**
 * `--declared <file>` (zheref/nen#488 AC-1): a JSON object of effort -> the
 * repository-relative paths it declares before authoring. Unreadable, not an
 * object, a key no `--efforts` entry names, or an entry that is not a
 * non-empty path list is a usage refusal (exit 2): a declaration nen cannot
 * read is never "declares nothing".
 */
function readDeclaredPaths(root: string, flag: string | undefined, efforts: readonly string[]): Readonly<Record<string, readonly string[]>> | null {
  if (flag === undefined) return null;
  const text = readTextFile(flag, root, "--declared names each effort's declared paths; an unreadable declaration is never 'declares nothing'.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new VerbUsageError(`--declared '${flag}' is not valid JSON (${error instanceof Error ? error.message : String(error)}).`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new VerbUsageError(`--declared '${flag}' is not a JSON object of effort -> paths.`);
  const out: Record<string, readonly string[]> = {};
  for (const [effort, paths] of Object.entries(parsed as Record<string, unknown>)) {
    if (effort.startsWith("$")) continue;
    if (!efforts.includes(effort)) throw new VerbUsageError(`--declared names '${effort}', which --efforts does not list.`);
    if (!Array.isArray(paths) || paths.length === 0 || paths.some((path): boolean => typeof path !== "string" || path.trim() === "" || path.startsWith("/") || path.split("/").includes(".."))) {
      throw new VerbUsageError(`--declared '${effort}' is not a non-empty list of repository-relative paths; an empty list would read an unread diff as "touches nothing".`);
    }
    out[effort] = paths as string[];
  }
  return out;
}

/** `nen wc overlap` (./overlap.ts): the efforts' merge-base diffs, compared. */
function doOverlap(context: CommandContext): number {
  for (const flag of ["onto", "message-file", "strategy", "remote", "name", "plan"]) {
    if (context.args.values[flag] !== undefined) throw new VerbUsageError(`--${flag} is not read by 'wc overlap'. A flag accepted and ignored is worse than one refused.`);
  }
  for (const flag of ["dry-run", "abort", "set-upstream", "take", "return", "status", "run"]) {
    if (context.args.booleans.has(flag)) throw new VerbUsageError(`--${flag} is not read by 'wc overlap', which writes nothing. A flag accepted and ignored is worse than one refused.`);
  }
  const root = assertRepoRoot({ repoFlag: requireRepoFlag(context, "It names the checkout whose refs the efforts are read from.") });
  const efforts = splitList(context.args.values["efforts"]);
  if (efforts.length === 0) throw new VerbUsageError("--efforts <a,b,...> is required: the effort branches (or refs) whose changed files are compared.");
  const flagged = splitList(context.args.values["always-overlaps"]);
  for (const ref of [...efforts, context.args.values["base"] ?? ""]) {
    if (ref.startsWith("-")) throw new VerbUsageError(`'${ref}' starts with '-', which git would read as an option; refused rather than escaped.`);
  }
  if (new Set(efforts).size !== efforts.length) throw new VerbUsageError("--efforts names an effort twice; one effort cannot overlap itself.");
  let base = context.args.values["base"];
  let declared: readonly string[];
  try {
    const workflow = loadWorkflow(root).workflow;
    declared = workflow.alwaysOverlaps ?? [];
    if (base === undefined) base = `origin/${workflow.branch.base}`;
  } catch (error) {
    // A POLICY THAT WILL NOT LOAD IS NOT "NO POLICY": its alwaysOverlaps list
    // would go uncounted and two efforts would read disjoint.
    context.io.err(`nen: could not read nen/workflow.json for alwaysOverlaps and branch.base: ${error instanceof Error ? error.message : String(error)}.`);
    return 1;
  }
  const always = [...declared, ...flagged.filter((entry): boolean => !declared.includes(entry))];
  const declaredPaths = readDeclaredPaths(root, context.args.values["declared"], efforts);
  const report = computeOverlap(
    base,
    efforts.map((effort) => withDeclared(readEffortFiles(context.seams, root, base as string, effort), declaredPaths?.[effort])),
    always,
    ancestryReader(context.seams, root),
  );
  emit(context.io, context.json, report, renderOverlap(report));
  return report.verdict === "disjoint" ? 0 : 1;
}

/**
 * `nen wc ahead` (./ahead.ts, zheref/nen#551): the commits and diff stat beyond
 * a named reviewed head. Every flag but --repo, --of and --head is refused by
 * name; the verdict's own code is the exit (AHEAD_EXIT).
 */
function doAhead(context: CommandContext): number {
  for (const flag of Object.keys(context.args.values)) {
    if (!["of", "head", "repo"].includes(flag) && context.args.values[flag] !== undefined) {
      throw new VerbUsageError(`--${flag} is not read by 'wc ahead'. A flag accepted and ignored is worse than one refused.`);
    }
  }
  for (const flag of context.args.booleans) {
    if (flag === "json" || flag === "help") continue;
    throw new VerbUsageError(`--${flag} is not read by 'wc ahead', which writes nothing. A flag accepted and ignored is worse than one refused.`);
  }
  for (const [flag, list] of Object.entries(context.args.lists)) {
    if (list.length > 0) throw new VerbUsageError(`--${flag} is not read by 'wc ahead'. A flag accepted and ignored is worse than one refused.`);
  }
  refuseExtraPositionals(context.args, 2);
  const root = assertRepoRoot({ repoFlag: requireRepoFlag(context, "It names the clone whose commits are counted.") });
  const of = context.args.values["of"];
  if (of === undefined || of.trim() === "") throw new VerbUsageError("--of <reviewed-head> is required: the commit the last review read (a full or short id, or any ref the clone holds).");
  const head = context.args.values["head"] ?? "HEAD";
  if (head.trim() === "") throw new VerbUsageError("--head is empty; omit it to count up to HEAD.");
  refuseOptionRef("--of", of);
  refuseOptionRef("--head", head);
  // NOT A REPOSITORY IS WIRING, never "unreadable ref": the refs were never asked.
  // An older git refusing --no-lazy-fetch is NOT "not a checkout": readAhead
  // reports it as unreadable, naming the git floor.
  const probe = context.seams.run(GIT, aheadGitArgv(root, ["rev-parse", "--git-dir"]), { env: aheadGitEnv(context.seams) });
  if (!probe.spawnFailed && probe.code !== 0 && gitFloorRefusal(probe) === null) throw new VerbUsageError(`--repo '${root}' is not a git checkout; 'wc ahead' counts commits in a clone.`);
  const report = readAhead(context.seams, root, of, head);
  emit(context.io, context.json, report, renderAhead(report));
  return AHEAD_EXIT[report.verdict];
}

export const wcCommand: Command = {
  exits: [
    { verb: "wc squash", code: 3, meaning: "squashed, and the read-back found a refused trailer on the fold" },
    { verb: "wc squash", code: STRIPPED_EXIT, meaning: "squashed, and the commit-msg hook stripped a hook-injected key under commits.stripInjected; 3 wins over it" },
    { verb: "wc swap", code: 3, meaning: "a tree is dirty; nothing moved" },
    { verb: "wc catch-up", code: 3, meaning: "stopped on a conflict whose every path is declared mechanical; nothing resolved" },
    { verb: "wc ahead", code: 2, meaning: "also: unreadable -- the clone does not hold --of or --head as a commit, or git could not answer; never zero" },
    { verb: "wc ahead", code: 3, meaning: "even: the head is the reviewed head; nothing new to review" },
    { verb: "wc stage", code: 3, meaning: "nothing-to-stage: every named path is absent and untracked; nothing staged" },
  ],
  name: "wc",
  subcommands: ["classify", "squash", "catch-up", "publish", "worktrees", "swap", "worktree", "prune", "overlap", "ahead", "stage", "merge"],
  summary: "Classify the working copy, squash it, catch it up, publish it, list the worktrees, swap one into core, keep one at a fixed path, compute whether efforts overlap, count the commits beyond a reviewed head, stage named paths, or merge a local branch into an integration branch.",
  usage: USAGE,
  flags: {
    values: ["base", "onto", "message-file", "strategy", "remote", "name", "plan", "efforts", "always-overlaps", "declared", "of", "head", "pr", "trailer", "into", "from"],
    booleans: ["dry-run", "abort", "set-upstream", "take", "return", "status", "run", "allow-main"],
    lists: ["copy-from-core"],
  },
  run(context: CommandContext): number {
    const subcommand = requireSubcommand("wc", context.args, ["classify", "squash", "catch-up", "publish", "worktrees", "swap", "worktree", "prune", "overlap", "ahead", "stage", "merge"]);
    if (subcommand !== "worktree" && context.args.values["pr"] !== undefined) {
      throw new VerbUsageError("--pr is only read by wc worktree.");
    }
    if (subcommand === "stage") return stage(context);
    if (subcommand !== "catch-up" && context.args.values["trailer"] !== undefined) throw new VerbUsageError("--trailer belongs to wc catch-up.");
    if (subcommand === "ahead") return doAhead(context);
    // --of / --head ARE AHEAD'S ALONE.
    for (const flag of subcommand === "worktree" ? ["of"] : ["of", "head"]) {
      if (context.args.values[flag] !== undefined) {
        throw new VerbUsageError(`--${flag} is not read by 'wc ${subcommand}'; only 'wc ahead' takes it. A flag accepted and ignored is worse than one refused.`);
      }
    }
    // --efforts / --always-overlaps ARE OVERLAP'S ALONE.
    if (subcommand !== "overlap") {
      for (const flag of ["efforts", "always-overlaps", "declared"]) {
        if (context.args.values[flag] !== undefined) {
          throw new VerbUsageError(`--${flag} is not read by 'wc ${subcommand}'; only 'wc overlap' takes it. A flag accepted and ignored is worse than one refused.`);
        }
      }
    }
    if (subcommand === "overlap") return doOverlap(context);
    if (subcommand === "prune") return runPrune(context);
    if (context.args.values["plan"] !== undefined || context.args.booleans.has("run")) throw new VerbUsageError("--plan and --run are only read by wc prune.");
    // `--remote` IS PUBLISH'S ALONE; accepted and ignored elsewhere it would be
    // an instruction silently dropped (../commit/command.ts's rule).
    if (subcommand !== "publish" && context.args.values["remote"] !== undefined) {
      throw new VerbUsageError(`--remote is not read by 'wc ${subcommand}'; only 'wc publish' takes it. A flag accepted and ignored is worse than one refused.`);
    }
    // --take / --return / --status ARE SWAP'S ALONE, by the same rule.
    const stray = SWAP_ONLY_BOOLEANS.find((flag): boolean => context.args.booleans.has(flag));
    if (subcommand !== "swap" && stray !== undefined) {
      throw new VerbUsageError(`--${stray} is not read by 'wc ${subcommand}'; only 'wc swap' takes it. A flag accepted and ignored is worse than one refused.`);
    }
    // --name / --copy-from-core ARE WORKTREE'S ALONE, by the same rule.
    if (subcommand !== "worktree") {
      if (context.args.values["name"] !== undefined) {
        throw new VerbUsageError(`--name is not read by 'wc ${subcommand}'; only 'wc worktree' takes it. A flag accepted and ignored is worse than one refused.`);
      }
      if ((context.args.lists["copy-from-core"] ?? []).length > 0) {
        throw new VerbUsageError(`--copy-from-core is not read by 'wc ${subcommand}'; only 'wc worktree' takes it. A flag accepted and ignored is worse than one refused.`);
      }
    }
    if (subcommand !== "merge" && (context.args.values["into"] !== undefined || context.args.values["from"] !== undefined || context.args.booleans.has("allow-main"))) {
      throw new VerbUsageError("--into, --from and --allow-main are only read by wc merge.");
    }
    if (subcommand === "merge") return runMerge(context);
    if (subcommand === "squash") return squash(context);
    if (subcommand === "catch-up") return doCatchUp(context);
    if (subcommand === "publish") return doPublish(context);
    if (subcommand === "worktrees") return doWorktrees(context);
    if (subcommand === "swap") return doSwap(context);
    if (subcommand === "worktree") return doWorktree(context);

    // Usage lists --repo unbracketed: omitting it is refused by name at exit 2,
    // never silently read as "classify wherever this process happens to be
    // standing" (zheref/nen#28).
    const root = assertRepoRoot({
      repoFlag: requireRepoFlag(context, "It names the working tree being classified."),
    });
    const base = context.args.values["base"] ?? "main";
    const state = readWorkingCopyState(context.seams, root, base);
    const result = classifyWorkingCopy(state);

    if (context.json) {
      context.io.out(JSON.stringify({ state, result }, null, 2));
      return 0;
    }
    context.io.out(`case: ${result.case}`);
    // THE BRANCH IS A LINE OF ITS OWN, and it is the same line on every path:
    // a name, or where a detached HEAD is standing. A reader who has to infer
    // "detached" from the absence of a branch name is a reader who will not.
    context.io.out(
      `branch: ${state.branch === null ? `(detached HEAD at ${state.detachedAt ?? "(unknown)"})` : state.branch}`,
    );
    for (const line of result.evidence) context.io.out(`  ${line}`);
    return 0;
  },
};
