import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCLI, resolveConfig, type TestProject } from "vitest/node";
import { normalize } from "node:path";
import { fileURLToPath } from "node:url";
import contract from "../../nen/contract.json";
import config from "../../vitest.config.js";
import setup, { workerBudgetLine, workerBudgetSource } from "./worker-budget.js";

describe("the test-worker budget", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const configPath = fileURLToPath(new URL("../../vitest.config.ts", import.meta.url));
  const { test: testLane } = contract.project.verbs.nen;
  beforeEach(() => vi.stubEnv("VITEST_MAX_WORKERS", undefined));
  afterEach(() => vi.unstubAllEnvs());

  it("declares two workers explicitly instead of relying on host CPU count", () => {
    expect(config.test?.maxWorkers).toBe(2);
  });

  it.each([
    { route: "focused selection", argv: testLane.select.argv },
    { route: "full coverage", argv: testLane.argv },
  ])("defaults $route to two workers using the declared command", async ({ argv }) => {
    // Resolve the actual lane's Vitest options without starting nested workers.
    const { options } = parseCLI([...argv]);
    const { vitestConfig } = await resolveConfig({ root: repoRoot, ...options });
    expect(vitestConfig.maxWorkers).toBe(2);
    expect([vitestConfig.globalSetup].flat().map(normalize)).toContain(fileURLToPath(new URL("./worker-budget.ts", import.meta.url)));
  });

  it("records the environment override even above a caller limit and disabled file parallelism", async () => {
    vi.stubEnv("VITEST_MAX_WORKERS", "3");
    const { vitestConfig } = await resolveConfig({ config: configPath, maxWorkers: 1, fileParallelism: false });
    expect(vitestConfig.maxWorkers).toBe(3);
    expect(workerBudgetSource(Reflect.get(vitestConfig, "fileParallelism"), ["run", "--maxWorkers=1"], true)).toBe("VITEST_MAX_WORKERS");
  });

  it("names file parallelism, CLI and config/API sources without guessing from the effective count", () => {
    expect(workerBudgetSource(false, ["run", "--maxWorkers=8"], false)).toBe("fileParallelism=false");
    expect(workerBudgetSource(true, ["run", "--maxWorkers", "2"], false)).toBe("--maxWorkers");
    expect(workerBudgetSource(true, ["run", "--max-workers=1"], false)).toBe("--maxWorkers");
    expect(workerBudgetSource(true, ["run"], false)).toBe("Vitest configuration/API (repository default: vitest.config.ts)");
  });

  it("identifies the pinned runner's explicit file-parallelism cap", async () => {
    const { vitestConfig } = await resolveConfig({ config: configPath, maxWorkers: 2, fileParallelism: false });
    expect(vitestConfig.maxWorkers).toBe(1);
    expect(workerBudgetSource(Reflect.get(vitestConfig, "fileParallelism"), ["run", "--maxWorkers=2"], false)).toBe("fileParallelism=false");
  });

  it("records a caller override after Vitest applies configuration precedence", async () => {
    const { vitestConfig } = await resolveConfig({ config: configPath, maxWorkers: 1 });
    expect(vitestConfig.maxWorkers).toBe(1);
    const output = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      setup({ globalConfig: vitestConfig } as TestProject);
      expect(output).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("maxWorkers=1;"));
    } finally {
      output.mockRestore();
    }
  });

  it("records the resolved count and the override chain without environment values", () => {
    expect(workerBudgetLine(8, "--maxWorkers")).toBe("nen test workers: maxWorkers=8; source=--maxWorkers; scope=test workers only, not subprocesses or host capacity");
  });

  it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])("refuses an invalid resolved limit: %s", (limit) => {
    expect(() => workerBudgetLine(limit, "Vitest configuration/API")).toThrow("positive safe integer");
  });
});
