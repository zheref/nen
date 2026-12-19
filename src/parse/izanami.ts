// src/parse/izanami.ts -- the izanami invocation grammar (`<task> until
// <condition>`, no cap), and the read-only/mutating classification against
// izanami's own explicit table (§2).
//
// CLASSIFY BEFORE RUNNING IT ONCE. The skill is explicit: "If any part of it
// writes, izanami refuses and names izanagi" -- and "refuse the WHOLE run, not
// the offending step", because a loop that runs four of five commands and
// skips the fifth reports a condition it never actually tested. So this module
// classifies every command up front and the caller (../watch/until.ts) never
// gets to observe a task with even one refused command in it.
//
// AN UNRECOGNIZED COMMAND IS TREATED AS MUTATING, NEVER AS SAFE. The skill's
// table is an ALLOWLIST (read-only) alongside named refusals; it is not
// exhaustive of every gh/git subcommand that exists. A command matching
// neither list is unknown, and "resolve or refuse, never guess" -- the rule
// every parser in this repository already follows -- means an unknown
// classification blocks the run exactly as a known-mutating one does.
//
// THE COMMAND VOCABULARY HERE IS gh/git/nen's OWN -- structural CLI grammar,
// not a target repository's persona/label/check-name/colour vocabulary (§3).
// The skill's table also names its own mutating sibling skills by name (drive,
// build, file, tensho, jujisho, getsuga, backlog-synthesis, backlog-loop) as a
// refused example; that naming is NOT reproduced here as a literal, because
// this binary's taxonomy-purity sweep (src/taxonomy-purity.test.ts) treats a
// hard-coded system/skill name in shipped code exactly like a hard-coded label
// -- decided-with, not merely read. A task string that does not match a known
// gh/git read shape below already classifies as "unknown", which blocks the
// run exactly as the skill's named refusals would; naming the specific skill in
// the reason string is a UX nicety this port gives up rather than hard-coding
// a system name (a deviation, reported rather than hidden).
//
// TWO ALLOWLIST GAPS CLOSED (zheref/nen#31), neither of which loosens the
// mutating guards above or below:
//
//   * PLAIN FILE READS. The skill's own table always permitted "reading a
//     file, running a checker script", and this port's first cut carried only
//     the gh/git columns -- so `cat`/`type`/`head`/`tail`/`wc`/`stat` and a
//     `test -f`-style predicate all refused as "unknown". They are admitted
//     below, but ONLY in their bare, provably-read form: a shell
//     metacharacter on the line (a redirection, a pipe, a `;`, a `$()`)
//     means the line is no longer just the read it starts with -- `cat >
//     file` is how a shell WRITES a file -- and such a line stays "unknown".
//
//     (That guard now lives at the classification SEAM and binds every row --
//     see the #70 section below -- rather than only the rows #31 added.)
//
//   * nen's OWN VERBS. Every `nen <verb>` invocation classified "unknown"
//     regardless of what the verb does, so a watch could never poll a
//     computed nen verdict (`nen pr ready`) and had to poll the raw gh read
//     underneath it. NEN_VERB_TABLE below classifies nen's own verb surface
//     explicitly, one entry per REGISTERED verb family -- and an
//     exhaustiveness test (izanami.test.ts) diffs the table's keys against
//     ../cli/registry.ts's real COMMANDS list, so a future verb family that
//     lands without a classification turns the build red instead of silently
//     classifying "unknown" (or worse, being guessed at). Flag-dependent
//     verbs classify read-only ONLY in their provably-read form: an explicit
//     --dry-run present for verbs that write by default, and no --run/
//     --write/--out/--markdown-out flag -- IN ANY SPELLING ../cli/args.ts
//     accepts -- for verbs that read by default. When in doubt -- an unlisted
//     subcommand, a passthrough `--`, a metacharacter -- the answer is NOT
//     read-only.
//
// ONE GUARD AT THE SEAM, NOT ONE PER ROW (zheref/nen#70). #31 bolted its
// metacharacter guard onto the two row families IT added and left the
// pre-existing gh/git rows as they were -- in scope terms a defensible line,
// in classifier terms a hole with a name: `git log > out.txt` classified
// [read-only], and handed to a skill-side shell that verdict CERTIFIES a
// write. Verified live on this branch's parent, every one of these printed
// `[read-only]` and the whole run exited 0: `git log > out.txt`, `gh pr view
// 42 | tee leak.txt`, `git status; git push`, `gh issue list && git push`,
// `git diff \`whoami\``, `gh run list $(git push)`.
//
// The fix is deliberately NOT one more copy of the check, next to the gh/git
// loop. A guard that has to be REMEMBERED at each return site is a guard that
// will be forgotten at the next one -- which is the entire history of this
// module -- so SHELL_METACHARS is now applied ONCE, in classifyCommand, ahead
// of every branch that can answer "read-only": gh api, nen's own verbs, the
// plain file reads and the gh/git rows alike. A row added tomorrow inherits
// it without its author knowing the guard exists.
//
// IT SITS AFTER THE NAMED MUTATING REFUSALS, ON PURPOSE. MUTATING_PATTERNS is
// head-anchored: when a line STARTS with `git push`, that rule is true no
// matter what else the line carries, and naming the rule beats a generic
// "there is a metacharacter here". Every other row's read-only answer, by
// contrast, is about a line the metacharacter has already turned into two
// commands -- so it is the read-only certifications, and only those, that the
// seam intercepts.
//
// AND THE gh/git ROWS' OWN SCAN-DEPENDENCE, checked because #31's invariant
// says a verdict resting on a token scan needs a faithful line -- not because
// #70 asked for it. Two of these rows do rest on one, and both were live
// fail-opens (verified on the parent commit, both printing `[read-only]`):
//
//   * `git branch '-D'`      -- a shell deletes the branch. MUTATING_PATTERNS
//     wants `(?:\s|^)-d`, and the quote is neither, so the named refusal misses
//     it; the allowlist row's trailing `(\s+[^-\s]\S*)?$` then takes `'-D'` for
//     an ordinary branch NAME.
//   * `git remote 'prune'`   -- a shell prunes the remote-tracking refs, and
//     the same two misses apply.
//
// Those two rows are `$`-anchored ENUMERATIONS -- their claim is about the
// WHOLE line ("...and nothing else is here"), which is a token scan wearing a
// regex, so they are gated on isScanFaithfulLine exactly as nen's
// scan-dependent policies are. `gh api`'s read-only answer is a set of ABSENCE
// claims over the whole line (no non-GET method, no field flag, not graphql)
// and is gated the same way: `gh api repos/o/r/issues -X 'DELETE'` classified
// [read-only], because round one's `([A-Za-z]+)` method capture could not see
// past the quote a shell strips. (Round two replaced those captures with a
// pflag-faithful WALK -- see the GH_API block -- for reasons the capture could
// not have been widened out of.)
//
// THE gh ROWS ARE NOT GATED, and that restraint is still the point: `gh pr
// view`, `gh issue list` and their siblings are pinned by LITERAL words at
// LITERAL positions AND have no writing argument form (swept against gh 2.92.0
// -- no flag on any of them writes a file), so their verdict is the
// subcommand's identity and no argument spelling can flip it. Gating them
// would refuse `gh pr list --search "is:open"` -- a plain read -- for no gain,
// and it is the same reasoning that keeps `nen watch until --command "gh pr
// checks 1"` read-only.
//
// ROUND TWO IS WHERE THE "IDENTITY" LABEL WAS MADE TO EARN ITSELF. Round one
// applied it to the git rows on the strength of "no argument spelling changes
// WHICH subcommand runs" -- a true sentence that answers the wrong question,
// because a subcommand can write on an argument of its own without any
// spelling changing. It disclosed `git diff --output=f`, `git show --output=f`
// and `git fetch --prune` in this very comment as "a known gap, reported
// rather than fixed in passing", and the next review verified all three still
// classifying [read-only] and refused the disclosure as a substitute for the
// fix. It was right to: this module may only err in the refusing direction, so
// a gap it can NAME is a gap it must close.
//
// Closed here, each verified live (git 2.53.0, gh 2.92.0, this environment):
//
//   * `git branch nen70-probe` classified [read-only] and `nen watch until`
//     CREATED the branch, in-binary, no shell involved -- round one's trailing
//     optional positional, added for `--list <pat>`, admitted the bare create
//     form too (and its own test pinned `git branch feature/x` as correct).
//     `git branch -v zzz` created one as well.
//   * `git remote update` fetched and rewrote the remote-tracking refs.
//   * `git log|diff|show --output f` wrote f, in both spellings -- and
//     `git log '--output' f` wrote it through a real shell, which is why
//     those three rows are line-scan-gated now rather than merely carrying a
//     named refusal.
//   * `git fetch --prune` deleted a ref; `git fetch origin main:local`
//     created a LOCAL branch. `git fetch` is an allowlist of its
//     provably-plain forms now.
//   * `gh api ... -X=DELETE` sent a DELETE and `... -ftitle=pwned` sent a
//     POST, both classified [read-only] -- so gh api's absence claims are
//     decided by a pflag-faithful WALK now, not by regexes over the raw line.
//
// WHAT IS STILL NOT CLAIMED, in the same idiom and without pretending it is
// smaller than it is: the git allowlist rows name the write forms this sweep
// FOUND. A writing option on `git log`/`diff`/`show` that nobody here has
// named would still ride the row on a scan-faithful line, exactly as
// `--output` did. The line-scan gate closes the laundering half of that
// (a quoted spelling cannot hide), the fail-closed default covers every
// subcommand not listed at all, and the enumerating half remains what it has
// always been: a claim only as good as the sweep behind it, restated here so
// the next round argues with a sentence rather than discovering one.
//
// THE SCAN-FAITHFULNESS INVARIANT (zheref/nen#31, rounds two through four).
// Every fail-open this module has shipped was ONE defect wearing a different
// costume each round: a whitespace split is not an argument vector, and a
// verdict that HINGED on that split trusted it anyway. Round one shipped no
// guard. Round two added a QUOTE tripwire, and the next review walked past it
// with a BACKSLASH in both directions (`--title x\ --dry-run` donates a
// `--dry-run` token the shell never produces -- one argument, no gate, the
// verb WRITES -- while `\--run` hides a write flag the shell does produce),
// with a quote-spliced `'--'`, and with a non-breaking space that JS's `\s`
// splits on and no shell does. Enumerating the dangerous characters loses
// that race; every round found another one. So the rule is inverted into an
// ALLOWLIST.
//
// WHICH READERS THE INVARIANT IS ABOUT (round four's correction). Round three
// phrased the claim as "the argv a real SHELL would build", and that reader
// set was wrong -- not too weak in shape, wrong in membership. A verdict from
// this module is a claim about EVERY reader the classified line reaches:
//
//   1. ../cli/args.ts -- ALWAYS, and on one path it is the ONLY reader. A
//      `nen watch until --command "..."` value never meets a shell at all:
//      ../watch/command.ts classifies the string, tokenises it with
//      ./command-line.ts and SPAWNS that argv directly (zheref/nen#288 -- a
//      whitespace split through v0.17.0). Round four's blocker lived exactly
//      there. Because that path has no shell, it is also the one path whose
//      metacharacter seam may reason over the tokeniser's argv rather than the
//      joined line -- on a POSIX host; see classifyWatchCommand for why not
//      yet on Windows.
//      args.ts strips ONE OR TWO leading dashes (`token.replace(/^--?/, "")`),
//      so `-run` IS `--run` to nen's own parser, while this module's flag scan
//      matched only `--run`/`--run=`. Every write flag in the table below was
//      reachable that way -- `nen wake fire ... -run`, `nen changelog collate
//      -write`, `nen epic next-wave -out x.md`, `nen canon mirror check
//      -markdown-out r.md` -- each classifying [read-only] while writing, and
//      worst of all inside a `nen watch until` that re-fires it every
//      interval. findFlagToken now matches what args.ts ACCEPTS, and a
//      structural coupling test (izanami.test.ts) drives every spelling
//      through the REAL parseArgs with each family's REAL FlagSpec rather
//      than through another hand-written list.
//   2. A POSIX SHELL (bash/sh), when the skill side hands the classified
//      string to one. ANALYSED: quoting, backslash escaping, `$`/backtick
//      expansion, globbing, field splitting, word-initial `#`.
//   3. POWERSHELL, on that same skill-side path under Windows. ANALYSED ONLY
//      IN PART. Three of its argument-mode behaviours were verified in this
//      repository's own environment to change the argv and are closed below
//      (word-initial `@` splatting, a `,` at a word boundary building an
//      array, and a parenthesised SUBEXPRESSION in argument position, which
//      #70 round two found running a whole second command -- `cmd /c echo
//      (whoami)` printed this machine's user name); the rest of its parser has
//      NOT been swept.
//   4. cmd.exe -- STILL NOT SWEPT, and now one verified vector poorer. Said
//      out loud rather than papered over. #70 round one wrote that the safe
//      set "happens to exclude every cmd metacharacter anyone here thought to
//      check", and then, one comment further down, turned that into a positive
//      claim that no second-command construct in cmd could get past
//      SHELL_METACHARS. The claim was false: `%VAR%` expansion happens BEFORE
//      cmd parses the line for special characters, so `cmd /c "echo start
//      %X%"` with X set to `&& whoami` printed `start` and then RAN whoami --
//      and `%` was not in the metacharacter set. `%` is in it now, but the
//      general position is unchanged and is the honest one: "we did not find
//      one" is not "we looked", and a module whose whole idiom is "resolve or
//      refuse, never guess" should not guess about a reader it never studied.
//
// So the guarantee this file can honestly make is: the allowlist is faithful
// to args.ts (pinned by a structural test), and faithful to a POSIX shell
// (pinned by the repro battery); for PowerShell it closes the three vectors
// that were actually found, and for cmd.exe it closes the one vector that was
// actually found and claims nothing beyond it. The fail-closed default is what
// covers the rest -- an unanalysed reader's metacharacter is refused if it is
// outside the safe set, which is the whole reason the guard is written this
// way round.
//
// THE READERS DISAGREE WITH EACH OTHER, and that is its own reason to refuse
// (#70 round two's correction to a reason, not to a behaviour). A verdict is a
// claim about EVERY reader, so a line the readers tokenize DIFFERENTLY is not
// provably anything -- even when each reader on its own is harmless. Verified
// here, with a program that prints its own argv: `A<U+00A0>--run` is ONE
// argument to bash and TWO to PowerShell. Round one explained the exotic-space
// refusal as "JS's \s+ splits where a real shell does not"; that is true of
// bash and false of PowerShell, and the refusal stands on the disagreement
// rather than on either half of it.
//
// The allowlist is applied in two halves:
//
//   (A) THE VERB PATH MUST BE PROVABLE, for EVERY policy. Every token this
//       module reads to decide WHICH verb runs -- `nen`, the pre-verb global
//       flags it skips, THEIR VALUES, the family, and the subcommand key --
//       must be drawn entirely from the safe set. Otherwise the word at that
//       position is not provably the word a shell puts there, so no row of
//       this table has been shown to apply at all: unknown.
//
//       This is the half round three found still open after round two's fix,
//       and it is why the "the verb identification cannot be laundered"
//       claim that guarded it was wrong. `nen --repo $FOO pr ready` reads to
//       the scan as the read-only `nen pr ready`, because the walk skips
//       `--repo`'s value WITHOUT LOOKING AT IT -- while a shell expanding
//       FOO='x label apply --run XX-PR-#1 --label wake' runs `nen label
//       apply --run`, a row THIS TABLE calls mutating. Word splitting after
//       expansion adds words the scan never saw, so "a split only ever cuts
//       a word into MORE pieces" is false, and with it the whole argument
//       that identity is scan-proof.
//
//   (B) A VERDICT THAT ALSO SCANS THE ARGUMENTS NEEDS THE WHOLE LINE.
//       dry-run-gated (the `--dry-run` token must be PRESENT), write-flag-
//       gated (the write flags must be ABSENT) and read-only-forwarding (a
//       bare `--` must be ABSENT) each rest on a scan of everything after
//       the verb, so each refuses unless every character of the line is in
//       the safe set -- refusing in its OWN direction (see the three bullets
//       above evaluateNenPolicy).
//
//       Half (B) has TWO obligations, and round three only stated the first.
//       Faithfulness is necessary -- the tokens must be the words the reader
//       sees -- but it is not SUFFICIENT: the scan must also recognize every
//       SPELLING that reader accepts for the flag it is looking for. A
//       perfectly faithful token list is still fail-open if `-run` and
//       `--run` are the same flag to args.ts and only one of them is on this
//       side of the comparison. findFlagToken carries that half.
//
// A plain "read-only" row needs only (A). Its verdict is VERB IDENTITY
// ALONE: `nen pr ready` and `nen watch until` never write whatever their
// arguments say (../watch/command.ts re-classifies its own --command against
// this very table and spawns it with NO shell), so once the verb is proven
// no argument mangling can flip it -- which is exactly why `nen watch until
// --command "gh pr checks 1"` stays read-only on a quoted line, as it must.
//
// THE SAFE SET is ASCII alphanumerics, space, tab, and - _ . / # @ : = , ~ +
// (see SCAN_FAITHFUL_CHARS), MINUS three of those characters in word-boundary
// position (see isScanFaithfulToken). Everything else, INCLUDING characters
// nobody has enumerated yet, lands on the refusing side by default -- which
// is the entire point of writing the guard this way round.

import { renderCommandLine, tokenizeCommandLine, type TokenizeRefusal, type TokenizeResult } from "./command-line.js";

export interface IzanamiInvocation {
  readonly commands: readonly string[];
  readonly condition: string;
}

export interface IzanamiParseError {
  readonly message: string;
}

export type IzanamiParseResult =
  | { readonly ok: true; readonly value: IzanamiInvocation }
  | { readonly ok: false; readonly error: IzanamiParseError };

const UNTIL = /\buntil\b/gi;

function lastMatch(text: string, pattern: RegExp): RegExpMatchArray | undefined {
  return [...text.matchAll(pattern)].at(-1);
}

// Two forms (skill §1): `<task> until <condition>` on one line, or `until
// <condition>` on its own line followed by one command per subsequent line.
export function parseIzanamiInvocation(raw: string): IzanamiParseResult {
  const lines = raw.split("\n").map((line): string => line.trim());
  const firstLine = lines[0] ?? "";
  if (firstLine === "" && lines.length <= 1) {
    return { ok: false, error: { message: "empty invocation. Expected '<task> until <condition>'." } };
  }

  const until = lastMatch(firstLine, UNTIL);
  if (until === undefined || until.index === undefined) {
    return { ok: false, error: { message: "no 'until <condition>'. Expected '<task> until <condition>'." } };
  }
  const task = firstLine.slice(0, until.index).trim();
  const condition = firstLine.slice(until.index + until[0].length).trim();
  if (condition === "") {
    return { ok: false, error: { message: "the condition is empty." } };
  }

  const rest = lines.slice(1).filter((line): boolean => line !== "");
  if (task === "" && rest.length === 0) {
    return {
      ok: false,
      error: { message: "no task and no commands to repeat -- expected a task on the first line, or a command per following line." },
    };
  }
  const commands = task === "" ? rest : [task];
  return { ok: true, value: { commands, condition } };
}

export type Classification = "read-only" | "mutating" | "unknown";

export interface ClassifyResult {
  readonly classification: Classification;
  readonly reason: string;
}

