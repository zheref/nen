import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { defaultSeams, type Seams, type CommandResult } from "../seam/exec.js";
import { addedLines, nextId } from "./added-lines.js";
import { compileEre } from "./ere.js";
import { prCommand } from "./command.js";
import { runFamily } from "../index.js";
const target = { owner: "o", repo: "n", slug: "o/n" }; const path = "handbooks/ports/a--b.md";
const A = "a".repeat(40), M = "b".repeat(40), H = "c".repeat(40), D = "d".repeat(40);
const BASE = "| PT-1 | one |\n| PT-2 | two |\n| PT-3 | three |\n";
function fixture(options: { collision?: boolean; advanced?: boolean; fail?: boolean; truncated?: boolean; oversized?: boolean; malformed?: boolean; malformedPull?: boolean; moved?: boolean; movedBase?: boolean; closed?: boolean; nul?: boolean; base?: string; head?: string; noPulls?: boolean } = {}): { seams: Seams; calls: string[] } {
  const calls: string[] = []; const records: Record<string, unknown> = {};
  const contents = { [A]: options.base ?? (options.advanced ? BASE.replace("one", "upstream edit") : BASE), [M]: BASE, [H]: options.head ?? BASE + (options.nul ? "| PT-4 | a\0b |\n" : "| PT-4 | added |\n"), [D]: options.collision ? BASE + "| PT-4 | competing |\n" : BASE };
  const pulls = [H, D].map((sha, index) => ({ number: index + 1, state: "open", head: { ref: `effort-${index + 1}`, sha }, base: { sha: A } }));
  records["repos/o/n"] = { default_branch: "main" }; records["repos/o/n/commits/main"] = { sha: A };
  const listed = options.malformedPull ? [{ ...pulls[0], head: null }, pulls[1]] : pulls;
  records["repos/o/n/pulls?state=open&per_page=100&page=1"] = options.noPulls ? [] : listed;
  for (const pull of pulls) {
    records[`repos/o/n/compare/${A}...${pull.head.sha}`] = { merge_base_commit: { sha: M } };
    let reread: Record<string, unknown> = pull;
    if (pull.number === 1 && options.moved) reread = { ...pull, head: { ...pull.head, sha: D } };
    if (pull.number === 1 && options.movedBase) reread = { ...pull, base: { sha: D } };
    if (pull.number === 1 && options.closed) reread = { ...pull, state: "closed" };
    records[`repos/o/n/pulls/${pull.number}`] = reread;
  }
  let treeNumber = 1;
  for (const [sha, text] of Object.entries(contents)) {
    const tree = String(treeNumber++).repeat(40); const bytes = Buffer.from(text);
    const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    records[`repos/o/n/git/commits/${sha}`] = { sha, tree: { sha: tree } };
    records[`repos/o/n/git/trees/${tree}?recursive=1`] = { sha: tree, truncated: options.truncated && sha === H || false, tree: [{ path: options.malformed && sha === H ? null : path, type: "blob", mode: "100644", sha: blob }] };
    records[`repos/o/n/git/blobs/${blob}`] = { sha: blob, encoding: "base64", content: bytes.toString("base64"), size: options.oversized && sha === H ? 9 * 1024 * 1024 : bytes.length };
  }
  const seams: Seams = { ...defaultSeams(), run: (command, args): CommandResult => {
    expect(command).toBe("gh"); expect(args.slice(0, 3)).toEqual(["api", "--method", "GET"]);
    const endpoint = args[3] as string; calls.push(endpoint);
    if (options.fail && endpoint === `repos/o/n/compare/${A}...${H}`) return { spawnFailed: false, code: 1, stdout: "", stderr: "HTTP 403 rate limit" };
    if (!Object.hasOwn(records, endpoint)) throw new Error(`unscripted ${endpoint}`);
    return { spawnFailed: false, code: 0, stdout: JSON.stringify(records[endpoint]), stderr: "" };
  } };
  return { seams, calls };
}

