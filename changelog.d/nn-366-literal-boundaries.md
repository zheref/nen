### Breaking / consumer notes

- **`nen parse` no longer accepts an empty line against an unbracketed leading literal.** A grammar such as `at [<gate>]`, `against [<base>]` or `for [<scope>]` used to parse `--line ""` with every clause absent at exit 0 (#170); it now refuses at exit 2 with the corrected line, because only the bracketed value is optional. Bracket the whole clause (`[at <gate>]`) to keep accepting an empty invocation, or decide the bare form before parsing. Hatsu's `jutaisho` and `rikugan` document the old empty-line pass and owe that adoption (#366).

### Fixed

- Generic `nen parse` word literals now require complete tokens, and unbracketed leading literals remain required when only their values are optional. Fully bracketed optional clauses still accept empty invocations (#366).
