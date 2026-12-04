import { describe, expect, it } from "vitest";
import { mkdirSync, cpSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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

    it(`withholds test/coverage when ${file} exists only in a nested directory`, () => {
      const root = fixture();
      const nested = join(root, "examples");
      mkdirSync(nested);
      renameSync(join(root, file), join(nested, file));
      const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
      expect(lane?.verbs.test).toMatchObject({ unsupported: expect.stringContaining(file) });
      expect(lane?.verbs.coverage).toMatchObject({ unsupported: expect.stringContaining(file) });
    });
  }

  function withoutDevDependencies(names: readonly string[] | "all"): string {
    const root = fixture();
    const manifestPath = join(root, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    if (names === "all") delete manifest.devDependencies;
    else for (const name of names) delete manifest.devDependencies?.[name];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    return root;
  }

  it("keeps test/coverage as seats when the lane's package.json declares no devDependencies", () => {
    const root = withoutDevDependencies("all");
    const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
    for (const verb of ["test", "coverage"] as const) {
      expect(lane?.verbs[verb], verb).toMatchObject({
        unsupported: expect.stringContaining("Adopt the documented Gatsby/Jest dependencies"),
      });
      expect(lane?.verbs[verb], verb).not.toHaveProperty("exe");
    }
  });

  for (const dependency of ["jest", "babel-preset-gatsby"]) {
    it(`keeps test/coverage as seats when package.json does not declare ${dependency}`, () => {
      const root = withoutDevDependencies([dependency]);
      const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
      expect(lane?.verbs.test).toMatchObject({ unsupported: expect.stringContaining(`declares no "${dependency}"`) });
      expect(lane?.verbs.coverage).toMatchObject({ unsupported: expect.stringContaining(`declares no "${dependency}"`) });
    });

    it(`does not count ${dependency} in scripts or configuration as a dependency`, () => {
      const root = withoutDevDependencies([dependency]);
      const manifestPath = join(root, "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown> & {
        scripts: Record<string, string>;
      };
      manifest.scripts[dependency] = `${dependency} --version`;
      manifest["jest"] = { testEnvironment: "jsdom" };
      manifest["babel"] = { presets: ["babel-preset-gatsby"] };
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
      const nested = join(root, "examples");
      mkdirSync(nested);
      writeFileSync(join(nested, "package.json"), JSON.stringify({ dependencies: { [dependency]: "1.0.0" } }));
      const lane = detect(root, "linux").lanes.find((entry) => entry.stack === "gatsby");
      expect(lane?.verbs.test).toMatchObject({ unsupported: expect.stringContaining(`declares no "${dependency}"`) });
      expect(lane?.verbs.coverage).toMatchObject({ unsupported: expect.stringContaining(`declares no "${dependency}"`) });
    });
  }

  it("withholds the local Jest command when only a script and a differently scoped package name Jest", () => {
    const root = withoutDevDependencies(["jest"]);
    const manifestPath = join(root, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    manifest.scripts.jest = "jest --version";
    manifest.devDependencies["@example/jest"] = "1.0.0";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const pack = loadProfilesPack();
    const gatsby = profileById(pack, "gatsby");
    const withoutDependencyChecks = {
      ...pack,
      profiles: {
        ...pack.profiles,
        gatsby: { ...gatsby, crossChecks: gatsby.crossChecks.filter((check) => check.dependency === null) },
      },
    };
    const lane = detect(root, "linux", withoutDependencyChecks).lanes.find((entry) => entry.stack === "gatsby");
    expect(lane?.verbs.test).toBeUndefined();
    expect(lane?.verbs.coverage).toBeUndefined();
    expect(lane?.notes.join("\n")).toContain("node_modules/jest/bin/jest.js");
    expect(lane?.notes.join("\n")).toContain("declares no such dependency");
  });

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
