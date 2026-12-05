# Non-opted-in readiness goldens (zheref/nen#663)

Generated FROM `origin/main` at `0101cbb0` (before the version-collision
limb existed), by copying `src/verbs/fixtures/pr_ready.golden-scenarios.ts`
unchanged to the same path in a detached worktree of that commit and running its scenarios through
`prReady` with the stub harness of `src/verbs/pr_ready.test.ts`.
`src/verbs/pr_ready.golden.test.ts` runs the same scenarios on this tree and
compares their output byte for byte with the expected text from these fixtures.

Per scenario: `<name>.json` (`--json` stdout), `<name>.txt` (plain stdout),
`<name>.explain.txt` (`--explain` stdout), `<name>.exit.json` (exit code,
stderr and every file read at a commit, in order, of each -- the stub offers
none of the version-collision reads, so any would have failed loudly).

The scenario harness normalises the two temp paths
(`<GATES>`, `<ROOT>`), the build's version (`<VERSION>`), and the
`version_collision (nen >= …)` entry in the list of keys a build reads, which
only scenario `v` prints (inside the unknown-key refusal).

For `--explain`, the test substitutes the running `VERSION` in the fixture's
`decided by nen` provenance line. The output must name that version and match
the fixture's executable, timestamp, and remaining text. Version bumps can
reuse these fixtures. Regenerate the affected files when an intentional change
alters the expected output, exit code, or file reads.

NEN-531 additive output update: scenario vii now names the failing check's
conclusion in text and includes the structured `checks` detail. Its verdict,
exit codes, policy reads, warnings, and version-collision behavior stay unchanged;
all six other scenarios retain their original golden bytes.

NEN-722 adds one request-history note to each `--explain` scenario. All
seven have no round caps or pending requests. The note uses the existing
timeline-read decision, and the JSON, plain verdicts, exits and reads are
the same as in the comparison above.
