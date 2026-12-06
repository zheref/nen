### Fixed

- CI's shell-suite assertion retains Vitest console diagnostics and distinguishes a failed rerun from an unreadable JSON report. A failed test keeps its exit code; skipped shell tests still fail. This improves evidence for #699 without claiming to fix the historical flake's unknown cause.
