### Tests

- Cover report readiness computed through the real in-process gate when the head carries no readiness check, and assert a check verdict never opens the computed authority (zheref/nen#220).
- Cover the rest of #220's acceptance: `pr threads resolve --dry-run` prints the mutation and sends nothing; `schema check` reports the `reports.sections` and `review.scopes` rows and refuses a repeated block at exit 1 by pointer; `report render --variant --graph --dry-run` lists `sections.desk`, `graphJson` and `graphMermaid`; `report mermaid` prints one line per node and per edge; and `--objects-from` rows round-trip whole (zheref/nen#220). Existing runtime behavior is unchanged.
