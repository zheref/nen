import { describe, expect, it } from "vitest";
import { mkdirSync, cpSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../testing/tempdir.js";
import { detect } from "../shu/detect.js";
import { loadProfilesPack, profileById } from "./pack.js";

function fixture(): string {
  const root = makeTempDir("nen-gatsby-adoption-");
  cpSync(join(process.cwd(), "fixtures/gatsby-jest"), root, { recursive: true });
  return root;
}

describe("Gatsby recommended Jest adoption (#530)", () => {
  it("recommends the fixture-proven local runner, test report and LCOV artifact after explicit configuration adoption", () => {
    const root = fixture();
    const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
    expect(lane?.verbs.test).toMatchObject({
      exe: "node",
      argv: [
        "node_modules/jest/bin/jest.js",
        "--config",
        "jest.config.cjs",
        "--runInBand",
        "--json",
        "--outputFile=jest-results.json",
      ],
      artifacts: ["jest-results.json"],
    });
    expect(lane?.verbs.coverage).toMatchObject({ exe: "node", artifacts: ["coverage/lcov.info"] });
  });

  for (const file of ["jest.config.cjs", "jest-preprocess.cjs", "setup-test-env.cjs"]) {
    it(`withholds test/coverage when ${file} has not been adopted`, () => {
      const root = fixture();
      unlinkSync(join(root, file));
      const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
      expect(lane?.verbs.test).toMatchObject({ unsupported: expect.stringContaining(file) });
      expect(lane?.verbs.coverage).toMatchObject({ unsupported: expect.stringContaining(file) });
    });
  }

  it("roots report artifacts at the nested lane without changing the runner cwd", () => {
    const root = makeTempDir("nen-gatsby-nested-");
    mkdirSync(join(root, "apps"));
    cpSync(join(process.cwd(), "fixtures/gatsby-jest"), join(root, "apps/site"), { recursive: true });
    const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
    expect(lane?.verbs.test).toMatchObject({ artifacts: ["apps/site/jest-results.json"] });
    expect(lane?.verbs.coverage).toMatchObject({ artifacts: ["apps/site/coverage/lcov.info"] });
  });

  it("leaves the consumer's required tests, coverage ladder and contract untouched", () => {
    const root = fixture();
    const workflow = readFileSync(join(root, "nen/workflow.json"), "utf8");
    const contract = readFileSync(join(root, "nen/contract.json"), "utf8");
    detect(root, "linux");
    expect(readFileSync(join(root, "nen/workflow.json"), "utf8")).toBe(workflow);
    expect(readFileSync(join(root, "nen/contract.json"), "utf8")).toBe(contract);
    const profile = profileById(loadProfilesPack(), "gatsby");
    expect(profile.verbs["ui-test"]?.kind).toBe("unsupported");
    expect(profile.reportDefault.path).toBe("coverage/lcov.info");
  });

  it("gives the fixture's declared test and coverage rows the profile's own reasons", () => {
    const declared = JSON.parse(
      readFileSync(join(process.cwd(), "fixtures/gatsby-jest/nen/contract.json"), "utf8"),
    ) as { project: { verbs: { web: Record<string, { why: string }> } } };
    const profile = profileById(loadProfilesPack(), "gatsby");
    for (const verb of ["test", "coverage"]) {
      const invocation = profile.verbs[verb]?.kind === "command" ? profile.verbs[verb].invocation : null;
      expect(invocation?.kind, verb).toBe("command");
      const why = invocation?.kind === "command" ? invocation.why : null;
      expect(why, verb).not.toBeNull();
      expect(declared.project.verbs.web[verb]?.why, verb).toBe(why);
    }
  });
});
