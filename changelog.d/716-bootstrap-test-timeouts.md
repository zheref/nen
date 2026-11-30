### Tests

- Stabilize the two `src/supply/bootstrap.test.ts` wrapper cases that flaked at the 5s runner timeout ("relays the script's exit code and stderr" on Windows, "returns an EMPTY path on any non-zero status" on macOS): they asked real GitHub about a ref that does not exist, so they now run with `gh` and `curl` stubbed onto `PATH` to fail at once, offline and deterministic, and the first one pins `EXIT_MANIFEST` exactly. Windows also gets the 15s budget the transport-stubbed suite already has. Runtime behavior is unchanged. ([#716](https://github.com/zheref/nen/pull/716))
