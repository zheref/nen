# Nen's test-worker budget

The repository's Vitest runs default to two workers per invocation on a desktop.
`bun run test`, Nen's focused selection, and Nen's full coverage run all share
`vitest.config.ts`. Start with `VITEST_MAX_WORKERS` unset and look for
`nen test workers: maxWorkers=2` in the startup output.

On a bigger machine, use the CLI flag for a direct Vitest run or set
`VITEST_MAX_WORKERS` for a Nen invocation. These examples raise the limit to four
for one command.

```sh
bun run test -- --maxWorkers=4
VITEST_MAX_WORKERS=4 nen shu test --repo . --select src/testing/worker-budget.test.ts
VITEST_MAX_WORKERS=4 nen shu test --repo .
```

Check for `maxWorkers=4` and the matching source in the startup line. The runner
prints its resolved `maxWorkers` and its source: `VITEST_MAX_WORKERS`,
`fileParallelism=false`, CLI `--maxWorkers`, or configuration/API options.
Vitest applies its environment override last. Its public resolved configuration
does not distinguish config-file values from programmatic API options; that
case is reported together, with the repository's default file named. CLI
provenance is used only for a recognized Vitest entry; a parsing failure is
reported as unread while retaining the runner's resolved count.
An explicit caller override, such as CI's Windows worker setting, is reflected
in the resolved count. Raw environment and argument values are not printed.

This per-invocation limit covers Vitest workers. Tests can launch subprocesses,
and concurrent runs each have their own limit. Host-wide admission is tracked
in [Nen #536](https://github.com/zheref/nen/issues/536).

A failed or interrupted coverage run is not verification. The coverage
consumer continues to refuse failed commands and missing reports; a saved
artifact must also have valid source-tree and configuration provenance before
measurement. Changing worker count does not waive these checks.
