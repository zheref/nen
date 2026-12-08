### Changed

- **Antigravity agent models ([#741](https://github.com/zheref/nen/issues/741)).** Set `models.antigravity.persona.<tier>` to `inherit`, `flash` or `pro` to keep a separate CLI ID for the lead. `nen schema check` validates overrides. With `--models`, `nen surface mirror generate` and `check` now exit 2 if a used tier resolves to an unsupported agent value. Add overrides before regenerating existing mirrors that used undocumented aliases.
