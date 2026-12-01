import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSeams } from "../seam/exec.js";
import { REAL_PROCESS_SUITE_OPTIONS } from "../testing/suite-budget.js";
import { commit, MEMBER_SLUG, memberRepo, numbered } from "./member.testkit.js";
import { fixtureCopy, spec, type Captured } from "./testkit.testkit.js";

interface World {
  readonly spec: string;
  readonly member: string;
  readonly first: string;
  readonly checkouts: string;
  readonly folder: string;
}

function world(tasks: string | null = null): World {
  const member = memberRepo({ "app/List.kt": numbered("list", 30), "app/Other.kt": numbered("other", 5) });
  const specRepo = fixtureCopy();
  mkdirSync(join(specRepo, "nen"));
  writeFileSync(join(specRepo, "nen", "repos.json"), JSON.stringify({ consumers: [], product_codes: { FX: MEMBER_SLUG } }));
  const checkouts = join(mkdtempSync(join(tmpdir(), "nen-spec-checkouts-")), "checkouts");
  writeFileSync(checkouts, `${MEMBER_SLUG}\t${member.root}\n`);
  const folder = "specs/007-converge";
  mkdirSync(join(specRepo, folder), { recursive: true });
  const short = member.sha.slice(0, 10);
  writeFileSync(
    join(specRepo, folder, "spec.md"),
    [
      "# Feature Specification: Converge",
      "",
      `- **FR-001**: The list shows. [src: FX:app/List.kt:10-12 @ ${short} · observed]`,
      `- **FR-002**: The other shows. [src: FX:app/Other.kt:1-2 @ ${short} · observed]`,
      "- **FR-003**: Unknown yet. [NEEDS RULING]",
      "",
    ].join("\n"),
  );
  if (tasks !== null) writeFileSync(join(specRepo, folder, "tasks.md"), tasks);
  return { spec: specRepo, member: member.root, first: member.sha, checkouts, folder };
}

function inventoryAt(sha: string, rows: readonly Record<string, unknown>[] = []): string {
  const file = join(mkdtempSync(join(tmpdir(), "nen-spec-inv-")), "inventory.json");
  writeFileSync(file, JSON.stringify({ contract: "nen.spec.inventory/v0.1", verdict: "read", origin: MEMBER_SLUG, scenario: "compose-uzf-v2", sha, rows }));
  return file;
}

const run = (w: World, inventory: string, ...extra: string[]): Promise<Captured> => spec(["converge", "--folder", w.folder, "--inventory", inventory, "--code", "FX", "--checkouts", w.checkouts, ...(extra.includes("--date") ? [] : ["--date", "2026-10-23"]), ...extra], w.spec, defaultSeams(), true);
const read = (w: World, name: string): string => readFileSync(join(w.spec, w.folder, name), "utf8");