describe("complete open-PR added lines and next stable id (#456)", () => {
  it("refuses to allocate when the requested base moves during the PR read", () => {
    const fixtureRun = fixture();
    let baseReads = 0;
    const seams: Seams = { ...fixtureRun.seams, run: (command, args, options) => {
      if (args[3] === "repos/o/n/commits/main" && ++baseReads === 2) {
        expect(fixtureRun.calls).toContain("repos/o/n/pulls/2");
        return { spawnFailed: false, code: 0, stdout: JSON.stringify({ sha: D }), stderr: "" };
      }
      return fixtureRun.seams.run(command, args, options);
    } };
    expect(() => nextId(seams, target, path, "PT", null)).toThrow("base ref moved during the read");
  });

  it("uses the actual PR merge base, not the advanced base tip", () => {
    const f = fixture({ advanced: true }); const report = addedLines(f.seams, target, path, compileEre("^\\| PT-[[:digit:]]+"));
    expect(report.contract).toBe("nen.pr.added-lines/v1");
    expect(report.complete).toBe(true);
    expect(report.lines.map((line) => line.text)).toEqual(["| PT-4 | added |"]);
    expect(report.lines[0]).toMatchObject({ pr: 1, headRef: "effort-1", headSha: H, baseSha: M });
  });
  it("reports both competing PR sources for id4 and refuses allocation; clean next id is5", () => {
    const collision = nextId(fixture({ collision: true }).seams, target, path, "PT", null);
    expect(collision.complete).toBe(false); expect(collision.nextId).toBe(null); expect(collision.collisions).toEqual([4]);
    expect(collision.ids.filter((row) => row.id === 4).map((row) => row.source)).toEqual([`PR #1 (effort-1@${H})`, `PR #2 (effort-2@${D})`]);
    const clean = nextId(fixture().seams, target, path, "PT", null);
    expect(clean.contract).toBe("nen.pr.next-id/v1");
    expect(clean.complete).toBe(true); expect(clean.nextId).toBe(5); expect(clean.ids.map((row) => row.id)).toEqual([1, 2, 3, 4]);
  });
  // A PR that EDITS an existing row shows the row as removed-plus-added; the id
  // it carries is already in that PR's merge base, so it reserves nothing new.
  it("does not count an edited existing row as a new id or a collision", () => {
    const edited = nextId(fixture({ head: BASE.replace("| PT-2 | two |", "| PT-2 | two, reworded |") }).seams, target, path, "PT", null);
    expect(edited.errors).toEqual([]);
    expect(edited.collisions).toEqual([]);
    expect(edited.complete).toBe(true);
    expect(edited.nextId).toBe(4);
    expect(edited.ids.map((row) => row.id)).toEqual([1, 2, 3]);
    const editedAndAdded = nextId(fixture({ head: BASE.replace("two", "two, reworded") + "| PT-4 | added |\n" }).seams, target, path, "PT", null);
    expect(editedAndAdded.complete).toBe(true);
    expect(editedAndAdded.nextId).toBe(5);
    expect(editedAndAdded.ids.map((row) => `${row.id}@${row.source.split(" ")[0]}`)).toEqual(["1@base", "2@base", "3@base", "4@PR"]);
  });
  // A second row reusing an id the merge base already holds is not an edit:
  // the head carries that id more often than the merge base, so it collides.
  it("reports a PR that adds a duplicate row for a merge-base id as a collision", () => {
    const duplicate = nextId(fixture({ head: BASE + "| PT-3 | duplicate new row |\n" }).seams, target, path, "PT", null);
    expect(duplicate.complete).toBe(false);
    expect(duplicate.nextId).toBe(null);
    expect(duplicate.collisions).toEqual([3]);
    expect(duplicate.ids.filter((row) => row.id === 3).map((row) => row.source)).toEqual([`base ${A}`, `PR #1 (effort-1@${H})`]);
  });
  it("points to the introduced duplicate when the same PR edits the existing row", () => {
    const edited = BASE.replace("two", "two, reworded");
    for (const [head, expectedLine] of [
      [edited + "| PT-2 | duplicate |\n", 4],
      ["| PT-2 | duplicate |\n" + edited, 1],
    ] as const) {
      const report = nextId(fixture({ head }).seams, target, path, "PT", null);
      expect(report.nextId).toBe(null);
      expect(report.collisions).toEqual([2]);
      expect(report.ids.filter((row) => row.source.startsWith("PR #1"))).toEqual([
        { id: 2, source: `PR #1 (effort-1@${H})`, line: expectedLine },
      ]);
    }
  });
  it("treats a row moved across unchanged lines as an existing ID", () => {
    const head = BASE.replace("| PT-1 | one |\n", "") + "| PT-1 | one, moved |\n";
    const report = nextId(fixture({ head }).seams, target, path, "PT", null);
    expect(report.complete).toBe(true);
    expect(report.nextId).toBe(4);
    expect(report.ids.map((row) => row.source)).toEqual([`base ${A}`, `base ${A}`, `base ${A}`]);
  });
  it("allows exactly 100,000 base rows with or without a terminal LF", () => {
    const base = "row\n".repeat(99_999) + "| PT-1 | last |";
    for (const suffix of ["", "\n"]) {
      const report = nextId(fixture({ base: base + suffix, noPulls: true }).seams, target, path, "PT", null);
      expect(report.complete).toBe(true);
      expect(report.nextId).toBe(2);
      expect(report.ids[0]?.line).toBe(100_000);
    }
  });
  it("refuses an id beyond the safe integer range by name at exit 1, never throwing", async () => {
    const huge = nextId(fixture({ head: BASE + "| PT-99999999999999999999 | huge |\n" }).seams, target, path, "PT", null);
    expect(huge.complete).toBe(false);
    expect(huge.nextId).toBe(null);
    expect(huge.errors.join(" ")).toMatch(/^unsafe-id: PT-99999999999999999999 at PR #1/);
    const ceiling = nextId(fixture({ base: BASE + "| PT-9007199254740991 | last |\n", noPulls: true }).seams, target, path, "PT", null);
    expect(ceiling.complete).toBe(false);
    expect(ceiling.nextId).toBe(null);
    expect(ceiling.errors.join(" ")).toContain("unsafe-id: the PT id after 9007199254740991");
    const out: string[] = [];
    const code = await runFamily(prCommand, ["pr", "next-id", "--target", "o/n", "--path", path, "--prefix", "PT", "--json"], null, true, { out: (line) => { out.push(line); }, err: () => {} }, fixture({ head: BASE + "| PT-99999999999999999999 | huge |\n" }).seams);
    expect(code).toBe(1);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ complete: false, nextId: null });
    expect(out.join("\n")).toContain("unsafe-id: PT-99999999999999999999");
  });
  it("names failed PR reads, truncated trees and budget failures, never allocating from partial reads", () => {
    // movedBase and closed each pin one limb of the reread guard; nul pins the
    // NUL-byte refusal (valid UTF-8, so only that check catches it).
    for (const options of [{ fail: true }, { truncated: true }, { oversized: true }, { malformed: true }, { moved: true }, { movedBase: true }, { closed: true }, { nul: true }]) {
      const report = nextId(fixture(options).seams, target, path, "PT", null);
      expect(report.complete).toBe(false); expect(report.nextId).toBe(null); expect(report.errors.join(" ")).toContain("PR #1");
    }
    expect(() => nextId(fixture({ noPulls: true, base: "row\n".repeat(100_001) }).seams, target, path, "PT", null)).toThrow(/row budget/);
  });
  it("retains a named failure for a numbered PR with malformed listing metadata", () => {
    const { seams } = fixture({ malformedPull: true });
    const added = addedLines(seams, target, path);
    expect(added.complete).toBe(false);
    expect(added.pulls).toEqual([
      { pr: 1, headRef: "", error: "PR head: expected a JSON object" },
      { pr: 2, headRef: "effort-2", error: null },
    ]);
    const allocation = nextId(seams, target, path, "PT", null);
    expect(allocation.nextId).toBe(null);
    expect(allocation.errors).toEqual(["PR #1: PR head: expected a JSON object"]);
  });
  it("serves the public commands through maintainer gh auth and returns named rate-limit refusal", async () => {
    for (const [verb, tail] of [["added-lines", ["--pattern", "^\\| PT-[[:digit:]]+"]], ["next-id", ["--prefix", "PT"]]] as const) {
      const out: string[] = [];
      const code = await runFamily(prCommand, ["pr", verb, "--target", "o/n", "--path", path, ...tail, "--json"], null, true, { out: (line) => { out.push(line); }, err: () => {} }, fixture({ fail: true }).seams);
      expect(code).toBe(1); expect(out.join("\n")).toContain("rate limit");
    }
  });
});

