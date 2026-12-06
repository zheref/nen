import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runFamily } from "../index.js";
import { ScriptedSeams } from "../seam/scripted.js";
import { gateCommand, PATHS_FROM_MAX_BYTES } from "./command.js";
import { classifyCommand } from "../parse/izanami.js";
import { makeTempDir } from "../testing/tempdir.js";
const root = makeTempDir("nen-gate-declaration-");
async function run(extra: string[], files = ["--files", "src/a.ts"]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = []; const err: string[] = [];
  const code = await runFamily(gateCommand, ["gate", "derive", ...files, ...extra], root, true, { out: (line) => { out.push(line); }, err: (line) => { err.push(line); } }, new ScriptedSeams([]));
  return { code, out: out.join("\n"), err: err.join("\n") };
}
describe("caller-declared gate path sets (#603)", () => {
  it("reads one declared row directly and refuses absent/inherited/malformed rows", async () => {
    writeFileSync(join(root, "paths.json"), JSON.stringify({ gateDerive: { "o/n": { policyPaths: ["nen/"], processPaths: ["src/"] }, malformed: { policyPaths: "src/", processPaths: [] } } }));
    const good = await run(["--paths-from", "paths.json", "--row", "o/n"]); expect(good.code, good.err).toBe(0); expect(JSON.parse(good.out).gate).toBe("G4");
    for (const row of ["missing", "constructor", "malformed"]) expect((await run(["--paths-from", "paths.json", "--row", row])).code).toBe(2);
    expect((await run(["--paths-from", "paths.json", "--row", "o/n", "--policy-paths", "src/"])).code).toBe(2);
  });
  it("preserves declared array members containing commas instead of hand-joining them", async () => {
    writeFileSync(join(root, "commas.json"), JSON.stringify({ gateDerive: { "o/n": { policyPaths: ["policy,comma.md"], processPaths: ["src/"] } } }));
    writeFileSync(join(root, "changed.txt"), "policy,comma.md\n");
    const result = await run(["--paths-from", "commas.json", "--row", "o/n"], ["--files-from", "changed.txt"]);
    expect(result.code, result.err).toBe(0); expect(JSON.parse(result.out).gate).toBe("G4");
  });
  it("refuses duplicate keys in a gate declaration without echoing them", async () => {
    writeFileSync(join(root, "duplicates.json"), '{"gateDerive":{"o/n":{"policyPaths":["policy/"],"policyPaths":["elsewhere/"],"processPaths":["docs/"],"unrelated-marker":null,"unrelated-marker":null}}}');
    const result = await run(["--paths-from", "duplicates.json", "--row", "o/n"], ["--files", "policy/rules.md"]);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err).toContain("declares a key twice in gateDerive");
    expect(result.err).not.toMatch(/policyPaths|unrelated-marker/);
  });
  // A row or a key that only the PROTOTYPE carries is not declared. Object.prototype
  // is planted with object-valued arrays, so a lookup that skipped the own-property
  // guard would read a well-formed row and derive a gate from it.
  it("reads only own rows and own keys, even when the prototype holds well-formed arrays", async () => {
    writeFileSync(join(root, "own.json"), JSON.stringify({ gateDerive: { "o/n": { processPaths: ["src/"] } } }));
    const planted = Object.prototype as Record<string, unknown>;
    planted["o/planted"] = { policyPaths: ["nen/"], processPaths: ["src/"] };
    planted["policyPaths"] = ["nen/"];
    try {
      const row = await run(["--paths-from", "own.json", "--row", "o/planted"]);
      expect(row.code).toBe(2);
      expect(row.err).toContain("has no gateDerive['o/planted'] row");
      const key = await run(["--paths-from", "own.json", "--row", "o/n"]);
      expect(key.code).toBe(2);
      expect(key.err).toContain("gateDerive['o/n'].policyPaths must be an array");
    } finally {
      delete planted["o/planted"];
      delete planted["policyPaths"];
    }
  });
  it("refuses invalid JSON without echoing the parser, and non-regular or oversized files, at exit 2", async () => {
    writeFileSync(join(root, "broken.json"), "{ \"gateDerive\": SECRET-TOKEN-TEXT");
    const broken = await run(["--paths-from", "broken.json", "--row", "o/n"]);
    expect(broken.code).toBe(2);
    expect(broken.err).toContain("--paths-from 'broken.json' is not valid JSON");
    expect(broken.err).not.toContain("SECRET-TOKEN-TEXT");
    expect(broken.err).not.toMatch(/Unexpected|position|token/i);
    mkdirSync(join(root, "a-directory"), { recursive: true });
    const directory = await run(["--paths-from", "a-directory", "--row", "o/n"]);
    expect(directory.code).toBe(2);
    expect(directory.err).toContain("is not a regular file");
    if (process.platform !== "win32") {
      execFileSync("mkfifo", [join(root, "a-fifo")]);
      const fifo = await run(["--paths-from", "a-fifo", "--row", "o/n"]);
      expect(fifo.code).toBe(2);
      expect(fifo.err).toContain("is not a regular file");
      const device = await run(["--paths-from", "/dev/null", "--row", "o/n"]);
      expect(device.code).toBe(2);
      expect(device.err).toContain("is not a regular file");
    }
    writeFileSync(join(root, "huge.json"), `{"pad":"${"x".repeat(PATHS_FROM_MAX_BYTES)}"}`);
    const huge = await run(["--paths-from", "huge.json", "--row", "o/n"]);
    expect(huge.code).toBe(2);
    expect(huge.err).toContain(`is larger than ${PATHS_FROM_MAX_BYTES} bytes`);
    const missing = await run(["--paths-from", "absent.json", "--row", "o/n"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("--paths-from 'absent.json' cannot be opened");
  });
  it("keeps gate derive read-only for the watcher and names the file it may read", () => {
    const verdict = classifyCommand("nen gate derive --paths-from paths.json --row o/n --files src/a.ts");
    expect(verdict.classification).toBe("read-only");
    expect(verdict.reason).toContain("--paths-from");
  });
  it("keeps the absent-policy refusal unchanged and corrects the repo help", async () => {
    const absent = await run([]); expect(absent.code).toBe(2); expect(absent.err).toContain("--policy-paths is required. An absent flag would silently contribute zero hits");
    expect(gateCommand.usage).not.toContain("nen/gates.json supplies"); expect(gateCommand.usage).toContain("supplies no implicit path sets");
    expect(gateCommand.usage.split("\n")[0]).toContain("--paths-from <file> --row <owner/name>");
    expect(gateCommand.usage).toContain("Required unless --paths-from.");
  });
});
