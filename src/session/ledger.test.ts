import { describe, expect, it } from "vitest";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { appendSessionEntry, isSessionEntry, readSessionLedger, sessionLedgerPath, SESSION_CONTRACT, type SessionEntry } from "./ledger.js";

const ENTRY: SessionEntry = { recordedAt: "2026-10-19T12:00:00.000Z", surface: "codex", model: null, dial: null, title: "Session", id: null, source: null };
const root = (): string => mkdtempSync(join(tmpdir(), "nen-session-ledger-"));

describe("session ledger", () => {
  it("creates and appends atomically, keeping slash and dash effort ids distinct", () => {
    const repo = root(), path = sessionLedgerPath(repo, "a/b");
    expect(path).not.toBe(sessionLedgerPath(repo, "a-b"));
    expect(appendSessionEntry(path, "a/b", ENTRY).entries).toEqual([ENTRY]);
    expect(appendSessionEntry(path, "a/b", { ...ENTRY, id: "second" }).entries).toHaveLength(2);
    expect(readSessionLedger(path, "a/b").entries).toHaveLength(2);
  });
  it("reads a 0.x ledger without rewriting it, then upgrades it on append", () => {
    const path = sessionLedgerPath(root(), "legacy");
    appendSessionEntry(path, "legacy", ENTRY);
    const old = readFileSync(path, "utf8").replace(SESSION_CONTRACT, "nen.session.ledger/v0.1");
    writeFileSync(path, old);
    expect(readSessionLedger(path, "legacy").entries).toEqual([ENTRY]);
    expect(readFileSync(path, "utf8")).toBe(old);
    expect(appendSessionEntry(path, "legacy", ENTRY)).toMatchObject({ contract: SESSION_CONTRACT, entries: [ENTRY, ENTRY] });
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ contract: SESSION_CONTRACT });
  });

  it.each(["bad JSON", "null", JSON.stringify({ contract: "foreign" }), JSON.stringify({ contract: SESSION_CONTRACT, effort: "wrong", entries: [] }), JSON.stringify({ contract: SESSION_CONTRACT, effort: "e", entries: null }), JSON.stringify({ contract: SESSION_CONTRACT, effort: "e", entries: [null] })])("refuses invalid on-disk data without overwriting it: %s", (bytes) => {
    const path = sessionLedgerPath(root(), "e");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    expect(() => appendSessionEntry(path, "e", ENTRY)).toThrow();
    expect(readFileSync(path, "utf8")).toBe(bytes);
  });
  it.each([null, 1, {}, { ...ENTRY, surface: " " }, { ...ENTRY, title: " ", id: "" }, { ...ENTRY, dial: 9 }, { ...ENTRY, recordedAt: null }])("rejects invalid entry shapes: %j", (entry) => {
    expect(isSessionEntry(entry)).toBe(false);
  });
  it("serializes competing processes without dropping invocations", async () => {
    const path = sessionLedgerPath(root(), "race");
    const module = join(process.cwd(), "src/session/ledger.ts");
    const jobs = Array.from({ length: 4 }, (_, i): Promise<void> => new Promise((resolve, reject) => {
      const script = `import {appendSessionEntry} from ${JSON.stringify(module)}; appendSessionEntry(${JSON.stringify(path)}, "race", ${JSON.stringify({ ...ENTRY, id: String(i) })});`;
      const child = spawn("bun", ["--eval", script], { stdio: ["ignore", "ignore", "pipe"] });
      let error = "";
      child.stderr.on("data", (chunk): void => { error += String(chunk); });
      child.on("error", reject);
      child.on("close", (code): void => { if (code === 0) resolve(); else reject(new Error(error)); });
    }));
    await Promise.all(jobs);
    expect(readSessionLedger(path, "race").entries.map((entry): string | null => entry.id).sort()).toEqual(["0", "1", "2", "3"]);
  });
});


describe.skipIf(process.platform === "win32")("non-regular session ledger entries", () => {
  it.each(["show", "record", "report"])("%s completes without opening a FIFO as JSON", (action) => {
    const repo = root(), path = sessionLedgerPath(repo, "e");
    mkdirSync(dirname(path), { recursive: true });
    expect(spawnSync("mkfifo", [path]).status).toBe(0);
    try {
      const argv = action === "report"
        ? ["--eval", `import {readSessionLedgers} from ${JSON.stringify(join(process.cwd(), "src/report/data.ts"))}; console.log(JSON.stringify(readSessionLedgers(${JSON.stringify(repo)}, console.error)));`]
        : [join(process.cwd(), "src/index.ts"), "session", action, "--repo", repo, "--effort", "e", ...(action === "record" ? ["--surface", "codex", "--title", "blocked"] : []), "--json"];
      const result = spawnSync("bun", argv, { encoding: "utf8", timeout: 2000 });
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(action === "report" ? 0 : 1);
      expect(result.stderr).toContain("not a regular file");
      if (action === "report") expect(JSON.parse(result.stdout)).toEqual([]);
      expect(lstatSync(path).isFIFO()).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