describe("bounded POSIX ERE filter", () => {
  const matches = (pattern: string, text: string): boolean => compileEre(pattern).match(text).kind === "match";
  it("preserves branch-local anchors, grouped alternatives, C classes and escaped metacharacters", () => {
    expect(matches("^foo|bar$", "foobarjunk")).toBe(true); expect(matches("^foo|bar$", "xxbar")).toBe(true);
    expect(matches("^(foo|bar)$", "foobarjunk")).toBe(false);
    expect(matches("^[[:upper:]][[:digit:]]+[[:space:]]\\+$", "A12 +")).toBe(true);
    expect(matches("[[:punct:]]", "abc!def")).toBe(true); expect(matches("[[:alpha:]]", "123")).toBe(false);
    expect(matches("[^^]", "x")).toBe(true); expect(matches("[[]", "[")).toBe(true);
    expect(matches(".", "\r")).toBe(true); expect(matches("^..$", "é")).toBe(true); // C-locale UTF-8 bytes.
  });
  // POSIX: a backslash inside a bracket expression is an ordinary character.
  it("treats a backslash inside a bracket expression as a literal", () => {
    expect(matches("^[\\.]$", "\\")).toBe(true);
    expect(matches("^[\\.]$", ".")).toBe(true);
    expect(matches("^[\\.]$", "x")).toBe(false);
    expect(matches("^[a\\]$", "a")).toBe(true);
    expect(matches("^[a\\]$", "\\")).toBe(true);
    expect(matches("^[a\\]$", "]")).toBe(false);
  });
  it("refuses unsupported syntax explicitly and bounds adversarial repetitions", () => {
    for (const pattern of ["(?=a)", "\\1", "[[.ch.]]", "[[:unknown:]]", "(^a|b$)"]) expect(() => compileEre(pattern)).toThrow();
    expect(compileEre("(a+)+$").match("a".repeat(1000) + "!").kind).not.toBe("match");
  });
});