// Read-only gh/git subcommands (§2's left column), matched on the FIRST two or
// three tokens -- deliberately narrow, so `gh pr merge` does not accidentally
// match a `gh pr` prefix meant for `view`/`checks`/`list`.
//
// `git branch` and `git remote` are matched on their FORM, not just their
// subcommand name -- both have mutating flag forms (`git branch -D`, `git
// remote add`) that read the same "subcommand" as their read-only siblings.
// These two patterns admit only the listing forms; anything else (a flag
// outside this set) falls through to MUTATING_PATTERNS below or, failing
// that, to "unknown" -- never silently read-only.
//
// EVERY ROW ALSO DECLARES WHAT ITS VERDICT RESTS ON (zheref/nen#70). This is
// the same distinction NEN_VERB_TABLE already draws between a plain
// "read-only" policy (verb identity alone -- no scan, so no argument spelling
// can flip it) and its three scan-dependent siblings, carried over to the
// gh/git half so both halves are guarded by ONE rule instead of two:
//
//   * "identity"  -- the row pins its subcommand with LITERAL words at LITERAL
//     positions, and the subcommand HAS NO WRITING ARGUMENT FORM, so everything
//     after those words is arguments this verdict never needs to read. A quote,
//     a backslash or a Windows path in them cannot change what the line does --
//     which is what keeps `gh pr list --search "is:open"` a read.
//   * "line-scan" -- the row's read-only answer is a claim about the WHOLE
//     line ("only these listing flags", "no --output anywhere"). That is a
//     token scan wearing a regex, so #31's invariant binds it: a quote splices
//     a flag out of the claim's sight exactly as it spliced `--run` out of
//     nen's flag scan. Verified live before the gate, both classifying
//     [read-only]: `git branch '-D'` (a shell DELETES the branch -- and
//     MUTATING_PATTERNS misses it too, since it wants `(?:\s|^)-d` and the
//     quote is neither) and `git remote 'prune'` (a shell PRUNES the
//     remote-tracking refs).
//
// "IDENTITY" IS A CLAIM ABOUT THE SUBCOMMAND, AND #70's SECOND ROUND FOUND IT
// MADE FALSELY. Round one put `git fetch|log|diff|status|ls-tree|show` in one
// identity row on the strength of "no argument spelling changes WHICH
// subcommand runs" -- true, and beside the point, because three of those six
// subcommands WRITE on an argument of their own. Verified in this repository's
// own environment against git 2.53.0, each having classified [read-only]:
//
//   * `git log --output=f`, `git log --output f`, `git diff --output=f`,
//     `git show --output=f` -- all four created f. (`git status --output=f`
//     and `git ls-tree --output=f` are usage errors, which is why those two
//     stay identity rows.) And the laundered spelling writes too: through a
//     real shell, `git log '--output' f` created f, which is why a named
//     refusal alone would not have been enough and log/diff/show are now
//     line-scan rows whose claim is "no --output token anywhere".
//   * `git fetch --prune` -- deleted a remote-tracking ref. `git remote
//     update` -- fetched and created new ones. `git fetch origin main:local`
//     -- created the LOCAL branch `local`. `git fetch` is therefore an
//     allowlist of its provably-plain forms now, not a head-token match: a
//     flag chase would have to win every round, and this table's whole idiom
//     is the other shape.
//
// THE COST IS REAL AND PINNED (izanami.test.ts): `git log --grep "fix: thing"`
// and `git diff --stat "C:/Program Files/x"` were read-only under the identity
// row and refuse now. That is the same trade #31 made for every flag-dependent
// nen verb and #70 round one made for `gh api --jq '.name'` -- the caller's way
// out is the unquoted form. The gh rows keep their identity hinge because the
// same sweep found no writing argument form on any of them (`gh pr
// view|checks|list|diff|status`, `gh issue view|list`, `gh run view|list|watch`,
// `gh repo view` expose no flag that writes a file), so gating them would cost
// a plain read for nothing.
type ReadOnlyHinge = "identity" | "line-scan";

interface ReadOnlyRow {
  readonly pattern: RegExp;
  readonly hinge: ReadOnlyHinge;
  /**
   * For a line-scan row: what its WHOLE-LINE claim actually is, quoted back in
   * the refusal so a caller learns which claim went unprovable rather than a
   * generic "unfaithful line". Absent on identity rows, which make no such
   * claim.
   */
  readonly claim?: string;
}

// `git branch`'s listing form. THE TRAILING POSITIONAL IS THE POINT
// (zheref/nen#70 round two): round one wrote it as a free-floating
// `(\s+[^-\s]\S*)?$` so that `--list <pattern>` and `--contains <ref>` would
// fit -- and that same optional word admits the bare CREATE form. `git branch
// nen70-probe` classified [read-only] and `nen watch until` ACTUALLY CREATED
// the branch, in-binary, with no shell involved. Worse, round one's own test
// pinned `git branch feature/x` as correctly read-only.
//
// A positional is now admitted only IN THE COMPANY OF a listing flag that
// takes one. Verified against git 2.53.0 in this environment, which is what
// decides the membership of each half:
//
//   * `git branch -l zzz` and `git branch --list zzz` -- LIST by pattern, no
//     branch created (`-l` is `--list` in modern git). `git branch --contains
//     zzz` -- a ref argument; a bad one errors, it never creates.
//   * `git branch -a zzz` -- git REFUSES ("the -a, and -r, options to 'git
//     branch' do not take a branch name"), so `-a`/`-r` take no positional.
//   * `git branch -v zzz-v` -- CREATED the branch zzz-v. That form matched
//     round one's row too, and is closed by the same rule.
const GIT_BRANCH_LISTING =
  /^git\s+branch(?:\s+(?:(?:-l|--list|--contains)\s+[^-\s]\S*|-l|--list|-a|-r|-v|--contains|--show-current))*$/i;

// `git remote`'s listing form, closed the same way and for the same reason:
// round one's trailing `(\s+\S+)?$` took `update` for a remote NAME, and `git
// remote update` fetches every remote and rewrites the remote-tracking refs
// (verified: it created refs/remotes/origin/late on a fresh clone). A
// positional is admitted only after `show` or `get-url`, which are the two
// listing subcommands that take one.
const GIT_REMOTE_LISTING = /^git\s+remote(?:\s+-v)?(?:\s+(?:show|get-url)(?:\s+[^-\s]\S*)?)?$/i;

// `git fetch`'s provably-plain form. An ALLOWLIST rather than a flag chase,
// because the write forms are many and the module's own header says
// enumerating loses that race: only these read-safe flags, and only positionals
// that carry no `:` (a `<src>:<dst>` refspec writes a LOCAL ref -- verified:
// `git fetch origin main:local` created refs/heads/local) and no leading `+`
// (the force marker). `--prune`, `-p`, `--force` and every unlisted flag fall
// out of the row entirely.
const GIT_FETCH_PLAIN =
  /^git\s+fetch(?:\s+(?:-q|--quiet|-v|--verbose|--all|--dry-run|--progress|--no-progress|[^-+\s:][^\s:]*))*$/i;

const READ_ONLY_PATTERNS: readonly ReadOnlyRow[] = [
  { pattern: /^gh\s+pr\s+(view|checks|list|diff|status)\b/i, hinge: "identity" },
  { pattern: /^gh\s+issue\s+(view|list)\b/i, hinge: "identity" },
  { pattern: /^gh\s+run\s+(view|list|watch)\b/i, hinge: "identity" },
  { pattern: /^gh\s+repo\s+view\b/i, hinge: "identity" },
  { pattern: /^git\s+(status|ls-tree)\b/i, hinge: "identity" },
  {
    pattern: /^git\s+(log|diff|show)\b/i,
    hinge: "line-scan",
    claim: "no --output <file> anywhere on the line -- --output WRITES that file, on all three of log, diff and show",
  },
  {
    pattern: GIT_FETCH_PLAIN,
    hinge: "line-scan",
    claim: "only the read-safe fetch flags, and only positionals with no ':' refspec and no leading '+'",
  },
  {
    pattern: GIT_BRANCH_LISTING,
    hinge: "line-scan",
    claim: "only these listing flags, and a positional only where a listing flag takes one -- 'git branch <name>' CREATES",
  },
  {
    pattern: GIT_REMOTE_LISTING,
    hinge: "line-scan",
    claim: "only -v, 'show' or 'get-url', and a positional only after those two",
  },
];

// `gh api` is read-only ONLY for a verified GET: no explicit non-GET method,
// no `-f`/`-F`/`--field`/`--raw-field`/`--input` value (gh's own documented
// rule is that the method defaults to POST the moment any parameter is
// given -- https://cli.github.com/manual/gh_api, "the method is POST when
// any parameters are added"), and not the `graphql` endpoint (a query and a
// mutation are indistinguishable from the CLI form, so graphql is never
// treated as read-only).
//
// THOSE ARE ABSENCE CLAIMS OVER THE WHOLE LINE, which makes this row's
// read-only answer scan-dependent in the sense #31's invariant means, and it
// is therefore gated on isScanFaithfulLine (zheref/nen#70). The repro that
// proves the gate is load-bearing: `gh api repos/o/r/issues -X 'DELETE'`
// classified [read-only] on #70's parent, because a `([A-Za-z]+)` capture
// cannot match past the quote a real shell strips -- so the scan found no
// method at all and fell through to "GET by default", certifying a DELETE.
//
// THE ABSENCE CLAIMS ARE NO LONGER TESTED WITH REGEXES OVER THE RAW LINE
// (zheref/nen#70 round two), and the reason is that a regex over the raw line
// is a spelling chase this module already knows it loses. Two live fail-opens
// found it, both verified against the real gh 2.92.0 in this environment with
// GH_DEBUG=api printing the request line gh actually built:
//
//   * `gh api repos/o/r/issues -X=DELETE`  -> `DELETE /repos/o/r/issues`.
//     Round one's method regex had an `=` arm for `--method` and not for `-X`,
//     so no method was found and the line classified [read-only].
//   * `gh api repos/o/r/issues -ftitle=pwned` -> `POST /repos/o/r/issues`
//     (and gh's own 404 body names the create-an-issue endpoint). Round one's
//     field-flag regex demanded a word boundary after `-f`, which pflag's
//     ATTACHED value spelling does not provide -- so no field flag, no method,
//     [read-only].
//
// And a third spelling shows why "add the two missing arms" would have been
// the wrong repair: pflag GROUPS shorthands, so `gh api repos/o/r/issues -iX
// DELETE` and `-if title=pwned` are also a DELETE and a POST (both verified),
// and neither token starts with `-X` or `-f` at all.
//
// So the row is decided by a WALK of the argument vector under pflag's own
// rules -- long `--flag`/`--flag=v`/`--flag v`, shorthand clusters, attached
// and `=`-attached shorthand values -- against the flag table gh 2.92.0's own
// `gh api --help` prints (GH_API_LONG_FLAGS / GH_API_SHORT_FLAGS below, and
// classifyGhApi is the walk). A token the walk cannot place
// is not a gh api line this row has been shown to apply to: unknown. That is
// the same inversion SCAN_FAITHFUL_CHARS is, one level up.
const GH_API = /^gh\s+api\b/i;
const GH_API_GRAPHQL = /\bgraphql\b/i;

/**
 * What one gh api flag does to the verdict.
 *
 *   * "boolean"      -- takes no value and cannot write.
 *   * "value"        -- takes a value the walk must CONSUME (so the value is
 *                       never mistaken for the endpoint or for another flag),
 *                       and cannot write.
 *   * "method"       -- `-X`/`--method`. Its value decides the verdict.
 *   * "post-forcing" -- `-f`/`-F`/`--field`/`--raw-field`/`--input`. gh's
 *                       documented rule flips the method to POST the moment
 *                       any of these is given, whatever `-X` says.
 */
type GhApiFlagKind = "boolean" | "value" | "method" | "post-forcing";

// Exactly the flags `gh api --help` lists on gh 2.100.0, plus the one inherited
// flag it names (`--help`). A flag a newer gh adds is NOT here, so a line
// carrying it refuses rather than being assumed inert -- which is the
// fail-closed direction and the reason this is a table rather than a
// blocklist of the three dangerous ones.
//
// The table was read from gh 2.92.0 until #288's review; 2.100.0 adds exactly
// one flag, `--allow-escape-sequences`, entered as a no-value "boolean" after
// verifying against the real gh 2.100.0 (GH_DEBUG=api, unresolvable host) that
// it is one: it never takes the next argument (`--allow-escape-sequences
// -XDELETE` still sent DELETE; `... extra` failed "accepts 1 arg(s), received
// 2"), and it never changes the request (GET stayed GET, `-f` still POSTed).
// It only lets the response printer emit terminal escape sequences.
const GH_API_LONG_FLAGS: Readonly<Record<string, GhApiFlagKind>> = {
  "allow-escape-sequences": "boolean",
  cache: "value",
  field: "post-forcing",
  header: "value",
  help: "boolean",
  hostname: "value",
  include: "boolean",
  input: "post-forcing",
  jq: "value",
  method: "method",
  paginate: "boolean",
  preview: "value",
  "raw-field": "post-forcing",
  silent: "boolean",
  slurp: "boolean",
  template: "value",
  verbose: "boolean",
};

const GH_API_SHORT_FLAGS: Readonly<Record<string, GhApiFlagKind>> = {
  F: "post-forcing",
  H: "value",
  X: "method",
  f: "post-forcing",
  i: "boolean",
  p: "value",
  q: "value",
  t: "value",
};

const GH_API_POST_FORCING_REASON =
  "gh api with a -f/-F/--field/--raw-field/--input value -- gh defaults to POST once any parameter is given";

// Plain file reads (zheref/nen#31): the skill's allow table's "reading a
// file, running a checker script" column. Matched on the head token only --
// none of these utilities has a mutating flag form (`test`, in particular,
// never writes anything no matter its arguments) -- BUT only when the line
// carries no shell metacharacter -- checked once at classifyCommand's seam
// now, for these rows and every other one (zheref/nen#70): the utilities
// themselves are pure reads, while the SHELL around them is where the write
// would hide (`cat > file` truncates; `cat x; git push` runs a second command
// this head-token match would never see).
//
// `test`/`[` are admitted only when the FIRST predicate is a recognized
// read-only unary check (-e/-f/-d/-r/-s/-w/-x/-L/-h/-n/-z, optionally
// negated) -- deliberately the provable shape rather than "anything test
// accepts", and case-SENSITIVE because the predicate letters are (a
// hypothetical uppercase sibling must not ride in on /i).
const PLAIN_READ_PATTERNS: readonly RegExp[] = [
  /^cat(\s|$)/i,
  /^type\s+\S/i,
  /^head(\s|$)/i,
  /^tail(\s|$)/i,
  /^wc(\s|$)/i,
  /^stat\s+\S/i,
  /^test\s+(!\s+)?-[efdrswxLhnz]\b/,
  /^\[\s+(!\s+)?-[efdrswxLhnz]\b[^\]]*\]$/,
];