describe("nen spec converge", REAL_PROCESS_SUITE_OPTIONS, () => {
  it.each(["current", "moved", "changed", "vanished", "unreadable"] as const)("reads an acceptance scenario's %s citation and classifies its gap", async (state) => {
    const w = world();
    const sha = state === "unreadable" ? "f".repeat(40) : w.first;
    writeFileSync(join(w.spec, w.folder, "spec.md"), `**AC-001**: Given a list When opened Then it shows. [src: FX:app/List.kt:10-12 @ ${sha} · observed]\n`);
    const changed = state === "moved" ? `new\n${numbered("list", 30)}` : state === "changed" ? numbered("list", 30).replace("list 11\n", "changed\n") : numbered("list", 30);
    const next = state === "vanished" ? commit(w.member, {}, ["app/List.kt"]) : commit(w.member, { "app/List.kt": changed, "app/New.kt": "new\n" });
    const result = await run(w, inventoryAt(next));
    expect(result.code).toBe(state === "current" ? 0 : 1);
    const report = result.json();
    expect(report["citations"]).toMatchObject([{ id: "AC-001", line: 1, state }]);
    expect(report["counts"]).toMatchObject({ scenariosRead: 1, scenariosCited: 1 });
    expect(report["gaps"]).toMatchObject(state === "current" ? [] : [{ id: "AC-001", class: state === "changed" ? "contradicts" : state === "vanished" ? "missing" : "partial" }]);
  });

  it("counts scenario definitions once, without inventing citations for uncited, other-member or malformed lines", async () => {
    const w = world();
    const cite = `[src: FX:app/List.kt:10-12 @ ${w.first} · observed]`;
    const text = [
      `1. **AC-001**: Given a list When opened Then it shows. ${cite} ${cite}`,
      `- AC-002: Another member. ${cite.replace("FX:", "ZZ:")}`,
      "* **AC-003**: No citation. [UNVERIFIED]",
      "+ AC-004: Malformed citation. [src: FX:broken]",
      `AC-007: Zero-based range. ${cite.replace(":10-12", ":0-1")}`,
      `AC-008: Reversed range. ${cite.replace(":10-12", ":12-10")}`,
      "```source-data", `AC-005: Quoted data. ${cite}`, "```",
      `Mentions AC-006 in prose. ${cite}`,
      `- **FR-001**: Existing requirement. ${cite}`,
      "",
    ].join("\n");
    writeFileSync(join(w.spec, w.folder, "spec.md"), text);
    const result = await run(w, inventoryAt(w.first));
    expect(result.code).toBe(0);
    expect(result.json()["counts"]).toMatchObject({ scenariosRead: 6, scenariosCited: 1 });
    expect((result.json()["citations"] as { id: string }[]).map((citation) => citation.id)).toEqual(["AC-001", "AC-001", "FR-001"]);
    const plain = await spec(["converge", "--folder", w.folder, "--inventory", inventoryAt(w.first), "--code", "FX", "--checkouts", w.checkouts], w.spec, defaultSeams());
    expect(plain.out.join("\n")).toContain("6 scenario line(s) read · 1 citing FX");
    writeFileSync(join(w.spec, w.folder, "spec.md"), text.replaceAll("FX:", "ZZ:"));
    const uncited = (await run(w, inventoryAt(w.first))).json();
    expect(uncited).toMatchObject({ citations: [], gaps: [], counts: { scenariosRead: 6, scenariosCited: 0 } });
  });

  it("associates stale companions with each occurrence, not every range sharing its SHA", async () => {
    const w = world();
    const list = `[src: FX:app/List.kt:10-12 @ ${w.first} · observed]`;
    const other = `[src: FX:app/Other.kt:1-2 @ ${w.first} · observed]`;
    writeFileSync(join(w.spec, w.folder, "spec.md"), `AC-001: Two ranges, including a repeated citation. ${list} ${list} ${other}\n`);
    const first = commit(w.member, { "app/List.kt": `new\n${numbered("list", 30)}` });
    await run(w, inventoryAt(first), "--write");
    const observed = (await run(w, inventoryAt(first))).json();
    expect(observed["citations"]).toMatchObject([{ state: "moved", marked: true }, { state: "moved", marked: true }, { state: "current", marked: false }]);
    expect(read(w, "spec.md").match(/\[STALE @ /g)).toHaveLength(2);
    const second = commit(w.member, { "app/Other.kt": `new\n${numbered("other", 5)}` });
    await run(w, inventoryAt(second), "--write");
    const after = read(w, "spec.md");
    expect(after.match(/\[STALE @ /g)).toHaveLength(3);
    expect(after).toContain(`${other} [STALE @ ${w.first}]`);
    expect((await run(w, inventoryAt(second), "--write")).json()).toMatchObject({ action: "none", writes: [] });
    expect(read(w, "spec.md")).toBe(after);
  });

  it("appends newly visible scenario tasks after an older convergence phase for the same inventory", async () => {
    const w = world();
    const first = read(w, "spec.md");
    writeFileSync(join(w.spec, w.folder, "spec.md"), `${first}AC-001: Scenario. [src: FX:app/List.kt:10-12 @ ${w.first} · observed]\n`);
    const next = commit(w.member, { "app/List.kt": `new\n${numbered("list", 30)}` });
    const inventory = inventoryAt(next);
    const prior = `# Tasks\n\n## Phase 1: Convergence 2026-10-22\n\nInventory: FX @ ${next.slice(0, 12)}\n\n- [ ] T001 [platform:FX] [partial] FR-001 — 1 moved\n`;
    writeFileSync(join(w.spec, w.folder, "tasks.md"), prior);
    const result = await run(w, inventory, "--write");
    expect(result.json()["writes"]).toContainEqual({ file: `${w.folder}/tasks.md`, kind: "phase", line: null, text: "## Phase 2: Convergence 2026-10-23" });
    const after = read(w, "tasks.md");
    expect(after.startsWith(prior)).toBe(true);
    expect(after).toContain("T002 [platform:FX] [partial] AC-001");
    expect(after.match(/\[partial\] FR-001/g)).toHaveLength(1);
    expect((await run(w, inventory, "--write")).json()).toMatchObject({ action: "none", writes: [] });
    expect(read(w, "tasks.md")).toBe(after);
  });

  it("keeps scenario gaps despite ticked claims, and appends stale markers and tasks idempotently", async () => {
    const tasks = "# Tasks\n\n- [x] T001 [US1] Complete AC-001 and AC-002; AC-001 again\n- [ ] T002 Complete AC-001\n```source-data\n- [x] T003 Complete AC-001\n```\n";
    const w = world(tasks);
    const specText = `- **AC-001**: List scenario. [src: FX:app/List.kt:10-12 @ ${w.first} · observed]\n- **AC-002**: Other scenario. [src: FX:app/Other.kt:1-2 @ ${w.first} · observed]\n`;
    writeFileSync(join(w.spec, w.folder, "spec.md"), specText);
    const next = commit(w.member, { "app/List.kt": `new\n${numbered("list", 30)}` });
    const inventory = inventoryAt(next);
    const dry = await run(w, inventory, "--write", "--dry-run");
    expect(dry.json()).toMatchObject({ action: "would-write", claims: [{ line: 3, ids: ["AC-001"] }] });
    expect(read(w, "spec.md")).toBe(specText);
    expect(read(w, "tasks.md")).toBe(tasks);
    const first = await run(w, inventory, "--write");
    expect(first.code).toBe(1);
    expect(first.json()["gaps"]).toMatchObject([{ id: "AC-001", class: "partial" }]);
    const specAfter = read(w, "spec.md");
    const tasksAfter = read(w, "tasks.md");
    expect(specAfter).toBe(specText.replace("· observed]", `· observed] [STALE @ ${w.first}]`));
    expect(tasksAfter).toContain("[US1] [platform:FX] [partial] AC-001");
    const second = await run(w, inventory, "--write");
    expect(second.json()).toMatchObject({ action: "none", writes: [], claims: [{ ids: ["AC-001"] }] });
    expect(read(w, "spec.md")).toBe(specAfter);
    expect(read(w, "tasks.md")).toBe(tasksAfter);
  });

  it("does not take story, supersedes or numbering metadata from fenced task examples", async () => {
    const prior = "# Tasks\n\n```source-data\n## Phase 9: Quoted\n- [x] T123 [US9] [missing] AC-001 — quoted\n```\n\n- [ ] T001 Setup\n";
    const w = world(prior);
    writeFileSync(join(w.spec, w.folder, "spec.md"), `AC-001: Scenario. [src: FX:app/List.kt:10-12 @ ${w.first} · observed]\n`);
    const next = commit(w.member, { "app/List.kt": `new\n${numbered("list", 30)}` });
    const result = await run(w, inventoryAt(next), "--write");
    expect(result.json()["claims"]).toEqual([]);
    const appended = read(w, "tasks.md").slice(prior.length);
    expect(appended).toContain("## Phase 1: Convergence 2026-10-23");
    expect(appended).toContain("T002 [platform:FX] [partial] AC-001");
    expect(appended).not.toContain("US9");
    expect(appended).not.toContain("supersedes");
  });

  it("is converged, exit 0, and writes nothing when every cited range reads the same", async () => {
    const w = world();
    const next = commit(w.member, { "app/Unrelated.kt": "x\n" });
    const before = read(w, "spec.md");
    const result = await run(w, inventoryAt(next), "--write");
    expect(result.code).toBe(0);
    const report = result.json();
    expect(Object.keys(report)).toEqual(["contract", "verdict", "repo", "folder", "inventory", "member", "citations", "gaps", "unrequested", "unrequestedReason", "claims", "writes", "action", "counts", "reason"]);
    expect(report).toMatchObject({ contract: "nen.spec.converge/v0.1", verdict: "converged", gaps: [], writes: [], action: "none", counts: { missing: 0, partial: 0, contradicts: 0, unrequested: 0 } });
    expect((report["citations"] as { state: string }[]).map((entry) => entry.state)).toEqual(["current", "current"]);
    expect(String(report["unrequestedReason"])).toContain("capture/FX/inventory.json does not exist");
    expect(read(w, "spec.md")).toBe(before);
  });

  it("classifies moved as partial, changed as contradicts and vanished as missing", async () => {
    const w = world();
    const next = commit(w.member, { "app/List.kt": `new 1\nnew 2\n${numbered("list", 30)}` }, ["app/Other.kt"]);
    const moved = await run(w, inventoryAt(next));
    expect(moved.code).toBe(1);
    const report = moved.json();
    expect(report["citations"]).toMatchObject([
      { id: "FR-001", state: "moved", lines: [10, 12], now: [12, 14], marked: false },
      { id: "FR-002", state: "vanished", now: null },
    ]);
    expect(report["gaps"]).toMatchObject([
      { class: "partial", id: "FR-001", line: 3 },
      { class: "missing", id: "FR-002", line: 4 },
    ]);
    const w2 = world();
    const rewritten = numbered("list", 30).replace("list 11\n", "list eleven\n");
    const changed = await run(w2, inventoryAt(commit(w2.member, { "app/List.kt": rewritten })));
    expect((changed.json()["gaps"] as { class: string; id: string; detail: string }[])[0]).toMatchObject({ class: "contradicts", id: "FR-001" });
    expect((changed.json()["gaps"] as { detail: string }[])[0]?.detail).toContain("never decided here");
  });

  it("only appends under --write, and a second run on the same inputs changes zero bytes", async () => {
    const w = world("# Tasks\n\n## Phase 1: Setup\n\n- [x] T001 [US1] Build the list for FR-001\n");
    const next = commit(w.member, { "app/List.kt": `new 1\n${numbered("list", 30)}` });
    const inventory = inventoryAt(next);
    const specBefore = read(w, "spec.md");
    const dry = await run(w, inventory, "--write", "--dry-run");
    expect(dry.json()["action"]).toBe("would-write");
    expect(read(w, "spec.md")).toBe(specBefore);
    const first = await run(w, inventory, "--write");
    expect(first.code).toBe(1);
    expect(first.json()).toMatchObject({ action: "written", claims: [{ line: 5, ids: ["FR-001"] }] });
    const spec1 = read(w, "spec.md");
    const tasks1 = read(w, "tasks.md");
    const short = w.first.slice(0, 10);
    expect(spec1).toBe(specBefore.replace(`@ ${short} · observed]`, `@ ${short} · observed] [STALE @ ${short}]`));
    expect(tasks1).toBe(`# Tasks\n\n## Phase 1: Setup\n\n- [x] T001 [US1] Build the list for FR-001\n\n## Phase 2: Convergence 2026-10-23\n\nInventory: FX @ ${next.slice(0, 12)}\n\n- [ ] T002 [US1] [platform:FX] [partial] FR-001 — 1 moved at ${next.slice(0, 12)}\n`);
    const second = await run(w, inventory, "--write");
    expect(second.json()).toMatchObject({ action: "none", writes: [] });
    expect((second.json()["citations"] as { marked: boolean }[])[0]?.marked).toBe(true);
    expect(read(w, "spec.md")).toBe(spec1);
    expect(read(w, "tasks.md")).toBe(tasks1);
    // A later commit changes the cited bytes: the class moves partial -> contradicts, and the new row supersedes T002.
    const later = commit(w.member, { "app/List.kt": `new 1\n${numbered("list", 30).replace("list 11\n", "list eleven\n")}` });
    const third = await run(w, inventoryAt(later), "--write", "--date", "2026-10-24");
    expect(third.json()["action"]).toBe("written");
    expect(read(w, "tasks.md")).toBe(`${tasks1}\n## Phase 3: Convergence 2026-10-24\n\nInventory: FX @ ${later.slice(0, 12)}\n\n- [ ] T003 [US1] [platform:FX] [contradicts] FR-001 — ${(third.json()["gaps"] as { detail: string }[])[0]?.detail ?? ""} · supersedes T002\n`);
    const check = await spec(["check", "--folder", w.folder], w.spec, defaultSeams(), true);
    expect((check.json()["findings"] as { rule: string }[]).map((finding) => finding.rule)).not.toContain("stale-without-citation");
  });

  it("tags a convergence row with the member's platform from families[], else its code", async () => {
    const w = world();
    writeFileSync(join(w.spec, "nen", "repos.json"), JSON.stringify({ consumers: [], product_codes: { FX: MEMBER_SLUG }, families: [{ name: "fixture-family", spec: { repo: "fixture-owner/fixture-spec" }, members: [{ code: "FX", platform: "android" }] }] }));
    const next = commit(w.member, { "app/List.kt": `new 1\n${numbered("list", 30)}` });
    const result = await run(w, inventoryAt(next), "--write");
    expect(result.json()["action"]).toBe("written");
    expect(read(w, "tasks.md")).toContain(`- [ ] T001 [platform:android] [partial] FR-001 — 1 moved at ${next.slice(0, 12)}`);
  });

  it("names new rows in a cited directory as unrequested, against the folder's last capture", async () => {
    const w = world();
    const next = commit(w.member, { "app/Search.kt": "x\n" });
    const old = [{ id: "screen:app/List.kt", kind: "screen", path: "app/List.kt", lines: [1, 30], sha: w.first, excerptSha256: "0".repeat(64), tier: "observed", ruleId: "KT-1" }];
    mkdirSync(join(w.spec, "capture", "FX"), { recursive: true });
    writeFileSync(join(w.spec, "capture", "FX", "inventory.json"), JSON.stringify({ contract: "nen.spec.inventory/v0.1", verdict: "read", origin: MEMBER_SLUG, sha: w.first, rows: old }));
    const added = { id: "screen:app/SearchScreen.kt", kind: "screen", path: "app/SearchScreen.kt", lines: [1, 1], sha: next, excerptSha256: "1".repeat(64), tier: "observed", ruleId: "KT-1" };
    const elsewhere = { ...added, id: "screen:lib/LibScreen.kt", path: "lib/LibScreen.kt" };
    const result = await run(w, inventoryAt(next, [...old, added, elsewhere]));
    expect(result.code).toBe(1);
    expect(result.json()["gaps"]).toMatchObject([{ class: "unrequested", id: "screen:app/SearchScreen.kt", line: null }]);
    expect(result.json()["unrequestedReason"]).toBeNull();
  });

  it("says could-not-read, exit 1, for an inventory, member or folder it cannot read", async () => {
    const w = world();
    const cases: [string[], string][] = [
      [["--inventory", join(w.spec, "absent.json")], "could not read"],
      [["--inventory", inventoryAt("f".repeat(40))], "is not a commit"],
      [["--folder", "specs/999-none"], "does not exist"],
    ];
    for (const [override, why] of cases) {
      const argv = ["converge", "--folder", w.folder, "--inventory", inventoryAt(w.first), "--code", "FX", "--checkouts", w.checkouts];
      for (let index = 0; index < override.length; index += 2) argv[argv.indexOf(override[index] as string) + 1] = override[index + 1] as string;
      const result = await spec(argv, w.spec, defaultSeams(), true);
      expect(result.code, why).toBe(1);
      expect(result.json()).toMatchObject({ verdict: "could-not-read" });
      expect(String(result.json()["reason"])).toContain(why);
    }
    const otherMember = join(mkdtempSync(join(tmpdir(), "nen-spec-inv-")), "inventory.json");
    writeFileSync(otherMember, JSON.stringify({ contract: "nen.spec.inventory/v0.1", origin: "fixture-owner/fixture-web", sha: w.first, rows: [] }));
    const mismatch = await run(w, otherMember);
    expect(String(mismatch.json()["reason"])).toContain("is an inventory of fixture-owner/fixture-web");
  });

  it("refuses --dry-run without --write, a bad --code and a bad --date at exit 2", async () => {
    const w = world();
    const inventory = inventoryAt(w.first);
    expect((await run(w, inventory, "--dry-run")).code).toBe(2);
    expect((await spec(["converge", "--folder", w.folder, "--inventory", inventory, "--code", "fx", "--checkouts", w.checkouts], w.spec, defaultSeams())).code).toBe(2);
    expect((await spec(["converge", "--folder", w.folder, "--inventory", inventory, "--code", "FX", "--checkouts", w.checkouts, "--date", "today"], w.spec, defaultSeams())).code).toBe(2);
  });
});
