// Every write/deletion here is inside a fresh throwaway clone and bare remote.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runFamily, type Io } from "../index.js";
import { defaultSeams, type Seams } from "../seam/exec.js";
import { REAL_PROCESS_SUITE_OPTIONS } from "../testing/suite-budget.js";
import { wcCommand } from "./command.js";
import { answeredV2, parsePrunePlan, quoteAlternate, securedBaseEndpoint, type PruneReport } from "./prune.js";
import { scrubbedGitEnv } from "./worktree.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const env = { ...process.env, ...scrubbedGitEnv(process.env) };
function git(root: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`fixture git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
function world(prefix = "nen-prune-"): { root: string; repo: string; remote: string; tree: string } {
  const root = mkdtempSync(join(tmpdir(), prefix)); roots.push(root);
  const repo = join(root, "repo"); const remote = join(root, "remote.git"); const tree = join(root, "topic-tree");
  git(root, "init", "--bare", remote);
  git(root, "init", "--initial-branch=main", repo);
  git(repo, "config", "user.email", "fixture@example.invalid"); git(repo, "config", "user.name", "fixture"); git(repo, "config", "commit.gpgsign", "false");
  git(repo, "config", "core.autocrlf", "false"); git(repo, "config", "core.hooksPath", "/dev/null");
  writeFileSync(join(repo, "seed.txt"), "seed\n"); git(repo, "add", "seed.txt"); git(repo, "commit", "-m", "seed");
  git(repo, "remote", "add", "origin", remote); git(repo, "push", "-u", "origin", "main");
  git(repo, "branch", "topic"); git(repo, "push", "origin", "topic");
  // C1: main moves one commit past topic, so topic is merged but is not the
  // base's own tip (a base AT the deleted tip is refused as possible self-proof).
  writeFileSync(join(repo, "after.txt"), "after topic\n"); git(repo, "add", "after.txt"); git(repo, "commit", "-m", "after topic"); git(repo, "push", "origin", "main");
  return { root, repo, remote, tree };
}
/** C1: a commit on top of `tip` in `gitDir`, so a base is merged past a branch rather than AT its tip. */
function ahead(gitDir: string, tip: string): string {
  return git(gitDir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", `${tip}^{tree}`, "-p", tip, "-m", "base moved past the branch");
}
async function run(w: ReturnType<typeof world>, items: unknown, flags: string[] = [], seams: Seams = defaultSeams()): Promise<{ code: number; report: PruneReport | null; err: string }> {
  const file = join(w.root, "plan.json"); writeFileSync(file, JSON.stringify(items));
  const out: string[] = []; const err: string[] = [];
  const io: Io = { out: (line) => void out.push(line), err: (line) => void err.push(line) };
  const code = await runFamily(wcCommand, ["wc", "prune", "--plan", file, "--json", ...flags], w.repo, false, io, seams);
  return { code, report: out.length === 0 ? null : JSON.parse(out.join("\n")) as PruneReport, err: err.join("\n") };
}
const base = "refs/remotes/origin/main";
const local = { kind: "local-branch", ref: "refs/heads/topic", base };
const remoteItem = { kind: "remote-branch", remote: "origin", ref: "refs/heads/topic", base };
const tracking = { kind: "remote-ref", remote: "origin", ref: "refs/remotes/origin/topic", base };

// These real-git cases timed out at the 5s default on the shared Windows pool
// (failed runs on main 8ec2f186 and on PR heads, 2026-11-30); the platform rule
// and the evidence are in src/testing/suite-budget.ts.

describe("wc prune -- explicit targets, real disposable repositories", REAL_PROCESS_SUITE_OPTIONS, () => {
  it("honestly refuses unsupported local removals in the default dry run without writes", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic");
    const before = git(w.repo, "show-ref"); const calls: string[][] = [];
    const real = defaultSeams(); const seams: Seams = { ...real, run: (command, args, options) => { if (command === "git") calls.push([...args]); return real.run(command, args, options); } };
    const result = await run(w, [{ kind: "worktree", path: w.tree, base }, local], [], seams);
    expect(result.code).toBe(2); expect(result.report?.dryRun).toBe(true);
    expect(result.report?.items.map((i) => i.status)).toEqual(["refused", "refused"]);
    expect(result.report?.freedBytes).toBe(0); expect(existsSync(w.tree)).toBe(true); expect(git(w.repo, "show-ref")).toBe(before);
    expect(calls.some((a) => ["push", "fetch", "update-ref", "branch"].includes(a[0] ?? "") || a[0] === "worktree" && a[1] !== "list")).toBe(false);
  });
  it("retains clean worktrees, branches and configuration with zero bytes reclaimed", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic"); git(w.repo, "branch", "keep");
    const before = git(w.repo, "show-ref"); const config = readFileSync(join(w.repo, ".git", "config"), "utf8");
    const result = await run(w, [{ kind: "worktree", path: w.tree, base }, local], ["--run"]);
    expect(result.code).toBe(2); expect(result.report?.items.map((i) => i.status)).toEqual(["refused", "refused"]);
    expect(result.report?.freedBytes).toBe(0); expect(result.report?.physicalFreedBytes).toBeNull();
    expect(result.report?.items.every((i) => i.measuredBytes === null)).toBe(true);
    expect(existsSync(w.tree)).toBe(true); expect(git(w.repo, "show-ref")).toBe(before);
    expect(readFileSync(join(w.repo, ".git", "config"), "utf8")).toBe(config);
  });
  it("continues supported remote cleanup after refusing unsupported local rows, with preview parity", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic");
    const plan = [{ kind: "worktree", path: w.tree, base }, local, remoteItem];
    const preview = await run(w, plan);
    expect(preview.code).toBe(2); expect(preview.report?.items.map((i) => i.status)).toEqual(["refused", "refused", "would-remove"]);
    const actual = await run(w, plan, ["--run"]);
    expect(actual.code).toBe(2); expect(actual.report?.items.map((i) => i.status)).toEqual(["refused", "refused", "removed"]);
    expect(existsSync(w.tree)).toBe(true); expect(git(w.tree, "rev-parse", "HEAD")).toBe(git(w.repo, "rev-parse", local.ref));
    expect(git(w.repo, "ls-remote", "--heads", "origin", remoteItem.ref)).toBe("");
    expect(actual.report?.freedBytes).toBe(0);
  });
  it("deletes only a named remote branch, preserving an unlisted remote branch and tracking ref", async () => {
    const w = world(); git(w.repo, "branch", "keep"); git(w.repo, "push", "origin", "keep");
    const beforeTracking = git(w.repo, "show-ref", "refs/remotes/origin/topic");
    const result = await run(w, [remoteItem], ["--run"]);
    expect(result.code).toBe(0); expect(result.report?.items[0]?.status).toBe("removed");
    expect(git(w.repo, "ls-remote", "--heads", "origin", "refs/heads/topic")).toBe("");
    expect(git(w.remote, "show-ref", "refs/heads/keep")).toContain("keep");
    expect(git(w.repo, "show-ref", "refs/remotes/origin/topic")).toBe(beforeTracking);
    expect(result.report?.freedBytes).toBe(0);
  });
  it("observes the actual push URL and retains an unmerged destination even when the fetch branch is merged", async () => {
    const w = world(); const pushRemote = join(w.root, "push.git"); git(w.root, "init", "--bare", pushRemote); const fetchTopic = git(w.remote, "rev-parse", "refs/heads/topic");
    git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "new.txt"), "unmerged"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "unmerged destination");
    const tip = git(w.repo, "rev-parse", "HEAD"); git(w.repo, "push", pushRemote, "topic"); git(w.repo, "switch", "main");
    git(w.repo, "remote", "set-url", "--push", "origin", pushRemote);
    const result = await run(w, [remoteItem], ["--run"]);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/not merged/);
    expect(git(pushRemote, "rev-parse", "refs/heads/topic")).toBe(tip);
    expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(fetchTopic);
  });
  it("retains existing stale tracking refs as well as live refs and remote HEAD", async () => {
    // #632 review R2-2: a remote-ref row cannot act, so a live tracking ref is
    // refused offline exactly like a stale one, without contacting the remote.
    const w = world(); const live = await run(w, [tracking], ["--run"]);
    expect(live.code).toBe(2); expect(live.report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    git(w.remote, "update-ref", "-d", "refs/heads/topic");
    const result = await run(w, [tracking], ["--run"]); expect(result.code).toBe(2);
    expect(result.report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    expect(git(w.repo, "show-ref", "refs/remotes/origin/topic")).toContain("topic");
    const head = await run(w, [{ ...tracking, ref: "refs/remotes/origin/HEAD" }], ["--run"]); expect(head.code).toBe(2);
  });
  it("refuses current/primary, checked-out, locked, dirty, ignored and unmerged worktrees", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic");
    for (const items of [[{ kind: "worktree", path: w.repo, base }], [local]]) expect((await run(w, items, ["--run"])).code).toBe(2);
    git(w.repo, "worktree", "lock", w.tree); expect((await run(w, [{ kind: "worktree", path: w.tree, base }], ["--run"])).code).toBe(2); git(w.repo, "worktree", "unlock", w.tree);
    writeFileSync(join(w.tree, "untracked"), "retain"); expect((await run(w, [{ kind: "worktree", path: w.tree, base }], ["--run"])).code).toBe(2); rmSync(join(w.tree, "untracked"));
    writeFileSync(join(w.repo, ".git", "info", "exclude"), "ignored\n"); writeFileSync(join(w.tree, "ignored"), "retain");
    expect((await run(w, [{ kind: "worktree", path: w.tree, base }], ["--run"])).report?.items[0]?.message).toMatch(/dirt/); rmSync(join(w.tree, "ignored"));
    writeFileSync(join(w.tree, "seed.txt"), "new\n"); git(w.tree, "add", "seed.txt"); git(w.tree, "commit", "-m", "unpublished");
    // #632 review N1: a worktree row cannot act, so it refuses before any base
    // fetch or ancestry proof; an unmerged worktree is retained the same way.
    const result = await run(w, [{ kind: "worktree", path: w.tree, base }], ["--run"]); expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/writer-quiescence/); expect(result.report?.items[0]?.baseProof).toBeUndefined(); expect(existsSync(w.tree)).toBe(true);
  });
  it("refuses unmerged local/remote refs, protected bases and symbolic refs without deleting peers", async () => {
    const w = world(); git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "new.txt"), "new"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "unmerged"); git(w.repo, "push", "origin", "topic"); git(w.repo, "switch", "main");
    const result = await run(w, [local, remoteItem, { ...local, ref: "refs/heads/main" }], ["--run"]);
    expect(result.code).toBe(2); expect(result.report?.items.every((i) => i.status === "refused")).toBe(true);
    git(w.repo, "symbolic-ref", "refs/remotes/origin/alias", "refs/remotes/origin/main");
    expect((await run(w, [{ ...tracking, ref: "refs/remotes/origin/alias" }], ["--run"])).code).toBe(2);
    expect(git(w.repo, "branch", "--list", "topic")).toContain("topic");
  });
  it("rejects malformed plans/refs and conflicting flags whole before any deletion", async () => {
    const w = world();
    for (const value of [{}, [{ kind: "anything", ref: "topic" }], [{ ...local, typo: true }], [local, { ...local, ref: "refs/heads/bad..ref" }], [{ ...remoteItem, remote: "--force" }], [{ kind: "remote-ref", ref: tracking.ref, base }]]) {
      const result = await run(w, value, ["--run"]); expect(result.code).toBe(2); expect(result.report).toBeNull(); expect(git(w.repo, "branch", "--list", "topic")).toContain("topic");
    }
    expect((await run(w, [local], ["--run", "--dry-run"])).code).toBe(2);
    expect((await run(w, [local], ["--base", "main"])).code).toBe(2);
  });
  it("reports absent refs without writes and rejects bases listed for removal", async () => {
    const w = world();
    const missing = await run(w, [{ ...local, ref: "refs/heads/absent" }, { ...tracking, ref: "refs/remotes/origin/absent" }, { ...remoteItem, ref: "refs/heads/absent" }], ["--run"]);
    expect(missing.code).toBe(0); expect(missing.report?.items.map((item) => item.status)).toEqual(["missing", "missing", "missing"]);
    expect(missing.report?.freedBytes).toBe(0);
    const conflict = await run(w, [{ ...local, base: "refs/remotes/origin/keep" }, { ...tracking, ref: "refs/remotes/origin/keep" }], ["--run"]);
    expect(conflict.code).toBe(2); expect(conflict.report?.items[0]?.message).toMatch(/itself listed/);
    expect(git(w.repo, "branch", "--list", "topic")).toContain("topic");
  });
  it("refuses multiple push destinations and preserves every remote branch", async () => {
    const w = world(); git(w.repo, "remote", "set-url", "--add", "--push", "origin", w.remote); git(w.repo, "remote", "set-url", "--add", "--push", "origin", join(w.root, "other.git"));
    const result = await run(w, [remoteItem], ["--run"]);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/exactly one/);
    expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
  });
  it("a moved remote tip is protected by the exact observed lease", async () => {
    const w = world(); git(w.repo, "branch", "other"); git(w.repo, "switch", "other"); writeFileSync(join(w.repo, "new.txt"), "new"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "new tip"); const newer = git(w.repo, "rev-parse", "HEAD"); git(w.repo, "switch", "main");
    const real = defaultSeams(); const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git" && args[0] === "push") git(w.remote, "update-ref", "refs/heads/topic", newer);
      return real.run(command, args, options);
    } };
    // Transfer the fixture object to the bare remote before simulating movement.
    git(w.repo, "push", "origin", "other");
    const result = await run(w, [remoteItem], ["--run"], seams); expect(result.code).toBe(1); expect(result.report?.items[0]?.status).toBe("failed"); expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(newer);
  });
  it("retains a local tip moved after it was observed; no ancestry proof or fetch runs for a row that cannot act", async () => {
    const w = world(); git(w.repo, "switch", "-c", "other");
    writeFileSync(join(w.repo, "replacement"), "unmerged into plan base"); git(w.repo, "add", "replacement"); git(w.repo, "commit", "-m", "replacement");
    const replacement = git(w.repo, "rev-parse", "HEAD");
    expect(spawnSync("git", ["merge-base", "--is-ancestor", replacement, base], { cwd: w.repo, env }).status).toBe(1);
    const real = defaultSeams(); let moved = false; const calls: string[][] = [];
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") calls.push([...args]);
      const result = real.run(command, args, options);
      if (!moved && command === "git" && args[0] === "show-ref" && args.includes("--hash") && args.includes(local.ref)) {
        moved = true; git(w.repo, "update-ref", local.ref, replacement);
      }
      return result;
    } };
    const result = await run(w, [local], ["--run"], seams);
    expect(moved).toBe(true); expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
    expect(calls.some((a) => a[0] === "fetch" || a[0] === "merge-base")).toBe(false);
    expect(git(w.repo, "rev-parse", local.ref)).toBe(replacement);
  });
  it("preserves a two-remote branch's exact routing and prevents unforced recreation after refusal", async () => {
    const w = world(); const upstream = join(w.root, "upstream.git"); git(w.root, "init", "--bare", upstream);
    git(w.repo, "remote", "add", "upstream", upstream); git(w.repo, "push", "upstream", "topic");
    git(w.repo, "branch", "--set-upstream-to=upstream/topic", "topic");
    git(w.repo, "config", "branch.topic.description", "retained authority");
    const config = readFileSync(join(w.repo, ".git", "config"), "utf8"); const tip = git(w.repo, "rev-parse", local.ref);
    for (const flags of [[], ["--run"]]) {
      const result = await run(w, [local], flags);
      expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/configuration retained/);
      expect(git(w.repo, "rev-parse", local.ref)).toBe(tip);
      expect(readFileSync(join(w.repo, ".git", "config"), "utf8")).toBe(config);
    }
    expect(spawnSync("git", ["branch", "topic", "main"], { cwd: w.repo, env }).status).not.toBe(0);
    // No deleted/recreated identity inherits leftover settings: the original
    // branch and its legitimate routing remain together, byte-for-byte.
    git(w.repo, "switch", "topic"); const out: string[] = [];
    const code = await runFamily(wcCommand, ["wc", "publish", "--dry-run", "--json"], w.repo, false, { out: (s) => void out.push(s), err: () => {} }, defaultSeams());
    expect(code).toBe(0); expect(JSON.parse(out.join("\n"))).toMatchObject({ remote: "upstream", destination: "topic", pushed: false });
  });
  it.each(["add", "no-checkout", "switch"])("retains a branch activated after the final registration read by %s", async (variant) => {
    const w = world(); if (variant === "switch") git(w.repo, "worktree", "add", "--detach", w.tree, "main");
    const real = defaultSeams(); let reads = 0; let activated = false; const writes: string[][] = [];
    const seams: Seams = { ...real, run: (command, args, options) => {
      const result = real.run(command, args, options);
      if (command === "git" && args[0] === "update-ref") writes.push([...args]);
      if (command === "git" && args[0] === "worktree" && args[1] === "list" && ++reads === 2) {
        if (variant === "switch") git(w.tree, "switch", "topic");
        else git(w.repo, "worktree", "add", ...(variant === "no-checkout" ? ["--no-checkout"] : []), w.tree, "topic");
        activated = true;
      }
      return result;
    } };
    const result = await run(w, [local], ["--run"], seams);
    expect(activated).toBe(true); expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
    expect(writes).toEqual([]); expect(git(w.tree, "rev-parse", "HEAD")).toBe(git(w.repo, "rev-parse", local.ref));
  });
  it("preserves 4096 late ignored bytes after the clean observation, without destructive Git calls", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic");
    writeFileSync(join(w.repo, ".git", "info", "exclude"), "late-ignored\n");
    const real = defaultSeams(); const destructive: string[][] = []; let wrote = false;
    const seams: Seams = { ...real, run: (command, args, options) => {
      const result = real.run(command, args, options);
      if (command === "git" && args[0] === "status" && options?.cwd !== undefined && realpathSync.native(options.cwd) === realpathSync.native(w.tree)) {
        expect(result.stdout).toBe(""); writeFileSync(join(w.tree, "late-ignored"), Buffer.alloc(4096, 65)); wrote = true;
      }
      if (command === "git" && (args[0] === "update-ref" || args[0] === "worktree" && args[1] === "remove")) destructive.push([...args]);
      return result;
    } };
    const result = await run(w, [{ kind: "worktree", path: w.tree, base }], ["--run"], seams);
    expect(wrote).toBe(true); expect(result.code).toBe(2); expect(result.report?.items[0]).toMatchObject({ status: "refused", measuredBytes: null, freedBytes: 0 });
    expect(result.report?.items[0]?.message).toMatch(/writer-quiescence/); expect(destructive).toEqual([]);
    expect(readFileSync(join(w.tree, "late-ignored"))).toEqual(Buffer.alloc(4096, 65));
    expect(git(w.tree, "rev-parse", "HEAD")).toBe(git(w.repo, "rev-parse", "topic"));
  });
  it("reverses a nonidentity fetch refspec instead of deriving its source from the tracking name", async () => {
    const w = world(); const tip = git(w.repo, "rev-parse", "topic");
    git(w.remote, "update-ref", "refs/heads/source", tip);
    git(w.repo, "config", "--replace-all", "remote.origin.fetch", "+refs/heads/source:refs/remotes/origin/topic");
    git(w.repo, "config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    // The nonidentity mapping still reverses offline; an unmappable one would
    // refuse with "exactly one source" instead (the cases below).
    const live = await run(w, [tracking], ["--run"]);
    expect(live.code).toBe(2); expect(live.report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    expect(git(w.repo, "rev-parse", tracking.ref)).toBe(tip);
    git(w.remote, "update-ref", "-d", "refs/heads/source");
    expect((await run(w, [tracking], ["--run"])).report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    expect(git(w.repo, "rev-parse", tracking.ref)).toBe(tip);
    expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(tip);
  });
  it("uses the explicitly named remote under a custom destination namespace with an unrelated same-name remote", async () => {
    const w = world(); const unrelated = join(w.root, "cache.git"); git(w.root, "init", "--bare", unrelated);
    git(w.repo, "remote", "add", "cache", unrelated);
    git(w.repo, "config", "--replace-all", "remote.origin.fetch", "+refs/heads/*:refs/remotes/cache/*");
    git(w.repo, "config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    const ref = "refs/remotes/cache/topic"; const tip = git(w.repo, "rev-parse", "topic"); git(w.repo, "update-ref", ref, tip);
    const item = { ...tracking, ref };
    expect((await run(w, [item], ["--run"])).code).toBe(2);
    expect(git(w.repo, "rev-parse", ref)).toBe(tip);
    git(w.remote, "update-ref", "-d", "refs/heads/topic");
    expect((await run(w, [item], ["--run"])).report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    expect(git(w.repo, "rev-parse", ref)).toBe(tip);
    expect(git(unrelated, "for-each-ref")).toBe("");
  });
  it.each(["ambiguous", "negative-exact", "negative-wildcard", "unmapped"])("retains a tracking ref with %s fetch authority", async (mode) => {
    const w = world(); const tip = git(w.repo, "rev-parse", tracking.ref);
    if (mode === "ambiguous") git(w.repo, "config", "--add", "remote.origin.fetch", "+refs/heads/source:refs/remotes/origin/topic");
    if (mode === "negative-exact") git(w.repo, "config", "--add", "remote.origin.fetch", "^refs/heads/topic");
    if (mode === "negative-wildcard") git(w.repo, "config", "--add", "remote.origin.fetch", "^refs/heads/top*");
    if (mode === "unmapped") git(w.repo, "config", "--replace-all", "remote.origin.fetch", "+refs/heads/*:refs/remotes/cache/*");
    git(w.repo, "config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    const result = await run(w, [tracking], ["--run"]);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
    expect(result.report?.items[0]?.message).toMatch(/exactly one source|negative fetch refspec/);
    expect(git(w.repo, "rev-parse", tracking.ref)).toBe(tip);
  });
  it.each([false, true])("previews ordered remote removals by exact endpoint, split push/fetch=%s", async (split) => {
    const w = world(); const pushRemote = join(w.root, "push.git");
    if (split) { git(w.root, "init", "--bare", pushRemote); git(w.repo, "push", pushRemote, "topic"); git(w.repo, "remote", "set-url", "--push", "origin", pushRemote); }
    else git(w.repo, "remote", "add", "alias", w.remote);
    // A different remote NAME can still mean the very same endpoint.
    const trackingItem = split ? tracking : { ...tracking, remote: "alias", ref: "refs/remotes/alias/topic" };
    if (!split) git(w.repo, "update-ref", trackingItem.ref, git(w.repo, "rev-parse", "topic"));
    const preview = await run(w, [remoteItem, trackingItem]);
    const actual = await run(w, [remoteItem, trackingItem], ["--run"]);
    expect(preview.report?.items.map((i) => i.status)).toEqual(["would-remove", "refused"]);
    expect(actual.report?.items.map((i) => i.status)).toEqual(preview.report?.items.map((i) => i.status === "would-remove" ? "removed" : i.status));
    expect(actual.code).toBe(2);
    expect(git(w.repo, "show-ref", trackingItem.ref)).toContain(trackingItem.ref);
    if (split) expect(git(w.repo, "rev-parse", tracking.ref)).toBe(git(w.remote, "rev-parse", "refs/heads/topic"));
  });
  it("rejects duplicate destructive identities whole-plan, including aliases, in preview and execution", async () => {
    const w = world(); git(w.repo, "branch", "keep"); git(w.repo, "worktree", "add", w.tree, "topic"); git(w.repo, "remote", "add", "alias", w.remote);
    const worktree = { kind: "worktree", path: w.tree, base };
    const keep = { ...local, ref: "refs/heads/keep" };
    for (const duplicates of [[local, local], [tracking, { ...tracking, remote: "alias" }], [remoteItem, { ...remoteItem, remote: "alias" }], [worktree, { ...worktree, path: join(w.tree, ".") }]]) {
      for (const flags of [[], ["--run"]]) {
        const result = await run(w, [keep, ...duplicates], flags);
        expect(result.code).toBe(2); expect(result.report).toBeNull(); expect(result.err).toContain("duplicate destructive target");
        expect(git(w.repo, "branch", "--list", "keep")).toContain("keep");
        expect(existsSync(w.tree)).toBe(true); expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(git(w.repo, "rev-parse", "topic"));
      }
    }
  });
  it("records supported remote failures per item and continues without claiming uncertain bytes", async () => {
    const w = world(); git(w.repo, "branch", "keep", "topic"); git(w.repo, "push", "origin", "keep");
    const real = defaultSeams(); const seams: Seams = { ...real, run: (command, args, options) => command === "git" && args[0] === "push" ? { code: 1, stdout: "", stderr: "refused", spawnFailed: false } : real.run(command, args, options) };
    const result = await run(w, [remoteItem, { ...remoteItem, ref: "refs/heads/keep" }], ["--run"], seams);
    expect(result.code).toBe(1); expect(result.report?.items.map((i) => i.status)).toEqual(["failed", "failed"]); expect(result.report?.freedBytes).toBeNull();
  });
  it.skipIf(process.platform === "win32")("reads host links without following or removing them, and refuses symlink worktree roots", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic"); const link = join(w.root, "host-link"); symlinkSync(w.tree, link);
    const result = await run(w, [{ kind: "host-link", path: link }], ["--run"]); expect(result.code).toBe(0); expect(result.report?.items[0]?.linkTarget).toBe(w.tree); expect(existsSync(link)).toBe(true); expect(result.report?.freedBytes).toBe(0);
    expect((await run(w, [{ kind: "worktree", path: link, base }], ["--run"])).code).toBe(2); expect(existsSync(w.tree)).toBe(true);
  });
  it("plan validation does not silently accept nulls or empty fields", () => {
    for (const value of [[null], [{ kind: "worktree", path: "", base }], [{ kind: "host-link", path: "a\nb" }]]) expect(() => parsePrunePlan(value)).toThrow();
  });
  it("literalizes a relative push path that collides with a configured remote name", async () => {
    const w = world(); const intended = join(w.repo, "target"); const other = join(w.root, "other.git");
    for (const endpoint of [intended, other]) { git(w.root, "init", "--bare", endpoint); git(w.repo, "push", endpoint, "topic"); }
    git(w.repo, "remote", "add", "target", other); git(w.repo, "fetch", "target");
    git(w.repo, "remote", "set-url", "--push", "origin", "target");
    const before = git(w.repo, "show-ref", "refs/remotes/target/topic");
    expect((await run(w, [remoteItem])).report?.items[0]?.status).toBe("would-remove");
    const result = await run(w, [remoteItem], ["--run"]);
    expect(result.code).toBe(0);
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(w.repo, "show-ref", "refs/remotes/target/topic")).toBe(before);
    expect(git(intended, "for-each-ref", "refs/heads/topic")).toBe("");
  });
  it("resolves a chained rewrite once and never redirects the leased push a second time", async () => {
    const w = world(); const intended = join(w.root, "intended.git"); const other = join(w.root, "other.git");
    for (const endpoint of [intended, other]) { git(w.root, "init", "--bare", endpoint); git(w.repo, "push", endpoint, "topic"); }
    const alias = "prune-test-alias";
    git(w.repo, "remote", "set-url", "--push", "origin", alias);
    git(w.repo, "config", `url.${intended}.insteadOf`, alias);
    git(w.repo, "config", `url.${other}.pushInsteadOf`, intended);
    const result = await run(w, [remoteItem], ["--run"]);
    expect(result.code).toBe(0);
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(intended, "for-each-ref", "refs/heads/topic")).toBe("");
  });
  it("retains the proved endpoint when a URL rewrite is added immediately before push", async () => {
    const w = world(); const other = join(w.root, "other.git");
    git(w.root, "init", "--bare", other); git(w.repo, "push", other, "topic");
    const real = defaultSeams(); let changed = false;
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git" && args[0] === "push") {
        git(w.repo, "config", `url.${other}.insteadOf`, w.remote); changed = true;
      }
      return real.run(command, args, options);
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(changed).toBe(true); expect(result.code).toBe(0);
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(w.remote, "for-each-ref", "refs/heads/topic")).toBe("");
  });
  it.each([false, true])("refuses tracking deletion even when its fetch authority changes after validation, run=%s", async (execute) => {
    // R2-2: the row is validated offline and never contacts its remote; a remap
    // racing that validation still leaves the tracking ref untouched.
    const w = world(); git(w.repo, "push", w.remote, "topic:live"); git(w.remote, "update-ref", "-d", "refs/heads/topic");
    const tip = git(w.repo, "rev-parse", tracking.ref); const real = defaultSeams(); let changed = false; const writes: string[][] = []; const remote: string[][] = [];
    const seams: Seams = { ...real, run: (command, args, options) => {
      const result = real.run(command, args, options);
      if (!changed && command === "git" && args[0] === "config" && args.includes("--null")) {
        git(w.repo, "config", "--replace-all", "remote.origin.fetch", "+refs/heads/live:refs/remotes/origin/topic"); changed = true;
      }
      if (command === "git" && args[0] === "update-ref") writes.push([...args]);
      if (command === "git" && (args[0] === "fetch" || (args[0] === "ls-remote" && !args.includes("--get-url")))) remote.push([...args]);
      return result;
    } };
    const result = await run(w, [tracking], execute ? ["--run"] : [], seams);
    expect(changed).toBe(true); expect(result.code).toBe(2); expect(remote).toEqual([]);
    expect(result.report?.items[0]?.status).toBe("refused"); expect(result.report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    expect(writes).toEqual([]); expect(git(w.repo, "rev-parse", tracking.ref)).toBe(tip);
  });

  it("freezes inherited include/rewrite/auth configuration in memory without copying secrets into scratch files", async () => {
    const w = world(); const intended = join(w.root, "intended.git"); const other = join(w.root, "other.git");
    for (const endpoint of [intended, other]) { git(w.root, "init", "--bare", endpoint); git(w.repo, "push", endpoint, "topic"); }
    const global = join(w.root, "fixture-global"); const included = join(w.root, "fixture-include");
    // Let Git serialize native path escaping (Windows backslashes are not
    // valid unescaped config text). These are disposable explicit files only.
    git(w.root, "config", "--file", global, "include.path", included);
    git(w.root, "config", "--file", included, `url.${intended}.insteadOf`, "fixture-alias");
    git(w.root, "config", "--file", included, "http.extraHeader", "X-Fixture: private-test-value");
    git(w.repo, "remote", "set-url", "--push", "origin", "fixture-alias");
    const real = defaultSeams(); let observed = false; let pushed = false;
    const captured: { entries: (string | undefined)[][]; config: string }[] = [];
    const seams: Seams = { ...real, env: { ...real.env, GIT_CONFIG_GLOBAL: global }, run: (command, args, options) => {
      if (command === "git" && args[0] === "ls-remote" && args.includes("--heads")) {
        observed = true;
        writeFileSync(included, "");
        git(w.root, "config", "--file", included, `url.${other}.insteadOf`, intended);
      }
      if (command === "git" && (args[0] === "push" || args[0] === "ls-remote" && args.includes("--heads"))) {
        const entries = Number(options?.env?.["GIT_CONFIG_COUNT"] ?? 0);
        const values = Array.from({ length: entries }, (_, n) => [options?.env?.[`GIT_CONFIG_KEY_${n}`], options?.env?.[`GIT_CONFIG_VALUE_${n}`]]);
        expect(args.join(" ")).not.toContain("private-test-value");
        captured.push({ entries: values, config: readFileSync(join(options!.cwd!, "config"), "utf8") });
        if (args[0] === "push") pushed = true;
      }
      return real.run(command, args, options);
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.report?.items[0]?.message).toBe("only the named merged ref; no object GC");
    expect(observed && pushed).toBe(true); expect(result.code).toBe(0);
    for (const call of captured) {
      expect(call.entries).toContainEqual(["http.extraheader", "X-Fixture: private-test-value"]);
      expect(call.entries.some(([key]) => /^(url|remote|include)\./i.test(key ?? ""))).toBe(false);
      expect(call.config).not.toContain("private-test-value");
    }
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(intended, "for-each-ref", "refs/heads/topic")).toBe("");
  });

  it.each(["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"])("does not let inherited %s redirect source or transport authority", async (name) => {
    const w = world(); const other = join(w.root, "other.git");
    git(w.root, "init", "--bare", other); git(w.repo, "push", other, "topic");
    const real = defaultSeams(); const seams: Seams = { ...real, env: { ...real.env,
      [name]: name === "GIT_CONFIG_PARAMETERS" ? `'url.${other}.insteadOf'='${w.remote}'` : name === "GIT_CONFIG_COUNT" ? "1" : other,
      GIT_CONFIG_KEY_0: `url.${other}.insteadOf`, GIT_CONFIG_VALUE_0: w.remote,
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.code).toBe(0);
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(w.remote, "for-each-ref", "refs/heads/topic")).toBe("");
  });

  it.each(["https://fixture-private-value@host.invalid/repo", "ssh://fixture:fixture-private-value@host.invalid/repo"])("refuses embedded URL credentials without exposing them to subprocess argv: %s", async (url) => {
    const w = world(); git(w.repo, "remote", "set-url", "--push", "origin", url);
    const real = defaultSeams(); const argsSeen: string[][] = [];
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") argsSeen.push([...args]);
      return real.run(command, args, options);
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/embedded URL credentials/);
    expect(argsSeen.flat().join(" ")).not.toContain("fixture-private-value");
    expect(argsSeen.some((args) => args[0] === "push")).toBe(false);
  });

  it.each(["trailing-space", "leading-space", "rewritten-space"])("preserves exact endpoint bytes for %s rather than deleting a whitespace-trimmed peer", async (variant) => {
    const w = world(); const intended = variant === "leading-space" ? join(w.repo, " leading.git") : join(w.root, "trailing ");
    const other = variant === "leading-space" ? join(w.repo, "leading.git") : join(w.root, "trailing");
    const windowsUnsupported = process.platform === "win32" && variant !== "leading-space";
    if (windowsUnsupported) {
      const capability = spawnSync("git", ["init", "--bare", intended], { cwd: w.root, env, encoding: "utf8" });
      expect(capability.status).not.toBe(0); expect(capability.stderr).toMatch(/invalid argument/i); expect(existsSync(intended)).toBe(false);
    }
    for (const endpoint of windowsUnsupported ? [other] : [intended, other]) { git(w.root, "init", "--bare", endpoint); git(w.repo, "push", endpoint, "topic"); }
    const raw = variant === "leading-space" ? " leading.git" : variant === "rewritten-space" ? "fixture-alias" : intended;
    git(w.repo, "remote", "set-url", "--push", "origin", raw);
    if (variant === "rewritten-space") git(w.repo, "config", `url.${intended}.insteadOf`, raw);
    const remoteCalls: string[][] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git" && (args[0] === "push" || args[0] === "ls-remote" && args.includes("--heads"))) remoteCalls.push([...args]);
      return real.run(command, args, options);
    } };
    const preview = await run(w, [remoteItem], [], seams);
    const result = await run(w, [remoteItem], ["--run"], seams);
    if (windowsUnsupported) {
      expect(preview.code).toBe(2); expect(result.code).toBe(2);
      expect(preview.report?.items[0]?.message).toMatch(/path normalization/); expect(remoteCalls).toEqual([]);
    } else {
      expect(preview.code).toBe(0); expect(preview.report?.items[0]?.status).toBe("would-remove"); expect(result.code).toBe(0);
      expect(git(intended, "for-each-ref", "refs/heads/topic")).toBe("");
    }
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
  });
  it.each(["raw-LF", "raw-CR", "rewrite-encoded-LF", "encoded-LF"])("refuses record-ambiguous endpoint bytes before remote observation: %s", async (variant) => {
    const w = world(); const bad = w.remote + (variant === "raw-CR" ? "\r" : "\n");
    const raw = variant === "rewrite-encoded-LF" ? "fixture-alias" : variant === "encoded-LF" ? `${pathToFileURL(w.remote).href}%0A` : bad;
    git(w.repo, "remote", "set-url", "--push", "origin", raw);
    if (variant === "rewrite-encoded-LF") git(w.repo, "config", `url.${pathToFileURL(w.remote).href}%0A.insteadOf`, raw);
    const real = defaultSeams(); const remoteCalls: string[][] = [];
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git" && (args[0] === "push" || args[0] === "ls-remote" && args.includes("--heads"))) remoteCalls.push([...args]);
      return real.run(command, args, options);
    } };
    for (const flags of [[], ["--run"]]) {
      const result = await run(w, [remoteItem], flags, seams);
      expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/endpoint.*record|record.*endpoint/);
      expect(remoteCalls).toEqual([]); expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
    }
  });

  it("removes only a Windows Git output terminator while retaining a portable leading-space pathname", async () => {
    const w = world(); const intended = join(w.repo, " leading.git"); const other = join(w.repo, "leading.git");
    for (const endpoint of [intended, other]) { git(w.root, "init", "--bare", endpoint); git(w.repo, "push", endpoint, "topic"); }
    git(w.repo, "remote", "set-url", "--push", "origin", " leading.git");
    const real = defaultSeams(); const seams: Seams = { ...real, platform: "win32", run: (command, args, options) => {
      const result = real.run(command, args, options);
      if (command !== "git" || !args.includes("--get-url")) return result;
      expect(result.stdout.endsWith("\n")).toBe(true);
      const payload = result.stdout.endsWith("\r\n") ? result.stdout.slice(0, -2) : result.stdout.slice(0, -1);
      const text = payload + "\r\n";
      return { ...result, stdout: text, stdoutBytes: new TextEncoder().encode(text) };
    } };
    const result = await run(w, [remoteItem], ["--run"], seams); expect(result.code).toBe(0);
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(intended, "for-each-ref", "refs/heads/topic")).toBe("");
  });

  it.each([false, true])("preserves a leading BOM in a relative endpoint pathname, rewritten=%s", async (rewrite) => {
    const w = world(); const name = "\uFEFFbom.git";
    const intended = join(w.repo, name); const other = join(w.repo, "bom.git");
    for (const endpoint of [intended, other]) { git(w.root, "init", "--bare", endpoint); git(w.repo, "push", endpoint, "topic"); }
    const raw = rewrite ? "fixture-alias" : name;
    git(w.repo, "remote", "set-url", "--push", "origin", raw);
    if (rewrite) git(w.repo, "config", `url.${name}.insteadOf`, raw);
    const preview = await run(w, [remoteItem]); expect(preview.code).toBe(0); expect(preview.report?.items[0]?.status).toBe("would-remove");
    const result = await run(w, [remoteItem], ["--run"]); expect(result.code).toBe(0);
    expect(git(other, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(intended, "for-each-ref", "refs/heads/topic")).toBe("");
  });

});

it("refuses an empty-plan invocation's ignored passthrough before cleanup", REAL_PROCESS_SUITE_OPTIONS, async () => {
  const w = world(); const before = git(w.repo, "show-ref");
  const result = await run(w, [], ["--", "unexpected"]);
  expect(result.code).toBe(2); expect(result.report).toBeNull();
  expect(result.err).toContain('"unexpected"');
  expect(git(w.repo, "show-ref")).toBe(before);
});

describe("prune immutable freshly fetched base proof (#409)",REAL_PROCESS_SUITE_OPTIONS,()=>{
  it("uses the fetched remote base even when local trunk and tracking base are behind",async()=>{
    const w=world();const old=git(w.repo,"rev-parse",base);git(w.repo,"switch","topic");writeFileSync(join(w.repo,"new.txt"),"merged remotely\n");git(w.repo,"add","new.txt");git(w.repo,"commit","-m","new topic");const merged=git(w.repo,"rev-parse","HEAD");git(w.repo,"push","origin","topic");git(w.repo,"switch","main");const head=ahead(w.remote,merged);git(w.remote,"update-ref","refs/heads/main",head);
    const result=await run(w,[remoteItem],["--run"]);expect(result.code,result.err).toBe(0);expect(result.report?.items[0]).toMatchObject({status:"removed",baseProof:{ref:base,remote:"origin",source:"refs/heads/main",commit:head}});expect(git(w.repo,"rev-parse","refs/heads/main")).toBe(old);expect(git(w.repo,"rev-parse",base)).toBe(old);expect(git(w.remote,"for-each-ref","refs/heads/topic")).toBe("");
  });
  it("a stale tracking base cannot hide that the fetched remote base excludes the topic",async()=>{
    const w=world();const old=git(w.repo,"rev-parse","HEAD");git(w.repo,"switch","topic");writeFileSync(join(w.repo,"new.txt"),"unmerged now\n");git(w.repo,"add","new.txt");git(w.repo,"commit","-m","new topic");const tip=git(w.repo,"rev-parse","HEAD");git(w.repo,"push","origin","topic");git(w.repo,"switch","main");git(w.repo,"update-ref",base,tip);git(w.remote,"update-ref","refs/heads/main",old);
    const result=await run(w,[remoteItem],["--run"]);expect(result.code).toBe(2);expect(result.report?.items[0]).toMatchObject({status:"refused",message:expect.stringContaining("not merged into freshly fetched")});expect(git(w.remote,"rev-parse","refs/heads/topic")).toBe(tip);
  });
  it("rejects a local-only base at plan parse, before any Git work (#632 review N3)",async()=>{
    const w=world();const calls:string[][]=[];const real=defaultSeams();const seams:Seams={...real,run:(command,args,options)=>{if(command==="git")calls.push([...args]);return real.run(command,args,options);}};
    for(const item of [{...remoteItem,base:"refs/heads/main"},{...local,base:"main"},{kind:"worktree",path:w.repo,base:"refs/tags/v1"}]){
      const result=await run(w,[item],["--run"],seams);expect(result.code).toBe(2);expect(result.report).toBeNull();expect(result.err).toContain("must be refs/remotes/<remote>/<branch>");
    }
    expect(calls).toEqual([]);expect(git(w.remote,"show-ref","refs/heads/topic")).toContain("topic");
    expect(()=>parsePrunePlan([{...remoteItem,base:"refs/heads/main"}])).toThrow(/\[0\] base 'refs\/heads\/main' must be refs\/remotes/);
  });
});

it("the fetched base proof follows its frozen nonidentity fetch mapping",REAL_PROCESS_SUITE_OPTIONS,async()=>{
  const w=world();git(w.repo,"switch","topic");writeFileSync(join(w.repo,"new.txt"),"merged to another source\n");git(w.repo,"add","new.txt");git(w.repo,"commit","-m","topic");const tip=git(w.repo,"rev-parse","HEAD");git(w.repo,"push","origin","topic");git(w.repo,"switch","main");const accepted=ahead(w.remote,tip);git(w.remote,"update-ref","refs/heads/accepted-base",accepted);git(w.repo,"config","--unset-all","remote.origin.fetch");git(w.repo,"config","--add","remote.origin.fetch","+refs/heads/accepted-base:refs/remotes/origin/main");const result=await run(w,[remoteItem],["--run"]);expect(result.code,result.err).toBe(0);expect(result.report?.items[0]?.baseProof).toMatchObject({ref:base,source:"refs/heads/accepted-base",commit:accepted});
});


describe("prune whole-plan fetched authority protection (#632 review)", REAL_PROCESS_SUITE_OPTIONS, () => {
  it.each(["same-remote", "cross-remote", "file-url-alias", "worktree-alias", "git-dir-alias", "earlier-target"])("retains every row before fetch or deletion for %s overlap", async (mode) => {
    const w = world();
    git(w.repo, "branch", "keep"); git(w.repo, "push", "origin", "keep");
    const alias = mode === "same-remote" ? "origin" : "authority";
    let aliasEndpoint = mode === "file-url-alias" ? pathToFileURL(w.remote).href : w.remote;
    if (mode === "worktree-alias") {
      // An attached checkout and its bare common repository have different
      // realpaths but expose the same branches to Git transport.
      git(w.remote, "worktree", "add", w.tree, "topic");
      aliasEndpoint = w.tree;
    } else if (mode === "git-dir-alias") {
      // The caller checkout and .git directory likewise share one identity.
      git(w.repo, "remote", "set-url", "--push", "origin", w.repo);
      aliasEndpoint = join(w.repo, ".git");
    }
    if (alias !== "origin") git(w.repo, "remote", "add", alias, aliasEndpoint);
    const source = mode === "earlier-target" ? "keep" : "topic";
    const mappedBase = `refs/remotes/${alias}/accepted`;
    git(w.repo, "config", "--replace-all", `remote.${alias}.fetch`, `+refs/heads/${source}:${mappedBase}`);
    const plan = mode === "earlier-target"
      ? [{ ...remoteItem, ref: "refs/heads/keep" }, { ...remoteItem, base: mappedBase }]
      : [{ ...remoteItem, base: mappedBase }];
    const beforeRemote = git(w.remote, "show-ref");
    const beforeLocal = git(w.repo, "show-ref");
    const beforeConfig = readFileSync(join(w.repo, ".git", "config"), "utf8");
    for (const flags of [[], ["--run"]]) {
      const calls: string[][] = [];
      const real = defaultSeams();
      const seams: Seams = { ...real, run: (command, args, options) => {
        if (command === "git") calls.push([...args]);
        return real.run(command, args, options);
      } };
      const result = await run(w, plan, flags, seams);
      expect(result.code, result.err).toBe(2);
      expect(result.report?.items).toHaveLength(plan.length);
      expect(result.report?.items.every((item) => item.status === "refused" && item.message.includes("overlaps a planned push"))).toBe(true);
      expect(calls.filter((args) => ["fetch", "push", "update-ref"].includes(args[0] ?? ""))).toEqual([]);
      expect(git(w.remote, "show-ref")).toBe(beforeRemote);
      expect(git(w.repo, "show-ref")).toBe(beforeLocal);
      expect(readFileSync(join(w.repo, ".git", "config"), "utf8")).toBe(beforeConfig);
    }
  });

  it("refuses same-source network authorities whose distinctness cannot be proved without contacting them", async () => {
    const w = world();
    git(w.repo, "remote", "set-url", "--push", "origin", "ssh://git@example.invalid/project.git");
    git(w.repo, "remote", "add", "authority", "https://example.invalid/project.git");
    git(w.repo, "config", "--replace-all", "remote.authority.fetch", "+refs/heads/topic:refs/remotes/authority/accepted");
    const calls: string[][] = [];
    const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") {
        calls.push([...args]);
        if (args[0] === "fetch" || args[0] === "push" || args[0] === "ls-remote" && !args.includes("--get-url")) {
          throw new Error("network access must not precede authority separation refusal");
        }
      }
      return real.run(command, args, options);
    } };
    const result = await run(w, [{ ...remoteItem, base: "refs/remotes/authority/accepted" }], ["--run"], seams);
    expect(result.code, result.err).toBe(2);
    expect(result.report?.items[0]?.message).toContain("same-source-ref network authority separation is unsupported");
    expect(calls.some((args) => args[0] === "fetch" || args[0] === "push")).toBe(false);
    expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
  });

  it("requests blob filtering while retaining full commit ancestry and caller refs", async () => {
    const w = world();
    git(w.remote, "config", "uploadpack.allowFilter", "true");
    git(w.repo, "switch", "topic");
    writeFileSync(join(w.repo, "history.txt"), "complete ancestry needed\n");
    git(w.repo, "add", "history.txt"); git(w.repo, "commit", "-m", "topic descendant");
    const tip = git(w.repo, "rev-parse", "HEAD");
    git(w.repo, "push", "origin", "topic"); git(w.repo, "switch", "main");
    const head = ahead(w.remote, tip); git(w.remote, "update-ref", "refs/heads/main", head);
    const beforeLocal = git(w.repo, "show-ref");
    const calls: string[][] = [];
    const fetchFailures: string[] = [];
    let fetchEnvironment: Readonly<Record<string, string | undefined>> | undefined;
    const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") calls.push([...args]);
      const result = real.run(command, args, options);
      // This fixture uses only disposable, credential-free local paths. Keep
      // production transport stderr redaction while exposing fixture failures.
      if (command === "git" && args[0] === "fetch") {
        fetchEnvironment = options?.env;
        if (result.code !== 0) fetchFailures.push(result.stderr);
      }
      return result;
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.code, `${result.err} ${JSON.stringify(result.report)} ${fetchFailures.join("\n")}`).toBe(0);
    expect(result.report?.items[0]).toMatchObject({ status: "removed", baseProof: { commit: head } });
    const fetches = calls.filter((args) => args[0] === "fetch");
    expect(fetches).toHaveLength(1);
    expect(fetches[0]).toContain("--filter=blob:none");
    expect(fetches[0]).toContain("nen-prune-base");
    const injected = Object.fromEntries(Array.from({ length: Number(fetchEnvironment?.["GIT_CONFIG_COUNT"] ?? 0) }, (_, index) =>
      [fetchEnvironment?.[`GIT_CONFIG_KEY_${index}`], fetchEnvironment?.[`GIT_CONFIG_VALUE_${index}`]]));
    expect(injected).toMatchObject({ "remote.nen-prune-base.url": w.remote, "remote.nen-prune-base.promisor": "true" });
    expect(injected["remote.nen-prune-base.fetch"]).toBeUndefined();
    expect(fetches[0]?.some((arg) => /^--(?:depth|shallow|deepen)/.test(arg))).toBe(false);
    expect(git(w.repo, "show-ref")).toBe(beforeLocal);
  });
});


it("private promisor name never inherits caller routing and rebinds successive base endpoints", REAL_PROCESS_SUITE_OPTIONS, async () => {
  const w = world();
  const second = join(w.root, "second.git"); const poison = join(w.root, "poison.git");
  git(w.root, "init", "--bare", second); git(w.root, "init", "--bare", poison);
  git(w.repo, "remote", "add", "second", second);
  git(w.repo, "remote", "add", "nen-prune-base", poison);
  git(w.repo, "config", "--add", "remote.nen-prune-base.fetch", "+refs/heads/*:refs/remotes/unlisted/*");
  git(w.repo, "config", `url.${poison}.insteadOf`, "nen-prune-base");
  git(w.remote, "config", "uploadpack.allowFilter", "true");
  git(second, "config", "uploadpack.allowFilter", "true");
  git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "second-only.txt"), "only second remote base\n");
  git(w.repo, "add", "second-only.txt"); git(w.repo, "commit", "-m", "second remote descendant");
  const secondTip = git(w.repo, "rev-parse", "HEAD");
  git(w.repo, "push", "second", "HEAD:refs/heads/main", "HEAD:refs/heads/keep");
  const secondBase = ahead(second, secondTip); git(second, "update-ref", "refs/heads/main", secondBase);
  git(w.repo, "switch", "main");
  const beforeLocal = git(w.repo, "show-ref");
  const beforeConfig = readFileSync(join(w.repo, ".git", "config"), "utf8");
  const fetchHead = join(w.repo, ".git", "FETCH_HEAD");
  const beforeFetchHead = existsSync(fetchHead) ? readFileSync(fetchHead) : null;
  const real = defaultSeams(); const fetchUrls: string[] = [];
  const seams: Seams = { ...real, run: (command, args, options) => {
    if (command === "git" && args[0] === "fetch") {
      const entries = Object.fromEntries(Array.from({ length: Number(options?.env?.["GIT_CONFIG_COUNT"] ?? 0) }, (_, index) =>
        [options?.env?.[`GIT_CONFIG_KEY_${index}`], options?.env?.[`GIT_CONFIG_VALUE_${index}`]]));
      fetchUrls.push(String(entries["remote.nen-prune-base.url"]));
      expect(entries["remote.nen-prune-base.fetch"]).toBeUndefined();
      expect(Object.keys(entries).some((key) => key.startsWith("url."))).toBe(false);
      expect(options?.env?.["GIT_NO_LAZY_FETCH"]).toBe("1");
    }
    return real.run(command, args, options);
  } };
  const result = await run(w, [remoteItem, { ...remoteItem, remote: "second", ref: "refs/heads/keep", base: "refs/remotes/second/main" }], ["--run"], seams);
  expect(result.code, JSON.stringify(result.report)).toBe(0);
  expect(fetchUrls).toEqual([w.remote, second]);
  expect(result.report?.items.map((item) => item.status)).toEqual(["removed", "removed"]);
  expect(result.report?.items[1]?.baseProof?.commit).toBe(secondBase);
  expect(git(poison, "for-each-ref")).toBe("");
  expect(git(w.repo, "show-ref")).toBe(beforeLocal);
  expect(readFileSync(join(w.repo, ".git", "config"), "utf8")).toBe(beforeConfig);
  if (beforeFetchHead === null) expect(existsSync(fetchHead)).toBe(false);
  else expect(readFileSync(fetchHead)).toEqual(beforeFetchHead);
});

describe("prune base fetch boundaries (#632 review)", REAL_PROCESS_SUITE_OPTIONS, () => {
  it.each([
    { operation: "ls-remote", action: "inspect" },
    { operation: "fetch", action: "fetch" },
  ])("N2: a failed base $operation names the base and keeps caller refs unchanged", async ({ operation, action }) => {
    const w = world(); const before = git(w.repo, "show-ref"); const config = readFileSync(join(w.repo, ".git", "config"), "utf8");
    const calls: string[][] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") calls.push([...args]);
      // Match the base probe without failing the separate push-destination read.
      const isBaseProbe = args[0] === "ls-remote" && args[1] === "--symref";
      if (command === "git" && args[0] === operation && (operation === "fetch" || isBaseProbe)) {
        return { code: 128, stdout: "", stderr: "fatal: private transport diagnostic", spawnFailed: false };
      }
      return real.run(command, args, options);
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.code).toBe(1); expect(result.report?.items[0]?.status).toBe("failed");
    const message = result.report?.items[0]?.message;
    expect(message).toContain(`could not ${action} cleanup base '${base}' (refs/heads/main from remote 'origin')`);
    expect(message).toContain(`isolated git ${operation} failed (128)`);
    expect(message).not.toContain("private transport diagnostic");
    expect(result.report?.items[0]?.baseProof).toBeUndefined();
    if (operation === "ls-remote") expect(calls.some((a) => a[0] === "fetch")).toBe(false);
    expect(calls.some((a) => a[0] === "push")).toBe(false);
    expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
    expect(git(w.repo, "show-ref")).toBe(before); expect(readFileSync(join(w.repo, ".git", "config"), "utf8")).toBe(config);
  });
  it("N1: rows that cannot act never fetch, so an unreachable base still refuses them at exit 2", async () => {
    const w = world(); git(w.repo, "worktree", "add", w.tree, "topic"); git(w.repo, "branch", "spare");
    const calls: string[][] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") calls.push([...args]);
      if (command === "git" && args[0] === "fetch") return { code: 128, stdout: "", stderr: "fatal: unreachable", spawnFailed: false };
      return real.run(command, args, options);
    } };
    const result = await run(w, [{ kind: "worktree", path: w.tree, base }, { ...local, ref: "refs/heads/spare" }, tracking], ["--run"], seams);
    expect(result.code).toBe(2); expect(result.report?.items.map((i) => i.status)).toEqual(["refused", "refused", "refused"]);
    expect(calls.some((a) => a[0] === "fetch")).toBe(false);
  });
  it("R2-2: a remote-ref row whose remote is unreachable still refuses at exit 2 without contacting it", async () => {
    const w = world(); git(w.repo, "remote", "set-url", "origin", "https://127.0.0.1:9/unreachable.git");
    const calls: string[][] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => { if (command === "git") calls.push([...args]); return real.run(command, args, options); } };
    const result = await run(w, [tracking], [], seams);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
    expect(result.report?.items[0]?.message).toMatch(/fetch-authority serialization/);
    // Only the offline URL resolution (--get-url) may run; nothing reaches the remote.
    expect(calls.some((a) => a[0] === "fetch" || a[0] === "push" || (a[0] === "ls-remote" && !a.includes("--get-url")))).toBe(false);
  });
  it.each(["repo-v0", "repo-v1", "global-v0"])("C1: a caller protocol.version (%s) cannot hide a symbolic base that IS the deleted branch", async (mode) => {
    const w = world(); git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "new.txt"), "unmerged\n"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "unmerged");
    git(w.repo, "push", "origin", "topic"); git(w.repo, "switch", "main");
    const tip = git(w.remote, "rev-parse", "refs/heads/topic");
    git(w.remote, "symbolic-ref", "refs/heads/alias", "refs/heads/topic"); git(w.repo, "fetch", "origin");
    const real = defaultSeams(); let seams: Seams = real;
    if (mode === "global-v0") {
      const home = join(w.root, "home"); mkdirSync(home);
      writeFileSync(join(home, ".gitconfig"), "[protocol]\n\tversion = 0\n");
      seams = { ...real, env: { ...real.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") } };
    } else git(w.repo, "config", "protocol.version", mode === "repo-v0" ? "0" : "1");
    const result = await run(w, [{ ...remoteItem, base: "refs/remotes/origin/alias" }], ["--run"], seams);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
    expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(tip);
  });
  it("C1: a base whose fetched tip IS the deleted commit is refused as possible self-proof", async () => {
    // Any alias or symref to the deleted branch has exactly this shape on every
    // protocol. The cost: an --ff-only merge whose base has not moved is retained.
    const w = world(); const tip = git(w.repo, "rev-parse", "topic"); git(w.remote, "update-ref", "refs/heads/main", tip);
    for (const flags of [[], ["--run"]]) {
      const result = await run(w, [remoteItem], flags);
      expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/the very commit being deleted/);
    }
    expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(tip);
  });
  it.skipIf(process.platform === "win32")("D1: a stderr line that imitates the v2 greeting cannot stand in for the packet trace", async () => {
    // A v0-only SSH server whose transport also prints a fake "< version 2"
    // banner on stderr. Only the private trace file may prove v2.
    const w = world(); git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "new.txt"), "unmerged\n"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "unmerged");
    git(w.repo, "push", "origin", "topic"); git(w.repo, "switch", "main");
    const tip = git(w.remote, "rev-parse", "refs/heads/topic");
    git(w.remote, "symbolic-ref", "refs/heads/alias", "refs/heads/topic");
    const fakeSsh = join(w.root, "fake-ssh"); const real = realpathSync(w.remote);
    writeFileSync(fakeSsh, '#!/bin/sh\necho "packet:          git< version 2" >&2\necho "banner < version 2" >&2\nfor last; do :; done\nunset GIT_PROTOCOL\nexec sh -c "$last"\n', { mode: 0o755 });
    git(w.repo, "config", "core.sshCommand", fakeSsh); git(w.repo, "config", "ssh.variant", "ssh");
    git(w.repo, "remote", "set-url", "origin", `fixture-host:${real}`); git(w.repo, "fetch", "origin");
    const result = await run(w, [{ ...remoteItem, base: "refs/remotes/origin/alias" }], ["--run"]);
    expect(result.code, JSON.stringify(result.report)).toBe(2);
    expect(result.report?.items[0]?.message).toMatch(/did not answer in Git protocol v2/);
    expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(tip);
  });
  it("D1: the v2 proof reads only the FIRST received packet, in Git's trace format", () => {
    const v2 = "12:00:00.000001 pkt-line.c:85           packet:    ls-remote< version 2\n12:00:00.000002 pkt-line.c:85           packet:    ls-remote< ls-refs=unborn\n";
    expect(answeredV2(v2)).toBe(true);
    expect(answeredV2("12:00:00.000001 pkt-line.c:85           packet:          git< 1234abcd HEAD\\0caps\n12:00:00.000002 pkt-line.c:85           packet:          git< version 2\n")).toBe(false);
    expect(answeredV2("banner < version 2\n")).toBe(false);
    expect(answeredV2("")).toBe(false);
    expect(answeredV2("12:00:00.000001 pkt-line.c:85           packet:    upload-pack> version 2\n")).toBe(false);
  });
  it("accepts the smart HTTPS service envelope only when it precedes a v2 greeting", () => {
    const service = "10:36:32.944452 pkt-line.c:85           packet:          git< # service=git-upload-pack\n";
    const flush = "10:36:32.944588 pkt-line.c:85           packet:          git< 0000\n";
    const v2 = "10:36:32.944647 pkt-line.c:85           packet:          git< version 2\n";
    const v0 = "10:36:32.944647 pkt-line.c:85           packet:          git< 1234abcd HEAD\\0caps\n";

    expect(answeredV2(service + flush + v2, true)).toBe(true);
    expect(answeredV2(service + flush + v2)).toBe(false);
    expect(answeredV2(service + v2, true)).toBe(false);
    expect(answeredV2(service + flush + v0 + v2, true)).toBe(false);
    expect(answeredV2(service + flush + v2.replace("git<", "ls-remote<"), true)).toBe(false);
  });
  it("C1: fails closed when the base read cannot be proven to have used protocol v2", async () => {
    const w = world(); const calls: string[][] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => {
      if (command === "git") calls.push([...args]);
      const result = real.run(command, args, options);
      // Model a server that only answers v0: its private packet trace carries
      // no v2 greeting (D1: stderr is never read for the proof).
      const trace = options?.env?.["GIT_TRACE_PACKET"];
      if (command === "git" && args[0] === "ls-remote" && args.includes("--symref") && trace !== undefined && existsSync(trace)) writeFileSync(trace, readFileSync(trace, "utf8").replace(/< version 2/g, "< version 0"));
      return result;
    } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/did not answer in Git protocol v2/);
    expect(calls.some((a) => a[0] === "fetch" || a[0] === "push")).toBe(false);
    expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
  });
  it("R2-1: a base the server advertises as a symbolic ref to the deleted branch cannot prove it merged", async () => {
    const w = world(); git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "new.txt"), "unmerged\n"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "unmerged");
    git(w.repo, "push", "origin", "topic"); git(w.repo, "switch", "main");
    const tip = git(w.remote, "rev-parse", "refs/heads/topic");
    git(w.remote, "symbolic-ref", "refs/heads/alias", "refs/heads/topic"); git(w.repo, "fetch", "origin");
    const item = { ...remoteItem, base: "refs/remotes/origin/alias" };
    const calls: { args: string[]; env: Record<string, string | undefined> }[] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => { if (command === "git") calls.push({ args: [...args], env: { ...(options?.env ?? {}) } }); return real.run(command, args, options); } };
    for (const flags of [[], ["--run"]]) {
      const result = await run(w, [item], flags, seams);
      expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
      expect(result.report?.items[0]?.message).toMatch(/advertises as a symbolic ref/);
      expect(git(w.remote, "rev-parse", "refs/heads/topic")).toBe(tip);
    }
    expect(calls.some((c) => c.args[0] === "push" || c.args[0] === "fetch")).toBe(false);
    // R2-5: the base read pins out http:// and git:// so a redirect cannot downgrade it.
    const probe = calls.find((c) => c.args[0] === "ls-remote" && c.args.includes("--symref"));
    expect(probe).toBeDefined();
    const pinned = Object.entries(probe!.env).filter(([k]) => k.startsWith("GIT_CONFIG_KEY_")).map(([k, v]) => [v, probe!.env[k.replace("KEY", "VALUE")]]);
    expect(pinned).toEqual(expect.arrayContaining([["protocol.http.allow", "never"], ["protocol.git.allow", "never"]]));
  });
  it.each(["git://127.0.0.1:9/remote.git", "http://127.0.0.1:9/remote.git"])("F1: refuses an unencrypted base fetch (%s) before any fetch or push, with a filesystem push URL", async (url) => {
    const w = world(); git(w.repo, "remote", "set-url", "origin", url); git(w.repo, "remote", "set-url", "--push", "origin", w.remote);
    const calls: string[][] = []; const real = defaultSeams();
    const seams: Seams = { ...real, run: (command, args, options) => { if (command === "git") calls.push([...args]); return real.run(command, args, options); } };
    const result = await run(w, [remoteItem], ["--run"], seams);
    expect(result.code).toBe(2); expect(result.report?.items[0]?.status).toBe("refused");
    expect(result.report?.items[0]?.message).toMatch(/unencrypted transport/);
    expect(calls.some((a) => a[0] === "fetch" || a[0] === "push")).toBe(false);
    expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
  });
  it.skipIf(process.platform === "win32")("F2: a ':' in the repository path cannot split the caller object store into another alternate", async () => {
    const w = world("nen-prune:alt-"); git(w.repo, "switch", "topic"); writeFileSync(join(w.repo, "new.txt"), "unmerged\n"); git(w.repo, "add", "new.txt"); git(w.repo, "commit", "-m", "unmerged");
    git(w.repo, "push", "origin", "topic"); git(w.repo, "switch", "main");
    const result = await run(w, [remoteItem], ["--run"]);
    // Unquoted, the split alternate hides the tip and the verb can only say
    // "cannot prove"; quoted, it reads the caller's objects and proves "not merged".
    expect(result.code).toBe(2); expect(result.report?.items[0]?.message).toMatch(/is not merged into freshly fetched/);
    expect(git(w.remote, "show-ref", "refs/heads/topic")).toContain("topic");
  });
});

describe("prune helper boundaries (#632 review)", () => {
  it("F2: quotes an alternate in Git's C style, so neither separator splits it", () => {
    expect(quoteAlternate("/tmp/a:b/.git/objects")).toBe('"/tmp/a:b/.git/objects"');
    expect(quoteAlternate("C:\\work;x\\.git\\objects")).toBe('"C:\\\\work;x\\\\.git\\\\objects"');
    expect(quoteAlternate('a"b\nc')).toBe('"a\\"b\\012c"');
    expect(quoteAlternate("/tmp/ünï")).toBe('"/tmp/ünï"');
  });
  it("F1: accepts only filesystem, HTTPS and SSH base endpoints", () => {
    for (const ok of ["https://example.invalid/r.git", "ssh://git@example.invalid/r.git", "git@example.invalid:owner/r.git", "example.invalid:r.git"]) expect(securedBaseEndpoint(ok, false)).toBe(true);
    for (const bad of ["git://example.invalid/r.git", "http://example.invalid/r.git", "git+ssh://example.invalid/r", "ftp://example.invalid/r.git", "relative/path"]) expect(securedBaseEndpoint(bad, false)).toBe(false);
    expect(securedBaseEndpoint("/srv/r.git", true)).toBe(true);
  });
});
