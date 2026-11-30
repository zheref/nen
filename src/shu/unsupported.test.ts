import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../testing/tempdir.js";
import { runFamily } from "../index.js";
import { ScriptedSeams } from "../seam/scripted.js";
import { shuCommand } from "./command.js";

function fixture(verbs: Record<string, unknown>): string {
  const root = makeTempDir("nen-unsupported-");
  mkdirSync(join(root, "nen"));
  writeFileSync(
    join(root, "nen/contract.json"),
    JSON.stringify({
      $schema: "nen.contract/v0.1",
      project: {
        lanes: { web: { stack: "gatsby", cwd: "." } },
        defaultLane: "web",
        verbs: { web: verbs },
      },
    }),
  );
  writeFileSync(
    join(root, "nen/workflow.json"),
    JSON.stringify({
      tests: { required: ["test"] },
      coverage: { minimum: 80, recommended: 85, ideal: 90, scope: "touched" },
    }),
  );
  return root;
}

describe("explicit seats are declared unsupported, not failed test results (#530)", () => {
  for (const verb of ["test", "ui-test", "coverage"]) {
    it(`${verb} reports nonverification at unchanged exit 4 without spawning or changing policy`, async () => {
      const root = fixture({ [verb]: { unsupported: "Adoption pending" } });
      const policy = readFileSync(join(root, "nen/workflow.json"), "utf8");
      const out: string[] = [];
      const err: string[] = [];
      const seams = new ScriptedSeams([]);
      const code = await runFamily(
        shuCommand,
        ["shu", verb, "--json"],
        root,
        true,
        {
          out: (line) => {
            out.push(line);
          },
          err: (line) => {
            err.push(line);
          },
        },
        seams,
      );
      expect(code).toBe(4);
      expect(JSON.parse(out.join("\n"))).toEqual({
        contract: "nen.shu.unsupported/v0.1",
        verdict: "declared-unsupported",
        verb,
        lane: "web",
        stack: "gatsby",
        reason: "Adoption pending",
        executed: false,
        verified: false,
        exitCode: 4,
      });
      expect(err).toEqual([]);
      expect(seams.calls).toHaveLength(0);
      expect(readFileSync(join(root, "nen/workflow.json"), "utf8")).toBe(policy);
    });
  }

  it("missing declarations stay distinct and never receive an explicit-seat document", async () => {
    const root = fixture({ build: { exe: "fixture-builder", argv: ["build"] } });
    const out: string[] = [];
    const err: string[] = [];
    const code = await runFamily(
      shuCommand,
      ["shu", "test", "--json"],
      root,
      true,
      {
        out: (line) => {
          out.push(line);
        },
        err: (line) => {
          err.push(line);
        },
      },
      new ScriptedSeams([]),
    );
    expect(code).toBe(4);
    expect(out).toEqual([]);
    expect(err.join(" ")).toContain("declares no 'test'");
  });

  it("a real test command failure remains failed exit 1, not unsupported", async () => {
    const root = fixture({ test: { exe: "fixture-jest", argv: ["run"] } });
    const out: string[] = [];
    const seams = new ScriptedSeams([
      { match: "fixture-jest run", result: { code: 1, stderr: "test assertion failed" } },
    ]);
    const code = await runFamily(
      shuCommand,
      ["shu", "test", "--json"],
      root,
      true,
      {
        out: (line) => {
          out.push(line);
        },
        err: () => {},
      },
      seams,
    );
    expect(code).toBe(1);
    expect(JSON.parse(out.join("\n")).contract).toBe("nen.shu.test/v0.1");
    expect(out.join(" ")).not.toContain("declared-unsupported");
    expect(seams.calls).toHaveLength(1);
  });
});
