### Breaking / consumer notes

- **A declared-unsupported seat now prints on stdout, not stderr.** On every stack and every `nen shu` verb (`deploy`, `run` and `archive` included), a lane that declares a verb as `{ "unsupported": "<why>" }` used to answer with a line on stderr and an empty stdout; it now prints `declared unsupported: …` on stdout, and with `--json` the document `nen.shu.unsupported/v0.1` (`contract`, `verdict`, `verb`, `lane`, `stack`, `reason`, `executed:false`, `verified:false`, `exitCode`). The exit code stays 4. A lane that declares no such verb at all, and a seated `deploy`/launch target, are unchanged. Consumers that quote or parse the old stderr sentence must update at the repin ([#530](https://github.com/zheref/nen/issues/530), [#631](https://github.com/zheref/nen/pull/631)).

### Added and changed

- Recommend a fixture-proven Gatsby/Jest/React Testing Library runner and LCOV coverage recipe, with explicit consumer adoption prerequisites. ([#530](https://github.com/zheref/nen/issues/530))
- Render explicit verb seats as `declared unsupported` (exit 4, `executed: false`, `verified: false`), including structured JSON; retain required test, coverage ladder and readiness semantics. ([#530](https://github.com/zheref/nen/issues/530))