// The metacharacters that hand part of the line to the SHELL rather than to
// the command the line starts with: redirections, pipes, separators, command
// substitution -- and the line separators themselves, because an embedded
// newline or CR IS a second command in every shell (`cat a.txt\ngit push`).
// Unreachable as an execution vector through this binary (`parse izanami`
// splits on newlines before classifying, and `watch until` tokenizes with
// ./command-line.ts and spawns without a shell), but this classification is
// also consumed by the skill side, which may hand the string to a real shell --
// belt and braces, per the #31 review.
//
// THIS EXPRESSION IS THE RAW-LINE SEAM (classifyCommand). `nen watch until`
// asks the same question through the tokeniser instead and, on a POSIX host,
// refuses these characters only where a shell would act on them
// (zheref/nen#288) -- see classifyWatchCommand for why that path, and no
// other, may, and why Windows keeps this expression there too.
//
// APPLIED TO EVERY ROW SINCE zheref/nen#70, at classifyCommand's seam. It was
// #31's own rows only until then, which is what left `git log > out.txt`
// classifying read-only.
//
// RECONCILED WITH THE SET #70 NAMES (`>`, `>>`, `|`, `;`, `&`, backtick,
// `$(`, newline/CR): this expression covers all of them -- `>>` is two `>`,
// `&&`/`||` are `&`/`|` -- plus the `<` #31's rounds added for the redirection
// and the process substitution `<(cmd)` that read the other way.
//
// WIDENED BY THREE CHARACTERS IN #70's SECOND ROUND, and the widening is a
// RETRACTION rather than a discovery. Round one's comment in this place
// claimed that "every construct that adds a SECOND COMMAND in bash, PowerShell
// or cmd.exe passes through one of these characters". That was a guess about
// two readers this module had not swept -- exactly what the header's honesty
// section forbids -- and it is false in both. Verified in this repository's
// own environment, and each line classified [read-only] on the round-one
// commit:
//
//   * `(` and `)` -- POWERSHELL runs a parenthesised subexpression in ARGUMENT
//     position and substitutes its output. `cmd /c echo (whoami)` printed this
//     machine's user name, so `git log (git push)` is `git push` RUNNING, with
//     its output handed to git log as an argument. (`$(` was already in the
//     set; `(` alone subsumes it, so the `$(` alternation is gone as a
//     duplicate, not as a relaxation.)
//   * `%` -- CMD.EXE expands `%VAR%` BEFORE it parses the line for special
//     characters, so an expansion can inject the very separator the scan was
//     looking for. With X set to `&& whoami`, `cmd /c "echo start %X%"`
//     printed `start` and then ran whoami. `git diff %X%` is that shape.
//
// The header's reader list still says cmd.exe has not been SWEPT, and that
// stays true: what changed is that this module no longer claims the set is
// complete for a reader it never studied. It claims only what was verified,
// and refuses the characters it found.
//
// NONE OF THE THREE IS A NEW CLASS. All three were ALREADY outside
// SCAN_FAITHFUL_CHARS, so every scan-dependent row has refused them since #31;
// the identity rows were the only place they got through, and the seam is
// where that is closed once for all rows.
//
// THE COST, stated rather than discovered later: `%` refuses `git log
// --pretty=%h` and `gh api` paths carrying a percent-encoded segment, and `(`
// refuses a parenthesised grep pattern. Those are plain reads. It is the
// refusing direction, which is the only direction this module is allowed to
// err in, and the caller's way out is the unformatted read.
const SHELL_METACHARS = /[|;&<>()%`\n\r]/;

/**
 * The one refusal every read-only row shares, so a caller reading it on a `git
 * log` line and on a `cat` line learns the same rule once. ACTIONABLE, as this
 * repository's refusals are required to be: it says what to do instead rather
 * than only what was refused.
 *
 * IT QUOTES THE CALLER'S OWN LINE (zheref/nen#70 round two). Round one
 * hard-coded `git log > out.txt` as the example for every family, so a caller
 * who typed `git diff %X%` was answered with a sentence about some other
 * command -- and a refusal a caller does not believe is a refusal they route
 * around. The CR and LF that are themselves in the set are rendered as `\r`
 * and `\n` rather than pasted, so the reason stays one readable line.
 *
 * A LITERAL SINGLE QUOTE in the line gets the same treatment (zheref/nen#76
 * review), for the same reason: rendered unescaped, it closes this message's
 * OWN wrapping quote early -- `cat 'a.txt' | tee b.txt` produced `...so 'cat
 * 'a.txt' | tee b.txt' is no longer...`, which reads as three quoted spans
 * rather than one line. Escaped to `\'`, alongside `\r`/`\n` above, so a quote
 * in the caller's own line can never be mistaken for this message's wrapping.
 *
 * A LITERAL BACKSLASH gets escaped FIRST, before any of the above (zheref/nen
 * #98 adversarial review of #76's fix): the quote-escaping step above turns
 * every `'` into `\'`, but a line that already carried its OWN backslash
 * right before a quote -- `cat 'C:\foo\' > log.txt`, a Windows path with a
 * trailing backslash inside the quotes -- left that pre-existing `\` sitting
 * right next to the escape this function inserts, rendering as `\\'` with no
 * way to tell the caller's own backslash apart from this function's escape.
 * Doubling every backslash to `\\` before the quote pass restores the usual
 * escaping invariant (`\\` is always one literal backslash, `\'` is always
 * one literal quote), so the two-character groups never collide regardless
 * of what precedes a quote in the caller's line.
 */
function shellMetacharRefusal(command: string): string {
  const shown = command
    .replace(/\\/g, "\\\\")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/'/g, "\\'");
  return `a shell metacharacter (>, >>, |, ;, &, <, (, ), %, a backtick, a newline or a CR) hands part of this line to the SHELL rather than to the command it starts with, so '${shown}' is no longer the single command any row could vouch for. Watch the bare read, and run the redirection or the second command yourself.`;
}

// Explicitly refused (§2's right column), named rather than left to fall
// through to "unknown" -- the skill states them, so the refusal message can
// name the actual rule instead of a generic "not on the allowlist". Checked
// FIRST, so a mutating flag form of an otherwise read-only subcommand (`git
// branch -D`, `git remote add`) always wins over the allowlist below.
//
// A NAMED REFUSAL IS NEVER LOAD-BEARING FOR SAFETY HERE, and that is what lets
// these stay plain head-anchored regexes while the allowlist rows had to
// become walks: every arm below can only turn a line MORE refused. When one of
// them misses a laundered spelling the line simply falls through to the
// allowlist row, which is gated. So a miss here costs a good refusal MESSAGE,
// never a certification.
//
// FOUR ARMS ADDED IN zheref/nen#70's SECOND ROUND, each for a write the round
// before let through as [read-only] and each verified against git 2.53.0 in
// this environment (see GIT_BRANCH_LISTING and the ReadOnlyRow comment for the
// transcripts):
//
//   * `git branch <name>` (one or two bare positionals) CREATES the branch --
//     the form `nen watch until` was observed actually creating, in-binary.
//   * `git remote update` fetches every remote and rewrites the
//     remote-tracking refs.
//   * `git fetch --prune`/`-p`/`--force`/... deletes or force-updates refs.
//   * `git log|diff|show --output <file>` WRITES that file, in both the `=`
//     and the space spelling.
const MUTATING_PATTERNS: readonly RegExp[] = [
  /^git\s+(push|commit|merge|tag|rebase|reset|clean)\b/i,
  /^git\s+checkout\s+-b\b/i,
  /^git\s+branch\b.*(?:\s|^)(-(d|m)\b|--(delete|move)\b)/i,
  // The positional's head is deliberately NARROWER than the allowlist row's
  // `[^-\s]`: a NAMED refusal must be sure what it is naming, and `git branch
  // '-D'` is a DELETE to a real shell, not the create this arm describes. Only
  // an ordinary branch-name head is claimed here; the laundered spellings fall
  // through to the gated allowlist row, which refuses them as unprovable.
  /^git\s+branch(?:\s+[A-Za-z0-9_.\/]\S*){1,2}\s*$/i,
  /^git\s+remote\s+(add|remove|rm|set-url|rename|prune|set-head|update|set-branches)\b/i,
  /^git\s+fetch\b.*\s(?:-p|-P|-f|-u|--prune|--prune-tags|--force|--update-head-ok)\b/i,
  /^git\s+(log|diff|show)\b.*\s--output(?:=|\s|$)/i,
  /^gh\s+(pr|issue)\s+(create|edit|close|merge|comment|review|reopen)\b/i,
  /^gh\s+(label|release)\s+(create|edit|delete)\b/i,
];

// ---------------------------------------------------------------------------
// nen's own verb surface (zheref/nen#31).
//
// ONE ENTRY PER REGISTERED VERB FAMILY, and the shape is deliberately a
// closed union of five policies rather than a predicate function per verb:
// the table is DATA an exhaustiveness test can diff against
// ../cli/registry.ts's COMMANDS list, and a reviewer can read one entry and
// know exactly which invocations it admits.
//
//   * "read-only"        -- every form reads: gh/git reads, local file reads,
//                           or pure computation. Flags only select and format.
//                           The verdict is verb identity alone; no scan.
//   * "read-only-forwarding"
//                        -- reads by itself, BUT hands everything after a
//                           bare `--` to another program, so its read-only
//                           claim also depends on there being no `--` -- a
//                           scan, and therefore scan-faithfulness-gated. Only
//                           `nen dev test` and `nen dev lint` are in this
//                           class today: they are the only two verbs in the
//                           binary that read ParsedArgs.passthrough at all
//                           (`nen dev replay` ignores it, and stays plain
//                           "read-only").
//   * "mutating"         -- every form writes somewhere (GitHub, the working
//                           copy, a ledger file). No flag makes it a read.
//   * "dry-run-gated"    -- WRITES BY DEFAULT; a named read gate is what
//                           certifies a form of it, so read-only requires one
//                           of those tokens present. `--dry-run` is always a
//                           gate; `alsoRead` names any others, and two rows
//                           carry one (see that field).
//   * "write-flag-gated" -- READS BY DEFAULT; any of the named flags makes it
//                           write, so read-only requires them all absent.
//
// THE TABLE IS NOT IMPORTED FROM THE REGISTRY, and cannot be: the registry
// imports ../watch/command.ts, which imports this module -- a runtime import
// the other way would be a cycle. The exhaustiveness lives in the TEST
// (izanami.test.ts), which may import both sides freely; a registered family
// missing here, or a stale key naming no registered family, turns the build
// red. A SUBCOMMAND that drifts in unclassified needs no test at all: the
// lookup below falls through to "unknown", which refuses.
//
// FLAG DETECTION IS TOKEN-LEVEL -- a /[ \t]+/ split of the line -- and that
// split reproduces the argv this line's readers build only on a SCAN-FAITHFUL
// line (see this file's header for who those readers are, and for why the
// guard is a safe-set allowlist rather than a list of the characters previous
// rounds got caught by). The three policies whose read-only answer HINGES on
// that split therefore refuse an unfaithful line outright, each in its own
// refusing direction:
//
//   * dry-run-gated        -> mutating. The verb writes by default, so an
//     unprovable gate is no gate. This is the direction round two got wrong
//     twice: `--title "add --dry-run support"` and `--title x\ --dry-run`
//     both donate a `--dry-run` token to the scan that no shell produces.
//   * write-flag-gated     -> unknown. The claim is the write flags'
//     ABSENCE, and an unfaithful line can splice one out of sight ('--run'
//     and \--run are both --run to a shell, neither is the token --run to
//     the scan). A MUTATING hit still fires FIRST and unconditionally,
//     because that direction only ever over-refuses.
//   * read-only-forwarding -> unknown. The claim includes "no bare `--`",
//     and `nen dev test '--' -u` is a bare `--` to every real shell, which
//     hands vitest its snapshot-REWRITING flag.
//
// THE ARGUMENT half of the guard lives INSIDE the flag-dependent evaluation
// (see evaluateNenPolicy), deliberately NOT in SHELL_METACHARS: a quote or a
// backslash is legitimate shell -- `nen watch until --command "gh pr checks
// 1"` must stay read-only, and a plain read of a Windows path must not start
// refusing -- and it is only a token SCAN that they make unsound, so only
// classifications that HINGE on such a scan refuse them. The VERB-PATH half
// (unprovableVerbPath) binds every policy including those rows, because
// identifying the verb is itself a scan -- see half (A) of the file header.
//
// A FAITHFUL SCAN IS NOT YET A CORRECT ONE (#31 round four). Faithfulness
// says the scan's tokens ARE the reader's arguments; it says nothing about
// whether the scan recognizes the reader's SPELLINGS for a given flag. The
// gates below state their spelling rule explicitly, and they do not all agree
// -- "matching more spellings" is only safe in the direction each gate falls
// back to when the match misses:
//
//   * the WRITE-FLAG side asks "is a write flag present", so it matches every
//     spelling ../cli/args.ts accepts -- `--run`, `-run`, `--out=x`, `-out=x`
//     -- since args.ts strips one OR two dashes. Matching one spelling too
//     many only over-refuses. See findFlagToken.
//   * `dry-run-gated`'s gate asks "is the read gate present" on a verb that
//     WRITES BY DEFAULT, so a spelling it fails to match still falls back to
//     `mutating` -- the same safe direction the write-flag side falls back
//     to -- and it stays on the exact `--dry-run` token: `--dry-run=<x>` is
//     refused by args.ts on a boolean flag and could mean the opposite to
//     another tool, and the single-dash `-dry-run` -- which really would run
//     as a dry run -- is left unmatched too, costing only an over-refusal.
//   * `dry-run-only`'s gate asks the SAME question, but has no writes-by-
//     default fallback: a spelling it fails to match falls back to `unknown`
//     for a line this table can otherwise PROVE is a read (zheref/nen#120
//     thread 2 -- `nen shu tools -dry-run` really is `--dry-run` to
//     ../cli/args.ts, which strips one dash or two alike, and a dry run on
//     this verb spawns nothing whatever, probes included;
//     ../shu/tools.test.ts pins that from both sides). So it uses
//     findFlagToken too, matching `-dry-run` alongside `--dry-run` -- the
//     same helper the write-flag side uses, because here missing a spelling
//     is not the safe direction. It still excludes `--dry-run=<x>` /
//     `-dry-run=<x>`: `dry-run` is a boolean flag on `shu tools`
//     (../shu/command.ts's SHU_SUBCOMMAND_FLAGS) and args.ts refuses an
//     inline value on a boolean outright, so that spelling can never actually
//     run as a dry run and is left in `unknown` rather than promoted --
//     matching the reader's own refusal instead of guessing what another
//     tool would have made of it.

export type NenVerbPolicy =
  | { readonly kind: "read-only"; readonly why: string }
  | { readonly kind: "read-only-forwarding"; readonly why: string }
  | { readonly kind: "mutating"; readonly why: string }
  /**
   * WRITES BY DEFAULT; a named read gate is what certifies a form of it.
   *
   * `--dry-run` IS ALWAYS ONE OF THE GATES and `alsoRead` names any others. It
   * is empty on twenty-nine of the thirty-one rows that carry this kind, and it
   * is not a way to widen the certified set cheaply: a flag belongs there only
   * when the form it selects starts only nen's own fixed-argv reads -- no
   * argv a declaration supplied, and no caller value that could reach a
   * child as an option -- a property of nen, pinned from both sides by that
   * verb's own suite, rather than one that merely looks harmless. `nen shu
   * test-report --from-artifacts` is one: it reads a file the declaration
   * names and starts nothing. `nen shu coverage --from-capture` is the other
   * (zheref/nen#250): it reads the reports the declaration names and starts
   * only git reads whose argv nen fixed -- the one caller value among them,
   * `--base`, is refused when it begins with '-' and verified as a commit
   * behind `--end-of-options` before any of them runs. A flag whose safety
   * depended on somebody else's argv would belong in `writeFlags` on a
   * different kind, or nowhere.
   */
  | { readonly kind: "dry-run-gated"; readonly alsoRead?: readonly string[]; readonly why: string }
  /**
   * READS BY DEFAULT; any of the named flags makes it write. `dryRunReads`
   * (zheref/nen#291) marks a row whose write form is itself DRY-RUN-GATED: a
   * write flag beside the exact `--dry-run` token, on a scan-faithful line,
   * is a read -- the same gate, exact-token rule and faithfulness rule
   * `dry-run-gated` applies, so a spelling the scan misses still falls back
   * to `mutating`. Set only where the verb's own suite pins that its dry run
   * writes nothing (`canon pin --write --dry-run`).
   */
  | { readonly kind: "write-flag-gated"; readonly writeFlags: readonly string[]; readonly dryRunReads?: boolean; readonly why: string }
  /**
   * ONLY THE EXPLICIT DRY RUN IS A READ; the bare form is `unknown` and a write
   * flag is `mutating`. The sixth kind, and the narrowest.
   *
   * WHY IT IS NOT ONE OF THE OTHER FIVE. It exists for a verb with THREE
   * distinct answers rather than two, and no existing kind can say all three:
   *
   *   * `write-flag-gated` would certify the bare form READ-ONLY. For `shu
   *     tools` that is a claim about somebody else's argv -- the version probes
   *     it spawns come out of the TARGET repository's declaration -- and it is
   *     exactly the claim every executing row in the `shu` family is `DRY`
   *     rather than `RO` to avoid making.
   *   * `dry-run-gated` would call the bare form MUTATING. That is a different
   *     false statement: a declared version probe is not certified read-only,
   *     and it is not evidence of a write either. `unknown` is the honest
   *     verdict for "this line runs a program nen did not choose"; both refuse,
   *     and only one of them is true.
   *   * leaving the row OUT would classify EVERY form `unknown`, including the
   *     dry run -- the exact regression the four missing `shu` rows were fixed
   *     for, where the docs promised `--dry-run` was watchable and the table
   *     refused it.
   *
   * The `--dry-run` form IS certified, because on this verb a dry run spawns
   * nothing at all -- not even a probe -- which is a property of nen that
   * ../shu/tools.test.ts pins from both sides, rather than a claim about a
   * declaration.
   */
  | { readonly kind: "dry-run-only"; readonly writeFlags: readonly string[]; readonly why: string };

export interface NenFamilyEntry {
  /**
   * Policies keyed by subcommand. A two-token key ("mirror check") is tried
   * before the one-token key; "*" covers a family whose flags, not a
   * subcommand, select the behaviour (stop, warmup) or whose every
   * subcommand shares one policy (parse). A subcommand matching NO key
   * classifies "unknown" -- never assumed safe.
   */
  readonly subcommands: Readonly<Record<string, NenVerbPolicy>>;
}

const RO = (why: string): NenVerbPolicy => ({ kind: "read-only", why });
const RO_FWD = (why: string): NenVerbPolicy => ({ kind: "read-only-forwarding", why });
const MUT = (why: string): NenVerbPolicy => ({ kind: "mutating", why });
const DRY = (why: string): NenVerbPolicy => ({ kind: "dry-run-gated", why });
/** The same, plus the flags whose form also starts nothing. See `alsoRead`. */
const DRY_OR = (alsoRead: readonly string[], why: string): NenVerbPolicy => ({
  kind: "dry-run-gated",
  alsoRead,
  why,
});
const GATED = (writeFlags: readonly string[], why: string): NenVerbPolicy => ({
  kind: "write-flag-gated",
  writeFlags,
  why,
});
/** The same, with the write form itself dry-run-gated. See `dryRunReads`. */
const GATED_DRY = (writeFlags: readonly string[], why: string): NenVerbPolicy => ({
  kind: "write-flag-gated",
  writeFlags,
  dryRunReads: true,
  why,
});
const DRY_ONLY = (writeFlags: readonly string[], why: string): NenVerbPolicy => ({
  kind: "dry-run-only",
  writeFlags,
  why,
});

// `nen dev test -- -u` would hand vitest its snapshot-REWRITING flag, so the
// dev family is read-only only without a passthrough `--`; with one, the
// classification is "unknown" rather than "mutating" -- what runs behind the
// separator is the underlying tool's business, not provably either way.
//
// TWO of the three dev subcommands actually FORWARD that passthrough: ../dev/
// command.ts hands `context.args.passthrough` to runDevTest/runDevLint, which
// splice it back behind a `--` in the argv they spawn (../dev/test.ts's
// devTestArgv, ../dev/lint.ts's devLintArgv). `dev replay` reads only
// --slice-dir and forwards nothing. That difference is why they carry
// different policies below: for test/lint the read-only claim depends on the
// `--` SCAN finding nothing, which makes it scan-faithfulness-gated (#31
// round three); for replay the claim is verb identity alone. A test pins the
// coupling from both sides, so a future verb that starts forwarding
// passthrough cannot quietly keep a plain read-only row.
//
// A DELIBERATE NARROWING, stated the way this module's header states its
// other deviations: the old skill's allow-table row read "running a checker
// script" -- ANY checker. This port admits only nen's OWN `dev test|lint|
// replay`, whose behaviour ships in this repository and is provable; an
// arbitrary checker (`bash scripts/x.sh`, `./check.sh`, `bun run lint`)
// is a name pointing at code this classifier cannot see, so it stays
// "unknown" and refuses, like every other unlisted head token. A caller
// who needs an arbitrary script watched runs the watch by hand -- the same
// fail-closed trade the rest of this table makes.
const DEV_FORWARDING_CHECKER = RO_FWD(
  "runs this checkout's own checker harness (izanami's 'running a checker script' row), but forwards everything after a bare '--' to bun -> vitest/eslint",
);
const DEV_CHECKER = RO("runs this checkout's own checker harness -- the 'running a checker script' row of izanami's allow table");

export const NEN_VERB_TABLE: Readonly<Record<string, NenFamilyEntry>> = {
  // zheref/nen#508. Without --query it reads the --contract file and, under
  // --repo, package.json, the one selected lockfile and the row's
  // auditConfigKeys files present (or every Package.resolved the Swift reader
  // finds at the root and in .xcodeproj/.xcworkspace bundles), and writes
  // nothing. --query POSTs every pin
  // to the endpoint a caller's contract names: still no write, but it is
  // network egress of the tree's dependency list to a host the contract chose,
  // so it is not watchable unattended -- the same fail-closed trade as a write.
  audit: {
    subcommands: {
      deps: GATED(["--query"], "--query sends every dependency pin to the contract's OSV endpoint"),
    },
  },
  backlog: {
    subcommands: {
      fetch: RO("fetches open issues and PRs over gh api reads"),
      order: RO("orders a pre-fetched row set -- pure computation"),
    },
  },
  board: {
    subcommands: {
      build: RO("assembles a board from rows already fetched"),
      render: RO("renders a board JSON as a table"),
      diff: RO("diffs two board snapshots"),
    },
  },
  canon: {
    subcommands: {
      resolve: RO("resolves a repo's handbook set from the registry"),
      // Reads the canon pin off the consumer's own registry and prints it. No
      // write of any kind, so it is watchable -- and it has to be classified at
      // all, or a caller that classifies before running (the limbo path) refuses
      // it as unclassified rather than reading the pin it exists to read.
      //
      // --write MOVES the pin (zheref/nen#291): it rewrites one value in the
      // consumer's nen/repos.json, so it is a write -- unless --dry-run sits
      // beside it, which prints before -> after and writes nothing. The bare
      // form stays the read it always was.
      pin: GATED_DRY(["--write"], "--write rewrites maintained_tools[].pinned in the consumer's nen/repos.json unless --dry-run is given"),
      // Resolves where the canon checkout is from the consumer's declaration
      // and the environment, then verifies it with read-only git calls
      // (rev-parse, remote get-url, status --porcelain). It fetches nothing
      // and moves no checkout (zheref/nen#294).
      checkout: RO("resolves and verifies the canon checkout with read-only git; fetches and writes nothing"),
      // DRY, not MUT: --dry-run reports every write and performs none, so the
      // dry form is a read and belongs inside a watch. The old row also named
      // --out-dir, a flag this verb no longer takes -- it writes into the
      // consumer's own declared surfaces, resolved from --repo.
      "mirror generate": DRY(
        "writes and deletes mirror files in the consumer's declared surfaces unless --dry-run is given",
      ),
      "mirror check": GATED(["--markdown-out"], "writes the drift report to --markdown-out"),
      // The canon prose verbs (SDD piece N9): pure reads of the checkout, plus
      // git merge-base/diff/show/ls-files under --base and --leaves.
      lint: RO("reads the rules contract, the baseline and the canon's Markdown, and under --base git merge-base, diff and show; writes nothing"),
      "clause cites": RO("reads request, clause homes and a caller-declared status vocabulary; writes nothing"),
      "clause check": RO("reads one Markdown file, a base file or git object, and under --leaves git ls-files and diff; writes nothing"),
    },
  },
  changelog: {
    subcommands: {
      "fragment-required": RO("decides whether a change owes a fragment -- reads only"),
      collate: GATED(["--write"], "rewrites the changelog and deletes collated fragments"),
      completeness: RO("reconciles 'git log --merges' against the changelog -- reads only"),
    },
  },
  classify: {
    subcommands: {
      labels: RO("validates the taxonomy file and prints its label set -- reads one file"),
      // READS BY DEFAULT: the bare form and --dry-run only compare the
      // taxonomy with the consumer's nen/labels.json. --write rewrites that
      // file; --sync edits GitHub. A `--write --dry-run` or `--sync --dry-run`
      // line is a read in fact, and is refused here all the same -- the safe
      // direction, since either write flag's presence is enough.
      install: GATED(["--write", "--sync"], "--write rewrites nen/labels.json and --sync creates/updates GitHub labels"),
      status: RO("reports each issue's classification labels -- gh reads only"),
      // NOT dry-run-gated, for label apply's reason: every invocation appends a
      // ledger line per label, dry run included, so no form is a pure read.
      apply: MUT("appends a ledger line per label on every call (dry run included), and edits GitHub with --run"),
    },
  },
  color: { subcommands: { status: RO("resolves a colour by the repository's own precedence") } },
  commit: {
    subcommands: {
      format: RO("formats and validates a message; never runs git commit"),
      // READ-ONLY, WITH THE WHOLE OF WHAT IT DOES STATED. It reads
      // `.nen/proof/<lane>.json` and hashes the working copy through git
      // plumbing -- `git add -A` into a SCRATCH index it removes, then
      // `git write-tree`. The repository's own index is not read or written, no
      // ref moves, and no tracked file changes; the unreferenced objects git
      // writes for file contents are what `git status` already writes, and gc
      // collects them. Nothing a later reader observes as a change, which is
      // what this table's read-only row means.
      check: RO(
        "reads a lane's build proof and hashes the working copy through git plumbing (a scratch index, never the repository's own); it writes no file, moves no ref and refuses no commit",
      ),
      write: MUT("commits the index -- git commit -F on a validated message file; a local write, but a write"),
    },
  },
  debug: {
    subcommands: {
      launch: DRY("writes IDE debug configs and opens the canonical IDE unless --dry-run is given"),
      canon: RO("prints the stack-to-IDE table; reads nothing from the worktree"),
      lifecycle: RO("prints nen/workflow.json lifecycle.mode; reads one file"),
    },
  },
  decisions: { subcommands: { summary: RO("reads and counts nen/decisions.json; writes nothing") } },
  dev: { subcommands: { test: DEV_FORWARDING_CHECKER, lint: DEV_FORWARDING_CHECKER, replay: DEV_CHECKER } },
  direct: {
    subcommands: {
      registry: RO("validates the model-direction registry file and prints it -- reads one file"),
      // READS BY DEFAULT: the recommendation is computed from three local files
      // and printed. --record writes the result under .nen/direct/<name>.json,
      // a local write, so its presence alone moves the line out of read-only.
      resolve: GATED(["--record"], "--record writes the result to .nen/direct/<name>.json under --repo"),
      answer: MUT("rewrites the .nen/direct/<id>.json record with the picker's decision -- a local write, every time"),
    },
  },
  effort: { subcommands: { classify: RO("classifies an effort -- pure computation") } },
  epic: { subcommands: { "next-wave": GATED(["--out"], "writes the rewritten body to --out") } },
  exits: { subcommands: { "*": RO("prints the exit vocabulary the binary carries -- reads nothing") } },
  fanout: {
    subcommands: {
      compute: RO("computes the fan-out set from git/workflow reads"),
      record: MUT("appends rows to the fan-out ledger file"),
    },
  },
  // zheref/nen#603: --paths-from reads one caller-named declaration file (a
  // bounded regular-file read); nothing is written in any flag combination.
  gate: { subcommands: { derive: RO("derives a gate from a changed-file set -- computation plus reads only: git for --range, and the caller-named --files-from / --paths-from files") } },
  goal: {
    subcommands: {
      check: GATED(["--hook"], "hook adapters write session state and evidence; ordinary checks only read"),
      freeze: MUT("creates an immutable session scope snapshot"),
    },
  },
  idea: { subcommands: { file: DRY("creates a GitHub issue unless --dry-run is given") } },
  issue: {
    subcommands: {
      search: RO("the four duplicate searches -- gh reads only"),
      "open-pr-check": RO("checks for open PRs referencing an issue -- gh reads only"),
      file: DRY("creates a GitHub issue unless --dry-run is given"),
      // Dry-run-gated like its issue-family siblings, and NOT "read-only
      // because it only comments": posting a comment is a public write on
      // someone else's timeline, and the verb's own --dry-run is the only form
      // that provably sends nothing (../issue/command.ts prints the argv and
      // the exact bytes and returns before postComment).
      comment: DRY("posts a caller-supplied comment on GitHub unless --dry-run is given"),
      // Dry-run-gated for the same reason 'attach-sub' below is: --dry-run
      // STILL reads GitHub (to certify the number is an issue, not a pull
      // request), but that read never writes -- the same "still reads GitHub"
      // shape the shared --dry-run-discipline table already documents for
      // this family's other two certifying verbs.
      "edit-body": DRY("replaces an issue's body via gh issue edit --body-file unless --dry-run is given; --dry-run still reads GitHub to certify the number is an issue"),
      "attach-sub": DRY("attaches sub-issues unless --dry-run is given"),
      "consolidate-close": DRY("attaches and closes issues unless --dry-run is given"),
      "chain-position": RO("computes a chain position -- pure computation"),
      terminus: RO("computes a chain terminus -- pure computation"),
      // Read-only BY RULING (recorded on this verb's PR, zheref/nen#332's
      // delivery): it proposes closures and never
      // performs one, so there is no write for a --dry-run to gate.
      reconcile: RO("proposes closures for issues a landed PR already closes -- gh reads only"),
      "body-check": RO("checks an issue body against a caller catalogue -- file or gh reads only"),
      questions: RO("counts open and resolved questions in an issue body -- file or gh reads only"),
      criteria: RO("lists the AC rows of an issue body -- file or gh reads only"),
    },
  },
  label: {
    subcommands: {
      // NOT dry-run-gated, despite --run existing: EVERY invocation appends a
      // ledger line (src/label/command.ts, "every call writes a ledger line,
      // dry run or not"), so no form of this verb is a pure read.
      apply: MUT("appends a ledger line on every call (dry run included), and edits GitHub with --run"),
    },
  },
  labels: {
    subcommands: {
      sync: DRY("creates/updates GitHub labels unless --dry-run is given"),
      rename: DRY("renames GitHub labels in place unless --dry-run is given"),
    },
  },
  loop: { subcommands: { slots: RO("counts concurrency budgets from a report file, or from a run's manifest and live reads (--from-run: gh pr view, pr ready, git worktree list)") } },
  phase: {
    subcommands: {
      begin: MUT("writes an entry to the .nen/phases/<effort>.json ledger -- a local write, but a write"),
      end: MUT("closes an entry in the .nen/phases/<effort>.json ledger -- a local write, but a write"),
      show: RO("prints the ledger; reads one file"),
      list: RO("lists every effort's ledger under the common dir and each checkout's older .nen/phases/ (git rev-parse, git worktree list); writes, moves and locks nothing"),
    },
  },
  parse: { subcommands: { "*": RO("parses a grammar; never executes what it classified") } },
  pr: {
    subcommands: {
      ready: RO("reports CON-32 readiness -- reads GitHub, never labels, merges or comments"),
      // zheref/nen#456: the open-PR added-lines read and the next-free-id read.
      "added-lines": RO("reads immutable PR merge-base/head blobs through gh; writes nothing"),
      "next-id": RO("reads base and open-PR ids through gh; reserves and writes nothing"),
      // zheref/nen#663: the same reads `pr ready`'s version-collision limb makes.
      "version-collision": RO("reports one pull request's live plugin-version collision -- reads GitHub (GraphQL queries -- the pull request snapshot and open pullRequests by cursor -- never a mutation; REST GETs of git refs, compare, contents, pull request files), never labels, merges or comments"),
      staleness: RO("computes staleness from a wakes file -- pure computation"),
      "body-check": RO("checks a body against requirements -- reads files only"),
      // fetch/next-blocker run ../pr/fetch.ts's REST reviews call, which is
      // a read ONLY because reviewsArgv pins an explicit `--method GET`:
      // gh's documented default flips to POST the moment any -f/-F
      // parameter rides along (the very rule the gh api walk above refuses
      // in raw form), and a POST to /pulls/<n>/reviews CREATES a
      // pending review. The #31 review caught these two rows certifying the
      // then-unpinned call as read-only -- the same defect zheref/nen#19
      // fixed module-wide (every argv ../pr/fetch.ts builds now names its
      // method explicitly, held by fetch.test.ts's sweep test); on top of
      // that, izanami.test.ts asserts the classification-to-argv COUPLING
      // from this side, so the rows cannot silently go false again no
      // matter which module a refactor touches first.
      fetch: RO("one typed PR snapshot -- gh reads only (its REST reviews call pins --method GET)"),
      converge: RO("compares closing issues' AC rows with the PR body's verify rows -- gh pr view and gh api issue reads only"),
      "next-blocker": RO("reports the first blocking condition -- reads only (same pinned-GET fetch)"),
      "cascade-main": MUT("merges the trunk into the branch and pushes; --no-push still merges locally (a working-tree/index mutation), so it stays mutating in every spelling"),
      retarget: MUT("gh pr edit --base"),
      // Dry-run-gated (zheref/nen#160), the same shape 'edit-body' just
      // below carries: --dry-run still reads GitHub -- resolving every
      // --add-reviewers login against this pull request's own known bots
      // and --target's collaborators -- but that resolution never writes;
      // only the bare form's gh pr edit --add-reviewer / requestReviews
      // mutation call does.
      "request-reviews": DRY(
        "requests a User/Team via gh pr edit --add-reviewer and a Bot via GitHub's requestReviews mutation (botIds) unless --dry-run is given; --dry-run still reads GitHub to resolve each --add-reviewers login",
      ),
      // Dry-run-gated, the same shape 'issue edit-body' carries: --dry-run
      // still reads GitHub (repos/<t>/pulls/<n>, to certify the number IS a
      // pull request) but that read never writes.
      threads: DRY("'list' reads every review thread; 'reply'/'resolve' send a GraphQL mutation, unless --dry-run is given, which prints the argv and writes nothing"),
      "edit-body": DRY("replaces a pull request's body via gh pr edit --body-file unless --dry-run is given; --dry-run still reads GitHub to certify the number is a pull request"),
      // zheref/nen#523, edit-body's shape for the title: --dry-run still reads
      // repos/<t>/pulls/<n> (the certifying read, which returns the current
      // title) but never writes.
      "edit-title": DRY("replaces a pull request's title via gh pr edit --title and reads it back unless --dry-run is given; --dry-run still reads GitHub to certify the number is a pull request"),
      // Dry-run-gated, the same shape 'edit-body' carries (zheref/nen#345):
      // --dry-run still reads GitHub -- the certifying GraphQL read of the
      // pull request's state, head and draft flag -- but sends no mutation.
      "mark-ready": DRY("moves ONE draft pull request out of draft via GitHub's markPullRequestReadyForReview mutation unless --dry-run is given; --dry-run still reads GitHub to certify the number, its state and its head"),
      open: DRY("opens ONE pull request via gh pr create unless --dry-run is given; --dry-run still asks git and GitHub whether the head is pushed and whether one is already open"),
      // Both bounded forms, --release-unit and --delivery (zheref/nen#286):
      // --run merges, and the plan form is not certified read-only here
      // either -- a watchable row for a merge verb is a claim nobody needs.
      merge: MUT("merges ONE pull request via gh pr merge under --release-unit or --delivery when --run is given; classified mutating in every spelling"),
      // zheref/nen#510. post writes ONE comment (POST or PATCH) unless --dry-run,
      // which still reads the PR, the login and every comment; read only reads,
      // and writes the effort's phase ledger under --restore. The bare
      // "ledger" key catches a missing or unknown action as mutating.
      "ledger post": DRY("posts or edits ONE ledger comment via gh api unless --dry-run is given; --dry-run still reads the pull request, the login and its comments"),
      "ledger read": GATED(["--restore"], "reads the pull request, the login and its comments over gh api; --restore additionally writes the effort's phase ledger"),
      ledger: MUT("an action other than post or read is refused; classified mutating so an unknown spelling is never certified read-only"),
    },
  },
  quality: {
    subcommands: {
      tooling: RO("resolves scenario tooling -- reads only"),
      "perf-compare": RO("compares a measurement to a budget -- reads only"),
      "method-check": RO("validates a method block -- reads only"),
    },
  },
  ref: {
    subcommands: {
      format: RO("formats the object notation -- pure computation"),
      parse: RO("parses the object notation -- pure computation"),
      resolve: RO("reads the cited Markdown file under the root; writes nothing"),
    },
  },
  release: {
    subcommands: {
      compare: RO("compares immutable whole Git trees with no lazy fetch or writes"),
      preflight: RO("gathers the precondition table over gh/git reads"),
      "resolve-target": RO("resolves a target token over git reads (its 'git fetch' is the same read the gh/git allowlist already admits)"),
      "self-check": RO("checks a release PR's self-enumeration -- git reads only"),
    },
  },
  repo: {
    subcommands: {
      resolve: RO("resolves a repository token against the registry"),
      inventory: RO("inventories a consumer's backlog -- gh reads only"),
      scenario: RO("reads a repo's recorded scenario"),
      classify: RO("reads the registry, the contract and 'git remote get-url origin' -- reads only"),
    },
  },
  // TWO VERBS, TWO POLICIES, AND THE SPLIT IS THE WHOLE POINT OF THE PAIR.
  // `data` gathers facts -- git reads plus files the declaration or the caller
  // named -- and has no write path at all, in any flag combination, so its
  // verdict is verb identity alone and no argument spelling can flip it (a
  // `--tiers` value carrying a quoted Windows path stays a read, as it must).
  // `render` WRITES `--out` on every ordinary invocation, so it is
  // dry-run-gated like every other writes-by-default verb here: only the
  // explicit `--dry-run` form is certified, and an unfaithful line falls back
  // to `mutating`, which is the safe direction for a verb that writes.
  report: {
    subcommands: {
      data: RO("assembles one report document from git reads and files already on disk -- it has no write path in any form"),
      render: DRY("fills a template and WRITES --out, unless --dry-run is given, which prints the token list and writes nothing"),
      desk: RO("prints a starting desk document without reading or writing files"),
      mermaid: RO("prints the mermaid text for a --graph document -- one file read, nothing written, no template involved"),
      check: RO("renders each declared report variant in both formats from its example data and refuses a block, desk or escaping miss -- reads files, writes nothing into the repository"),
    },
  },
  // `review scopes` classifies a branch diff against the repository's own
  // review.scopes and reports which scopes it raises. It never requests a
  // review, never spends a budget and never opens anything: one git read and
  // one file read, which is read-only in the strongest sense this table has.
  review: {
    subcommands: {
      scopes: RO("classifies '<base>...HEAD' against review.scopes and reports the raised scopes -- one git read, one file read, nothing written"),
    },
  },
  run: {
    subcommands: {
      "rerun-failed": MUT("gh run rerun -- re-runs workflow jobs"),
      // The batch run's manifest (SDD piece N7): start, append and park write it
      // under the git common dir unless --dry-run, whose form reads it and
      // writes nothing; verify and budget only read (gh pr view, the usage
      // ledgers), and a refused budget claim writes nothing either.
      start: DRY("writes the run manifest under the git common dir unless --dry-run is given"),
      append: DRY("reads the PR over gh pr view and records it in the run manifest unless --dry-run is given"),
      claim: DRY("records a claimed effort in the run manifest unless --dry-run is given"),
      park: DRY("records a parked effort in the run manifest unless --dry-run is given"),
      // zheref/nen#486 AC-5: reads the consumer's run manifest (never writes it)
      // and every PR over gh pr view; writes nen's manifest unless --dry-run.
      import: DRY("reads the consumer's run manifest and every PR over gh pr view, and writes the run manifest under the git common dir unless --dry-run is given"),
      verify: DRY("reads the run manifest and every recorded PR over gh pr view; moves a legacy-path manifest to the common-dir root once unless --dry-run is given (zheref/nen#522)"),
      budget: DRY("reads the run manifest and the usage ledgers, a claim writing nothing; moves a legacy-path manifest to the common-dir root once unless --dry-run is given (zheref/nen#522)"),
      // zheref/nen#493: a caller's run record under its XDG state directory.
      "record read": RO("reads and validates the run record; writes nothing"),
      "record write": DRY("writes the run record (0600, in a 0700 directory) unless --dry-run is given"),
    },
  },
  // THE RUNNER FAMILY'S HOST ACT IS NEVER A ROW HERE, because nen never
  // performs it: `script` writes a file and prints a launch line, and running
  // that line (elevated) is the maintainer's. `verify` polls reads only.
  // `preflight` dispatches a workflow run and `enable` sets a repository
  // variable, each unless `--dry-run` -- whose forms still READ GitHub (the
  // default branch; the run `enable` certifies) and write nothing. `relabel`
  // (#340) is the other way round: it writes a runner's labels only with
  // `--run`, and its bare form reads the runners list and nothing more.
  runner: {
    subcommands: {
      summary: RO("reads only the newest local registration summary after launch"),
      inventory: RO("lists a repository's self-hosted runners and runner downloads -- gh api GET reads only"),
      plan: GATED(["--out"], "computes a registration plan from gh reads; --out writes it to a file"),
      script: DRY("writes the rendered host script to --out unless --dry-run is given; never runs it"),
      verify: RO("polls the runners list -- gh api GET reads only"),
      workflow: DRY("writes the rendered preflight workflow into the checkout unless --dry-run is given"),
      preflight: DRY("dispatches a workflow run (gh workflow run) unless --dry-run is given"),
      enable: DRY("sets a repository variable (gh variable set) unless --dry-run is given"),
      relabel: GATED(["--run"], "adds a pool's own label to registered runners (gh api POST .../runners/<id>/labels) once --run is given; reads the runners list otherwise"),
    },
  },
  // BOTH ROWS MOVED FROM `MUT` TO `DRY` WHEN THE FLAG ARRIVED, and the move is
  // an argument rather than a convenience. `label apply` stays `MUT` despite
  // having `--run` because its ledger line is written on EVERY call, dry run
  // included -- there is no form of it that writes nothing. These two verbs
  // have one: `--dry-run` here does not open a file for writing, does not
  // migrate, and -- the part that decides it -- does not run the closing
  // `nen shu tools` check at all, so it spawns nothing whatever, probes
  // included. That is a property of nen rather than a claim about somebody
  // else's declaration, which is exactly the line `shu`'s own rows are drawn
  // on. The bare form stays MUTATING in both: it writes files.
  scaffold: {
    subcommands: {
      init: DRY(
        "creates directories, a commit-msg hook, a declaration, a CI workflow and a .gitignore entry, and copies the legacy taxonomy files -- unless --dry-run is given, which writes nothing and spawns nothing",
      ),
      new: DRY(
        "writes a fresh project tree, its declaration and its CI workflow unless --dry-run is given; every post-step it names is printed and none is run",
      ),
      migrate: DRY(
        "writes each absent nen/colors.yml and nen/gates.json from its seed, never an existing file, unless --dry-run is given, which writes nothing and spawns nothing",
      ),
    },
  },
  scorecard: {
    subcommands: {
      trend: RO("reads a catalogue file and merged pull requests through gh pr list; writes nothing"),
      snapshot: MUT("writes <out>/<YYYY-Www>.json after reading merged pull requests through gh pr list"),
    },
  },
  // THE `shu` FAMILY'S ROWS, AND WHY EVERY EXECUTING VERB IS `dry-run-gated`.
  //
  // Everything this family spawns comes out of a file in the TARGET repository
  // (`nen/contract.json`), which is the whole reason these rows cannot be read
  // off the verb names the way every other family's can. A READ-ONLY row for
  // `shu test` would certify, sight unseen, whatever argv that file happens to
  // carry -- and a test task that writes is not hypothetical: the ecosystem
  // this family was designed against contains a golden-image task one
  // keystroke from its recording sibling, a formatter whose check mode has a
  // `--write` twin, a static-site build that writes a directory, and a
  // coverage run that writes a report tree.
  //
  // SO THE BARE FORM IS MUTATING AND THE `--dry-run` FORM IS READ-ONLY, which
  // is exactly what `DRY` encodes. An earlier draft left `test`, `ui-test`,
  // `lint` and `coverage` OUT of this map instead, so that they classified
  // `unknown`. That was fail-closed and it was also WRONG in a way the docs
  // then repeated: `unknown` refuses in EVERY form, so `nen shu lint
  // --dry-run` was refused too, and the sentence "--dry-run is the form a
  // watcher can use" was false for the four verbs it was written about. `DRY`
  // refuses the bare form for the same reason the absence did -- the argv is
  // the repository's -- and admits the one form whose read-only-ness is a
  // property of NEN rather than a claim about that argv: a dry run renders and
  // spawns nothing, which ../shu/run.test.ts pins per verb from both sides.
  //
  // THE TWO NON-EXECUTING VERBS KEEP THEIR OWN GATES, and `warmup` stays
  // MUTATING in every form: even its dry run fetches, and nobody watches a
  // warm-up.
  //
  // AND ONE EXECUTING VERB IS NOT `DRY` EITHER: `deploy`, which is
  // `write-flag-gated` on `--run` because it no longer HAS a form that spawns
  // without one. Its row carries the argument.
  //
  // `evidence` IS THE FIFTH NON-`DRY` ROW, and it is the only PLAIN
  // `read-only` one: it spawns no declared invocation from the target
  // repository at all, only `git diff --name-status`, a command nen itself
  // chose (../shu/evidence/diff.ts) -- the same shape `wc classify`'s own
  // `RO` row already carries for `git status`.
  //
  // AND THERE IS NO `"*"` KEY. NenFamilyEntry's own doc comment says the
  // wildcard covers a family whose flags select the behaviour or whose every
  // subcommand shares one policy; this family's emphatically do not -- five
  // of the sixteen are not `DRY` -- and a `"*"` row would swallow them.
  // ../parse/izanami.test.ts asserts exactly which keys are here, and which
  // policy each carries, so a row's kind cannot change by accident.
  shu: {
    subcommands: {
      detect: GATED(["--write"], "reads markers and proposes a declaration; only --write writes one"),
      // THE PR2 TODO, RESOLVED AGAINST THE IMPLEMENTATION (zheref/nen#113).
      //
      // The row was `GATED(["--install"])` on the strength of a verb that did
      // not exist yet, which certified the BARE form read-only. Built, the verb
      // does this: it spawns, per tool, the `probe` argv out of the TARGET
      // repository's `project.toolchain`. That is the same provenance that
      // makes every executing row below `DRY` rather than `RO` -- nen did not
      // choose the program, the target's declaration did.
      //
      // A `--version` QUERY IS NOT PROVABLY A READ, and the temptation to say
      // otherwise is the whole reason this row moved. `probe` is an argv like
      // any other: nothing in the schema constrains it to a version flag,
      // nothing checks that the program it names only prints, and a
      // declaration is a file in somebody else's repository. Certifying it
      // would be certifying a convention, and this table's discipline is that
      // it certifies nen's own behaviour and never somebody else's file.
      //
      // SO: `unknown` bare -- refused, and honestly labelled "not provably a
      // read" rather than mislabelled "writes"; `mutating` with `--install`,
      // the one flag that changes the HOST; `read-only` with `--dry-run`,
      // which on this verb spawns nothing whatever -- not even a probe -- and
      // is therefore a property of nen. That is three answers, which is why
      // this is the one row in the table carrying `dry-run-only`.
      tools: DRY_ONLY(
        ["--install"],
        "spawns the version probes the TARGET repository declares, which nen did not choose and cannot certify; --install additionally changes the HOST",
      ),
      build: DRY("spawns the lane's declared build unless --dry-run is given"),
      test: DRY("spawns the lane's declared test command unless --dry-run is given -- and a declared test task may write (a golden-image recorder, a coverage tree), so the bare form is never certified"),
      "ui-test": DRY("spawns the lane's declared UI/E2E command unless --dry-run is given -- commonly a multi-step form that also downloads a browser"),
      lint: DRY("spawns the lane's declared lint command unless --dry-run is given -- a check mode and its --write twin differ by one flag in the declaration, not here"),
      typecheck: DRY("spawns the lane's declared static type check unless --dry-run is given"),
      archive: DRY("spawns the lane's declared packaging step unless --dry-run is given"),
      release: DRY("spawns the lane's declared publication step unless --dry-run is given"),
      // THE ONE EXECUTING VERB THAT IS NOT `DRY`, and the difference is a
      // property of nen rather than a claim about somebody's declaration.
      //
      // Every other row in this family is `dry-run-gated` because the BARE form
      // spawns the target repository's own argv, which this table cannot vouch
      // for. `deploy` no longer has such a form: ../shu/run.ts requires `--run`
      // before it spawns anything at all, so the bare line and the `--dry-run`
      // line are the SAME line -- both render a plan and start nothing, which
      // ../shu/run.test.ts pins against a scripted seam that records zero
      // calls. That makes the read-only claim here identical in kind to the one
      // `nen wake fire` and `nen label apply` carry, and `write-flag-gated` is
      // the policy that says it: absent `--run`, this reports; with `--run`, in
      // any spelling nen's own argv reader accepts, it is mutating.
      //
      // AND THE GATE IS THE STRICTER SIDE OF THIS MODULE'S ASYMMETRY. A quoted
      // or escaped `--run` the scan cannot prove absent classifies `unknown`
      // and refuses, because this policy's read-only verdict rests on that
      // flag's ABSENCE -- which is exactly the direction a verb that puts bytes
      // on somebody else's infrastructure should err in.
      deploy: GATED(
        ["--run"],
        "sends a build to a declared target once --run is given; without it the verb renders the resolved plan and spawns nothing at all, which is a property of nen rather than a claim about the declaration's argv",
      ),
      // `--target <name>` DOES NOT MOVE EITHER ROW, and that is the point of
      // stating it here. A launch target adds two more spawns to the bare form
      // -- the declared device probe before the verb, the declared after-steps
      // once it exits -- so the targeted form is MORE mutating than the bare
      // one, never less, and `dry-run-gated` already refuses it. The
      // `--dry-run` side is unchanged for the reason it was admitted at all: a
      // dry run of these two spawns nothing whatever, the probe included, which
      // is a property of nen rather than a claim about the declaration's argv
      // (../shu/run.test.ts pins zero recorded calls for a targeted dry run).
      dev: DRY("starts a long-running debug process on this terminal unless --dry-run is given -- and with --target <name> also spawns the declared device probe before it and the target's after-steps once it exits"),
      run: DRY("starts a long-running production process on this terminal unless --dry-run is given -- and with --target <name> also spawns the declared device probe before it and the target's after-steps once it exits"),
      // A SECOND READ GATE, for the same reason `test-report` has one below:
      // `--from-capture` (zheref/nen#250) resolves the lane's `coverage`
      // invocation, reads the reports it NAMES and the capture sidecar, and
      // never reaches ../shu/run.ts -- it starts only nen's own fixed-argv
      // git reads (the base check, the tree fingerprint, the touched diff),
      // which ../shu/coverage.test.ts pins against a scripted seam. A
      // `--base` beginning with '-' is refused before any of them. Every other
      // form spawns the declared argv.
      coverage: DRY_OR(
        ["--from-capture"],
        "spawns the lane's declared coverage command and records its capture sidecar unless --dry-run or --from-capture is given -- --from-capture starts only nen's own fixed-argv reads; a coverage run writes its report tree by definition",
      ),
      // THE OTHER ROW IN THIS TABLE WITH A SECOND READ GATE, and it is a
      // property of nen rather than of anybody's declaration: `--from-artifacts`
      // resolves the lane's `test` invocation, reads the results file that
      // invocation NAMES, and never reaches ../shu/run.ts at all -- which
      // ../shu/test-report.test.ts pins against a scripted seam that records
      // zero calls. Every other form spawns the declared `test` argv, so the
      // bare line is `mutating` for the same reason every executing row here is.
      "test-report": DRY_OR(
        ["--from-artifacts"],
        "spawns the lane's declared TEST command and then parses what it wrote, unless --dry-run is given -- and a declared test task may write (a golden-image recorder, a coverage tree), so the bare form is never certified",
      ),
      // THE ONE PLAIN `read-only` ROW IN THIS FAMILY. Every executing verb
      // above is `DRY` because its bare form spawns the TARGET repository's
      // own declared argv, which this table cannot vouch for; `evidence`
      // spawns no declared invocation at all -- only `git diff
      // --name-status <base>...HEAD`, a command NEN chose, exactly as
      // `nen wc classify` runs `git status` -- and matches the result against
      // `project.evidence.globs`, a pure computation. No flag on it writes
      // anything: there is no `--dry-run` because there is nothing to skip.
      evidence: RO("runs 'git diff --name-status' and matches the result against project.evidence.globs -- a read nen chose, never the target's own declared argv"),
      warmup: MUT("brings a working copy to a known state: it discards, fetches, force-moves a trunk ref and checks out a branch. No form of it is a pure read -- the dry run spawns nothing, but a warm-up is not a thing anyone WATCHES, so certifying one form read-only buys a caller nothing and costs the fail-closed answer"),
    },
  },
  // The spec family (SDD piece N10, HR-12; zheref/nen#493): pure reads,
  // generators whose write is behind --write (itself dry-run-gated), and
  // inventory's --out.
  spec: {
    subcommands: {
      number: RO("reads origin/<base> with git rev-parse/ls-tree and the open PRs' files over gh pr list; writes nothing"),
      check: RO("reads a spec folder's or constitution's Markdown and a caller's vocabulary file; writes nothing"),
      "cite-check": RO("reads member checkouts with git remote get-url, rev-parse and cat-file; writes nothing"),
      index: GATED_DRY(["--write"], "reads each folder's spec.md header; --write writes <root>/INDEX.md unless --dry-run is given"),
      // zheref/nen#493 waves A and C.
      inventory: GATED(["--out"], "reads a member checkout through git rev-parse, ls-tree and cat-file; --out writes the inventory document to the caller's file"),
      diff: RO("reads two inventory files; writes nothing"),
      converge: GATED_DRY(["--write"], "reads the folder, the inventories and the member checkout through git; --write appends [STALE] companions to spec.md and a convergence phase to tasks.md unless --dry-run is given"),
      coverage: RO("reads the spec folders and inventory files, or an issue body, a PR body and a test report; writes nothing"),
      due: RO("reads nen/repos.json and capture/<CODE>/inventory.json, and gh api GETs of each member's tags and compare; writes nothing and starts no recapture"),
      parity: RO("reads parity.md and spec.md, and with --target the issues and PRs over gh issue list / gh pr list; writes nothing"),
      "tasks groups": RO("reads spec.md and tasks.md and git rev-parse HEAD; writes nothing"),
      trace: GATED_DRY(["--write"], "reads every folder's spec.md, tasks.md and parity.md; --write writes <root>/traceability.md unless --dry-run is given"),
    },
  },
  split: { subcommands: { verify: RO("proves diff equality over git reads") } },
  stage: {
    subcommands: {
      triage: RO("reads 'git status --porcelain'; stages nothing"),
      check: RO("reads nen/labels.json and an issue's labels over gh issue view; labels nothing"),
    },
  },
  // `stop` GAINED A WRITE FORM, so its row gained a gate. The banner and the
  // table are still a pure render -- this verb fires no notification and never
  // could (../stop/command.ts's header states why). The marker and durable
  // record forms write to disk, so a read-only loop refuses them.
  // The bare form stays read-only for the same reason as `nen wake fire`
  // and `nen shu deploy`: absent the write flags,
  // this verb provably writes nothing, which is a property of nen rather than a
  // claim about somebody else's file.
  stop: {
    subcommands: {
      clear: MUT("removes the .nen/last-stop.json marker and per-gate markers (--gate, --effort, --all) -- a local delete, but a write"),
      // zheref/nen#513: lists the per-gate markers and the single file; writes nothing.
      list: RO("lists every unrung per-gate marker under the git common directory's .nen/marks/ and the single .nen/last-stop.json; writes nothing"),
      // `answer` IS A SUBCOMMAND WITH ITS OWN WRITE, so it must never fall to
      // the "*" row below: that row checks the banner flags and would certify
      // `nen stop answer --record ...` read-only while it reserves an id and
      // creates a record under the git common directory. The two-token key is
      // tried first, so `answer show` (a pure read of those records) keeps its
      // own read-only row.
      "answer show": RO("lists the stop-answer records under the git common directory's .nen/stops/<effort>/; writes nothing"),
      answer: DRY("reserves an id under .nen/stop-ids/ and creates one record under .nen/stops/<effort>/ in the git common directory unless --dry-run is given"),
      "*": GATED(
        ["--mark", "--prompt-shown", "--sixth-stop-from", "--repair-hold"],
        "renders the gate-stop banner. The marker and durable record flags write evidence",
      ),
    },
  },
  surface: {
    subcommands: {
      // TWO-TOKEN KEYS, tried before a one-token one, exactly as `canon mirror
      // generate|check` are: the two halves of this pair sit on opposite sides
      // of the read/write line, and a family-wide row would have to take the
      // pessimistic answer and lose the watchable half.
      "mirror generate": DRY("writes and deletes mirror files under --out unless --dry-run is given"),
      "mirror check": RO(
        "regenerates the mirror in memory and diffs the committed one; unlike 'canon mirror check' it has no report-writing flag at all, so there is nothing to gate",
      ),
      capabilities: RO("prints a table this binary ships; reads nothing"),
      // zheref/nen#298. install links into the surface's own directory and runs
      // its CLI (uninstall, marketplace add/remove, plugin add) unless
      // --dry-run, which reads only; status reads files and list commands.
      install: DRY("links the plugin into the surface's own directory and runs its install CLI unless --dry-run is given"),
      status: RO("reads the surface's files and its plugin list commands; writes nothing"),
    },
  },
  tag: { subcommands: { cut: MUT("creates a tag locally even without --push") } },
  tool: { subcommands: { install: MUT("downloads and installs a verified executable on the existing PATH") } },
  tests: { subcommands: { map: RO("reads an issue body and test reports from disk; runs, fetches and writes nothing") } },
  wake: {
    subcommands: {
      fire: GATED(["--run"], "removes/re-applies a label and comments once --run is given"),
      verify: GATED(["--run"], "redrives runs and posts comments once --run is given"),
    },
  },
  warmup: { subcommands: { "*": RO("detects stale pins and sweeps questions -- reads only") } },
  watch: {
    subcommands: {
      until: RO("re-classifies its own --command against this very table before the first observation; --pr reads only, through pr ready's own read"),
    },
  },
  session: {
    subcommands: {
      record: MUT("appends a caller-reported identity to .nen/sessions/<effort>.json -- a local write"),
      show: RO("prints the session ledger; reads one file"),
    },
  },
  usage: {
    subcommands: {
      record: MUT("appends an entry to the .nen/usage/<effort>.json ledger -- a local write, but a write"),
      show: RO("prints the ledger and its totals; reads one file"),
    },
  },
  wc: {
    subcommands: {
      classify: RO("classifies the working copy over git reads"),
      squash: MUT("resets the branch and commits -- git reset --soft plus git commit -F"),
      "catch-up": MUT("fetches, then rebases or merges origin/<base> into the current branch (or continues / aborts one in progress) -- the working tree and the branch ref move"),
      publish: MUT("pushes the current branch to origin -- a remote write, refused as a force or on the trunk"),
      // zheref/nen#299: WRITES BY DEFAULT -- fetches origin/<base>, adds,
      // moves or drops-and-recreates one worktree and copies files into it.
      // --dry-run fetches nothing and writes nothing, so it alone is a read.
      worktree: DRY("fetches origin/<base>, adds, moves or recreates one worktree at $HOME/.nen/worktrees/<repo-key>/<name> (or the legacy <core>/.nen/worktrees/<name> when that checkout already exists) and copies files from core into it, unless --dry-run is given"),
      overlap: RO("compares the efforts' git diff --name-only against a base; writes nothing"),
      // zheref/nen#551: rev-parse, merge-base --is-ancestor, rev-list --count, diff --numstat, all
      // under GIT_NO_LAZY_FETCH=1, so not even a partial clone fetches. READ-ONLY HOLDS ONLY BECAUSE
      // ../wc/command.ts doAhead refuses every other wc flag (--dry-run, --run, ...) at exit 2;
      // izanami.test.ts drives wc's whole FlagSpec through that refusal to keep this row honest.
      ahead: RO("counts the commits and diff stat beyond a named reviewed head over local git reads; fetches and writes nothing"),
      merge: DRY("checks out the named integration branch and runs git merge --no-ff unless --dry-run is given"),
    },
  },
  zed: {
    subcommands: {
      worktree: DRY("opens a worktree in Zed unless --dry-run is given, which reads --debug-state and prints the commands"),
    },
  },
};

// The three commands ../index.ts answers BEFORE the registry (its own header
// explains why they stay pre-registry). Kept as a separate table so the
// exhaustiveness test can require NEN_VERB_TABLE's keys to equal the registry
// EXACTLY -- folding these in would let a stale registry entry hide behind a
// pre-registry name.
//
// `schema` IS KEYED BY SUBCOMMAND FROM zheref/nen#338, the one pre-registry
// row that is: `check` reads, and `set` writes a declaration unless
// `--dry-run` is given -- whose form validates and prints, writing nothing.
// A bare `nen schema` (or another subcommand) classifies unknown, as any
// subcommand this table has not classified does.
export const NEN_PRE_REGISTRY_TABLE: Readonly<Record<string, NenVerbPolicy | NenFamilyEntry>> = {
  bootstrap: MUT("downloads and writes a verified binary into the cache"),
  schema: {
    subcommands: {
      check: RO("loads and validates the taxonomy files -- reads only"),
      set: DRY("writes one value into a nen/ declaration unless --dry-run is given, which validates and prints before -> after and writes nothing"),
    },
  },
  version: RO("prints the version"),
};

const NEN_HEAD = /^nen(\s|$)/;

// THE SAFE SET (#31 rounds three and four). Every character a token scan is
// allowed to see before this module will trust its tokens as the argument
// vector its readers will build.
//
// Deliberately an ALLOWLIST of boring argv characters -- ASCII alphanumerics,
// space, tab, and the punctuation nen's own flags and values actually use:
// - _ . / # @ : = , ~ + (an owner/repo slug, a ../path, a ref like XX-PR-#1,
// a BC@high+ futon token, a --map a=b, an ISO timestamp, a v1..v2 range, a
// severity band's +). That is the whole point of writing it this way round:
// quotes, backslashes, non-breaking spaces, and every character nobody has
// thought of yet land on the REFUSING side by default, instead of being
// enumerated one review round at a time -- which is exactly the race rounds
// one and two lost.
//
// THE PROPERTY BEING BOUGHT is not "these characters look harmless"; it is
// that none of them can change the WORD COUNT or the word BOUNDARIES the
// readers named in this file's header produce. Nothing here quotes (' " \),
// expands into fields ($ `), globs (* ? [ ]) or braces -- so with only these
// on the line, the argv IS the /[ \t]+/ split, word for word.
//
// THREE OF THEM DO SOMETHING AT A WORD BOUNDARY, and only there, which is why
// the character set below is paired with a POSITION rule in
// isScanFaithfulToken rather than being narrowed further:
//
//   * `#` opens a bash COMMENT at the start of a word (round three), so
//     `#x --dry-run` deletes the rest of the line from bash's argv while
//     donating a --dry-run token to this scan. Mid-word it is the ref
//     notation XX-PR-#1 that half this table's examples use.
//   * `@` is PowerShell's SPLAT at the start of a word (round four).
//     Verified in this repository's own environment: with $a = @('--run',
//     'extra'), `cmd /c echo hi @a` prints `hi --run extra` -- ONE scanned
//     token becoming TWO arguments, one of them a write flag. Mid-word it is
//     inert (`x@a` stays `x@a`) and legitimate: `BC@high+`, `nen parse
//     backlog-state BC@G4`, a `git@host:owner/name.git` remote.
//   * `,` at either END of a word is PowerShell's argument-mode ARRAY
//     (round four's own sweep, same environment): `cmd /c echo P --run, x`
//     prints `P --run x`, and `cmd /c echo R x ,--run` prints `R x --run`.
//     The comma is STRIPPED, so the scan's token `--run,` or `,--run` is the
//     argument `--run` to PowerShell -- a write flag invisible to an
//     exact-token match. Mid-word it does not split at all (`x,--run` stays
//     one argument) and it is the comma list nen's own flags take
//     (`--map a=b,c=d`, `--children 2,3`).
//
// The `~` in the set is left alone deliberately: bash expands it as ONE field
// (tilde expansion is not subject to field splitting) and PowerShell passes
// it through literally, so it cannot change a word count in either.
const SCAN_FAITHFUL_CHARS = /^[A-Za-z0-9 \t_.\/#@:=,~+-]*$/;
const SCAN_FAITHFUL_TOKEN_CHARS = /^[A-Za-z0-9_.\/#@:=,~+-]*$/;

// The word-boundary rules above, as the two regexes the token guard applies.
// Kept separate from the character set because they say a different thing:
// the set is about which characters may appear AT ALL, these are about the
// two positions where three of those characters stop being inert.
const BOUNDARY_UNSAFE_HEAD = /^[#@,]/;
const BOUNDARY_UNSAFE_TAIL = /,$/;

// ASCII space/tab ONLY, because THE READERS DISAGREE ABOUT THE REST
// (zheref/nen#70 round two corrected this reason; the behaviour is unchanged).
// JavaScript's \s splits on U+00A0 and friends -- and so does POWERSHELL.
// Verified here with a program that prints its own argv: `A<U+00A0>--run`
// arrives as TWO arguments under PowerShell and as ONE under bash. Round one
// wrote that "no POSIX shell" treats it as a separator -- true -- and then
// leaned on it as though it settled the question for every reader, which it
// does not. The honest statement is that a \s+ split matches one reader and
// not the other, so on such a line the scan's tokens are not provably ANY
// reader's argument vector: under bash a `--dry-run` token is donated that the
// shell never produces, under PowerShell that token is real. Neither reading
// is provable from here, and unprovable refuses.
//
// The bash half is still the vector that found this: a \s+ split hands the
// scan a `--dry-run` token out of the single argument `x --dry-run`.
// Belt to SCAN_FAITHFUL_CHARS's braces -- exotic whitespace is outside the
// safe set too, so either guard alone closes that vector; both are kept
// because they state different halves of one invariant (what a token IS, and
// what a line may CONTAIN), and neither should silently start depending on
// the other.
const SCAN_SPLIT = /[ \t]+/;

/**
 * Whether one whitespace-delimited token is provably the word its readers
 * would put at that position.
 *
 * The BOUNDARY arms are not decoration; each closed a live fail-open found by
 * a review round, and all three hide INSIDE the safe set rather than outside
 * it (see SCAN_FAITHFUL_CHARS for the verified repros):
 *
 *   * word-initial `#` -- bash comment. `nen labels sync --target o/r #x
 *     --dry-run` hands bash the comment `#x --dry-run` and runs the WRITING
 *     form while donating a `--dry-run` token to this scan.
 *   * word-initial `@` -- PowerShell splat. `nen wake fire ... @a` classified
 *     read-only while a caller with $a = @('--run') ran the write.
 *   * word-edge `,` -- PowerShell argument-mode array. `,--run` and `--run,`
 *     both arrive at nen as `--run`, which an exact-token flag scan misses.
 *
 * All three over-refuse in every OTHER position they could occur in, which is
 * the direction this module always accepts.
 */
export function isScanFaithfulToken(token: string): boolean {
  return (
    SCAN_FAITHFUL_TOKEN_CHARS.test(token) &&
    !BOUNDARY_UNSAFE_HEAD.test(token) &&
    !BOUNDARY_UNSAFE_TAIL.test(token)
  );
}

/**
 * Whether a /[ \t]+/ split of this whole line provably reproduces the
 * argument vector its readers would build from it -- ../cli/args.ts always,
 * plus whatever shell the skill side may hand the string to (see this file's
 * header for exactly which shells that claim has been checked against).
 *
 * Exported alongside isScanFaithfulToken for their own test: this pair is the
 * load-bearing half of every scan-dependent verdict below, and a widened safe
 * set must go red on its own terms rather than only through whichever repro
 * happens to still be pinned.
 */
export function isScanFaithfulLine(line: string): boolean {
  return SCAN_FAITHFUL_CHARS.test(line) && line.split(SCAN_SPLIT).every(isScanFaithfulToken);
}

function nenUnknown(reason: string): ClassifyResult {
  return { classification: "unknown", reason };
}

/**
 * ASCII TRIM ONLY -- the trim every scan-dependent verdict in this file
 * answers against.
 *
 * String.trim() strips U+00A0 and every other Unicode space where a shell
 * strips neither, so trimming with it would hand the scan a line the shell
 * never sees: a guard whose own input can be laundered by the call in front of
 * it is not a guard. (Space and tab are inside the safe set, so ordinary
 * leading/trailing whitespace costs nothing.)
 *
 * Hoisted out of classifyNenInvocation by zheref/nen#70, because the gh/git
 * rows' faithfulness gate needs the same treatment for the same reason.
 */
function asciiTrim(raw: string): string {
  return raw.replace(/^[ \t]+|[ \t]+$/g, "");
}

/**
 * Half (A) of the scan-faithfulness invariant: the tokens read to identify
 * the verb must each be provably the shell's word at that position.
 *
 * `endIndex` is INCLUSIVE and names the last token the walk consumed for
 * identification -- the subcommand key, the family for a "*" row, or the
 * global flag that answered on its own. Everything after it is arguments,
 * which half (B) judges separately (and which a verb-identity-only row does
 * not judge at all).
 */
function unprovableVerbPath(tokens: readonly string[], endIndex: number): ClassifyResult | undefined {
  const offender = tokens.slice(0, endIndex + 1).find((token): boolean => !isScanFaithfulToken(token));
  if (offender === undefined) return undefined;
  return nenUnknown(
    `'${offender}' sits in this line's verb path and carries a character outside the scan's safe set (a quote, a backslash, a $, a glob, exotic whitespace, a word-initial # or @, a word-edge comma, ...) -- so the word this line's readers would put there is not provably the word this scan read, and no row of the table has been shown to apply`,
  );
}

function classifyNenInvocation(raw: string): ClassifyResult {
  // The whole nen branch answers against the ASCII-trimmed line (see
  // asciiTrim for why String.trim() would not do).
  const line = asciiTrim(raw);
  const lineFaithful = isScanFaithfulLine(line);

  // NO METACHARACTER GUARD HERE ANY MORE (zheref/nen#70). It used to run
  // first in this function -- `nen pr ready 1; git push` is not a nen
  // invocation with a strange argument, it is two commands, and the second is
  // the shell's to run rather than this table's to vouch for -- and that
  // reasoning is unchanged; what changed is WHERE it is enforced. The check
  // now runs once at classifyCommand's seam, ahead of this branch and of
  // every other one that can answer read-only, so the gh/git rows get the
  // same guard from the same code instead of a copy of it. This branch
  // is unreachable with a metacharacter on the line, and the verdicts it
  // produces are unchanged: the seam refuses the same lines this guard did,
  // one call earlier.
  const tokens = line.split(SCAN_SPLIT);
  // Skip the global flags ../index.ts's stage-one parse admits before the
  // family; --version/--help print and exit, which is a read.
  let index = 1;
  for (;;) {
    const token = tokens[index];
    if (token === undefined) {
      return nenUnknown("'nen' names no verb -- there is nothing to classify");
    }
    if (token === "--version" || token === "-v" || token === "--help" || token === "-h") {
      return (
        unprovableVerbPath(tokens, index) ?? {
          classification: "read-only",
          reason: "nen --version/--help prints and exits",
        }
      );
    }
    if (token === "--json") {
      index += 1;
      continue;
    }
    if (token === "--repo") {
      index += 2;
      continue;
    }
    if (token.startsWith("--repo=")) {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      return nenUnknown(`'${token}' is not a global flag this table recognizes before the verb -- not assumed safe`);
    }
    break;
  }

  const family = tokens[index] ?? "";
  const pre = NEN_PRE_REGISTRY_TABLE[family];
  if (pre !== undefined && "kind" in pre) {
    return unprovableVerbPath(tokens, index) ?? evaluateNenPolicy(pre, `nen ${family}`, tokens, lineFaithful);
  }
  const entry = pre ?? NEN_VERB_TABLE[family];
  if (entry === undefined) {
    return nenUnknown(
      `'nen ${family}' is not a verb family this table classifies -- an unclassified verb is never assumed safe`,
    );
  }

  // Longest key first ("mirror check" before "mirror"), the family-wide "*"
  // last -- and the LABEL is the key that matched, so a reason line always
  // names exactly the form the table vouched for.
  const sub = tokens[index + 1];
  const subsub = tokens[index + 2];
  const candidates: readonly string[] = [
    ...(sub !== undefined && subsub !== undefined ? [`${sub} ${subsub}`] : []),
    ...(sub !== undefined ? [sub] : []),
  ];
  for (const [offset, key] of candidates.entries()) {
    const policy = entry.subcommands[key];
    if (policy !== undefined) {
      // The two-token key ("mirror check") is tried first, so its own path
      // runs one token longer than the one-token key's -- hence the offset
      // rather than a constant.
      const pathEnd = index + (candidates.length - offset);
      return (
        unprovableVerbPath(tokens, pathEnd) ??
        evaluateNenPolicy(policy, `nen ${family} ${key}`, tokens, lineFaithful)
      );
    }
  }
  const familyWide = entry.subcommands["*"];
  if (familyWide !== undefined) {
    // A "*" row is selected by the FAMILY alone (stop, warmup, parse), so the
    // subcommand token is an argument here, not part of the path.
    //
    // A SIBLING SUBCOMMAND BEHIND A FLAG IS NOT THE FAMILY-WIDE FORM. The
    // reader (../cli/args.ts) collects positionals around flags, so `nen stop
    // --gate G5 answer --record x` runs `stop answer` -- a write -- while the
    // token right after the family is a flag and no keyed row matched. When a
    // word this family keys as a subcommand appears anywhere on the line, the
    // "*" row cannot be shown to apply: unknown, never the "*" verdict. Over-
    // refusal at worst (a flag VALUE that happens to spell a subcommand).
    const siblings = new Set(
      Object.keys(entry.subcommands)
        .filter((key): boolean => key !== "*")
        .map((key): string => key.split(" ")[0] ?? key),
    );
    const sibling = tokens.slice(index + 1).find((token): boolean => siblings.has(token));
    if (sibling !== undefined) {
      return nenUnknown(
        `'${sibling}' is a subcommand of 'nen ${family}' but does not follow the family directly -- the reader would still run 'nen ${family} ${sibling}', so the family-wide row cannot vouch for this line`,
      );
    }
    return unprovableVerbPath(tokens, index) ?? evaluateNenPolicy(familyWide, `nen ${family}`, tokens, lineFaithful);
  }
  return nenUnknown(
    `'nen ${family} ${sub ?? "(none)"}' is not in the verb table for '${family}' -- a subcommand this table has not classified is never assumed safe`,
  );
}

// Used by the WRITE-FLAG-GATED scan only, where every arm errs refusing at
// worst.
//
// IT MATCHES WHAT ../cli/args.ts ACCEPTS, NOT WHAT A USAGE LINE PRINTS (#31
// round four's blocker). args.ts resolves a flag's name with
// `token.replace(/^--?/, "")` -- ONE dash or two, no distinction -- so `-run`
// and `--run` are the same flag to nen, and `-out x` and `--out=x` are the
// same value flag. The scan used to compare against the two-dash spelling
// only, which made every write flag in the table reachable behind a single
// dash while the line still classified [read-only]: `nen wake fire ... -run`,
// `nen wake verify ... -run`, `nen changelog collate -write`, `nen epic
// next-wave -out x.md`, `nen canon mirror check --rules-dir r -markdown-out
// report.md`. On the `nen watch until --command "..."` path that fired the
// write on every observation interval, inside a watch that only accepts
// read-only commands. All four spellings are matched here, and
// izanami.test.ts pins the correspondence STRUCTURALLY -- driving each
// family's real FlagSpec through the real parseArgs -- so a future change to
// either side that reopens the gap goes red rather than shipping.
//
// The `=value` arms are live for the value-taking write flags (--out,
// --markdown-out) and merely over-refuse for the boolean ones (`--run=x`
// dies as a usage error inside args.ts, and calling that line mutating
// refuses something that could never run -- the safe direction).
//
// THE DRY-RUN GATE DELIBERATELY DOES NOT USE THIS HELPER, and the asymmetry
// is the point: this helper answers "is a WRITE flag present", where matching
// more spellings refuses more, while the dry-run gate answers "is the READ
// gate present", where matching more spellings ADMITS more. So the gate stays
// on the exact `--dry-run` token: `--dry-run=false` can never run as a dry run
// (args.ts refuses inline values on booleans) and could mean the opposite to
// another tool a shell hands it to, and the single-dash `-dry-run` -- which
// args.ts really would accept -- is left unmatched too, costing only an
// over-refusal of a genuinely-read line. Widening a gate is how a fail-open
// gets built; widening a refusal is not.
//
// IT RETURNS THE TOKEN, not a boolean, so the refusal can quote the spelling
// the caller actually typed. A message that answers `-run` with "matches
// --run" reads like the classifier misread the line, when the real answer is
// "those are the same flag to nen" -- and a refusal a caller does not believe
// is a refusal they route around.
function findFlagToken(tokens: readonly string[], flag: string): string | undefined {
  const name = flag.replace(/^--/, "");
  const spellings = [`--${name}`, `-${name}`];
  return tokens.find((token): boolean =>
    spellings.some((spelling): boolean => token === spelling || token.startsWith(`${spelling}=`)),
  );
}

// One sentence, reused by every scan-dependent refusal, so a caller reading
// three different reasons still learns the same rule once.
const UNFAITHFUL =
  "this line carries a character outside the scan's safe set (a quote, a backslash, exotic whitespace, a word-initial # or @, a word-edge comma, ...), so its whitespace tokens are not provably the argument vector this line's readers would build";

function evaluateNenPolicy(
  policy: NenVerbPolicy,
  label: string,
  tokens: readonly string[],
  lineFaithful: boolean,
): ClassifyResult {
  // A verb that is MUTATING IN EVERY FORM answers before the passthrough `--`
  // guard below (zheref/nen#74's review): nothing a `--` could forward to
  // another tool changes an already-mutating verdict -- this arm's answer
  // never depended on `tokens` or `lineFaithful` in the first place, only on
  // `policy.why` -- so letting the guard's generic "unknown" pre-empt it lost
  // a more specific classification and reason for no safety benefit. The
  // refusal is identical either way (neither is "read-only"); only the label
  // and the reason text improve, e.g. `nen tag cut --name x --at y -- z` now
  // answers "mutating" instead of "unknown".
  if (policy.kind === "mutating") {
    return { classification: "mutating", reason: `${label} -- ${policy.why}` };
  }

  // A passthrough `--` hands everything after it to an underlying tool
  // (../cli/args.ts), and what THAT tool does with it is not provable from
  // here -- `nen dev test -- -u` would have vitest rewriting snapshot files
  // under a verb this table calls a checker. Refused as unknown for every
  // OTHER policy, including "read-only": the table vouches for nen's verbs,
  // not for arbitrary arguments forwarded through them. ("mutating" is
  // handled above, unconditionally, because forwarding cannot make an
  // already-mutating verb any less mutating.)
  //
  // THIS CHECK IS ITSELF A SCAN, and its negative result is only worth
  // anything on a scan-faithful line -- which is why the two policies whose
  // read-only verdict depends on that negative (read-only-forwarding) or on
  // any other flag scan (dry-run-gated, write-flag-gated) re-check
  // lineFaithful below. A plain "read-only" verb forwards nothing, so a `--`
  // the scan missed lands nowhere and cannot make it write.
  if (tokens.includes("--")) {
    return nenUnknown(
      `${label} with a passthrough '--' forwards arguments to an underlying tool -- what runs behind the separator is not provably read-only`,
    );
  }

  switch (policy.kind) {
    case "read-only":
      // No LINE-level guard here, deliberately: this policy's answer hinges
      // on the VERB, not on any argument scan, so a quoted or escaped
      // ARGUMENT cannot flip it (`nen watch until --command "gh pr checks
      // 1"` stays read-only, and must). The verb PATH that got us here was
      // already proven faithful by unprovableVerbPath -- half (A) of the
      // file header -- which is the part round two left open.
      return { classification: "read-only", reason: `${label} -- ${policy.why}` };
    case "read-only-forwarding": {
      // The verb reads, but it FORWARDS post-`--` argv to another program
      // (`nen dev test -- -u` has vitest rewriting snapshots), so the
      // read-only claim rests on the `--` scan above finding nothing -- and
      // that negative is only provable on a faithful line. `nen dev test
      // '--' -u` is a bare `--` to every real shell while the scan sees the
      // token `'--'`; `nen dev test \-- -u` is the same trick unquoted.
      if (!lineFaithful) {
        return nenUnknown(
          `${label} forwards everything after a bare '--' to another tool, and ${UNFAITHFUL} -- so the '--' this scan did not find is not provably absent`,
        );
      }
      return { classification: "read-only", reason: `${label} -- ${policy.why}` };
    }
    // "mutating" is handled above, before the `--` guard -- see that comment.
    case "dry-run-gated": {
      // The verb WRITES by default; only an explicit `--dry-run` argument
      // makes it a read. Both halves must hold: the exact token is present,
      // AND the line is scan-faithful so that token is provably an argument
      // of its own rather than a fragment of one (`--title "add --dry-run
      // support"` and `--title x\ --dry-run` each donate a `--dry-run` token
      // to the scan that no shell ever produces). An unprovable gate on a
      // writes-by-default verb is no gate: mutating.
      // THE GATES ARE `--dry-run` AND, ON TWO ROWS, A SECOND FLAG BESIDE IT --
      // see `alsoRead` above for what earns a place there. The exact-token
      // rule is unchanged for both: a spelling this scan misses falls back to
      // `mutating`, which is this policy's own safe direction.
      const gate = ["--dry-run", ...(policy.alsoRead ?? [])].find((flag): boolean =>
        tokens.includes(flag),
      );
      if (gate === undefined) {
        return { classification: "mutating", reason: `${label} -- ${policy.why}` };
      }
      if (!lineFaithful) {
        return {
          classification: "mutating",
          reason: `${label} -- ${UNFAITHFUL}; the ${gate} cannot be proven to be an argument of its own rather than part of an adjacent value, and an unprovable gate on a writes-by-default verb is no gate`,
        };
      }
      return {
        classification: "read-only",
        reason:
          gate === "--dry-run"
            ? `${label} --dry-run -- the explicit dry-run form reports without writing`
            : `${label} ${gate} -- that form starts no process at all, which is a property of nen rather than a claim about the declaration's argv`,
      };
    }
    case "dry-run-only": {
      // THE WRITE FLAG FIRES FIRST, UNCONDITIONALLY -- the same order, and the
      // same reason, as `write-flag-gated` below.
      //
      // IT COSTS ONE TRUE READ, DELIBERATELY. `nen shu tools --install
      // --dry-run` really does run nothing: the dry run is checked before the
      // install in ../shu/command.ts, and ../shu/tools.test.ts pins that a
      // scripted seam records ZERO calls for that line. Calling it mutating
      // over-refuses it. That is the trade this module always takes, and here
      // it buys something specific: `--install` is the one flag in this CLI
      // whose blast radius is the developer's MACHINE, and a line whose
      // safety depends on one adjacent token still being there is exactly the
      // shape the write-flag rule exists for. A caller who wants the certified
      // read passes --dry-run alone; nobody watches an install.
      const written = policy.writeFlags
        .map((flag): { flag: string; token: string | undefined } => ({ flag, token: findFlagToken(tokens, flag) }))
        .find((entry): boolean => entry.token !== undefined);
      if (written?.token !== undefined) {
        const spelled =
          written.token === written.flag
            ? written.flag
            : `${written.token} (the ${written.flag} flag -- nen's own argv reader takes one or two leading dashes alike)`;
        return { classification: "mutating", reason: `${label} ${spelled} -- ${policy.why}` };
      }
      // THE READ GATE MATCHES EVERY SPELLING findFlagToken DOES -- unlike
      // dry-run-gated's exact-token rule above, and deliberately (zheref/
      // nen#120 thread 2; see the "DRY-RUN side" note in this file's header,
      // above NEN_VERB_TABLE). `dry-run-gated` can afford to miss `-dry-run`
      // because a miss there falls back to `mutating`, its own safe
      // direction; THIS policy's miss falls back to `unknown` for a line the
      // table can otherwise prove is a read -- `nen shu tools -dry-run` is
      // `--dry-run` to ../cli/args.ts (one dash or two, alike) and spawns
      // nothing whatever, probes included, which ../shu/tools.test.ts pins
      // from both sides. Refusing it was not the safe over-refusal the
      // module's write-flag side always takes; it was refusing a provable
      // read.
      //
      // THE INLINE-VALUE SPELLINGS DO NOT WIDEN WITH IT, checked first and
      // over ALL tokens rather than just the one findFlagToken would return:
      // `dry-run` is declared a BOOLEAN flag on `shu tools`
      // (../shu/command.ts's SHU_SUBCOMMAND_FLAGS), and args.ts throws on ANY
      // `--dry-run=<x>` / `-dry-run=<x>` token wherever it falls in argv,
      // independent of a bare `--dry-run` elsewhere on the same line -- so a
      // line carrying one can never actually run as a dry run, and is kept in
      // `unknown` with a reason that says so, rather than promoted to
      // `read-only` on the strength of a bare token that would never be
      // reached.
      const dryRunInlineValueToken = tokens.find(
        (token): boolean => token.startsWith("--dry-run=") || token.startsWith("-dry-run="),
      );
      if (dryRunInlineValueToken !== undefined) {
        return nenUnknown(
          `${label} -- ${policy.why}. '${dryRunInlineValueToken}' is not read as the dry-run gate: 'dry-run' is a boolean flag on 'shu tools' and ../cli/args.ts refuses an inline value on a boolean outright (a usage error, not a dry run), so that spelling can never actually run as a dry run. Neither bare form is certified: pass --dry-run (or -dry-run) alone for the one that is, or run this by hand.`,
        );
      }
      const dryRunToken = findFlagToken(tokens, "--dry-run");
      if (dryRunToken !== undefined) {
        if (!lineFaithful) {
          // The gate must be provable to be a gate. An unfaithful line can
          // donate a `--dry-run` (or `-dry-run`) token no shell ever
          // produced, and this is the one branch of this policy that ADMITS
          // -- so it is the one that must insist the scan is honest.
          return nenUnknown(
            `${label} is a read only in its explicit --dry-run form, and ${UNFAITHFUL} -- so the ${dryRunToken} this scan found is not provably an argument of its own`,
          );
        }
        return {
          classification: "read-only",
          reason: `${label} ${dryRunToken} -- the explicit dry-run form spawns nothing at all, probes included`,
        };
      }
      // NEITHER GATE NOR WRITE FLAG: unknown, not mutating. The bare form runs
      // a program the TARGET repository named, and "not provably a read" is a
      // different fact from "writes". Both refuse; only this one is true, and a
      // caller reading the reason learns which of the two it is.
      //
      // No faithfulness branch is needed here: every path out of this point
      // refuses, so a spelling the scan could not see can only move the answer
      // between two refusals.
      return nenUnknown(
        `${label} -- ${policy.why}. Neither bare form is certified: pass --dry-run for the one that is (it spawns nothing at all), or run this by hand.`,
      );
    }
    case "write-flag-gated": {
      const hit = policy.writeFlags
        .map((flag): { flag: string; token: string | undefined } => ({ flag, token: findFlagToken(tokens, flag) }))
        .find((entry): boolean => entry.token !== undefined);
      if (hit?.token !== undefined) {
        // Checked BEFORE scan-faithfulness and unconditionally: a
        // flag-shaped substring the scan mistakes for the real thing flips
        // this to mutating, which is the direction this module always
        // accepts (see the flag-detection note above NEN_VERB_TABLE).
        //
        // The message names the token AS TYPED, and says why a spelling that
        // is not the table's own still counts -- otherwise a caller who wrote
        // `-run` reads "matches --run" as the classifier having misread them.
        const spelled =
          hit.token === hit.flag
            ? hit.flag
            : `${hit.token} (the ${hit.flag} flag -- nen's own argv reader takes one or two leading dashes alike)`;
        // THE WRITE FORM'S OWN DRY-RUN GATE, where the row declares one: the
        // `dry-run-gated` rule exactly -- the exact token, on a faithful line,
        // or no gate at all.
        if (policy.dryRunReads === true && tokens.includes("--dry-run")) {
          if (!lineFaithful) {
            return {
              classification: "mutating",
              reason: `${label} ${spelled} -- ${UNFAITHFUL}; the --dry-run cannot be proven to be an argument of its own rather than part of an adjacent value, and an unprovable gate on a write is no gate`,
            };
          }
          return { classification: "read-only", reason: `${label} ${spelled} --dry-run -- the explicit dry-run form reports without writing` };
        }
        return { classification: "mutating", reason: `${label} ${spelled} -- ${policy.why}` };
      }
      if (!lineFaithful) {
        // The symmetric open direction: this read-only claim hinges on the
        // write flags' ABSENCE, and an unfaithful line can splice one out of
        // the scan's sight -- '--run' and \--run are both --run to a shell,
        // and neither is the token --run to the scan.
        return nenUnknown(
          `${label} claims read-only because ${policy.writeFlags.join("/")} is absent, but ${UNFAITHFUL} -- a quoted or escaped spelling of a write flag would be invisible to it, so only the scan-faithful form is provably a read`,
        );
      }
      return {
        classification: "read-only",
        reason: `${label} without ${policy.writeFlags.join("/")} -- reports without writing`,
      };
    }
  }
}

/**
 * `-X`/`--method`'s verdict for one resolved value, or undefined when the
 * value positively resolves to GET and the walk may continue.
 *
 * THE THREE ANSWERS ARE DELIBERATELY DISTINCT, and the middle one is the whole
 * point of #70 round two's blocker: a value the scan cannot POSITIVELY resolve
 * to GET is not a read, whatever it looks like. Round one's regex answered
 * "no method found" for `-X=DELETE` and fell through to "GET by default",
 * which is the one answer a table that may only err in the refusing direction
 * must never give.
 */
function ghApiMethodVerdict(spelling: string, value: string | undefined): ClassifyResult | undefined {
  if (value === undefined) {
    return {
      classification: "unknown",
      reason: `gh api's '${spelling}' names an HTTP method but this line gives it no value the scan can read, so the request is not provably a GET`,
    };
  }
  // A method is a bare word to gh. Anything else -- `'DELETE'`, `\DELETE`,
  // an empty `--method=` -- is a value this scan cannot resolve, and an
  // unresolved method is refused rather than guessed at.
  if (!/^[A-Za-z]+$/.test(value)) {
    return {
      classification: "unknown",
      reason: `gh api's '${spelling}' carries the value '${value}', which is not a bare HTTP method this scan can resolve (a real shell would unquote or unescape it first) -- so the request is not provably a GET`,
    };
  }
  if (/^GET$/i.test(value)) return undefined;
  return { classification: "mutating", reason: `gh api with an explicit non-GET method (${value})` };
}

/**
 * The whole `gh api` verdict, decided by walking the argument vector under
 * pflag's rules rather than by matching spellings on the raw line.
 *
 * See the GH_API block comment for the two live fail-opens that forced this
 * (`-X=DELETE` -> DELETE, `-ftitle=pwned` -> POST, both verified against the
 * real gh 2.92.0) and for the grouped-shorthand spelling (`-iX DELETE`) that
 * shows why patching those two arms would only have moved the hole.
 *
 * A TOKEN THE WALK CANNOT PLACE REFUSES. That covers a flag gh grows tomorrow,
 * a second positional, a bare `-`, a `--` terminator -- none of them is a
 * shape this row has been shown to apply to.
 */
/**
 * The one token a folded `--jq` value is replaced by.
 *
 * Scan-faithful by construction (letters and a hyphen), and shaped so it can
 * never be mistaken for a flag or an endpoint if the walk ever changed: it is
 * consumed as `--jq`'s value and read no further.
 */
const JQ_PLACEHOLDER = "jq-expression";

const JQ_FLAGS: ReadonlySet<string> = new Set(["--jq", "-q"]);

/**
 * Fold a SINGLE-QUOTED `--jq` value into one inert placeholder token, so the
 * commonest `gh api` read stops refusing (zheref/nen#78).
 *
 * WHY THIS IS SOUND, and it is the whole of the argument. In every shell this
 * file's header names, `'...'` with no `'` and no newline inside is exactly ONE
 * word and its content is literal: no expansion, no substitution, no word
 * splitting, nothing. So a whitespace-delimited span of that shape contributes
 * exactly one argument, whatever characters it carries -- and replacing it with
 * a token the scan CAN read changes neither the argument vector's length nor
 * any other word in it. The absence claims `gh api`'s read-only verdict rests
 * on (no non-GET method, no field flag, not graphql) are then scanned over a
 * line the shell would agree with, which is exactly what the faithfulness gate
 * asks for. The gate is not weakened; the line is made provable.
 *
 * NARROW ON PURPOSE, three times over:
 *
 *   * ONLY single quotes. A double-quoted span expands `$x`, `` `cmd` `` and
 *     `\`; it is one word to the shell but not an inert one, and this fold's
 *     entire claim is inertness.
 *   * ONLY `--jq`/`-q`, not every quoted span on the line. A general fold would
 *     also swallow `-X 'DELETE'`, and while that would arrive at MUTATING
 *     rather than a wrong read, it would silently re-answer the adversarial
 *     repro zheref/nen#70 pinned. This closes the ergonomic case that issue
 *     names and leaves that one exactly where its own review put it.
 *   * ONLY a whole token. `--jq'.name'` is one word `--jq.name` to the shell,
 *     not a flag and its value, so it is left alone and refuses as before.
 *
 * Applied to the `gh api` row's own copy of the line, never to the general
 * classifier's: a quoted span elsewhere is a different question with a
 * different answer. And only on the reader-agnostic path (`parse izanami`):
 * `nen watch until` walks the argv it spawns (classifyGhApiArgv), where a
 * `--jq` value is simply the next element and there is nothing to fold.
 */
export function foldQuotedJqValue(line: string): string {
  const parts = line.split(/([ \t]+)/);
  for (let index = 0; index < parts.length; index += 1) {
    const token = parts[index] ?? "";
    // ONE TOKEN, folded in place. Three spellings, because pflag accepts three
    // and they are the same safe shape (Copilot, PR #191): the long `--jq=`,
    // the shorthand `-q=`, and the shorthand with its value ATTACHED. That last
    // one has no long-flag twin -- `--jq'.name'` is the single word `--jq.name`
    // to a shell, an unknown long flag rather than a flag and its value, and
    // still refuses -- while `-q'.name'` is `-q.name`, which pflag reads as
    // `-q` carrying `.name`, exactly as the unquoted form already does here.
    //
    // THE VALUE MUST BE NON-EMPTY (zheref/nen#288 review, SEC-7). An EMPTY
    // attached value is not the same shape at all: a shell turns `-q''` into
    // a BARE `-q`, and a bare value shorthand takes the NEXT argument as its
    // value, dashed or not. Folded, it read as `-q` carrying the placeholder,
    // so the walk let the next token through as a flag of its own -- and
    // `gh api repos/o/r/issues/1 -q'' -H -XDELETE` classified [read-only]
    // while gh 2.100.0 sent `DELETE /repos/o/r/issues/1` (GH_DEBUG=api,
    // against an unresolvable host): `-q` ate `-H`, and `-XDELETE` was the
    // method. Left unfolded, the quote keeps the line unfaithful and it
    // refuses. The `=` spellings are required non-empty too: an empty filter
    // is never worth a fold, and one rule is easier to audit than two.
    const inline = /^(--jq=|-q=|-q)('[^'\n\r]+')$/.exec(token);
    if (inline !== null) {
      parts[index] = `${inline[1] ?? ""}${JQ_PLACEHOLDER}`;
      continue;
    }
    if (!JQ_FLAGS.has(token)) continue;
    // `--jq '<expr>'` -- the flag, its whitespace, then the value. The value
    // may itself contain spaces (`--jq '.a | .b'`), in which case the split
    // above cut it into several parts and the span runs from the part that
    // OPENS the quote to the one that closes it.
    const openIndex = index + 2;
    const open = parts[openIndex];
    if (open === undefined || !open.startsWith("'")) continue;
    const closeIndex = findQuoteClose(parts, openIndex);
    if (closeIndex === undefined) continue;
    parts.splice(openIndex, closeIndex - openIndex + 1, JQ_PLACEHOLDER);
    index = openIndex;
  }
  return parts.join("");
}

/**
 * The index of the part that closes a single-quoted span opened at `from`, or
 * undefined when the span is not one provable word.
 *
 * A span qualifies only if it carries EXACTLY the two quotes -- the one that
 * opens it and the one that closes it -- and no newline. Anything else is a
 * shape this fold has not proven anything about, and an unproven span is left
 * alone to refuse as before rather than guessed at.
 */
function findQuoteClose(parts: readonly string[], from: number): number | undefined {
  const first = parts[from] ?? "";
  // `'x'` closes in its own part; `''` is an empty value and closes too.
  if (first.length >= 2 && first.endsWith("'") && !first.slice(1, -1).includes("'")) {
    return /[\n\r]/.test(first) ? undefined : from;
  }
  if (first.slice(1).includes("'")) return undefined;
  for (let index = from + 1; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    if (/[\n\r]/.test(part)) return undefined;
    const at = part.indexOf("'");
    if (at === -1) continue;
    // The closing quote must END the part: `'.a' x` closes at `'.a'`, while
    // `'.a'x` is `.ax` to the shell -- one word with the flag's value glued to
    // more text, which is not the shape this folds.
    if (at !== part.length - 1) return undefined;
    return index;
  }
  return undefined;
}

/**
 * `gh api`'s verdict over a LINE -- the reader-agnostic path, `nen parse
 * izanami`'s. The line's whitespace split is walked, and its read-only answer
 * is gated on that split being faithful to every reader (see the gate at the
 * end of walkGhApiArguments).
 */
function classifyGhApi(scanLine: string, faithful: boolean): ClassifyResult {
  // `gh` and `api` are the two tokens GH_API already matched. A trimmed line's
  // split carries no empty token; the filter keeps it that way if that ever
  // changes, because to pflag an empty ARGUMENT is a positional (see below).
  const tokens = scanLine.split(SCAN_SPLIT).slice(2).filter((token): boolean => token !== "");
  return walkGhApiArguments(tokens, faithful, scanLine);
}

/**
 * `gh api`'s verdict over the ARGUMENT VECTOR the watch will spawn
 * (zheref/nen#288 review, SEC-7) -- exported so its own test can drive it
 * against the argv classifyWatchCommand returns.
 *
 * WHY NOT THE LINE. The watch spawns an argv, and gh's pflag reads exactly that
 * argv; a verdict computed from anything else is a verdict about a different
 * request. Round one of #288 moved only the metacharacter seam onto the argv
 * and left this row reading the joined line through foldQuotedJqValue -- so
 * `-q''` folded to `-q` carrying a placeholder while the spawn handed gh a
 * BARE `-q`, which took `-H` as its value and left `-XDELETE` to be the
 * method. Walking the argv itself retires that whole class: there is no fold
 * to get wrong, a `--jq` value is simply the element after `--jq`, and the
 * walk's tokens ARE gh's arguments -- so the faithfulness gate is satisfied by
 * construction rather than by a character scan.
 *
 * argv[1] must be exactly `api`: the line GH_API matched could carry
 * `gh api'x' ...`, which is `gh apix` to the spawn -- not this row's command.
 */
export function classifyGhApiArgv(argv: readonly string[]): ClassifyResult {
  if (argv[1] !== "api") {
    return {
      classification: "unknown",
      reason: `the argument after 'gh' is '${argv[1] ?? ""}', not 'api' -- the line reads as gh api, but the argument vector it spawns does not, so this row does not apply`,
    };
  }
  return walkGhApiArguments(argv.slice(2), true, argv.join(" "));
}

/**
 * The pflag-faithful walk both entries share: `args` are everything after `gh
 * api`, `faithful` says whether they are provably the arguments gh will
 * receive, and `haystack` is what the whole-command graphql check reads.
 */
function walkGhApiArguments(tokens: readonly string[], faithful: boolean, haystack: string): ClassifyResult {
  const unresolved = (reason: string): ClassifyResult => ({ classification: "unknown", reason });
  let positionals = 0;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";

    if (token === "--" || token === "-") {
      return unresolved(
        `gh api with a bare '${token}' -- pflag stops flag parsing there, so what follows is not provably the endpoint this row would vouch for`,
      );
    }

    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const inline = eq === -1 ? undefined : token.slice(eq + 1);
      const kind = GH_API_LONG_FLAGS[name];
      if (kind === undefined) {
        return unresolved(
          `'--${name}' is not a flag this gh api row classifies (the table carries exactly what 'gh api --help' lists on gh 2.100.0; a flag a newer gh adds refuses until it is classified) -- an unclassified flag is never assumed inert`,
        );
      }
      if (kind === "post-forcing") {
        return { classification: "mutating", reason: GH_API_POST_FORCING_REASON };
      }
      if (kind === "method") {
        let value = inline;
        if (value === undefined) {
          index += 1;
          value = tokens[index];
        }
        const verdict = ghApiMethodVerdict(`--${name}`, value);
        if (verdict !== undefined) return verdict;
        continue;
      }
      if (kind === "value" && inline === undefined) {
        index += 1;
        if (tokens[index] === undefined) {
          return unresolved(`gh api's '--${name}' takes a value and this line ends before giving it one`);
        }
      }
      continue;
    }

    if (token.startsWith("-")) {
      // A pflag SHORTHAND CLUSTER: `-i`, `-iX`, `-iXDELETE`, `-iX=DELETE`,
      // `-if` are all one token and up to two flags. Walking it character by
      // character is what round one's `(?:^|\s)-f\b` could not do.
      let cursor = 1;
      let consumedValue = false;
      while (cursor < token.length && !consumedValue) {
        const letter = token.charAt(cursor);
        const kind = GH_API_SHORT_FLAGS[letter];
        if (kind === undefined) {
          return unresolved(
            `'-${letter}' (in '${token}') is not a shorthand this gh api row classifies -- an unclassified flag is never assumed inert`,
          );
        }
        if (kind === "post-forcing") {
          return { classification: "mutating", reason: GH_API_POST_FORCING_REASON };
        }
        if (kind === "method" || kind === "value") {
          // pflag's OWN ORDER (parseSingleShortArg), and it is not "drop an
          // optional `=`": `-X=v` -- an `=` with something after it -- takes
          // v; any other attached rest, a BARE `=` included, IS the value; and
          // only an EMPTY rest takes the next argument, whatever it looks like.
          //
          // The bare `=` is a live fail-open this replaced (zheref/nen#288
          // review, found while settling SEC-7, and older than #288: v0.15.1
          // answers the same). Stripping it left an empty rest, so the walk
          // took the NEXT token as this flag's value -- while pflag gives `-q=`
          // the value "=" and parses the next token as a flag of its own.
          // `gh api repos/o/r/issues/1 -q= -XDELETE` classified [read-only],
          // on a scan-faithful line, and gh 2.100.0 sent DELETE (GH_DEBUG=api,
          // unresolvable host); `-p= -ftitle=x` is the POST twin.
          const rest = token.slice(cursor + 1);
          let value: string | undefined;
          if (rest.length > 1 && rest.startsWith("=")) {
            value = rest.slice(1);
          } else if (rest !== "") {
            value = rest;
          } else {
            index += 1;
            value = tokens[index];
          }
          if (kind === "method") {
            const verdict = ghApiMethodVerdict(`-${letter}`, value);
            if (verdict !== undefined) return verdict;
          } else if (value === undefined) {
            return unresolved(`gh api's '-${letter}' takes a value and this line ends before giving it one`);
          }
          consumedValue = true;
          continue;
        }
        cursor += 1;
      }
      continue;
    }

    positionals += 1;
    if (positionals > 1) {
      return unresolved(
        `gh api takes ONE endpoint and this line offers ${positionals} bare words -- the extra ones are not arguments this row can place, so the request is not provably a GET`,
      );
    }
  }

  // Kept as a whole-command check rather than an endpoint check: it only ever
  // over-refuses (a `--jq .graphql` read refuses with it), and a query and a
  // mutation are indistinguishable from the CLI form either way.
  if (GH_API_GRAPHQL.test(haystack)) {
    return { classification: "mutating", reason: "gh api graphql -- a query and a mutation are indistinguishable from the CLI form" };
  }

  // The read-only answer is a set of ABSENCE claims scanned over the whole
  // line, so it is only worth anything on a line whose tokens are provably the
  // ones its readers build (zheref/nen#70; the `-X 'DELETE'` repro walked past
  // round one's three regexes entirely).
  if (!faithful) {
    return unresolved(
      `gh api claims read-only because every flag on the line walks to a read (no non-GET method, no -f/-F/--field/--raw-field/--input value, not graphql), but ${UNFAITHFUL} -- a quoted or escaped method (\`-X 'DELETE'\`) is one word to this walk and the bare flag to a real shell, so only the scan-faithful form is provably a GET. A SINGLE-QUOTED --jq value is the one exception and is already folded before this check (\`gh api repos/o/r --jq '.name'\` reads as read-only); a DOUBLE-quoted one is not, because a $ or a backtick inside it is the shell's to expand -- respell it with single quotes, or run the bare read under the watch and apply jq to its output downstream`,
    );
  }
  return { classification: "read-only", reason: "gh api with no write method, no field flags, and not graphql -- GET by default" };
}

/**
 * The metacharacter seam's question, asked of one line: undefined when the
 * line may go on to the read-only rows, a refusal when it may not.
 */
type MetacharSeam = (command: string) => ClassifyResult | undefined;

/**
 * One classification path: the TWO answers that depend on who will read the
 * command. Every row, every named refusal and every scan-faithfulness gate is
 * the same code on both paths; these two are not.
 *
 *   * `seam` -- the metacharacter seam's answer for the caller's RAW command
 *     (the raw-line scan, or the tokeniser's -- see classifyWatchCommand).
 *   * `ghApi` -- the gh api row's verdict, asked only when GH_API routes the
 *     line there: a walk of the folded line, or of the spawned argv itself
 *     (zheref/nen#288 review, SEC-7 -- see classifyGhApiArgv).
 */
interface ClassifyPath {
  readonly seam: () => ClassifyResult | undefined;
  readonly ghApi: (scanLine: string) => ClassifyResult;
}

/**
 * The seam every caller that cannot name its reader gets: a metacharacter
 * ANYWHERE on the line refuses, quoted or not, because the line may yet be
 * handed to a shell this module has only partly swept (see the header's
 * reader list -- in cmd.exe a single quote quotes nothing, so `'a|b'` is a
 * pipe there).
 */
const rawLineSeam: MetacharSeam = (command) =>
  SHELL_METACHARS.test(command) ? { classification: "unknown", reason: shellMetacharRefusal(command) } : undefined;

/**
 * gh api over a LINE: the #78 fold, then the walk, gated on the folded line's
 * faithfulness -- the reader-agnostic answer.
 */
function ghApiOverLine(scanLine: string): ClassifyResult {
  const folded = foldQuotedJqValue(scanLine);
  return classifyGhApi(folded, isScanFaithfulLine(folded));
}

export function classifyCommand(command: string): ClassifyResult {
  return classifyWithSeam(command, { seam: () => rawLineSeam(command), ghApi: ghApiOverLine });
}

// ---------------------------------------------------------------------------
// `nen watch until`'s own path (zheref/nen#288).
//
// THE WATCH HAS ONE READER, AND IT IS nen. Every other caller of this module
// hands the classified line on to a skill-side shell -- bash, PowerShell or
// cmd.exe, the header's reader list -- and so has to refuse a metacharacter
// wherever it sits: a quote that protects a `|` from bash protects nothing from
// cmd.exe. `nen watch until` hands the line to nobody. It tokenises the string
// with ./command-line.ts and spawns that argv with no shell at all -- so the
// only question a `|` inside `--jq "[.a[]|.b]"` raises is the one the
// tokeniser already answers: is it inside a quote, or escaped? If it is, it
// is one character of one argument to gh, and refusing it (as the raw-line
// seam did through v0.17.0) refused jq's own pipe operator on a plain read.
//
// ONE TOKENISER, AND EVERY VERDICT IS ABOUT ITS ARGV. The seam, the rows and
// the spawn in ../watch/command.ts do not merely call the same function: this
// module tokenises once, decides about that argv, and returns it; the watch
// spawns exactly that array. v0.17.0 lacked this twice over (its seam scanned
// the joined line, and its spawn split on `\s+` and kept every quote, so a
// `--jq '.number'` the #78 fold certified reached jq as `'.number'`) -- and
// #288's round one still lacked it for the ROWS, which read the caller's own
// line. The review proved what that costs (SEC-7): the gh api row folded
// `-q''` into `-q` carrying a placeholder, the spawn handed gh a BARE `-q`,
// and `gh api repos/o/r/issues/1 -q'' -H -XDELETE` -- [read-only] here --
// sent a DELETE. So, on this path:
//
//   * the SEAM reads the caller's line through the tokeniser (it is the one
//     question about the line itself: would a shell act on it?);
//   * the GH API ROW walks the argv directly (classifyGhApiArgv) -- no fold,
//     no split, gh's own arguments;
//   * EVERY OTHER ROW reads ./command-line.ts's renderCommandLine of the argv:
//     scan-safe elements bare, everything else single-quoted. It tokenises
//     back to exactly the argv (checked below, before any row reads it), so a
//     row's head words ARE the spawned head words, and a row that scans
//     arguments sees a quote wherever an element is not scan-safe and refuses
//     exactly as it always has.
//
// WHAT THE WATCH SEAM STILL REFUSES, WORD FOR WORD AS BEFORE: a metacharacter a
// shell would act on -- unquoted `| & ; < > ( )` or backtick, and a backtick or
// `$(` inside double quotes, where a shell still substitutes -- and a newline
// or CR anywhere. Each gets shellMetacharRefusal, the same sentence the raw
// seam prints, because it is the same fact: at a terminal this line runs a
// second command, and a watch vouches for one.
//
// ON WINDOWS THE RAW SEAM STAYS, BECAUSE THE PREMISE IS UNPROVEN THERE. "No
// shell reads the argv" holds outright on a POSIX host: ../seam/exec.ts's
// spawnSync passes no `shell` option, and execve hands every element over as
// it is -- nothing re-parses it. It is NOT established on Windows. There a
// `.cmd`/`.bat` target runs THROUGH cmd.exe, which re-parses the whole command
// line by its own rules, and an element such as `a|b` carries no space, so an
// argv quoter following the C runtime's rules leaves it bare: a pipe (the
// "BatBadBut" class). Every row below that can answer read-only pins argv[0]
// to a bare name (`gh`, `git`, `nen`, `cat`, `head`, `tail`, `wc`, `stat`,
// `test`, `[`, `type`), so the open question is whether the runtime's path
// search can resolve such a name to a batch shim -- a `gh.cmd` an old npm
// package left ahead of gh.exe on PATH, say. Node's libuv search tries only the
// literal name, `.com` and `.exe`; this binary runs on Bun, whose Windows
// resolution this change has NOT examined. Resolve or refuse, never guess: on
// `win32` the watch seam applies the raw-line scan as well, so a Windows watch
// refuses a quoted metacharacter exactly as v0.17.0 did. It still spawns the
// tokeniser's argv -- quotes stripped, which adds no cmd.exe construct, since
// every character cmd.exe could start a second command with stays refused
// there. Lifting it is one Windows-host verification away, and it is the
// maintainer's call rather than this module's.
//
// `%` IS REFUSED ANYWHERE, QUOTED OR NOT, ON EVERY PLATFORM -- UNCHANGED. Its
// reason is cmd.exe's `%VAR%`, which expands before cmd reads a quote at all.
// A POSIX host has no cmd.exe, which is an argument for relaxing `%` there --
// but #288 names the pipe, not the percent, and a relaxation of a command-
// safety seam should be no wider than the defect it fixes.
//
// THREE REFUSALS THE RAW SEAM NEVER NEEDED, because it never built an argv:
// an unterminated quote, a trailing backslash, and whitespace other than ASCII
// space and tab. Each makes the argument vector a guess -- see watchSeam.
// ---------------------------------------------------------------------------

/**
 * What `nen watch until` spawns, decided once: the classification, and -- only
 * when that classification is read-only -- the exact argv it was decided
 * about. `argv` is undefined on every other verdict, so a caller cannot spawn
 * a line the classifier did not vouch for.
 */
export type WatchCommandVerdict =
  | { readonly classification: ClassifyResult & { readonly classification: "read-only" }; readonly argv: readonly string[] }
  | { readonly classification: ClassifyResult; readonly argv: undefined };

// The characters the watch seam refuses wherever they sit, quoted or not: the
// line separators (see ./command-line.ts's header) and `%` (see above). Tested
// against the RAW line, before tokenising, for the reason the raw seam is:
// a guard whose input a trim can launder is not a guard.
const WATCH_ANYWHERE = /[%\n\r]/;

/**
 * The refusal for each tokeniser failure that is NOT a metacharacter. Every
 * one names the fact and the fix, in this module's idiom -- a refusal a caller
 * does not understand is a refusal they route around.
 */
function tokenizeRefusalReason(refusal: TokenizeRefusal, command: string): string {
  switch (refusal.kind) {
    case "shell-active":
    case "line-separator":
      return shellMetacharRefusal(command);
    case "unterminated-quote":
      return `the ${refusal.quote === "'" ? "single" : "double"} quote at offset ${refusal.index} is never closed, so where this line's last argument ends is a guess -- a shell would wait for more input, and this watch spawns no shell to ask. Close the quote`;
    case "trailing-backslash":
      return `the line ends in a backslash that escapes nothing (offset ${refusal.index}) -- a shell would read it as a line continuation and wait for more input, so the last argument is a guess. Drop it, or write '\\\\' for a literal backslash`;
    case "nul-byte":
      return `a NUL byte at offset ${refusal.index} can be no part of any argument -- the operating system ends an argument at the first NUL, so the argv the classifier would read is not the one a program would receive. Remove it`;
    case "exotic-whitespace":
      return `U+${refusal.codePoint.toString(16).toUpperCase().padStart(4, "0")} at offset ${refusal.index} is whitespace other than a space or a tab -- an ordinary character to a POSIX shell but a word boundary to PowerShell and to this classifier's own row patterns, so the argument vector is not provable. Retype it as a plain space`;
  }
}

/**
 * The watch path's seam: refuse what a shell would act on, and what makes the
 * argv a guess -- and let a metacharacter through only where the tokeniser
 * proved it is one literal character of one argument, on a host where nothing
 * re-parses that argument (see the Windows paragraph above).
 */
function watchSeam(command: string, tokens: TokenizeResult, platform: NodeJS.Platform): ClassifyResult | undefined {
  if (WATCH_ANYWHERE.test(command)) return { classification: "unknown", reason: shellMetacharRefusal(command) };
  if (platform === "win32") {
    const raw = rawLineSeam(command);
    if (raw !== undefined) return raw;
  }
  if (!tokens.ok) return { classification: "unknown", reason: tokenizeRefusalReason(tokens.refusal, command) };
  return undefined;
}

/**
 * Classify a `nen watch until --command` line, and return the argv to spawn
 * alongside the verdict (zheref/nen#288).
 *
 * Same table, same named refusals, same scan-faithfulness gates as
 * classifyCommand -- but every one of them is asked about the argv the watch
 * will spawn, not about the caller's spelling of it (see the block above
 * WatchCommandVerdict for how, and for why this path, and only this path, may
 * let a quoted metacharacter through). `nen parse izanami` keeps
 * classifyCommand: its verdict is handed to a skill-side shell this module
 * cannot name.
 *
 * `platform` is the host that will SPAWN the argv -- the caller's
 * `Seams.platform`, injected rather than read from `process` so both branches
 * are provable on every CI lane. It is required, with no default, because
 * the answer differs by host and a defaulted host is a guessed one.
 */
export function classifyWatchCommand(command: string, platform: NodeJS.Platform): WatchCommandVerdict {
  const tokens = tokenizeCommandLine(command);
  const seam = (): ClassifyResult | undefined => watchSeam(command, tokens, platform);
  if (!tokens.ok) {
    // No argv, so nothing will be spawned: the rows read the caller's line
    // only so a named refusal (`git push 'x` -> mutating) keeps its name. The
    // seam refuses this line whatever they say, so no read-only can come back.
    return { classification: classifyWithSeam(command, { seam, ghApi: ghApiOverLine }), argv: undefined };
  }
  const { argv } = tokens;
  const { faithful, line: rendered } = renderArgvForRows(argv);
  if (!faithful) {
    return {
      classification: {
        classification: "unknown",
        reason: `the argument vector this line spawns could not be rendered as a line that reads back to itself ('${rendered}'), so no row of the table can be shown to read the command that would run. That is a defect in nen's own renderer, not in the command -- report it`,
      },
      argv: undefined,
    };
  }
  const classification = classifyWithSeam(rendered, { seam, ghApi: () => classifyGhApiArgv(argv) });
  if (classification.classification !== "read-only") return { classification, argv: undefined };
  return { classification: { ...classification, classification: "read-only" }, argv };
}

/**
 * Which spawned elements the watch path's rendering may write BARE (#288
 * review round two).
 *
 * The scan-safe tokens, AND the three words `[`, `]` and `!`. Round two of the
 * review rendered with isScanFaithfulToken alone, which quotes those three --
 * and the `test`/`[` plain-read rows match them LITERALLY (`[ -e x ]`, `test !
 * -e x`), so every such read became `unknown` on the watch while `parse
 * izanami` still read it: `watch until --command '[ -e /etc/hosts ]'` exited
 * 2 where 0.15.1 watched it. They are the only words any read-only row matches
 * outside the scan-safe set, and writing them bare is safe on both halves of
 * the contract: the tokeniser reads each as an ordinary character (none of
 * them is a quote, an escape, a blank or an operator), so the round trip
 * holds; and isScanFaithfulLine still rejects all three, so no row that scans
 * its arguments starts accepting a line that carries one.
 */
const RENDER_BARE_WORDS: ReadonlySet<string> = new Set(["[", "]", "!"]);

function renderBare(argument: string): boolean {
  return isScanFaithfulToken(argument) || RENDER_BARE_WORDS.has(argument);
}

/**
 * The line the watch path's rows read for `argv`, and whether it is FAITHFUL
 * -- whether it tokenises back to exactly `argv`, the round trip every row's
 * verdict rests on (see ./command-line.ts's renderCommandLine). An unfaithful
 * rendering is refused by classifyWatchCommand, never classified.
 *
 * `bare` defaults to this path's own predicate; it is a parameter so the
 * refusing branch -- unreachable with a truthful predicate -- has a negative
 * test of its own (a predicate that lies about a blank must come back
 * unfaithful).
 */
export function renderArgvForRows(
  argv: readonly string[],
  bare: (argument: string) => boolean = renderBare,
): { readonly faithful: boolean; readonly line: string } {
  const line = renderCommandLine(argv, bare);
  const reread = tokenizeCommandLine(line);
  const faithful =
    reread.ok && reread.argv.length === argv.length && reread.argv.every((element, at): boolean => element === argv[at]);
  return { faithful, line };
}

/**
 * The shared body of both paths. `command` is the line the ROWS read -- the
 * caller's own on the reader-agnostic path, the argv's rendering on the watch
 * path -- while `path.seam` answers for the caller's raw command either way.
 */
function classifyWithSeam(command: string, path: ClassifyPath): ClassifyResult {
  const trimmed = command.trim();
  // The line the scan-dependent gates below answer against -- ASCII-trimmed,
  // never String.trim()'d, for the reason asciiTrim states. `trimmed` keeps
  // doing the ROUTING (which row family this line belongs to), which only ever
  // admits MORE lines into a fail-closed table.
  const scanLine = asciiTrim(command);

  for (const pattern of MUTATING_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { classification: "mutating", reason: `matches a refused pattern (${pattern.source})` };
    }
  }

  // `gh api`'s verdict is computed HERE, before the seam, and only its
  // MUTATING half is allowed to answer from here (zheref/nen#70 round two).
  //
  // The reason is the same one that puts MUTATING_PATTERNS above the seam: a
  // named refusal beats a generic one. Round one put the whole gh api block
  // BELOW the seam, so `gh api repos/o/r -X POST | tee x` -- three of this
  // module's most specific refusals, one per line -- came back as "there is a
  // metacharacter here" and lost its name. Reading the verdict early and
  // returning only the mutating half restores the name without letting a
  // read-only certification out ahead of the metacharacter check, which is the
  // one thing the seam exists to prevent.
  // FOLDED FIRST, and only for this row (zheref/nen#78). A single-quoted `--jq`
  // value is provably one inert word, so replacing it with a readable token
  // makes the line provable without weakening what is proven -- see
  // foldQuotedJqValue for why that is sound and why it is this narrow.
  //
  // WHAT the row reads is the path's to say (zheref/nen#288 review): the folded
  // line on the reader-agnostic path, the spawned argv on the watch path.
  const ghApi = GH_API.test(trimmed) ? path.ghApi(scanLine) : undefined;
  if (ghApi?.classification === "mutating") return ghApi;

  // THE METACHARACTER SEAM (zheref/nen#70). ONE guard, ahead of every branch
  // below that can answer "read-only" -- gh api, nen's own verbs, the plain
  // file reads, and the pre-existing gh/git rows that used to walk past it.
  //
  // WHY HERE AND NOT AT EACH RETURN SITE: a guard that must be remembered at
  // the next return site is a guard that will be forgotten there, which is
  // exactly how `git log > out.txt` came to certify a write. At the seam, a
  // row added tomorrow inherits it without its author knowing it exists.
  //
  // WHY AFTER THE NAMED MUTATING REFUSALS: those are head-anchored, so when a
  // line STARTS with `git push` the named rule holds no matter what else the
  // line carries, and naming the rule is the more actionable refusal. It is
  // the READ-ONLY certifications -- claims about a line the metacharacter has
  // already turned into two commands -- that this seam exists to stop.
  //
  // TESTED AGAINST THE RAW COMMAND, not `trimmed`: String.trim() strips the
  // newline and CR that are themselves in this set, so trimming first would
  // let the guard's own input be laundered by the call in front of it. The
  // nen branch already refused a trailing newline this way; every row does
  // now, and `classifyCommand("git log\n")` is the test that kills the
  // `trimmed` mutant (zheref/nen#70 round two -- round one argued this in
  // prose and pinned nothing, and the mutant survived the whole suite).
  //
  // WHICH seam depends on the caller (zheref/nen#288): the raw-line scan for
  // every caller that hands the line on to a shell, the tokeniser for the
  // watch that spawns it with none. Both answer for the caller's RAW command,
  // for the reason above -- the path captured it, because on the watch path
  // `command` in this function is the argv's rendering, not the caller's line.
  const refused = path.seam();
  if (refused !== undefined) return refused;

  if (ghApi !== undefined) return ghApi;

  // nen's own verbs, against the explicit per-verb table above (#31). This
  // runs BEFORE the plain-read patterns so `nen wc classify` is decided by
  // the table's entry for the wc FAMILY, never by the `wc` utility pattern
  // matching mid-string -- though head-anchoring already prevents that, the
  // ordering states the intent.
  if (NEN_HEAD.test(trimmed)) {
    // The RAW command goes down, not `trimmed`: classifyNenInvocation does
    // its own ASCII-only trim, because String.trim() strips U+00A0 and
    // friends where a shell strips neither. (`trimmed` decided we are on the
    // nen path at all, and that decision only ever admits MORE lines into
    // this fail-closed table -- `nen<U+00A0>pr ready` matches NEN_HEAD's
    // `\s`, routes here, and refuses on its unprovable verb path.)
    return classifyNenInvocation(command);
  }

  for (const pattern of PLAIN_READ_PATTERNS) {
    if (pattern.test(trimmed)) {
      // The metacharacter check that used to live here is the seam's now
      // (zheref/nen#70) -- `cat > file` cannot reach this line.
      return {
        classification: "read-only",
        reason: `a plain file read (${pattern.source}) -- izanami's own 'reading a file' row`,
      };
    }
  }

  for (const row of READ_ONLY_PATTERNS) {
    if (row.pattern.test(trimmed)) {
      // A "line-scan" row's verdict is a claim about the WHOLE line, which is
      // a token scan by another spelling -- so #31's invariant binds it and an
      // unfaithful line refuses (zheref/nen#70; `git branch '-D'`, `git remote
      // 'prune'` and `git log '--output' f` are the repros, the last one
      // verified writing the file through a real shell). An "identity" row's
      // verdict is the subcommand's, and its subcommand has no writing
      // argument form at all, so it is left free to carry a quoted value
      // exactly as nen's plain read-only rows are.
      //
      // The refusal quotes the row's OWN whole-line claim rather than one
      // example borrowed from another row, for the same reason
      // shellMetacharRefusal quotes the caller's own line.
      if (row.hinge === "line-scan" && !isScanFaithfulLine(scanLine)) {
        return {
          classification: "unknown",
          reason: `izanami's allowlist admits this only in its provably-read form (${row.claim ?? row.pattern.source}) -- a claim about the WHOLE line, not just its head -- and ${UNFAITHFUL}: a quoted or escaped flag ('-D', 'prune', '--output') is one word to this scan and the bare writing flag to a real shell, so only the scan-faithful form is provably a read`,
        };
      }
      return { classification: "read-only", reason: `matches izanami's allowlist (${row.pattern.source})` };
    }
  }

  return {
    classification: "unknown",
    reason: "matches neither izanami's allowlist nor a named refusal -- an unrecognized command is never assumed safe",
  };
}

export interface ClassifiedInvocation {
  readonly ok: boolean;
  readonly condition: string;
  readonly commands: readonly { readonly command: string; readonly classification: ClassifyResult }[];
}

export function classifyInvocation(invocation: IzanamiInvocation): ClassifiedInvocation {
  const commands = invocation.commands.map((command): { command: string; classification: ClassifyResult } => ({
    command,
    classification: classifyCommand(command),
  }));
  return {
    ok: commands.every((entry): boolean => entry.classification.classification === "read-only"),
    condition: invocation.condition,
    commands,
  };
}
