### Breaking / consumer notes

- **`nen direct registry` (and every verb that loads a registry: `resolve`, `matrix`) refuses registries that validated before** (#389). A registry owner must add, or fix:
  - a nonempty `line` on every actionable (non-reviewer) alias (`aliases.<name>.line`); reviewer aliases may still omit it or declare `null`;
  - an `escalation` that names a declared actionable alias, or `null` (an unknown alias or a reviewer is refused at `aliases.<name>.escalation`);
  - when `picks.fallbackRule` is declared, every cell's actionable runner-up (a reviewer through its `also`) on a different provider or surface than its winner (`routing.<job>.<domain>.cells.<lang>.runnerUp`);
  - a well-formed `picks.recommended` rule and `mismatch.within.set` when either is declared;
  - `companions.role` keys that are taxonomy jobs marked `companion: true` (refused by `resolve` and `matrix`, which read the taxonomy).

  Hatsu's `contracts/direct.registry.json` and `contracts/classify.taxonomy.json` on `main` already validate.
- **`nen direct resolve --json` adds `fallback` and `recommended`** beside `winner` and `runnerUp`, `pairs[].companion`/`role`, and `mismatch.within`/`readable`/`compares[].primary`; `nen direct registry --json` aliases add `escalation`. The contract stays `nen.direct.resolve/v0.1` (additive): `runnerUp` is computed as before, and callers comparing these documents by exact equality must add the new keys.

### Added

- `nen direct resolve` computes registry-declared recommended picks, the fallback pick (marked `basis: "aggregate"` with `substitutes` when `picks.fallbackRule` moves it off a same-pool runner-up), within-set session comparisons and companion-job isolation; registry validation checks actionable model lines, escalation targets, cross-pool fallbacks and companion roles (#389).
