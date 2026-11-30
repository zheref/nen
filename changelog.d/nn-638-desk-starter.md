### Added

- `nen report desk` prints a valid starting desk (its `null` `generatedAtLocal` and `efforts` keep nen's clock and every recorded effort); desk validation now reports all reachable field errors in one refusal ([#638](https://github.com/zheref/nen/issues/638), [#689](https://github.com/zheref/nen/pull/689)).

### Changed

- Desk refusals now list every error (capped at 50), no longer echo rejected values, report repeated option letters as `options[N].letter`, and refuse a non-pull-request `pr` at parse time ([#638](https://github.com/zheref/nen/issues/638), [#689](https://github.com/zheref/nen/pull/689)).