it("reads page2 of open PRs and refuses a page2 failure instead of using the first100 (#456)", async () => {
  const f = fixture(); const rows = Array.from({ length: 101 }, (_, index) => ({ number: index + 1, state: "open", head: { ref: `effort-${index + 1}`, sha: H }, base: { sha: A } }));
  const source = (fail: boolean): Seams => ({ ...f.seams, run: (command, args, options): CommandResult => {
    const endpoint = args[3] as string;
    if (endpoint.includes("pulls?state=open")) {
      if (endpoint.endsWith("page=2") && fail) return { spawnFailed: false, code: 1, stdout: "", stderr: "HTTP403 page2 rate limit" };
      const page = endpoint.endsWith("page=1") ? rows.slice(0, 100) : rows.slice(100);
      return { spawnFailed: false, code: 0, stdout: JSON.stringify(page), stderr: "" };
    }
    const pull = /^repos\/o\/n\/pulls\/(\d+)$/.exec(endpoint);
    if (pull !== null) return { spawnFailed: false, code: 0, stdout: JSON.stringify(rows[Number(pull[1]) - 1]), stderr: "" };
    return f.seams.run(command, args, options);
  } });
  const report = addedLines(source(false), target, path); expect(report.complete).toBe(true); expect(report.pulls).toHaveLength(101); expect(report.lines.at(-1)?.pr).toBe(101);
  expect(() => addedLines(source(true), target, path)).toThrow(/page2 rate limit/);
  const out: string[] = [];
  expect(await runFamily(prCommand, ["pr", "next-id", "--target", "o/n", "--path", path, "--prefix", "PT", "--json"], null, true, { out: (line) => { out.push(line); }, err: () => {} }, source(true))).toBe(1);
  expect(JSON.parse(out.join("\n"))).toMatchObject({ complete: false }); expect(out.join("\n")).toContain("page2 rate limit");
});
