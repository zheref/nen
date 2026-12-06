import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { defaultSeams, type CommandResult, type Seams } from "../seam/exec.js";
import { scrubbedGitEnv } from "../wc/worktree.js";
import { runFamily } from "../index.js";
import { releaseCommand } from "./command.js";
import { compareTrees } from "./compare.js";
import { makeTempDir } from "../testing/tempdir.js";
const env = { ...process.env, ...scrubbedGitEnv(process.env), GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", GIT_CONFIG_NOSYSTEM: "1" };
function git(root: string, args: string[], input?: string): string {
  const result = spawnSync("git", ["-C", root, "-c", "commit.gpgSign=false", ...args], { env, encoding: "utf8", input });
  if (result.status !== 0) throw new Error(result.stderr); return result.stdout.trim();
}
function graph(): { root: string; initial: string; judged: string; delivery: string; merged: string; same: string } {
  const root = makeTempDir("nen-compare-race-"); git(root, ["init", "-q"]);
  writeFileSync(join(root, "manifest.json"), '{"version":"0.123.0"}\n'); git(root, ["add", "."]); git(root, ["commit", "-qm", "initial"]); const initial = git(root, ["rev-parse", "HEAD"]);
  writeFileSync(join(root, "manifest.json"), '{"version":"0.124.0"}\n'); git(root, ["commit", "-qam", "reviewed proposal363"]); const judged = git(root, ["rev-parse", "HEAD"]);
  const same = git(root, ["commit-tree", git(root, ["rev-parse", `${judged}^{tree}`]), "-p", judged, "-m", "different commit, same reviewed tree"]);
  git(root, ["checkout", "-q", initial]); writeFileSync(join(root, "manifest.json"), '{"version":"0.125.0"}\n'); mkdirSync(join(root, "changelog.d")); writeFileSync(join(root, "changelog.d", "ha-355.md"), "delivery367 fragment\n"); git(root, ["add", "."]); git(root, ["commit", "-qm", "delivery367"]); const delivery = git(root, ["rev-parse", "HEAD"]);
  // Offline replay of the recorded 363/367 race: delivery and judged proposal
  // are the merge parents; the merged state retains later manifest+fragment.
  const merged = git(root, ["commit-tree", git(root, ["rev-parse", `${delivery}^{tree}`]), "-p", delivery, "-p", judged, "-m", "raced merge363"]);
  return { root, initial, judged, delivery, merged, same };
}
async function compare(root: string, left: string, right: string, extra: string[] = []): Promise<{ code: number; report: Record<string, unknown>; err: string }> {
  const out: string[] = []; const err: string[] = [];
  const code = await runFamily(releaseCommand, ["release", "compare", "--left", left, "--right", right, ...extra, "--json"], root, true, { out: (line) => { out.push(line); }, err: (line) => { err.push(line); } }, defaultSeams());
  return { code, report: out.length === 0 ? {} : JSON.parse(out.join("\n")), err: err.join("\n") };
}
describe("public immutable whole-tree comparison (#572)", () => {
  it("distinguishes same-tree commits and the recorded raced graph, without changing refs/worktree", async () => {
    const g = graph(); const refs = git(g.root, ["show-ref"]); const head = git(g.root, ["rev-parse", "HEAD"]); const index = readFileSync(join(g.root, ".git/index"));
    const same = await compare(g.root, g.judged, g.same); expect(same.code, same.err).toBe(0); expect(same.report.outcome).toBe("equal");
    expect(same.report.contract).toBe("nen.release.compare/v1");
    expect(same.report.left).toMatchObject({ sha: g.judged }); expect(same.report.right).toMatchObject({ sha: g.same });
    const race = await compare(g.root, g.judged, g.merged); expect(race.code).toBe(1); expect(race.report.outcome).toBe("different"); expect(race.report.compared).toBe("whole-git-tree");
    expect(git(g.root, ["show-ref"])).toBe(refs); expect(git(g.root, ["rev-parse", "HEAD"])).toBe(head); expect(readFileSync(join(g.root, ".git/index"))).toEqual(index);
    expect(readFileSync(join(g.root, "manifest.json"), "utf8")).toContain("0.125.0"); expect(git(g.root, ["status", "--porcelain"])).toBe("");
  });
  it("returns unreadable for missing refs and nested tree/blob objects, never equality", async () => {
    for (const kind of ["tree", "blob"]) {
      const g = graph(); const object = git(g.root, ["rev-parse", kind === "tree" ? `${g.merged}:changelog.d` : `${g.merged}:changelog.d/ha-355.md`]);
      rmSync(join(g.root, ".git/objects", object.slice(0, 2), object.slice(2)));
      const missing = await compare(g.root, g.merged, g.merged); expect(missing.code).toBe(3); expect(missing.report.outcome).toBe("unreadable");
    }
    const g = graph(); for (const ref of ["f".repeat(40), "main"]) expect((await compare(g.root, g.judged, ref)).code).toBe(3);
    // Three real repositories and a dozen git spawns: past 5 s on a loaded host.
  }, 30_000);
  // A corrupt object that is still PRESENT passes a presence-only closure
  // check. Two corruptions of the reviewed manifest blob: a valid zlib stream
  // of different content (git's `hash mismatch`, which rev-list reports on
  // stderr while still exiting 0) and bytes that do not inflate at all.
  it("returns unreadable, never equal, when a reachable loose blob is corrupt", async () => {
    const corruptions: readonly (readonly [string, Buffer])[] = [
      ["hash mismatch", deflateSync(Buffer.from('blob 22\0{"version":"9.9.9"}\n\n\n'))],
      ["garbage", Buffer.from("not a zlib stream")],
    ];
    for (const [name, bytes] of corruptions) {
      const g = graph();
      const blob = git(g.root, ["rev-parse", `${g.judged}:manifest.json`]);
      const file = join(g.root, ".git/objects", blob.slice(0, 2), blob.slice(2));
      chmodSync(file, 0o644);
      writeFileSync(file, bytes);
      const self = await compare(g.root, g.judged, g.judged);
      expect(self.code, name).toBe(3);
      expect(self.report.outcome, name).toBe("unreadable");
      expect(String(self.report.reason), name).toContain(g.judged);
    }
  }, 30_000);
  it("scrubs ambient repository redirects and refuses unrelated release intent", async () => {
    const g = graph(); const empty = makeTempDir("nen-compare-empty-"); git(empty, ["init", "-q"]);
    const saved = process.env.GIT_DIR; process.env.GIT_DIR = join(g.root, ".git");
    try { const result = await compare(empty, g.judged, g.judged); expect(result.code).toBe(3); expect(result.report.outcome).toBe("unreadable"); }
    finally { if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved; }
    const foreignOut: string[] = [];
    const foreign = await runFamily(releaseCommand, ["release", "resolve-target", "--left", g.judged, "--token", "main"], g.root, false, { out: () => {}, err: (line) => { foreignOut.push(line); } }, defaultSeams());
    expect(foreign).toBe(2); expect(foreignOut.join(" ")).toContain("only read by release compare");
    const refusal = await compare(g.root, g.judged, g.same, ["--tag", "v1.0.0"]); expect(refusal.code).toBe(2); expect(refusal.err).toContain("--tag is not read");
  });
  it("reports the 2.45 minimum on Git 2.44 and compares when the option is supported", () => {
    const g = graph();
    const old: Seams = { ...defaultSeams(), run: (_, args) => {
      expect(args).toContain("--no-lazy-fetch");
      return { spawnFailed: false, code: 129, stdout: "", stderr: "unknown option: --no-lazy-fetch" };
    } };
    const refused = compareTrees(old, g.root, g.initial, g.initial);
    expect(refused.outcome).toBe("unreadable");
    expect(refused.reason).toContain("git >= 2.45");
    expect(compareTrees(defaultSeams(), g.root, g.initial, g.initial).outcome).toBe("equal");
  });
  it("names the git 2.45 floor its --no-lazy-fetch calls need, in the help", () => {
    expect(releaseCommand.usage).toContain("Needs git 2.45 or later");
    expect(releaseCommand.usage).toContain("--no-lazy-fetch");
  });
  it("requires full storage-format identities in SHA-256 repositories", async () => {
    const root = makeTempDir("nen-compare-sha256-");
    git(root, ["init", "-q", "--object-format=sha256"]);
    writeFileSync(join(root, "fixture.txt"), "immutable\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "sha256 fixture"]);
    const head = git(root, ["rev-parse", "HEAD"]);
    expect(head).toHaveLength(64);
    expect((await compare(root, head.toUpperCase(), head)).report.outcome).toBe("equal");
    const prefix = head.slice(0, 40);
    expect(git(root, ["rev-parse", "--verify", `${prefix}^{commit}`])).toBe(head);
    const abbreviated = await compare(root, prefix, head);
    expect(abbreviated.code).toBe(3);
    expect(abbreviated.report.reason).toContain("expected a full sha256 object identity");
  });
  // rev-list naming the commit but not its root tree is an incomplete closure.
  it("reports unreadable when the object listing omits the root tree", () => {
    const commit = "1".repeat(40);
    const tree = "2".repeat(40);
    const seams: Seams = { ...defaultSeams(), run: (_command, args): CommandResult => {
      const verb = args.slice(4);
      if (verb[1] === "--show-object-format=storage") return { spawnFailed: false, code: 0, stdout: "sha1\n", stderr: "" };
      if (verb[0] === "rev-parse") return { spawnFailed: false, code: 0, stdout: `${String(verb[2]).endsWith("^{tree}") ? tree : commit}\n`, stderr: "" };
      if (verb[0] === "rev-list") return { spawnFailed: false, code: 0, stdout: `${commit}\n`, stderr: "" };
      return { spawnFailed: false, code: 1, stdout: "", stderr: "unscripted" };
    } };
    const report = compareTrees(seams, "/checkout", commit, commit);
    expect(report.outcome).toBe("unreadable");
    expect(report.reason).toContain("object closure is missing or incomplete");
  });
});
