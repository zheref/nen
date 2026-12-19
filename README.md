# Nen

Nen is a local development CLI for deterministic GitHub-backlog machinery. It
answers the questions a maintainer or an automation asks about a repository's
pull requests and issues — is this PR ready to merge, what does the backlog
look like, does this label taxonomy match what's configured, is this release
safe to cut — the same way every time, from the same one binary.

- **Readiness verdicts.** `nen pr ready` evaluates a pull request against a
  fixed set of merge-readiness conditions (mergeable, checks green, review
  rounds settled, threads resolved) and reports the verdict plus the first
  condition that failed. It never merges, labels, or comments — it only
  reads and reports.
- **Backlog boards.** `nen backlog fetch`, `nen board build | render | diff`
  assemble and render a repository's open issues and pull requests into a
  gate board, without a page cap and without caching stale state.
- **Label taxonomy.** `nen labels sync | rename` creates, updates, and
  renames labels in a target repository from a taxonomy file, preserving
  every issue association.
- **Release mechanics.** `nen release preflight`, `nen changelog collate`,
  `nen tag cut` check the preconditions a release needs and cut a tag pinned
  to an explicit commit — they never publish a release themselves.

Nen detects, computes, formats, and verifies. It never decides anything that
requires judgment — a human or an LLM caller still reads the verdict and
decides what to do about it.

## Install

Each published GitHub release attaches binaries for three targets —
`linux-x64`, `darwin-arm64`, `windows-x64` — alongside a `SHA256SUMS`
manifest; cutting a tag does not by itself create a release, so the assets
exist once a release has actually been published for that tag, not the
moment the tag is cut. The bootstrap script fetches the binary for your
platform, verifies it against that manifest, caches it, and refuses outright
on any integrity gap (unfetchable manifest, missing entry, digest mismatch)
rather than falling back to an unverified download:

```
curl -fsSL https://raw.githubusercontent.com/zheref/nen/v1.2.0/bootstrap/nen.sh -o nen-bootstrap.sh
bash nen-bootstrap.sh --ref v1.2.0
```

It prints the path to a verified, executable binary on stdout and nothing
else, so it composes directly:

```
nen="$(bash nen-bootstrap.sh --ref v1.2.0)"
"$nen" --version
```

`bootstrap/nen.sh` is the one shell script this repository ships — everything
else, including the CLI itself, is TypeScript. See the script's own header
for the full fail-closed contract (which exit code means what, and which
ones are safe to retry).

