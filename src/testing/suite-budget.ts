// The time budget for a suite whose cases run REAL PROCESSES -- git, bash, a
// compiled helper -- rather than seams (zheref/nen#716, after #712, #713, #715).
//
// WHY A FINITE BUDGET, AND WHY ONLY THERE. The runner's 5s default is right for a
// case that never leaves the process. A case that spawns git or bash several
// times pays process start-up on every spawn, and on the two self-hosted pools
// that start-up is slow and uneven: Git Bash on the shared Windows pool, and a
// macOS pool that shares its host with other jobs. Evidence, 2026-11-30:
//   - Windows: 5.2-5.6s for one fork case (#712), then the prune, swap, squash,
//     warmup, reconcile and strip suites on main 8ec2f186 and PR heads (#715), then
//     a pure `sh()` bootstrap case on main 82828be9, then `spec due` AC-4.
//   - macOS: `wc catch-up` REBASE conflict (run 46529019356, head 5b6ff904) and
//     `wc worktree` (run 46520638831, head 434a63fc) at 5s, and the same suites
//     tripping 5s under a loaded host when the whole suite runs in parallel.
// ubuntu-latest is a fresh VM per job and has not failed this way, so it keeps the
// runner default.
//
// WHAT THIS DOES NOT DO. No retries, so an assertion failure still fails at once;
// only the time limit moves. A case that sets its own limit still wins. A case
// that is slow because it reaches the NETWORK is not helped by a budget and must
// stub its transport instead (see unreachableTransportEnv in
// src/supply/bootstrap.test.ts).
//
// Pass it as the suite options of `describe`:
//   describe("...", REAL_PROCESS_SUITE_OPTIONS, () => { ... });
const SLOW_POOL = process.platform === "win32" || process.platform === "darwin";

/** Suite options for a describe that spawns real processes: 15s on the slow pools, the runner default elsewhere. */
export const REAL_PROCESS_SUITE_OPTIONS: { timeout?: number } = SLOW_POOL ? { timeout: 15_000 } : {};

/** A beforeAll/afterAll hook that builds a real-process fixture: 30s on the slow pools, the configured hook timeout (undefined) elsewhere. */
export const REAL_PROCESS_HOOK_MS: number | undefined = SLOW_POOL ? 30_000 : undefined;
