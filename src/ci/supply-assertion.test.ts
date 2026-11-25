import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as {
  jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
};
const assertion = workflow.jobs["check"]!.steps.find(
  (step) => step.name === "Assert the shell suite actually ran",
)!.run!;
const hasBash = spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;

// Execute the real workflow shell with only the test runner replaced. Bun still
// reads the actual report, so missing and malformed artifacts exercise that boundary.
function run(report: string | undefined, testExit = 0): SpawnSyncReturns<string> {
  const cwd = mkdtempSync(join(tmpdir(), "nen-supply-assertion-"));
  try {
    if (report !== undefined) writeFileSync(join(cwd, "vitest-supply.json"), report);
    return spawnSync("bash", ["-c", `
      bunx() {
        case " $* " in
          *" --reporter=default "*) printf '%s\\n' 'synthetic Vitest diagnostic' ;;
        esac
        return ${testExit}
      }
      ${assertion.replaceAll("${{ matrix.os }}", "ubuntu")}
    `], { cwd, encoding: "utf8", timeout: 10_000 });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe.skipIf(!hasBash)("CI shell-suite assertion diagnostics", () => {
  it("prints the runner diagnostic and preserves a failed test exit without reading a stale report", () => {
    const result = run('{"numPendingTests":0}', 42);
    expect(result.status).toBe(42);
    expect(result.stdout).toContain("synthetic Vitest diagnostic");
    expect(result.stdout).toContain("supply test rerun failed on ubuntu (exit 42)");
    expect(result.stdout).not.toContain("skipped in the supply suite");
  });

  it.each([undefined, "not JSON"])("names an unreadable report (%s) after a successful runner", (report) => {
    const result = run(report);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("could not read supply test report vitest-supply.json on ubuntu");
    expect(result.stdout).not.toContain("supply test rerun failed");
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  it("still refuses skipped shell tests", () => {
    const result = run('{"numPendingTests":2}');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("2 supply test(s) skipped on ubuntu");
  });

  it("passes a successful run with no skips and retains console output", () => {
    const result = run('{"numPendingTests":0}');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("synthetic Vitest diagnostic");
    expect(result.stdout).toContain("skipped in the supply suite on ubuntu: 0");
    expect(result.stdout).not.toContain("::error::");
  });
});
