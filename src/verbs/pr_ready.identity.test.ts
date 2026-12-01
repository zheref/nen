import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A filesystem whose 64-bit file ids do not fit a JS number (NTFS on a
// long-lived Windows runner): every NUMERIC stat answers the same dev+ino,
// while a BigInt stat keeps the real, distinct ids. classifyGatesPath must
// tell files apart by the full-width ids, so with this mock in place a head
// file is still "inside" and a file elsewhere still "outside" -- read as
// numbers, every path would collapse into the checkout's own nen/gates.json.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const statSync = ((path: Parameters<typeof actual.statSync>[0], options?: Parameters<typeof actual.statSync>[1]) => {
    const stats = actual.statSync(path, options);
    if (stats === undefined || (options as { bigint?: boolean } | undefined)?.bigint === true) return stats;
    return Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as object, stats, { dev: 1, ino: 2 ** 60 });
  }) as typeof actual.statSync;
  return { ...actual, statSync };
});
import { classifyGatesPath } from "./pr_ready.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): { root: string; elsewhere: string } {
  const root = mkdtempSync(join(tmpdir(), "nen-629-identity-root-"));
  const elsewhere = mkdtempSync(join(tmpdir(), "nen-629-identity-out-"));
  dirs.push(root, elsewhere);
  mkdirSync(join(root, "nen"));
  writeFileSync(join(root, "nen", "gates.json"), "{}");
  mkdirSync(join(root, "contracts"));
  writeFileSync(join(root, "contracts", "gates.json"), "{}");
  writeFileSync(join(elsewhere, "gates.json"), "{}");
  return { root, elsewhere };
}

describe("classifyGatesPath compares full-width file ids (Windows CI run 46550939985)", () => {
  it("a head file inside the checkout stays 'inside' when numeric ids collide", () => {
    const { root } = fixture();
    expect(classifyGatesPath(root, join(root, "contracts", "gates.json"))).toBe("inside");
  });

  it("a file outside the checkout stays 'outside' when numeric ids collide", () => {
    const { root, elsewhere } = fixture();
    expect(classifyGatesPath(root, join(elsewhere, "gates.json"))).toBe("outside");
  });

  it("the checkout's own nen/gates.json is still 'own'", () => {
    const { root } = fixture();
    expect(classifyGatesPath(root, join(root, "nen", "gates.json"))).toBe("own");
  });
});
