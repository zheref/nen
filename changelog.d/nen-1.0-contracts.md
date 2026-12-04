### Breaking / consumer notes
- Nen 1.0 emits the current schema and JSON contract ids with `/v1`. Update consumers to read those ids. Repin to `1.0` and rename Nen `$schema` values in the same PR. Add `"$schema": "nen.gates/v1"` to every existing `nen/gates.json` and retain `"version": 1`.
- Both stop-marker locations now write the full `nen.stop.mark/v1` shape. Nen still reads older persisted state, including older stop markers, runner plans, and worktree manifests. Normal updates write the current format.

### Added
- The release check requires a major bump for newly released substantive breaking notes.
