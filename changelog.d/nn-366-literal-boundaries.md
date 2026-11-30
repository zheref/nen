### Breaking / consumer notes

- **An empty `--line` against an unbracketed leading literal now exits 2** (`at [<gate>]`, `against [<base>]`, `for [<scope>]`, `on [<lane>] against [<base>]`); before, it parsed with every clause absent (#170). A bare literal (`at`) and a line supplying a later clause (`against main`) still parse at exit 0. Hatsu's `ao`, `byakugan`, `cleanup`, `hanten` and `spiritual-message` parse a bare invocation as an empty line, and `jutaisho`, `kotoamatsukami`, `limbo`, `rikugan`, `third-hand` and `tsukuyomi` document the empty-line pass; they owe the adoption at the repin: decide the bare form before parsing, or bracket the whole clause (`[at <gate>]`). `kokusen`, `gyo`, `en` and `murasaki` already skip the parse when bare; `great-hiker` and `direct` already expect the refusal; `tensho` does not parse (#366).
- **A bracketed word introducer with no value now exits 2**, naming the slot: `<source> [to <target>] [--dry-run]` refuses `FI-PR-#42 to` and `FI-PR-#42 to --dry-run`, correcting to the line without the dangling `to`. Hatsu `hiraishin`'s interim prose guard can retire. Introducers outside the brackets (`at [<gate>]` + `at`) and symbol introducers (`<repo>[@<gate>]` + `hatsu@`) are unchanged (#366).
- **Templates mixing a word and a symbol introducer for one slot** (`backlog [@<repo>]`) are refused at template parsing, naming a one-introducer rewrite (#366).

### Fixed

- Generic `nen parse` word literals now require complete whitespace-delimited tokens: `backlog-loop stalls on a closed issue` no longer supplies the literal `backlog` of `backlog [<repo>]`, and refuses at exit 2 with `classify backlog` as the corrected line. Fully bracketed optional clauses still accept empty invocations (#366).