Pinning `--ref` to a tag keeps that tag's behaviour until you choose to move;
see [CHANGELOG.md](CHANGELOG.md) for what changed release to release,
including every deliberate behaviour change (under each version's "Breaking /
consumer notes") a caller needs to account for before repinning to a newer tag.

Moving a repository from Nen 0.x? Read the [1.x compatibility, upgrade and
rollback guide](docs/USAGE.md#upgrading-a-consumer-to-nen-10) before changing
the pin. A 1.x readiness check reads the gates file on the base branch.

## Try it

Two commands that need nothing but a clone — no target repository, no
network, no credentials.

The stable, scriptable side of every verb — human-readable by default, the
same data as `--json` for a caller that parses it:

```
$ nen commit format --type feat --subject "add readiness verb"
feat: add readiness verb

$ nen commit format --type feat --subject "add readiness verb" --json
{
  "message": "feat: add readiness verb"
}
```

And the taxonomy-as-data check, pointed at this repository's own bundled
test fixture so it runs without any setup:

```
$ nen schema check --repo src/schema/fixtures/bankai-repo
repository: <absolute path to your checkout>/src/schema/fixtures/bankai-repo
  ok    nen/labels.json  13 labels
  ok    nen/repos.json  3 consumers, 6 product codes, latest v0.11.2
  ok    nen/colors.yml  3 categories, 13 values
  ok    nen/gates.json  5 reviewer identities
  ok    nen/contract.json  dependency (nen >= 0.3, pinned v0.3.0), project (2 lanes: web, android; 10 verbs; 3 toolchain entries)
  ok    nen/workflow.json  absent (defaults apply)
```

(`repository:` prints the resolved absolute path, which is unique to wherever
you checked this out — elided above to `<absolute path to your checkout>` so
this block reads the same regardless of where that is; every other line is
pasted verbatim.)

Point `--repo` at any checkout instead of the fixture and Nen reads that
repository's own `nen/labels.json`, `nen/repos.json`, `nen/colors.yml`, and
`nen/gates.json` — see **Taxonomy as data** below.

## Day to day

Install once, bring a repository's `nen/` taxonomy up to where the
taxonomy-reading verbs work, then the four verbs that come up most. Every
command runs as printed; the read-only ones ran against the bundled fixture
`src/schema/fixtures/bankai-repo`. `owner/name` and `/path/to/repo` are
placeholders.

### Install

[Install](#install) above is the one-time fetch. Day to day, pin it once — in a
shell profile, or a CI job's setup step — and reuse the path; `nen bootstrap`
is the in-CLI form of the same fetch, for re-pinning from an existing checkout:

```bash
nen="$(bash nen-bootstrap.sh --ref v1.2.0)" && "$nen" --version
nen bootstrap --ref v1.2.0 --source zheref/nen --script ./nen-bootstrap.sh
```

Once the `v1.2.0` release and its assets are published, the first prints
`1.2.0`. Before the tag exists, a fresh install's `curl` command in
[Install](#install) cannot fetch `bootstrap/nen.sh` from that ref and fails
before the bootstrap runs; that download failure is not bootstrap exit 6.
After the tag exists, the script can be downloaded, but without the release's
`SHA256SUMS` the bootstrap refuses at exit 6. An already-downloaded bootstrap
can likewise report exit 6 for an unavailable manifest even before the tag
exists. A tag alone does not make a verified binary available.

### Set up a repository

The directory skeleton, the commit-msg trailer hook, the trunk-guarding
pre-commit hook, a canon-values template, `nen/contract.json`,
`nen/workflow.json`, the stack's CI workflow, and `.nen/` plus the policy's
reports directory in `.gitignore` — one verb, on a repository that already
exists. `--accept-detected` accepts the stack
proposal [`nen shu detect`](docs/USAGE.md#nen-shu-detect) prints, seats and open
questions and all; **Nen never guesses a stack**, so pass `--stack <id>` instead
to state one, and with neither flag the verb refuses and names both. Add
`--dry-run` to see every write first — it spawns nothing at all:

```bash
nen scaffold init --repo /path/to/repo --accept-detected --directories src,tests,docs \
  --agent-trailer Agent-Name --run-trailer Run-Id --marker-env NEN_AUTOMATED \
  --canon-values-path .claude/canon-values.yml --scenario swiftui-tca-uzf-v2
```

**`--marker-env <VAR>` is required on `init` and has no default.** It names the
environment variable the generated commit-msg hook reads to tell an automated
commit from a human one: when that variable is set, the hook requires the
`--agent-trailer` key (omitted, it defaults to `Akatsuki-Agent`), plus the run
trailer when the policy states one — `--run-trailer` writes it into a new
`nen/workflow.json`, while an existing file's own `commits.runTrailer` wins over
the flag. When the variable is unset, the commit is a human's and only the
refused-trailer list applies. Nen ships no marker variable, so pick the one your
automation already sets (`NEN_AUTOMATED` above is an example). Leave it off and
`init` refuses at exit 2 before writing anything, naming the flag.

It ends by running `nen shu tools` in **check** mode and printing what this
machine is missing, without installing anything. Run it yourself for the host
verdict — exit 5 with the install command per tool when something is missing or
is the wrong version, and `--install` (corepack, the Bashcov-only lane-local gem mode, or general user-local gem-user) to fix
what nen is allowed to fix:

```bash
nen shu tools --repo /path/to/repo
```

Then check the four taxonomy files read at all — one `ok`/`fail` row each,
shown in full under [Try it](#try-it) above. Any file still under the legacy
`schemas/` directory was **copied** into `nen/` by the scaffold, never moved, and
the `git rm` line for the leftovers was printed:

```bash
nen schema check --repo /path/to/repo
```

A repository scaffolded before `nen/colors.yml` and `nen/gates.json` existed
sees `schema check` name the command that adds each one. `nen scaffold
migrate` writes only those of the two that are absent, from seeds that widen
nothing, reads each back, and never opens an existing file — a second run
changes nothing:

```bash
nen scaffold migrate --repo /path/to/repo
```

For a project that does not exist yet, `nen scaffold new` writes a fresh tree
for one stack — the manifest that identifies it, `nen/contract.json` as `shu
detect` proposes it, the hook, the CI workflow, `.gitignore` — into an empty
directory it refuses to merge into. Every post-step (`git init`, a dependency
install, a native prebuild) is **printed and never run**:

```bash
nen scaffold new --stack nextjs --name my-site --dir ./my-site --dry-run
```

`new` is the one place `--marker-env` may be left out: without it the
commit-msg hook is skipped, not refused, and the printed post-steps name the
`nen scaffold init --repo ./my-site --stack nextjs --marker-env <VAR>` line that
installs it later. Pass `--marker-env <VAR>` to `new` to write the hook now;
`--agent-trailer` or `--run-trailer` without it is refused at exit 2.

Both verbs write `.github/workflows/nen-shu.yml`, pinned at a nen release —
`--nen-ref vX.Y.Z` states one, and left off it is the greater of this binary's
version and the oldest release carrying the `nen shu` verbs the workflow runs
(`templates/index.json` declares it, with the reason). When those differ the
report says so: Nen cannot check offline that a release exists for a ref, and
until one is published the workflow's bootstrap refuses at **exit 6** for the
reason [Install](#install) gives — the tag exists, the release does not.

Then start a piece of work in one line — refuse (or `--discard`) uncommitted
changes, fetch, fast-forward the trunk, cut the branch **you** name from its
fresh tip, and prove the declared build still passes; `--dry-run` prints every
git and toolchain command and runs none of them:

```bash
nen shu warmup --repo /path/to/repo --branch my-idea --dry-run
```

Preview the label set, then drop `--dry-run` to push it. `--dry-run` makes no
`gh` call at all; without it one bad label never aborts the run — every other
good label lands, and the failures are named at the end (exit 1):

```
$ nen labels sync --target owner/name --repo src/schema/fixtures/bankai-repo --dry-run
would sync: bankai:stage/idea (#ededed) -- Raw idea awaiting research
...
would sync: bankai:epic (#5319e7) -- An epic, delivered on an integration branch
```

Resolve which handbooks it loads. `--target` must name a repository the
registry under `--repo` records with a `scenario` -- on its `consumers[]`,
`maintained_tools[]` or `pending_onboarding[]` row; `--always-load` and
`--stack-dir` are paths inside a checkout of the canonical handbooks
repository, [`zheref/bankai-handbooks`](https://github.com/zheref/bankai-handbooks)
(its `handbooks/INDEX.md` names the always-load set -- five baselines at
`v0.6.0`), at the tag the consumer pins. For a consumer recorded as
`swiftui-tca-uzf-v2`:

```
$ nen canon resolve --repo /path/to/repo --target owner/name --always-load handbooks/uzf-core.md,handbooks/security-baseline.md,handbooks/ux-baseline.md,handbooks/release-policy.md,handbooks/quality-baseline.md --stack-dir handbooks/stacks
scenario: swiftui-tca-uzf-v2
always load: handbooks/uzf-core.md, handbooks/security-baseline.md, handbooks/ux-baseline.md, handbooks/release-policy.md, handbooks/quality-baseline.md
stack handbook: handbooks/stacks/swiftui-tca-uzf-v2/architecture.md
```

Then keep the consumer's mirror of that stack's rule set current on **every
agent surface it declares** (`CON-13`) -- `.claude/rules/` for Claude Code, a
managed block in `AGENTS.md` for Codex, `.cursor/rules/` for Grok Build,
`.agents/rules/` for Antigravity; the surface set is a row table, the consumer
names which rows in its `canon-values.yml` (`surfaces:`), and every rendered
file carries a marker naming the tag it came from. That tag is data in the
consumer's own `nen/repos.json` -- the `pinned` field on the canonical
repository's `maintained_tools` entry, read back by `nen canon pin` and
moved by `nen canon pin --write <tag>` (one value, every other byte kept) -- and
`--source`/`--ref` default to it. A hand-written file where canon must land
refuses the whole run before anything is written; `check` is the CI half and
fails on a mirror that is missing, orphaned, stale, hand-edited or left
mid-merge with a conflict on any surface:

```bash
nen canon mirror generate --repo /path/to/repo --rules-dir ../handbooks/handbooks/stacks/swiftui-tca-uzf-v2/rules \
  --canon-values .claude/canon-values.yml --source owner/handbooks --ref v0.6.0 --not-mirrored README.md,placeholders.md
nen canon mirror check    --repo /path/to/repo --rules-dir ../handbooks/handbooks/stacks/swiftui-tca-uzf-v2/rules \
  --canon-values .claude/canon-values.yml --source owner/handbooks --ref v0.6.0 --not-mirrored README.md,placeholders.md
```

Where the canon checkout sits is per machine, so declare how to find it on
the same `maintained_tools` entry -- `checkout_env` (the name of a variable a
machine exports the path in) and/or `checkout` (a path template such as
`${XDG_CACHE_HOME:-${HOME}/.cache}/canon/owner/handbooks`). `nen canon
checkout` resolves it, verifies it is a clean checkout of the pinned source
at the pinned tag, and reports every step; give `mirror` `--stack-dir` and
`--leaf` instead of `--rules-dir` and the command names no host path at all,
so it can sit verbatim in a declared gate:

```bash
nen canon mirror check --repo . --canon-values .claude/canon-values.yml \
  --stack-dir handbooks/stacks --leaf rules --not-mirrored README.md,placeholders.md
```

### Use it every day

**Is this pull request ready to merge, before you look any further?**

```bash
nen pr ready 42 --gh-repo owner/name --repo . --explain
```

The ref is either `<CODE>#<N>` against the target repository's own product
codes (`KP#42`, or `KP42` — the `#` is optional) or, as here, a bare number
with `--gh-repo owner/name`. `--json` carries the same verdict behind a stable
contract line, `"contract": "nen.pr.ready/v1",`. A non-zero exit never means
cleared: with no readable token the verdict is `unevaluated` at exit 1.
The gate reads `aiReviewers` at the pinned PR base and default-branch tip;
optional/off waive only consistently declared bots, with provenance and waivers
in the same report. Human/unknown obligations and other gates remain binding.
See [the policy contract](docs/USAGE.md#nen-pr-ready) for the additive JSON fields.

**What does the backlog look like as a board, right now?**

```bash
nen backlog fetch --repo-slug owner/name --limit 200 --json > rows.json
```

`fetch`'s rows are `{issueNumber, title, labels, prNumbers, createdAt}` inside
an object — deliberately not the input of the verbs below. `backlog order`
takes a JSON **array** of `{id, severity, blocksOther, affectsConsumers,
createdAt, number}`; `board build` an array of BoardRow. Severity out of
labels, the blocking edges, a row's gate/status/needs are judgement calls, so
that reshape is the caller's — a skill or a script — not this CLI's. (Piping
`fetch` straight into `order` today crashes rather than refusing,
[#105](https://github.com/zheref/nen/issues/105).) Hand-written illustration:

```json
[
  {"id": "42", "title": "Pin the read-only table", "refs": ["KP-IS-#42", "KP-PR-#57"], "gate": "G2", "status": "🟢 ready", "needs": "review"},
  {"id": "43", "title": "Escape pipes in titles", "refs": ["KP-IS-#43"], "gate": null, "status": "🟡 blocked", "needs": "waiting on #42"}
]
```

`build` validates every row at the JSON boundary; `render` prints the table:

```
$ nen board build --repo-slug owner/name --rows-from board-rows.json --json > board.json
$ nen board render --board-from board.json
owner/name -- generated 2026-09-08T00:34:25.497Z

| Effort                  | Refs                 | Status (gate) | Needs          |
| ----------------------- | -------------------- | ------------- | -------------- |
| Pin the read-only table | KP-IS-#42, KP-PR-#57 | 🟢 ready (G2) | review         |
| Escape pipes in titles  | KP-IS-#43            | 🟡 blocked    | waiting on #42 |
```

**File the issue you just found.** `--dry-run` prints the exact `gh` call and
writes nothing, but it does READ: the private-name guard reads the target's
visibility and, for a public target, your private repository list
([#329](https://github.com/zheref/nen/issues/329)). The labels are checked against `--repo`'s own
taxonomy first, where GitHub would silently create an unknown one instead:

```
$ nen issue file --target owner/name --repo src/schema/fixtures/bankai-repo \
  --title "watch until refuses a quoted --jq argument on a read-only gh api call" \
  --body-file ./body.md --label bankai:stage/idea,bankai:severity/medium \
  --assignee you --dry-run
would run: gh issue create --repo owner/name --title watch until refuses a quoted --jq argument on a read-only gh api call --body-file - --assignee you --label bankai:stage/idea --label bankai:severity/medium
stdin: the 412 byte(s) read and checked from /path/to/nen/src/schema/fixtures/bankai-repo/body.md (gh reads these, not the file)
```

`--body-file -` is deliberate: `gh` gets the bytes nen read and checked, on
stdin, never a path it would re-read afterwards. A relative `--body-file`
resolves against `--repo`'s root.

**Wait for a check to go green without babysitting the terminal.**

```bash
nen watch until --command "gh pr checks 42 --json bucket" --true-pattern "pass" --interval-ms 5000
```

The command is classified against izanami's read-only table before the first
run and spawned with no shell, so a mutating one is refused outright. It is
split with a POSIX shell's quoting, and every verdict is computed from that same
argument vector — so a pipe *inside* a quoted `--jq` on a `gh pr` or `gh api`
read is one argument and watchable (on macOS and Linux; Windows keeps the
whole-line check for now), while a metacharacter a shell would act on still
refuses (exit 2):

```
# watched: the pipe is inside one quoted argument
$ nen watch until --command "gh pr view 42 --json reviews --jq '.reviews[]|.author.login'" --true-pattern someone
# refused: unquoted, a shell would pipe it
$ nen watch until --command "gh pr view 42 --json reviews --jq .reviews[]|.author.login" --max-iterations 1
nen: 'gh pr view 42 --json reviews --jq .reviews[]|.author.login' classifies as unknown (a shell metacharacter ...
```

[`docs/USAGE.md`](docs/USAGE.md) has every verb's arguments, exit codes and
`--json` shape — `pr next-blocker`, `release preflight`, `tag cut` and the rest
— plus six end-to-end workflows and a [day-to-day actions
table](docs/USAGE.md#day-to-day-actions--todays-verbs): the stack-aware
developer verbs (`build`, `test`, `lint`, `dev`, `run`, `deploy`) ship in this
release under the `nen shu` family, alongside `scaffold init` and `scaffold
new`, which write the `nen/contract.json` those verbs read — proposed in
[#91](https://github.com/zheref/nen/issues/91).

## The one-surface contract

Every verb that reports something rather than just doing it supports
`--json`. The human output and the JSON are the same underlying result in
two renderings, never two separate code paths that can drift apart. A
machine caller — a CI job, an editor plugin, a script — gets a stable,
versioned shape to parse (`nen pr ready`'s JSON carries a `contract` field,
`"nen.pr.ready/v1"`, precisely so a consumer can tell a future breaking
change from a compatible one). A human at a terminal gets a plain-text
verdict and, on request (`--explain`), the full table of conditions in the
order they're evaluated, including which ones the gate does *not* decide.

## Taxonomy as data

Nen hard-codes no label names, no repository names, no reviewer names, no
colors. Every verb that needs a repository's own vocabulary reads it from
that repository's `nen/` directory at the path given by `--repo`
(defaulting to the current directory):

| File | What it holds |
|---|---|
| `nen/labels.json` | The label set — names, colors, descriptions |
| `nen/repos.json` | The repository registry — product codes, consumers, and the canon pin (the `pinned` tag on the canonical handbooks repository's `maintained_tools` entry, with `checkout_env`/`checkout` saying where its checkout is found) |
| `nen/colors.yml` | The status-color precedence for board rendering |
| `nen/gates.json` | Reviewer identities for `nen pr ready`'s readiness check, and optionally `checks.excluded`: checks the maintainer ruled out of CON-32(a), each with its reason, ruling date and `until` — read at the pull request's **base**, never its head |
| `nen/contract.json` | Optional. What this repository needs *from* Nen (`dependency`), and the stack declaration Nen reads *about* it (`project`). Parsed, validated and reported; nothing acts on it yet |
| `nen/workflow.json` | Optional, and its absence is a full policy of defaults rather than none. The delivery loop's parameters: the branch template and trunk, the iteration checks, the coverage ladder, which attribution trailers a commit may carry, the reports directory, the model matrix, the self-hosted runner pools. Read by `nen commit format` and `nen runner`, and baked into the hooks `nen scaffold init` generates |

`nen/` is committed configuration only. Generated output goes to a
dot-prefixed, gitignored `.nen/` — the one-character difference is deliberate,
so staging `nen/` after a run can never pick up a build log.

**Migrating from `schemas/`.** Before v0.3.0 the four taxonomy files lived in a
repository's `schemas/` directory; v0.3.0 through v0.4.0 read `schemas/` as a
fallback when `nen/` did not carry a file, so a repository that had not moved
yet kept working. That fallback is **removed in v0.5.0**: `nen/` is the only
directory anything reads a taxonomy file from. A repository that still carries
a file only under `schemas/` is refused exactly like one carrying it nowhere —
`nen scaffold init --repo <path> --marker-env <VAR> --accept-detected` is the
migration (`--marker-env` is required; see [Set up a repository](#set-up-a-repository)),
and every refusal names it. `nen schema check` still reports the migration state, differently:
a required file present only under `schemas/` **FAILS** by that same refusal,
and a file that loaded from `nen/` with a `schemas/` copy still sitting beside
it is a **leftover** — a `warn` row naming the `git rm` that clears it, never a
failure, because `nen/` is the only file anything reads and a stale duplicate
is clutter rather than a correctness risk. One thing to check alongside the
move: **a path a caller pinned by hand does not move on its own.** CI that
passes `nen pr ready --gates schemas/gates.json`, or `nen gate derive
--policy-paths "schemas/,…"`, is naming a literal path and must be updated in
the same change — `--gates` refuses rather than resolving through `nen/`, so a
flag that quietly read a different file than the one it was handed would be
worse than an error. `nen/contract.json` and `nen/workflow.json` have no
legacy location at all — both are new in this line, so nothing under
`schemas/` is ever read as either one.

A repository that carries none of these files can still use Nen's
repository-agnostic verbs (`nen commit format`, `nen ref format`, ...); a
verb that needs one and doesn't find it refuses explicitly, naming the exact
file and path it looked for, rather than guessing or falling back to a
built-in default that would belong to some other project.

## Platform parity

Nen behaves identically on macOS, Linux and Windows under Git Bash: one
binary, plus `git` and `gh` on `PATH`. There is no `make`, no
`bats`/`pytest`, no runtime Python, and no `jq`/`yq` anywhere Nen's own
tooling runs — CI runs the whole test suite for exactly this reason: on Linux
and macOS on every change, and on Windows on every change while the pool is
declared online (`NEN_WINDOWS_RUNNER` is `online`; skipped otherwise, see the
runner boundary below). Where Windows cannot hold the POSIX form — a
path is spelled with backslashes, and NTFS has no executable bit — the
behaviour is defined, not skipped. [docs/USAGE.md § Platform
parity](docs/USAGE.md#platform-parity) defines those two host-wide rules and
points to the few verbs that also behave differently on Windows.

### CI runner boundary

CI starts from pushes to branches in `zheref/nen`, so a same-repository pull
request is checked at its native head SHA without accepting a pull-request
event from a fork. Every job is also hard-bound to the canonical repository.
Fork workflow runs must never be approved under the repository's
`all_external_contributors` approval policy.

The Linux parity lane may use GitHub-hosted Ubuntu until a real self-hosted
Linux pool exists. macOS, Windows, release, and portable compile jobs select
a declared pool's exact labels — the standard self-hosted OS and architecture
labels plus the pool's own `pool-<id>` (zheref/nen#340), so a runner that
merely shares the OS and architecture never takes them — and there is no
hosted fallback: a saturated pool's job queues. The Windows leg is gated besides: it
runs only while the repository variable `NEN_WINDOWS_RUNNER` is `online`,
and is skipped otherwise — a job queued on a pool with no runner never fails,
it stays pending and holds every pull request's checks with it.

### Release notification to the Bankai site

`.github/workflows/notify-site.yml` runs on GitHub-hosted Ubuntu when a
release is published and sends one `source-released` dispatch to
`zheref/bankai-site`, whose sources refresh then starts at once instead of at
its next poll ([#660](https://github.com/zheref/nen/issues/660)). It never
sends for a draft or a prerelease, and a prerelease promoted later to a full
release is not notified either: promotion fires `released`, not `published`,
so the site's daily poll picks it up.

The maintainer provisions it (ruling R-2026-11-17-03), and until then a
published release fails that run, saying the site was not notified; the
release itself is never touched:

1. Create the Jiraiya GitHub App with repository permission Contents: read
   and write, nothing else.
2. Install it on `zheref/bankai-site` only.
3. Create this repository's GitHub Environment `bankai-site-notify`, restrict
   it to `v*` tags (selected tags, one tag rule `v*`, no branch rule), and add
   `JIRAIYA_APP_ID` and `JIRAIYA_APP_PRIVATE_KEY` as secrets of that
   environment. Do not add them as repository secrets: a repository secret of
   the same name is handed to every workflow run here, and no workflow file
   can see which of the two a run was given. A green `notify-site` run
   therefore proves only that they are set. What settles it:
   `gh api repos/zheref/nen/actions/secrets --jq '.secrets[].name'` lists no
   `JIRAIYA_*` name.
4. On the site, set the variable `SOURCE_RELEASE_ACTOR` to the App's bot login
   (`<app-slug>[bot]`).
5. Re-run the last red `notify-site` run, or publish the next release, and
   confirm one `repository_dispatch` run of the site's sources refresh.

**What this credential allows.** This workflow gives the repository a
credential that can write to the site repository's contents. The two secrets
live in the Environment `bankai-site-notify`, which the maintainer restricts
to `v*` tags, and never among the repository secrets. Only a job that names
that environment on an admitted `v*` tag is handed the key; a workflow run on
a branch or a pull request cannot read it. What is left: the key is handed to
any workflow run on a `v*` tag that names the environment, whatever commit
the tag points at, and the App can still write the site's contents. A ruleset
on the site's default branch against direct writes by the App is a separate
maintainer decision, not this file.

## The verb surface

`nen --help` lists every command family (54); each
family's own `--help` (`nen pr --help`, `nen board --help`, ...) documents
its verbs and flags in full. [`docs/USAGE.md`](docs/USAGE.md) documents all
201 verbs outside the binary — each one's purpose, arguments, exit codes and
`--json` shape — plus the conventions they share and the developer workflows
they compose into. The families group roughly as:

- **Readiness & pull requests** — `pr` (ready, version-collision, staleness, body-check, fetch,
  next-blocker, cascade-main, retarget, request-reviews, edit-body,
  edit-title, mark-ready, threads, open, merge), `gate`, `split`, `wc` (classify, squash,
  catch-up, publish, prune, worktrees, swap, worktree, merge), `zed` (`worktree`: open a
  git worktree in the Zed window that already holds its core checkout), `stage` (triage, list),
  `debug` (launch, canon, lifecycle)
- **Backlog & boards** — `backlog`, `board`, `epic`, `effort`, `loop`,
  `phase`, `usage` (the per-effort timing and spend ledgers; `phase list`
  lists every effort's),
  `warmup` (a *registry* stale-pin sweep — not `shu warmup`, below, which warms
  a working copy), `watch`
- **Labels, issues & taxonomy** — `label`, `labels`, `classify` (`labels`,
  `install`, `status`, `apply`: classifying issues on two axes as labels),
  `direct` (`registry`, `resolve`, `answer`: which model, surface and effort an issue's
  classification calls for),
  `schema` (`check`, `set`: validate the declarations, or write one value
  into one by JSON pointer), `color`, `repo`, `ref`
- **Release mechanics** — `release`, `changelog`, `tag`, `fanout`, `run`
- **Issue & idea filing** — `issue`, `idea`, `tests` (`map`: an issue's
  acceptance criteria against the tests that name them, with a red-first
  checkpoint over a before and an after run)
- **Repository scaffolding & canon** — `scaffold`, `canon`, `quality`, `commit`,
  `spec` (`number`, `check`, `cite-check`, `index`, `due`: a Spec Kit spec repository, read),
  `decisions` (`summary`: the decision matrix counted, so prose never carries
  the numbers); `canon lint` and `canon clause check` hold a canon's prose to a
  caller-owned rules contract and its clause ids unique, and `ref resolve`
  says where one citation lands
- **Stack-aware developer verbs** — `shu` (`detect`, `build`, `test`,
  `ui-test`, `lint`, `typecheck`, `archive`, `release`, `dev`, `run`, `deploy`, `coverage`,
  `test-report`, `evidence`, `tools`, `warmup`). Most of them run what a
  *target project* declares in its own `nen/contract.json` — never a command Nen
  decided; the exceptions are `evidence`, which reads only `git diff`, and
  `warmup`'s own git half, both of which run a command Nen itself chose rather
  than the target's declared argv
- **This repository's own dev loop** — `dev` (`test`, `lint`, `replay`)
- **Skill-grammar parsing** — `parse`
- **Supply** — `bootstrap`, `wake`, `stop`
- **Exit vocabulary** — `exits`: every exit code above `0`/`1`/`2`, verb ->
  code -> meaning, as data the docs are held to
- **Dependency audit** — `audit` (`deps`): a directory's exact dependency pins
  read from its lockfile or `Package.resolved` (never by running its package
  manager) and queried at the OSV endpoint a caller's declaring contract
  names, on four exits: clean, findings, wiring, not scanned
- **Reports** — `report` (`data`, `render`, `mermaid`, `check`): the facts an effort's report is
  made of, the fill that turns them into one, the mermaid text of a graph, and
  the check that both formats hold the declared blocks; `scorecard` (`trend`,
  `snapshot`): merged pull requests scored per ISO week on the improvement
  aspects a caller's section catalogue declares, read at run time
- **Surfaces** — `surface` (`mirror generate`, `mirror check`, `install`,
  `status`, `capabilities`): one skills directory rendered into another agent
  surface's own layout, the drift check that says whether the committed copy is
  still an image of it, and a host's first-party install of a plugin made,
  re-pointed and read back on each surface
- **Self-hosted runners** — `runner` (`inventory`, `plan`, `script`, `summary`, `verify`,
  `workflow`, `preflight`, `enable`, `relabel`): a repository's runner pools,
  declared in `nen/workflow.json`'s `runners` block, each carrying a label of
  its own (`pool-<id>`, which `relabel` adds to runners registered before it),
  registered by a host script nen renders and never runs, proved by a
  preflight job running as the service, and switched on only after that job
  is green

Every command accepts `--repo <path>` (the target repository's working-tree
root — never an owner/name slug) and `--json` where the verb has a
machine-readable form.

`nen shu` runs those verbs today, against any repository that declares them.
Fifteen of the sixteen execute a *declared* invocation in some form —
`nen shu build --dry-run` prints the exact argv, cwd and
environment *names* it would spawn and spawns nothing; `nen shu detect` proposes
a `nen/contract.json` project block from the markers on disk and never writes
one without `--write`; `nen shu tools` checks the **host** toolchain the
declaration pins, exits 5 naming the install command per tool, and installs only
through the closed `corepack`, Bashcov-only lane-local `gem`, and general user-local `gem-user` modes with `--install`
— other declared installers remain verify-only in this release. `nen shu coverage` and `nen shu test-report` each
run a lane's declared command and then **parse what it wrote** — a coverage
report, a results file or a whole directory of JUnit XML — into one shape, and
refuse a damaged report by name rather than printing a plausible number for it.
The sixteenth, `nen shu evidence`, is the one verb that runs no declared
invocation at all: it matches `git diff --name-status <base>...HEAD` — a command
Nen itself chose — against `project.evidence.globs`. `nen shu warmup` is the one
verb in the family that mutates git state: it warms a **working copy** (clean →
fetch → fast-forward the trunk → cut your branch → verify the declared build),
refusing at exit 2 rather than guessing at every step. Every check that needs no
mutation is made *before* `--discard` destroys anything, so a mistyped
`--branch` costs nothing; and what `--discard` ran is not what it achieved, so
the tree is read again afterwards and whatever survived — a nested repository, a
dirty submodule — is named rather than reported as clean. It is *not* the
top-level `nen warmup`, which sweeps a **registry** for stale pins and reads
only.

What each verb can run **per stack** is written down in
[`docs/STACK-MATRIX.md`](docs/STACK-MATRIX.md) — eight stacks × fourteen
verbs, each cell either a reference command cited to the repository it came
from, a `declared-only` (real for the stack, and the observed repositories
disagree about what it means), or an `unsupported` with the reason. It is
generated from the bundled profiles pack (`profiles/*.json`) by `bun run
matrix` and drift-checked by the suite. The pack is a **catalogue, not an
authority**: `nen shu detect` reads it to write a proposal a human edits, and
an import-graph test fails the build if anything that can spawn a process ever
reaches it — the executor included.

## Working on Nen

Requires [bun](https://bun.sh) 1.4.0 or newer, and nothing else. Identical
on macOS and Windows/Git Bash.

```
bun install --frozen-lockfile
bun run typecheck && bun run lint && bun run test   # or: bun src/index.ts dev test
```

Tests live beside their sources (`src/**/*.test.ts`). `bun run test` runs them
under Vitest, the declared harness and the only runner CI runs. On a desktop,
Vitest defaults to two workers per run, including Nen's focused tests and full
coverage. Check the `nen test workers: maxWorkers=2` startup line. On a bigger
machine, run `bun run test -- --maxWorkers=4` or see the
[test-worker guide](docs/test-workers.md) for Nen command overrides.

Bun's own `bun test` runs the same files, and the two report the same count, file for
file. Nothing runs `bun test` automatically, so it stays green only if you run
it before opening a PR ([#280](https://github.com/zheref/nen/issues/280)).
Three bun differences have broken it:
- bun's `vi` has no `advanceTimersByTimeAsync`;
- bun's fake timers fake `Date`, whatever `toFake` says;
- bun counts the tests of a test file that another test file imports
  differently from vitest. Share a helper through a module that is not a test,
  as `src/shu/fixtures/toolchain.ts` does.

`bun run build:linux-x64`
(and the `darwin-arm64` / `windows-x64` siblings) cross-compile the release
binaries from any one host — `build:darwin-arm64` then ad-hoc-signs its output
through `src/dev/sign.ts` where `codesign` exists, because bun's linker
signature does not survive the appended payload ([#233](https://github.com/zheref/nen/issues/233)); `bun run build:<target> && sha256sum dist/*` (or,
on a stock macOS dev setup, which has no `sha256sum` by default: `shasum -a
256 dist/*` — the same fallback `bootstrap/nen.sh` itself uses) is the local
equivalent of the release pipeline's `SHA256SUMS`.

## License

MIT — see [LICENSE](LICENSE).

## Origin

Nen is one of several tools built from a larger internal system. That
history isn't required to use Nen: everything above is the whole contract.
The migration that produced it is tracked in a private issue, so there's
no public link to follow here.
