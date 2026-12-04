// Tests for ../verbs/pr_ready.ts: ref resolution, identity resolution, the
// `--explain` rendering, the frozen `--json` contract's shape, and the whole
// verb end to end against a STUBBED transport (no gh, no octokit, no
// network -- `deps.openSource` is the one seam this file drives).

import { afterEach, describe, expect, it } from "vitest";
import { makeTempDir } from "../testing/tempdir.js";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT,
  EXIT_HEAD_MISMATCH,
  HEAD_MISMATCH_CONTRACT,
  remoteNamesRepo,
  identitiesFromFlags,
  prReady,
  renderExplain,
  resolveIdentities,
  resolveRef,
  RefError,
  IdentityError,
  type Io,
  type PrReadyDeps,
  type LocalCheckout,
  type PrReadyInput,
  type ReadyReport,
} from "./pr_ready.js";
import type { PrRef, PrStateSource } from "../github/pr_state.js";
import {
  normalizePullRequestResponse,
  type CheckRollupPage,
  type PullRequestSnapshot,
  type ReviewRequestsPage,
  type ReviewThreadPage,
} from "../github/graphql.js";
import { ALT_REPO, BANKAI_REPO } from "../schema/fixtures/paths.js";
import { PROGRAM, VERSION } from "../version.js";
import { SchemaError } from "../schema/errors.js";
import { GATES_FILE, schemaPath } from "../schema/source.js";
import { loadRepoRegistry } from "../schema/repos.js";

function capture(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      out: (line): void => {
        out.push(line);
      },
      err: (line): void => {
        err.push(line);
      },
    },
    out,
    err,
  };
}

// ── resolveRef ───────────────────────────────────────────────────────────────

describe("resolveRef", () => {
  const registry = (): { productCodes: Record<string, string>; consumers: { repo: string; code: string | null }[] } => ({
    productCodes: { KP: "KroApple" },
    consumers: [
      { repo: "zheref/KroApple", code: "KP" },
      { repo: "zheref/KroAndroid", code: "KA" },
      // zheref/nen#26's own repro code, so the regression cases below read
      // exactly as the issue states them.
      { repo: "zheref/bankai-core", code: "BC" },
    ],
  });

  it("refuses a bare number with no --gh-repo -- guessing the repo is the one shortcut it refuses", () => {
    expect(() => resolveRef("123", undefined, registry)).toThrow(RefError);
  });

  it("resolves a bare number against an explicit --gh-repo", () => {
    const ref = resolveRef("123", "zheref/nen", registry);
    expect(ref).toMatchObject({ owner: "zheref", repo: "nen", number: 123, typed: "123" });
  });

  it("resolves <CODE>#<N> via the registry's consumers, case-insensitively", () => {
    expect(resolveRef("ka#7", undefined, registry)).toMatchObject({
      owner: "zheref",
      repo: "KroAndroid",
      number: 7,
    });
  });

  it("accepts the '#' as optional", () => {
    expect(resolveRef("KP7", undefined, registry)).toMatchObject({ repo: "KroApple", number: 7 });
  });

  // ── zheref/nen#26: the no-# shorthand for MULTI-digit numbers ──────────────
  //
  // One greedy regex with an optional '#' used to hand the digit group exactly
  // ONE trailing digit, so 'BC925' read as code 'BC92' + number '5' and the
  // shorthand only worked below PR #10. The rule now is: the number is the
  // LONGEST trailing run of digits, always.

  it("no-# shorthand, single digit: BC9 splits as code BC + number 9 (the case that always worked)", () => {
    expect(resolveRef("BC9", undefined, registry)).toMatchObject({
      owner: "zheref",
      repo: "bankai-core",
      number: 9,
    });
  });

  it("no-# shorthand, multi-digit: BC925 splits as code BC + number 925, never BC92 + 5 (zheref/nen#26's exact repro)", () => {
    expect(resolveRef("BC925", undefined, registry)).toMatchObject({
      owner: "zheref",
      repo: "bankai-core",
      number: 925,
    });
  });

  it("the '#'-present form BC#925 is unchanged -- it stays the unambiguous spelling", () => {
    expect(resolveRef("BC#925", undefined, registry)).toMatchObject({
      owner: "zheref",
      repo: "bankai-core",
      number: 925,
    });
  });

  it("an unresolvable no-# token's refusal states the split it applied and points at the '#' form", () => {
    try {
      resolveRef("ZZ925", undefined, registry);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RefError);
      const message = (error as RefError).message;
      // Still the honest registry half...
      expect(message).toMatch(/'ZZ' is not a product code/);
      // ...plus the half that stops the misdirection: how the token was split,
      // and the unambiguous spelling to reach for.
      expect(message).toMatch(/longest trailing digit run/);
      expect(message).toMatch(/code 'ZZ' \+ number 925/);
      expect(message).toMatch(/<CODE>#<N> is the unambiguous form/);
    }
  });

  it("an unresolvable '#'-present token's refusal carries NO shorthand hint -- no split was guessed", () => {
    try {
      resolveRef("ZZ#925", undefined, registry);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RefError);
      const message = (error as RefError).message;
      expect(message).toMatch(/'ZZ' is not a product code/);
      expect(message).not.toMatch(/longest trailing digit run/);
    }
  });

  it("an explicit --gh-repo WINS over the code and need not agree with it", () => {
    const ref = resolveRef("KP#7", "someone/else", registry);
    expect(ref).toMatchObject({ owner: "someone", repo: "else", number: 7 });
  });

  // zheref/nen#72's own review: --gh-repo bypasses the registry lookup
  // entirely (the `explicit !== null` early return above), but it still goes
  // through the SAME shorthand split as the registry path -- so the #26 bug
  // (one greedy regex handing the digit group exactly one trailing digit) was
  // reachable here too: a caller naming an unregistered code with --gh-repo
  // and a no-'#' multi-digit number would have gotten 'ZZ92' + 5 instead of
  // 'ZZ' + 925. This never depends on 'ZZ' resolving through the registry.
  it("an explicit --gh-repo bypasses the registry but still uses the longest-trailing-digit-run split (no-# multi-digit)", () => {
    const ref = resolveRef("ZZ925", "someone/else", registry);
    expect(ref).toMatchObject({ owner: "someone", repo: "else", number: 925 });
  });

  it("an unknown code is an error that NAMES the known ones", () => {
    expect(() => resolveRef("ZZ#1", undefined, registry)).toThrow(/Known codes: BC, KA, KP/);
  });

  // zheref/nen#17: against a REAL loaded registry -- the bankai fixture's
  // product_codes nests a `$comment`, the same shape the live bankai-core file
  // carries -- the "Known codes:" roster this refusal builds from
  // `Object.keys(loaded.productCodes)` must list only the real codes.
  it("'Known codes:' never lists a nested $comment, against a REAL loaded registry (zheref/nen#17)", () => {
    const loaded = loadRepoRegistry(BANKAI_REPO);
    try {
      resolveRef("ZZ#1", undefined, () => loaded);
      expect.unreachable("ZZ is not a code in the bankai fixture");
    } catch (error) {
      expect(error).toBeInstanceOf(RefError);
      const message = (error as RefError).message;
      expect(message).toMatch(/Known codes: BC, BS, KC, KN, KP, KW\./);
      expect(message).not.toContain("$comment");
    }
  });

  it("a malformed --gh-repo is refused, not silently split", () => {
    expect(() => resolveRef("123", "not-a-slug", registry)).toThrow(/owner\/name/);
  });

  it("not a reference at all (no digits) is refused with the grammar restated", () => {
    expect(() => resolveRef("nonsense-ref!", undefined, registry)).toThrow(/is not a pull-request reference/);
  });
});

// ── resolveIdentities ────────────────────────────────────────────────────────

describe("resolveIdentities", () => {
  it("prefers --gates when given", () => {
    const gatesPath = schemaPath(BANKAI_REPO, GATES_FILE);
    const resolved = resolveIdentities(ALT_REPO, gatesPath, [], []);
    expect(resolved.source).toBe("schema");
    expect(resolved.path).toBe(gatesPath);
    // Proves the FILE, not the repo root, won: ALT_REPO's own gates.json has
    // different names, and this reads BANKAI_REPO's sasuke/tenma instead.
    expect(resolved.identities.defaultApprovers).toEqual(["sasuke", "tenma"]);
  });

  it("falls back to the target repo's nen/gates.json when there is no --gates", () => {
    const resolved = resolveIdentities(BANKAI_REPO, undefined, [], []);
    expect(resolved.source).toBe("schema");
    expect(resolved.identities.defaultApprovers).toEqual(["sasuke", "tenma"]);
  });

  it("falls back to --reviewers only when the repo carries no gates file", () => {
    const empty = mkdtempSync(join(tmpdir(), "nen-pr-ready-"));
    const resolved = resolveIdentities(empty, undefined, ["alice", "bob"], ["alice"]);
    expect(resolved.source).toBe("flags");
    expect(resolved.path).toBeNull();
    expect(resolved.identities.baseReviewers).toEqual(["alice", "bob"]);
    expect(resolved.identities.defaultApprovers).toEqual(["alice"]);
  });

  it("refuses outright with NO default reviewer set when none of the three sources apply", () => {
    const empty = mkdtempSync(join(tmpdir(), "nen-pr-ready-"));
    expect(() => resolveIdentities(empty, undefined, [], [])).toThrow(IdentityError);
  });

  // ── the schemas/ fallback's removal: a legacy-only gates.json is ABSENT ────
  //
  // Through v0.4.0 a `schemas/gates.json` with no `nen/gates.json` beside it
  // still answered this read, through ../schema/source.ts's fallback. That
  // fallback is gone: `resolveSchemaFile` never resolves to the legacy path
  // any more, so this repository is now the SAME as one carrying no gates
  // file at all -- `--reviewers` must still win, and the closing refusal
  // (when neither is given) must name the migration.
  function legacyOnlyRepo(): string {
    const root = mkdtempSync(join(tmpdir(), "nen-pr-ready-legacy-"));
    mkdirSync(join(root, "schemas"), { recursive: true });
    writeFileSync(
      join(root, "schemas", "gates.json"),
      readFileSync(schemaPath(BANKAI_REPO, GATES_FILE), "utf8"),
    );
    return root;
  }

  it("falls through to --reviewers for a repo carrying ONLY the legacy schemas/gates.json", () => {
    const root = legacyOnlyRepo();
    const resolved = resolveIdentities(root, undefined, ["alice", "bob"], ["alice"]);
    expect(resolved.source).toBe("flags");
    expect(resolved.path).toBeNull();
    expect(resolved.identities.baseReviewers).toEqual(["alice", "bob"]);
  });

  it("names the legacy copy and the migration when NEITHER --reviewers nor nen/gates.json is given", () => {
    const root = legacyOnlyRepo();
    try {
      resolveIdentities(root, undefined, [], []);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(IdentityError);
      const message = (error as IdentityError).message;
      expect(message).toContain("schemas/gates.json");
      expect(message).toContain("nen scaffold init --accept-detected");
      expect(message).toContain("v0.5.0");
    }
  });

  // ── zheref/nen#8 item 4: WHICH FILE a relative `--gates` names ─────────────
  //
  // `readFileSync(gatesFlag)` inherits `process.cwd()`, so
  // `--repo ../other --gates nen/gates.json` read the CURRENT directory's
  // file, judged the OTHER repository's pull request against those reviewers,
  // and reported a verdict -- with `meta.identities.path` printing the bare
  // relative string, so nothing on screen said which file had been read. The
  // rule is now stated: relative resolves against the --repo ROOT, absolute is
  // used as-is, and the RESOLVED path is what gets reported.
  //
  // Every case below is OS-neutral: the paths are built with join()/resolve()
  // and never spelled with a literal separator.

  it("resolves a RELATIVE --gates against the --repo root, never against the cwd", () => {
    // The exact shape of the defect: two directories that each carry a
    // nen/gates.json, with the process standing in the wrong one.
    const decoy = mkdtempSync(join(tmpdir(), "nen-gates-decoy-"));
    mkdirSync(join(decoy, "nen"));
    writeFileSync(
      join(decoy, "nen", "gates.json"),
      JSON.stringify({
        $schema: "nen.gates/v1", version: 1,
        reviewers: [{ name: "decoy", login_pattern: { pattern: "decoy", ignoreCase: true } }],
        default_approvers: ["decoy"],
        base_reviewers: ["decoy"],
        delivery: {
          author_pattern: { pattern: "decoy-bot", ignoreCase: true },
          head_ref_prefixes: ["decoy/"],
        },
      }),
    );
    const previous = process.cwd();
    try {
      process.chdir(decoy);
      const resolved = resolveIdentities(BANKAI_REPO, join("nen", "gates.json"), [], []);
      // The TARGET repository's reviewers, not the decoy's -- this is the whole
      // finding. Before the fix this read ["decoy"].
      expect(resolved.identities.defaultApprovers).toEqual(["sasuke", "tenma"]);
      // ...and the reported path is the RESOLVED one, so --explain and --json
      // can show a reader which file the verdict came from.
      expect(resolved.path).toBe(schemaPath(BANKAI_REPO, GATES_FILE));
    } finally {
      process.chdir(previous);
    }
  });

  it("uses an ABSOLUTE --gates as-is, so a file in neither repository still works", () => {
    // `--gates` exists so the shadow window can point at a gates file that
    // lives outside the target repo; anchoring an absolute path to --repo would
    // be a different defect.
    const previous = process.cwd();
    try {
      process.chdir(tmpdir());
      const gatesPath = schemaPath(BANKAI_REPO, GATES_FILE);
      const resolved = resolveIdentities(ALT_REPO, gatesPath, [], []);
      expect(resolved.path).toBe(gatesPath);
      expect(resolved.identities.defaultApprovers).toEqual(["sasuke", "tenma"]);
    } finally {
      process.chdir(previous);
    }
  });

  it("refuses a --gates that does not exist with THIS codebase's own message, not a raw ENOENT", () => {
    try {
      resolveIdentities(BANKAI_REPO, join("nen", "typo.json"), [], []);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaError);
      const schemaError = error as SchemaError;
      // The RESOLVED path, the root it was resolved against, and the two ways
      // out -- everything needed to fix it without reading the source.
      expect(schemaError.path).toBe(schemaPath(BANKAI_REPO, "nen/typo.json"));
      expect(schemaError.message).toContain(BANKAI_REPO);
      expect(schemaError.message).toMatch(/no such file/);
      expect(schemaError.message).toMatch(/RELATIVE/);
      expect(schemaError.message).toMatch(/absolute path/);
      expect(schemaError.message).toMatch(/relative to the repository root/);
      // The raw Node string is what this replaces.
      expect(schemaError.message).not.toMatch(/ENOENT/);
    }
  });

  it("an absent ABSOLUTE --gates is refused too, without claiming a resolution it did not do", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "nen-gates-missing-")), "nowhere.json");
    try {
      resolveIdentities(BANKAI_REPO, missing, [], []);
      expect.unreachable();
    } catch (error) {
      const schemaError = error as SchemaError;
      expect(schemaError.message).toMatch(/no such file/);
      // It was absolute, so the message must NOT tell the caller it anchored
      // the path to the repo root -- that would be a false explanation.
      expect(schemaError.message).not.toMatch(/RELATIVE/);
    }
  });

  it("refuses a --gates that resolves to a DIRECTORY rather than reading it as a file", () => {
    try {
      resolveIdentities(BANKAI_REPO, "nen", [], []);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaError);
      expect((error as SchemaError).message).toMatch(/found a directory/);
    }
  });

  it("refuses an EMPTY --gates by naming the flag, not the directory the empty string resolves to", () => {
    // zheref/nen#8 review, minor 5. `--gates ""` resolves to the repository
    // ROOT, so the directory guard above caught it -- and answered "expected a
    // file, found a directory" about a path the operator never typed. A true
    // sentence about a path this function invented, saying nothing about what
    // actually went wrong. The flag is the thing they can see in their own
    // command line, so the flag is what the message names.
    for (const empty of ["", "   "]) {
      try {
        resolveIdentities(BANKAI_REPO, empty, [], []);
        expect.unreachable();
      } catch (error) {
        expect(error, JSON.stringify(empty)).toBeInstanceOf(IdentityError);
        const message = (error as IdentityError).message;
        expect(message).toMatch(/--gates was given an empty path/);
        // The refusal that used to happen, and must not any more.
        expect(message).not.toMatch(/found a directory/);
        expect(message).not.toContain(BANKAI_REPO);
      }
    }
  });

  it("a file that exists but cannot be OPENED is still a path-bearing error, not a raw errno", () => {
    // The residue the existence and directory guards cannot cover: a permission
    // failure, a dangling symlink, a file that vanished between check and read.
    // Every one of those used to leave as the same bare Node string the
    // existence guard exists to stop, so they all leave through one error now.
    // chmod is skipped where it is not meaningful (a root test runner, or a
    // filesystem that does not enforce the bit) rather than asserted into a
    // platform-dependent failure.
    const root = mkdtempSync(join(tmpdir(), "nen-gates-unreadable-"));
    const gatesPath = join(root, "locked.json");
    writeFileSync(gatesPath, "{}");
    chmodSync(gatesPath, 0o000);
    let readable = true;
    try {
      readFileSync(gatesPath, "utf8");
    } catch {
      readable = false;
    }
    if (!readable) {
      try {
        resolveIdentities(root, "locked.json", [], []);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(SchemaError);
        const message = (error as SchemaError).message;
        expect(message).toContain(gatesPath);
        expect(message).toMatch(/could not be read/);
        expect(message).toMatch(/permissions/);
      }
    }
    chmodSync(gatesPath, 0o600);
  });

  it("a --gates whose PARENT directory cannot be traversed is 'could not be read', not 'no such file'", () => {
    // zheref/nen#86 review: `existsSync` returns `false` for ANY access
    // failure, not just ENOENT -- so an EACCES on a parent directory used to
    // read as absence here, before the read below ever got a chance to say
    // "could not be read" and name the errno. This is the case the fix moved
    // onto the single `statSync(gatesPath, { throwIfNoEntry: false })` probe:
    // an EACCES thrown by THAT call must route through gatesReadFailure, not
    // the missing-file refusal. chmod is skipped where it is not meaningful (a
    // root test runner, or a filesystem that does not enforce the bit) rather
    // than asserted into a platform-dependent failure -- same guard pattern as
    // the unreadable-file case above.
    const root = mkdtempSync(join(tmpdir(), "nen-gates-locked-parent-"));
    const lockedDir = join(root, "locked");
    mkdirSync(lockedDir);
    const gatesPath = join(lockedDir, "gates.json");
    writeFileSync(gatesPath, "{}");
    chmodSync(lockedDir, 0o000);
    let traversable = true;
    try {
      statSync(gatesPath);
    } catch {
      traversable = false;
    }
    if (!traversable) {
      try {
        resolveIdentities(root, join("locked", "gates.json"), [], []);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(SchemaError);
        const message = (error as SchemaError).message;
        expect(message).toMatch(/could not be read/);
        expect(message).toMatch(/EACCES/);
        expect(message).not.toMatch(/no such file/);
      }
    }
    chmodSync(lockedDir, 0o700);
  });

  it("a malformed in-repo nen/gates.json fails as a path-bearing SchemaError, not a bare SyntaxError", () => {
    // Mirrors ../schema/source.test.ts's "reports malformed JSON as itself"
    // case, but through the --gates-less fallback branch this same function
    // takes -- the branch Copilot's review on PR #9 found reading the file with
    // a raw JSON.parse and no SchemaError shaping (zheref/nen#9, pr_ready.ts:429).
    const root = mkdtempSync(join(tmpdir(), "nen-pr-ready-corrupt-gates-"));
    mkdirSync(join(root, "nen"));
    const gatesPath = join(root, "nen", "gates.json");
    writeFileSync(gatesPath, "{ not json");
    try {
      resolveIdentities(root, undefined, [], []);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaError);
      const schemaError = error as SchemaError;
      // Path-bearing: names the exact file, not just "a schema".
      expect(schemaError.path).toBe(gatesPath);
      expect(schemaError.message).toContain(gatesPath);
      expect(schemaError.message).toMatch(/not valid JSON/);
    }
  });
});

describe("identitiesFromFlags -- the reduced, conservative identity set", () => {
  it("each reviewer matches only its own login, case-insensitively, with no checks and no carve-outs", () => {
    const identities = identitiesFromFlags(["alice"], ["alice"]);
    const alice = identities.reviewer("alice");
    expect(alice?.loginPattern.test("Alice")).toBe(true);
    expect(alice?.loginPattern.test("bob")).toBe(false);
    expect(alice?.reviewCheckPattern).toBeNull();
    expect(alice?.roundCheckPattern).toBeNull();
    expect(alice?.boundedPolicyExempt).toBe(false);
    expect(alice?.approvesWhenPostedAtHead).toBe(false);
  });

  it("the delivery author pattern matches nothing -- an unconfigured carve-out must never fire", () => {
    const identities = identitiesFromFlags(["alice"], []);
    expect(identities.delivery.authorPattern.test("")).toBe(false);
    expect(identities.delivery.authorPattern.test("roy-bankai[bot]")).toBe(false);
  });

  // zheref/nen#8 item 3: `safePattern` compiles an operator-typed `--reviewers`
  // entry and the result is then run against review AUTHOR LOGINS off the
  // network -- the identical exposure ../schema/gates.ts's five pattern fields
  // have. It does not throw (its whole contract is that a name it cannot use
  // matches NOTHING, which is the conservative direction: an unrecognised
  // reviewer OWES a round rather than being excused), so the guard has to show
  // up as a pattern that matches nothing rather than as an error.
  it("a catastrophic --reviewers entry matches NOTHING instead of being handed a login", () => {
    const identities = identitiesFromFlags(["(a+)+$"], []);
    const pattern = identities.reviewer("(a+)+$")?.loginPattern;
    // The subject the issue measured at ~300ms against the unguarded pattern.
    const started = performance.now();
    expect(pattern?.test(`${"a".repeat(40)}!`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("still compiles the ordinary reviewer names anyone would actually type", () => {
    // The guard's cost on real input has to be zero, or it has broken the
    // shell-faithful reading this function exists to preserve.
    const identities = identitiesFromFlags(["alice", "some-bot"], []);
    expect(identities.reviewer("alice")?.loginPattern.test("ALICE")).toBe(true);
    expect(identities.reviewer("some-bot")?.loginPattern.test("Some-Bot")).toBe(true);
    // A typed name is the WHOLE login, literal, with GitHub's optional
    // `[bot]` suffix (Feitan F1 on zheref/nen#264) -- no longer a regex.
    expect(identitiesFromFlags(["x"], []).reviewer("x")?.loginPattern.test("x[bot]")).toBe(true);
    expect(identitiesFromFlags(["x[bot]"], []).reviewer("x[bot]")?.loginPattern.test("X[BOT]")).toBe(true);
    expect(identitiesFromFlags(["a.b"], []).reviewer("a.b")?.loginPattern.test("axb")).toBe(false);
  });

  it("a stranger whose login merely CONTAINS a typed name is not that reviewer (Feitan F1, zheref/nen#264)", () => {
    const pattern = identitiesFromFlags(["sasuke"], []).reviewer("sasuke")?.loginPattern;
    expect(pattern?.test("Not-Sasuke-Fan")).toBe(false);
    expect(pattern?.test("sasuke2")).toBe(false);
    expect(pattern?.test("SASUKE")).toBe(true);
    expect(pattern?.test("sasuke[bot]")).toBe(true);
  });

  it("an explicitly empty approver set is honoured as vacuous, not refused", () => {
    // NOTE (zheref/nen#2's review record, finding 1): this is a UNIT-level
    // claim about `identitiesFromFlags` taking `[]` LITERALLY -- it is not, on
    // its own, a claim about what the CLI does when `--approvers` is never
    // typed at all. That distinction used to be lost: `prReady` collapsed an
    // OMITTED `--approvers` into this same `[]` one line before calling this
    // function, which is what made the approve limb silently vacuous on the
    // ordinary `--reviewers` path. See the `prReady`-level describe block
    // "the --reviewers identity path never lets an omitted --approvers empty
    // the approve limb" below for the caller-level fix and its regression
    // test; this function's own contract -- an array it is HANDED is taken at
    // face value -- is unchanged and correct.
    const identities = identitiesFromFlags(["alice"], []);
    expect(identities.defaultApprovers).toEqual([]);
  });
});

// ── renderExplain ────────────────────────────────────────────────────────────

function sampleReport(overrides: Partial<ReadyReport> = {}): ReadyReport {
  return {
    contract: CONTRACT,
    verdict: "not-ready",
    gateLine: "not-ready: mergeable=CONFLICTING (expected MERGEABLE — CON-42/1's added predicate)",
    firstFailing: "mergeable",
    failing: ["mergeable"],
    judgedHead: "deadbeef",
    localHead: null,
    conjuncts: [
      { id: "mergeable", order: 1, clause: "CON-42/1", title: "Mergeable", status: "failed", reason: "not-ready: mergeable=CONFLICTING (expected MERGEABLE — CON-42/1's added predicate)", note: null, missing: null },
      { id: "checks-green", order: 2, clause: "CON-32(a)", title: "Every reported check green", status: "unevaluated", reason: null, note: null, missing: "the check rollup could not be read" },
    ],
    caveats: [{ id: "addressed-is-approximated", clause: "CON-32(c)", text: "Approximated." }],
    remedy: null,
    meta: {
      ref: "AK#1",
      repo: "zheref/example",
      pr: 1,
      headSha: "deadbeef",
      reviewers: ["sasuke", "tenma"],
      approvers: ["sasuke", "tenma"],
      approvalPolicy: "required",
      roundPolicy: "bounded",
      excludeRun: null,
      requiredHead: null,
      excludedChecks: [],
      declaredExclusions: [],
      declaredExclusionsSource: "zheref/example@basebase",
      notes: [],
      deliveryPr: false,
      identities: { source: "schema", path: "/repo/nen/gates.json", read: "gates-flag" },
      dependabotCarveOut: false,
      warnings: [],
      evaluatedAt: "2025-01-01T00:00:00Z",
      generator: { program: "nen", version: "0.0.0", executable: "/opt/nen/nen-linux-x64" },
    },
    ...overrides,
  };
}

describe("renderExplain", () => {
  it("renders the gate line, the conjunct table in order, and the fixed caveats", () => {
    const lines = renderExplain(sampleReport());
    const text = lines.join("\n");
    expect(text).toContain("zheref/example#1: not-ready: mergeable=CONFLICTING");
    expect(text).toMatch(/1\s+FAILED\s+CON-42\/1\s+Mergeable/);
    // `unevaluated` is RENDERED `unknown`, with the missing fact beneath it
    // (zheref/nen#248); the JSON value is unchanged.
    expect(text).toMatch(/2\s+unknown\s+CON-32\(a\)/);
    expect(text).toContain("└ unknown: the check rollup could not be read");
    expect(text).toContain("failing rows (1): 1 CON-42/1 (mergeable)");
    expect(text).toContain("What the gate does NOT decide:");
    expect(text).toContain("CON-32(c): Approximated.");
  });

  it("names WHICH BINARY decided the verdict", () => {
    // zheref/nen#16. `--json`'s `meta.generator` has carried `program` and
    // `version` since v0.1; this rendering -- the one a human reads at a gate --
    // named neither, so it could not say whether the verdict came from the
    // bootstrap-cached binary, a locally built one, or `bun src/index.ts` out of
    // a working tree. Those three can carry the same version string.
    const text = renderExplain(sampleReport()).join("\n");
    expect(text).toContain("decided by nen 0.0.0 (/opt/nen/nen-linux-x64) at 2025-01-01T00:00:00Z");
  });

  it("prints the remedy line only when one is present", () => {
    expect(renderExplain(sampleReport()).join("\n")).not.toContain("What would fix this:");
    expect(renderExplain(sampleReport({ remedy: "mint a token" })).join("\n")).toContain(
      "What would fix this: mint a token",
    );
  });

  it("says the approve row is vacuous when there are no approvers, rather than printing nothing", () => {
    const text = renderExplain(sampleReport({ meta: { ...sampleReport().meta, approvers: [] } })).join("\n");
    expect(text).toContain("approve row is vacuous");
  });
});

// ── the whole verb, end to end, transport stubbed ───────────────────────────

function stubSource(overrides: Partial<PrStateSource> = {}): PrStateSource {
  const snapshot: PullRequestSnapshot = {
    pullRequest: {
      state: "OPEN",
      number: 9,
      mergeable: "MERGEABLE",
      isDraft: false,
      headRefOid: "cafebabe",
      headRefName: "feature/x",
      baseRefName: "main",
      baseRefOid: "basebase",
      author: { login: "someone" },
      labels: [],
      reviewRequests: [],
    },
    defaultBranch: "main",
    defaultBranchOid: "basebase",
    checkRollup: [{ name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" }],
    checkRollupPageInfo: { hasNextPage: false, endCursor: null },
    reviewRequests: [],
    reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
  };
  return {
    pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => snapshot,
    reviews: async (): Promise<unknown[]> => [
      { user: { login: "sasuke" }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
      { user: { login: "tenma" }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
    ],
    reviewThreadsPage: async (): Promise<ReviewThreadPage> => ({ nodes: [], hasNextPage: false, endCursor: null }),
    timeline: async (): Promise<unknown[]> => [],
    checkRollupPage: async (): Promise<CheckRollupPage> => {
      throw new Error("checkRollupPage should not be called when hasNextPage is false");
    },
    reviewRequestsPage: async (): Promise<ReviewRequestsPage> => {
      throw new Error("reviewRequestsPage should not be called when hasNextPage is false");
    },
    // The base declares no nen/gates.json unless a test says otherwise
    // (zheref/nen#249): an absent file is "no exclusion", never a failed read.
    fileAtRef: async (): Promise<string | null> => null,
    ...overrides,
  };
}

function stubDeps(source: PrStateSource | null, local: LocalCheckout | null = null): PrReadyDeps {
  return {
    now: (): string => "2025-01-01T00:00:00Z",
    executable: (): string => "/opt/nen/nen-linux-x64",
    openSource: (): { ok: true; source: PrStateSource } | { ok: false; message: string } =>
      source === null ? { ok: false, message: "no usable token" } : { ok: true, source },
    // NEVER the real checkout: the suite runs from whatever branch it runs from,
    // and a warning that depended on that would be a flaky test.
    localCheckout: (): LocalCheckout | null => local,
  };
}

// An empty root OUTSIDE this checkout (zheref/nen#372, Feitan 4): with no
// --repo the root is the current directory -- this repository -- and the
// fixture --gates names would sit inside it, which reads as head content.
// The default here is the ordinary case: a --gates file the caller vouches for.
const OUTSIDE_ROOT = mkdtempSync(join(tmpdir(), "nen-372-outside-"));

function input(overrides: Partial<PrReadyInput> = {}): PrReadyInput {
  return {
    positionals: ["pr", "ready", "9"],
    values: { "gh-repo": "zheref/example", gates: schemaPath(BANKAI_REPO, GATES_FILE) },
    booleans: new Set(["json"]),
    repoFlag: OUTSIDE_ROOT,
    ...overrides,
  };
}

describe("prReady -- usage errors (exit 2, never a verdict)", () => {
  it("a nen/gates.json key this build does not read (zheref/nen#310): exit 2 before GitHub is read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nen-pr-ready-unknown-key-"));
    try {
      const gates = JSON.parse(readFileSync(schemaPath(BANKAI_REPO, GATES_FILE), "utf8")) as Record<string, unknown>;
      gates["round_policy"] = { stallMinutes: 30, minimumRounds: 1 };
      const path = join(dir, "gates.json");
      writeFileSync(path, JSON.stringify(gates));
      const { io, out, err } = capture();
      const code = await prReady(
        input({ values: { ...input().values, gates: path } }),
        io,
        stubDeps(null),
      );
      expect(code).toBe(2);
      expect(out).toEqual([]); // no verdict, not even an unevaluated one
      expect(err.join("\n")).toContain("at round_policy, carries 'minimumRounds', which this build does not read");
      expect(err.join("\n")).toContain(`This is nen ${VERSION}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("F3: a --gates file repeating a key is exit 2 before GitHub is read, named by pointer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nen-pr-ready-dup-key-"));
    try {
      const path = join(dir, "gates.json");
      writeFileSync(path, readFileSync(schemaPath(BANKAI_REPO, GATES_FILE), "utf8").replace(/^\s*\{/, '{"version":1,'));
      const { io, out, err } = capture();
      const code = await prReady(input({ values: { ...input().values, gates: path } }), io, stubDeps(null));
      expect(code).toBe(2);
      expect(out).toEqual([]);
      expect(err.join("\n")).toContain("at $, carries the key 'version' twice");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unknown 'pr' subcommand", async () => {
    const { io, err } = capture();
    const code = await prReady(input({ positionals: ["pr", "list"] }), io, stubDeps(null));
    expect(code).toBe(2);
    expect(err.join("\n")).toMatch(/unknown 'pr' subcommand/);
  });

  it("a missing ref", async () => {
    const { io } = capture();
    expect(await prReady(input({ positionals: ["pr", "ready"] }), io, stubDeps(null))).toBe(2);
  });

  it("an invalid --round-policy", async () => {
    const { io } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "round-policy": "lax" } }),
      io,
      stubDeps(null),
    );
    expect(code).toBe(2);
  });

  it("a non-numeric --exclude-run", async () => {
    const { io } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "exclude-run": "abc" } }),
      io,
      stubDeps(null),
    );
    expect(code).toBe(2);
  });

  it("a ref/identity error (caught internally) is a usage error, not a verdict", async () => {
    const { io, out } = capture();
    // Bare "9" with no --gh-repo in values.
    const code = await prReady(
      input({ values: { gates: schemaPath(BANKAI_REPO, GATES_FILE) } }),
      io,
      stubDeps(null),
    );
    expect(code).toBe(2);
    expect(out).toEqual([]); // no --json verdict was ever printed
  });
});

describe("prReady -- additive target/pr aliases", () => {
  it("gives the same decided JSON report for aliases, mixed forms and the existing bare form", async () => {
    const source = stubSource();
    const cases: Partial<PrReadyInput>[] = [
      {},
      { positionals: ["pr", "ready"], values: { gates: schemaPath(BANKAI_REPO, GATES_FILE), target: "zheref/example", pr: "9" } },
      { values: { gates: schemaPath(BANKAI_REPO, GATES_FILE), target: "zheref/example" } },
      { positionals: ["pr", "ready"], values: { ...input().values, pr: "9" } },
      { values: { ...input().values, target: "ZHEREF/EXAMPLE", pr: "9" } },
    ];
    let expected: unknown;
    for (const form of cases) {
      const { io, out } = capture();
      const code = await prReady(input(form), io, stubDeps(source));
      expect(code).toBe(0);
      const report: unknown = JSON.parse(out.join("\n"));
      if (expected === undefined) expected = report;
      else expect(report).toEqual(expected);
    }
  });

  it("accepts agreeing coded refs and preserves the explicit legacy override without new target", async () => {
    const forms: readonly Readonly<Record<string, string>>[] = [
      { target: "ZHEREF/KROAPPLE", pr: "9" },
      { pr: "9" },
      { "gh-repo": "zheref/elsewhere" },
      { "gh-repo": "zheref/elsewhere", pr: "9" },
    ];
    for (const values of forms) {
      const { io, out } = capture();
      expect(await prReady(input({ positionals: ["pr", "ready", "KP#9"], values: { gates: schemaPath(BANKAI_REPO, GATES_FILE), ...values }, repoFlag: BANKAI_REPO }), io, stubDeps(null))).toBe(1);
      const report = JSON.parse(out.join("\n"));
      expect(report.verdict).toBe("unevaluated");
      expect(report.meta.repo.toLowerCase()).toBe((values["gh-repo"] ?? "zheref/KroApple").toLowerCase());
    }
  });

  it("refuses malformed, missing and conflicting aliases before opening a transport", async () => {
    const invalid: Partial<PrReadyInput>[] = [
      { positionals: ["pr", "ready"], values: { target: "o/r" } },
      { positionals: ["pr", "ready"], values: { pr: "9" } },
      ...["0", "-1", "1.5", "NaN", "9tail", "9007199254740992", ""].map((pr) => ({ positionals: ["pr", "ready"], values: { target: "o/r", pr } })),
      { values: { target: "bad", pr: "9" } },
      { values: { target: "o/r", pr: "10" } },
      { values: { target: "o/r", "gh-repo": "o/other", pr: "9" } },
      { positionals: ["pr", "ready", "KP#9"], values: { target: "o/r", pr: "9" }, repoFlag: BANKAI_REPO },
      { positionals: ["pr", "ready", "ZZ#9"], values: { target: "o/r", pr: "9" }, repoFlag: BANKAI_REPO },
      { positionals: ["pr", "ready", "KP#9"], values: { target: "zheref/KroApple", pr: "10" }, repoFlag: BANKAI_REPO },
      { positionals: ["pr", "ready", "9", "10"], values: { target: "o/r", pr: "9" } },
    ];
    for (const form of invalid) {
      const { io, out, err } = capture();
      let opened = 0;
      const deps: PrReadyDeps = { ...stubDeps(null), openSource: () => { opened++; throw new Error("API must not be opened"); } };
      expect(await prReady(input(form), io, deps), JSON.stringify(form)).toBe(2);
      expect(opened).toBe(0);
      expect(out).toEqual([]);
      expect(err.length).toBeGreaterThan(0);
    }
  });

  it("keeps token selection explicit and names both token spellings in the remedy", async () => {
    const { io, out } = capture();
    const selected: string[] = [];
    const deps: PrReadyDeps = { ...stubDeps(null), openSource: (name) => { selected.push(name); return { ok: false, message: "token absent" }; } };
    expect(await prReady(input({ positionals: ["pr", "ready"], values: { target: "o/r", pr: "9", gates: schemaPath(BANKAI_REPO, GATES_FILE), "token-env": "CUSTOM_REVIEW_TOKEN" } }), io, deps)).toBe(1);
    expect(selected).toEqual(["CUSTOM_REVIEW_TOKEN"]);
    const report = JSON.parse(out.join("\n"));
    expect(report.verdict).toBe("unevaluated");
    expect(report.remedy).toContain("GH_TOKEN");
    expect(report.remedy).toContain("--token-env <VAR>");
  });
});

describe("prReady -- unevaluated is never mistaken for a verdict", () => {
  it("no usable token -> verdict 'unevaluated', exit 1, remedy present", async () => {
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(null));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.remedy).not.toBeNull();
    // NOT ONE conjunct row is `ready` on an unevaluated verdict.
    expect(report.conjuncts.every((c): boolean => c.status !== "ready")).toBe(true);
  });

  it("carries the deciding binary on the UNEVALUATED path too", async () => {
    // zheref/nen#16. An unevaluated report is the one a caller is most likely to
    // be puzzled by, so it is the one that must least be able to hide which
    // binary produced it -- and it is built by a different function from the
    // decided path, which is exactly how a field ends up on one and not the
    // other.
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(null));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.meta.generator.program).toBe(PROGRAM);
    expect(report.meta.generator.version).toBe(VERSION);
    expect(report.meta.generator.executable).toBe("/opt/nen/nen-linux-x64");
  });

  it("fetchPrState throwing -> 'unevaluated', with the token-grants remedy", async () => {
    const { io, out } = capture();
    const throwing = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => {
        throw new Error("ECONNRESET");
      },
    });
    const code = await prReady(input(), io, stubDeps(throwing));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.gateLine).toContain("ECONNRESET");
  });

  it("fetchPrState's own ok:false (a blanked PR node) -> 'unevaluated', passing its reason/remedy through", async () => {
    const { io, out } = capture();
    const blanked = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        pullRequest: undefined,
        defaultBranch: undefined,
        checkRollup: undefined,
        checkRollupPageInfo: { hasNextPage: undefined, endCursor: undefined },
        reviewRequests: undefined,
        reviewRequestsPageInfo: { hasNextPage: undefined, endCursor: undefined },
      }),
    });
    const code = await prReady(input(), io, stubDeps(blanked));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.remedy).toContain("private repository");
  });
});

// zheref/nen#14's fact-check, FINDING 1: the shadow window's real disagreement
// on zheref/akatsuki-ai#33 -- the oracle answered
// "not-ready: NO checks reported at head (CON-32a)" (an EMPTY, READABLE
// rollup) and nen answered "unevaluated: the check rollup came back empty or
// unreadable" (conflating that with the genuinely UNREADABLE case). These two
// tests drive the WHOLE live transport path -- a raw PULL_REQUEST_QUERY-shaped
// response through ../github/graphql.ts's normalizePullRequestResponse(),
// exactly as ../github/client.ts hands it to fetchPrState() -- rather than a
// hand-built PullRequestSnapshot that would skip the normalizer this bug lived
// in. Every other conjunct is held fixed and satisfied (mergeable, both
// approvers posted at head, zero unresolved threads) so checks-green is the
// ONLY thing either case is testing.
describe("prReady -- the checks-rollup distinction (zheref/nen#14, empty vs. unreadable)", () => {
  function rawResponse(commits: unknown): unknown {
    return {
      repository: {
        defaultBranchRef: { name: "main" },
        pullRequest: {
          state: "OPEN",
          number: 9,
          mergeable: "MERGEABLE",
          isDraft: false,
          headRefOid: "cafebabe",
          headRefName: "feature/x",
          baseRefName: "main",
          baseRef: { branchProtectionRule: null, rules: { nodes: [], pageInfo: { hasNextPage: false } } },
          baseRefOid: "basebase",
          author: { login: "someone" },
          labels: { nodes: [] },
          reviewRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
          statusCheckRollup: { nodes: commits },
        },
      },
    };
  }

  function sourceFor(commits: unknown): PrStateSource {
    return stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> =>
        normalizePullRequestResponse(rawResponse(commits)),
    });
  }

  it("a head commit whose OWN statusCheckRollup is null -- readable, empty -- is not-ready with the shell's byte-identical reason, never unevaluated", async () => {
    const { io, out } = capture();
    const source = sourceFor([{ commit: { statusCheckRollup: null } }]);
    const code = await prReady(input(), io, stubDeps(source));
    expect(code).toBe(1); // not-ready still exits 1; only `verdict` distinguishes it from unevaluated
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.gateLine).toBe(
      "caller-supplied judgement (not an authoritative verdict): not-ready: NO checks reported at head (CON-32a) — an EMPTY rollup, not a red one. Either " +
        "CI has not started yet, or its run concluded startup_failure and no check will ever " +
        "attach. Tell them apart with: gh run list --branch <head-branch> --limit 5 --json " +
        "conclusion,path,headSha",
    );
  });

  it("a head commit that cannot be resolved at all is unevaluated, never a manufactured not-ready", async () => {
    const { io, out } = capture();
    // No `commit` object on the node at all -- the shape a partial-data blank
    // or an unrecognised response produces, distinct from a commit that
    // resolved and answered `null` for its own field.
    const source = sourceFor([{}]);
    const code = await prReady(input(), io, stubDeps(source));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.gateLine).toContain("the check rollup could not be read");
    expect(report.conjuncts.every((c): boolean => c.status !== "ready")).toBe(true);
  });
});

// THE FALSE-GREEN DEFECT, PINNED (zheref/nen#14's fact-check, verified live
// against zheref/bankai-core#927). `contexts(first:100)` never paginated:
// when observed on 2026-08-31, #927's rollup had totalCount 114 with
// hasNextPage true, and the only failing entry ('sasuke / audit') sat at
// position 101+, so this verb answered `ready` on a truncated,
// all-green-SO-FAR view while scripts/pr_ready_gate.sh -- whose
// `gh pr view --json statusCheckRollup`
// paginates the identical connection inside gh's own client -- answered
// `not-ready: required checks reported but are not all green (CON-32a)`.
// These two tests drive the whole verb end to end (not just fetchPrState's
// raw state, which ../github/pr_state.test.ts already pins) with a SMALLER
// stubbed two-page rollup: the failure on page two, and a page-two FETCH
// FAILURE, so both "the truncation is fixed" and "a partial read never reads
// as ready" are proved at the level a reader actually consumes.
describe("prReady -- check-rollup pagination (zheref/nen#14's fact-check, zheref/bankai-core#927)", () => {
  function pagedSnapshot(): PullRequestSnapshot {
    return {
      pullRequest: {
        state: "OPEN",
        number: 9,
        mergeable: "MERGEABLE",
        isDraft: false,
        headRefOid: "cafebabe",
        headRefName: "feature/x",
        baseRefName: "main",
      baseRefOid: "basebase",
        author: { login: "someone" },
        labels: [],
        reviewRequests: [],
      },
      defaultBranch: "main",
    defaultBranchOid: "basebase",
      // Page ONE: a single green entry, but hasNextPage:true -- exactly
      // #927's shape, scaled down from 100+114 entries to 1+1.
      checkRollup: [{ name: "kisuke / probe", status: "COMPLETED", conclusion: "SUCCESS" }],
      checkRollupPageInfo: { hasNextPage: true, endCursor: "cursor-2" },
      reviewRequests: [],
      reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
    };
  }

  it("THE PIN: a rollup spanning two pages, with the FAILING entry on page two, is not-ready and names that entry", async () => {
    const source = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => pagedSnapshot(),
      checkRollupPage: async (): Promise<CheckRollupPage> => ({
        nodes: [{ name: "sasuke / audit", status: "COMPLETED", conclusion: "FAILURE" }],
        hasNextPage: false,
        endCursor: null,
      }),
    });
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(source));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.firstFailing).toBe("checks-green");
    // #532 retains the failure and names the entry that page two supplied.
    expect(report.gateLine).toBe("caller-supplied judgement (not an authoritative verdict): not-ready: required checks reported but are not all green (CON-32a) — failing: sasuke / audit (FAILURE)");
  });

  it("a FETCH FAILURE on page two is unevaluated, NEVER a partial ready -- the entry never seen cannot be weighed as green", async () => {
    const source = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => pagedSnapshot(),
      checkRollupPage: async (): Promise<CheckRollupPage> => {
        throw new Error("checks:read grant missing");
      },
    });
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(source));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.conjuncts.every((c): boolean => c.status !== "ready")).toBe(true);
  });
});

// BLOCKER regression (zheref/nen#2's review record, finding 1): on the
// `--reviewers` identity path -- the ordinary way this verb runs today, since
// no repository ships `nen/gates.json` yet -- an OMITTED `--approvers`
// used to be indistinguishable from an explicitly empty one, both collapsing
// to `defaultApprovers: []` one line before `identitiesFromFlags` was ever
// reached. That made CON-32(b)'s approve limb VACUOUSLY TRUE and returned
// `ready` on a pull request the shell gate -- and nen's own schema-file
// identity path -- both call not-ready. Proved here at the `prReady` level
// (not `identitiesFromFlags`'s own unit level, which cannot see the call-site
// collapse), against a stubbed transport with two COMMENTED-not-APPROVED
// rounds at head, matching the reviewer's own reproduction exactly.
describe("prReady -- the --reviewers identity path never lets an omitted --approvers empty the approve limb", () => {
  it("--reviewers sasuke,tenma with NO --approvers cannot return exit 0 on a PR neither has approved", async () => {
    const emptyRepo = mkdtempSync(join(tmpdir(), "nen-pr-ready-flags-"));
    const commentedNotApproved = stubSource({
      reviews: async (): Promise<unknown[]> => [
        { user: { login: "sasuke" }, state: "COMMENTED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
        { user: { login: "tenma" }, state: "COMMENTED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
      ],
    });
    const { io, out } = capture();
    const code = await prReady(
      input({
        values: { "gh-repo": "zheref/example", reviewers: "sasuke,tenma" },
        repoFlag: emptyRepo,
      }),
      io,
      stubDeps(commentedNotApproved),
    );
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.meta.identities.source).toBe("flags");
    // The omitted flag defaulted to the FULL reviewer set -- the conservative
    // reading, "every named reviewer must approve" -- never to `[]`.
    expect(report.meta.approvers).toEqual(["sasuke", "tenma"]);
    expect(report.gateLine).toContain("sasuke (no APPROVE at the current head)");
    expect(report.gateLine).toContain("tenma (no APPROVE at the current head)");
  });

  it("a stranger's APPROVED review never satisfies approvals or rounds for a typed name (Feitan F1, zheref/nen#264)", async () => {
    const emptyRepo = mkdtempSync(join(tmpdir(), "nen-pr-ready-flags-"));
    const strangers = stubSource({
      reviews: async (): Promise<unknown[]> => [
        { user: { login: "Not-Sasuke-Fan" }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
        { user: { login: "tenma-impostor" }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
      ],
    });
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { "gh-repo": "zheref/example", reviewers: "sasuke,tenma" }, repoFlag: emptyRepo }),
      io,
      stubDeps(strangers),
    );
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    const status = (id: string): string | undefined => report.conjuncts.find((row) => row.id === id)?.status;
    expect(status("rounds-owed")).toBe("failed");
    expect(status("approvals-at-head")).toBe("failed");
  });

  // --reviewer-login (zheref/nen#264): the exact login a typed name posts
  // under, stated by the caller -- nothing is built in.
  const BOT = "copilot-pull-request-reviewer[bot]";
  const loginRun = async (logins: string[], reviewers: string[], extra: Record<string, string> = {}): Promise<{ code: number; out: string[]; err: string[] }> => {
    const emptyRepo = mkdtempSync(join(tmpdir(), "nen-pr-ready-logins-"));
    const source = stubSource({
      reviews: async (): Promise<unknown[]> =>
        reviewers.map((login) => ({ user: { login }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" })),
    });
    const { io, out, err } = capture();
    const code = await prReady(
      input({ values: { "gh-repo": "zheref/example", reviewers: "copilot", ...extra }, lists: { "reviewer-login": logins }, repoFlag: emptyRepo }),
      io,
      stubDeps(source),
    );
    return { code, out, err };
  };

  it("--reviewer-login copilot=<bot login> lets that exact login count for --reviewers copilot", async () => {
    const { code, out } = await loginRun([`copilot=${BOT}`], [BOT]);
    expect(code).toBe(0);
    expect((JSON.parse(out.join("\n")) as ReadyReport).verdict).toBe("ready");
  });

  it("...and a login that merely starts with or contains the name still does not", async () => {
    for (const stranger of ["copilot-evil", "Not-copilot", "copilot-pull-request-reviewer-evil[bot]"]) {
      const { code, out } = await loginRun([`copilot=${BOT}`], [stranger]);
      expect(code).toBe(1);
      const report = JSON.parse(out.join("\n")) as ReadyReport;
      expect(report.conjuncts.find((row) => row.id === "approvals-at-head")?.status).toBe("failed");
      expect(report.conjuncts.find((row) => row.id === "rounds-owed")?.status).toBe("failed");
    }
  });

  it("without the flag the name must EQUAL the login: the bot's real login does not count for 'copilot'", async () => {
    const without = await loginRun([], [BOT]);
    expect(without.code).toBe(1);
    const exact = await loginRun([], ["Copilot"]);
    expect(exact.code).toBe(0);
  });

  it("a stated login REPLACES the name; repeat the flag for alternatives", async () => {
    expect((await loginRun([`copilot=${BOT}`], ["copilot"])).code).toBe(1);
    expect((await loginRun([`copilot=${BOT}`, "copilot=copilot"], ["copilot"])).code).toBe(0);
  });

  it("refuses a malformed occurrence and a name --reviewers does not list, at exit 2", async () => {
    const malformed = await loginRun(["copilot"], [BOT]);
    expect(malformed.code).toBe(2);
    expect(malformed.err.join("\n")).toMatch(/--reviewer-login takes <name>=<login>/);
    const empty = await loginRun(["copilot="], [BOT]);
    expect(empty.code).toBe(2);
    const stranger = await loginRun([`someone=${BOT}`], [BOT]);
    expect(stranger.code).toBe(2);
    expect(stranger.err.join("\n")).toMatch(/--reviewer-login names 'someone', which --reviewers does not/);
  });

  it("an EXPLICIT --approvers '' is still honoured as vacuous -- the escape hatch survives the fix", async () => {
    const emptyRepo = mkdtempSync(join(tmpdir(), "nen-pr-ready-flags-"));
    const commentedNotApproved = stubSource({
      reviews: async (): Promise<unknown[]> => [
        { user: { login: "sasuke" }, state: "COMMENTED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
        { user: { login: "tenma" }, state: "COMMENTED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
      ],
    });
    const { io, out } = capture();
    const code = await prReady(
      input({
        values: { "gh-repo": "zheref/example", reviewers: "sasuke,tenma", approvers: "" },
        repoFlag: emptyRepo,
      }),
      io,
      stubDeps(commentedNotApproved),
    );
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("ready");
    expect(report.meta.approvers).toEqual([]);
  });
});

// MINOR fix (zheref/nen#2's review record, finding 7): `--approvers` is READ
// only on the flags identity branch; whenever a gates FILE resolved instead
// (as `input()`'s default `--gates` fixture does), the flag was silently
// dropped on the floor with no diagnostic, and `unevaluatedReport` published
// the raw, unused flag value as `meta.approvers` -- a different answer to "who
// are the approvers" depending on which branch produced the report.
describe("prReady -- --approvers is diagnosed, never silently dropped, when identities come from a schema", () => {
  it("warns in meta.warnings when --approvers is passed but the gates FILE decides identities", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, approvers: "someone-the-file-never-heard-of" } }),
      io,
      stubDeps(stubSource()),
    );
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.meta.identities.source).toBe("schema");
    expect(report.meta.warnings.some((w): boolean => w.includes("--approvers is read only"))).toBe(
      true,
    );
    // The FILE's own approvers decided -- the flag never touched the verdict.
    expect(report.meta.approvers).toEqual(["sasuke", "tenma"]);
  });

  it("does not warn when --approvers is simply absent on the schema path", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(stubSource()));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.meta.warnings.some((w): boolean => w.includes("--approvers"))).toBe(false);
  });

  it("an UNEVALUATED report on the schema path states the FILE's own reviewers/approvers, not a raw flag", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input({
        values: {
          ...input().values,
          reviewers: "nobody-the-file-declares",
          approvers: "nobody-the-file-declares-either",
        },
      }),
      io,
      stubDeps(null), // no usable token -> unevaluated, before any evaluation.context exists
    );
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.meta.identities.source).toBe("schema");
    expect(report.meta.reviewers).toEqual(["sasuke", "tenma", "copilot"]);
    expect(report.meta.approvers).toEqual(["sasuke", "tenma"]);
  });
});

describe("prReady -- the happy path and the frozen --json contract", () => {
  it("a fully-passing PR is 'ready', exit 0, and the JSON matches the frozen v0.1 shape", async () => {
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(stubSource()));
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.contract).toBe(CONTRACT);
    expect(report.verdict).toBe("ready");
    expect(report.gateLine).toBe("caller-supplied judgement (not an authoritative verdict): ready");
    expect(report.firstFailing).toBeNull();
    expect(report.conjuncts).toHaveLength(6);
    expect(report.conjuncts.every((c): boolean => c.status === "ready")).toBe(true);
    expect(report.caveats.length).toBe(3);
    expect(report.meta.repo).toBe("zheref/example");
    expect(report.meta.pr).toBe(9);
    expect(report.meta.headSha).toBe("cafebabe");
    expect(report.meta.identities.source).toBe("schema");
  });

  // PORT ADDITION (zheref/nen#2's review record, finding 9): `contract` and the
  // six-row conjunct table (`clause`, `title`) are published, FROZEN v0.1
  // strings -- pr_ready.ts's own header makes them the first thing a consumer
  // reads and the thing it refuses on -- but nothing pinned the LITERALS
  // before this: `expect(report.contract).toBe(CONTRACT)` above compares the
  // symbol to itself and moves with any edit, and no test wrote the six rows
  // down. Mutating any one of them left the whole suite green.
  it("pins the frozen v0.1 contract string and the six-row conjunct table as LITERALS", async () => {
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(stubSource()));
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.contract).toBe("nen.pr.ready/v1");
    expect(
      report.conjuncts.map(({ id, order, clause, title }) => ({ id, order, clause, title })),
    ).toEqual([
      { id: "mergeable", order: 1, clause: "CON-42/1", title: "Mergeable" },
      {
        id: "checks-green",
        order: 2,
        clause: "CON-32(a)",
        title: "Every reported check green, on the latest run per check name",
      },
      {
        id: "round-stalled",
        order: 3,
        clause: "CON-32(b)",
        title: "No configured reviewer's requested round has stalled",
      },
      {
        id: "rounds-owed",
        order: 4,
        clause: "CON-32(b)",
        title: "No configured reviewer's round owed at the current head",
      },
      {
        id: "approvals-at-head",
        order: 5,
        clause: "CON-32(b)/CON-16",
        title: "Every approving reviewer's latest round is an APPROVE at the current head",
      },
      { id: "unresolved-threads", order: 6, clause: "CON-32(d)", title: "Zero unresolved review threads" },
    ]);
  });

  it("--json wins over --explain -- a human table never lands on a program's stdout", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set(["json", "explain"]) }), io, stubDeps(stubSource()));
    expect(() => JSON.parse(out.join("\n"))).not.toThrow();
  });

  it("without --json, --explain renders the human table", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set(["explain"]) }), io, stubDeps(stubSource()));
    expect(out.join("\n")).toContain("zheref/example#9: caller-supplied judgement (not an authoritative verdict): ready");
    expect(out.join("\n")).toContain("What the gate does NOT decide:");
  });

  it("--explain renders the skipped check a SUCCESS admitted, under row 2 (zheref/nen#331)", async () => {
    const base = await stubSource().pullRequestSnapshot({ owner: "zheref", repo: "example" }, 9);
    const source = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        ...base,
        checkRollup: [
          { name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" },
          { name: "windows", status: "COMPLETED", conclusion: "SKIPPED" },
        ],
      }),
    });
    const { io, out } = capture();
    await prReady(input({ booleans: new Set(["explain"]) }), io, stubDeps(source));
    expect(out.join("\n")).toContain("zheref/example#9: caller-supplied judgement (not an authoritative verdict): ready");
    expect(out.join("\n")).toContain("admitted beside a SUCCESS, not verified: windows (SKIPPED)");
  });

  it("the plain default is the gate's own quotable line, repo-prefixed", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set() }), io, stubDeps(stubSource()));
    // #532 identifies the caller-supplied judgement on its quotable line.
    // The judged head follows it, unconditionally (zheref/nen#245).
    expect(out).toEqual([
      "zheref/example#9: caller-supplied judgement (not an authoritative verdict): ready",
      "  judged head: cafebabe (GitHub's head for this pull request when it was read; the verdict is about this commit)",
      "  aiReviewers required; base basebase: required (workflow file absent); default tip basebase: required (workflow file absent)",
    ]);
  });

  it("a not-ready PR exits 1 and quotes the FIRST failing conjunct's reason verbatim", async () => {
    const notReady = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        pullRequest: {
          state: "OPEN",
          number: 9,
          mergeable: "CONFLICTING",
          isDraft: false,
          headRefOid: "cafebabe",
          headRefName: "feature/x",
          baseRefName: "main",
      baseRefOid: "basebase",
          author: { login: "someone" },
          labels: [],
          reviewRequests: [],
        },
        defaultBranch: "main",
    defaultBranchOid: "basebase",
        checkRollup: [{ name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" }],
        checkRollupPageInfo: { hasNextPage: false, endCursor: null },
        reviewRequests: [],
        reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
      }),
    });
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(notReady));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.firstFailing).toBe("mergeable");
    expect(report.gateLine).toContain("mergeable=CONFLICTING");
  });
});

describe("prReady -- --exclude-check (zheref/hatsu#81)", () => {
  it("excluding the ONLY check present reads not-ready: no checks reported (after excluding: ...), never ready", async () => {
    const onlyOwnCheck = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        pullRequest: {
          state: "OPEN",
          number: 9,
          mergeable: "MERGEABLE",
          isDraft: false,
          headRefOid: "cafebabe",
          headRefName: "feature/x",
          baseRefName: "main",
      baseRefOid: "basebase",
          author: { login: "someone" },
          labels: [],
          reviewRequests: [],
        },
        defaultBranch: "main",
    defaultBranchOid: "basebase",
        checkRollup: [{ name: "readiness", status: "COMPLETED", conclusion: "SUCCESS" }],
        checkRollupPageInfo: { hasNextPage: false, endCursor: null },
        reviewRequests: [],
        reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
      }),
    });
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "exclude-check": "readiness" } }),
      io,
      stubDeps(onlyOwnCheck),
    );
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.gateLine).toBe("caller-supplied judgement (not an authoritative verdict): not-ready: no checks reported (after excluding: readiness) (CON-32a) — the rollup held only the excluded name(s), so the gate has no evidence to judge. This is an ABSENT verdict, not a red one; ask again once a check outside that exclusion reports.");
    expect(report.meta.excludedChecks).toEqual(["readiness"]);
  });

  it("a MIXED rollup drops only the named check and reads ready off what remains", async () => {
    // stubSource's default rollup already carries one green 'ci / build'
    // check; excluding an UNRELATED name must not touch it.
    const mixed = stubSource();
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "exclude-check": "readiness" } }),
      io,
      stubDeps(mixed),
    );
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("ready");
    expect(report.meta.excludedChecks).toEqual(["readiness"]);
  });

  it("with no --exclude-check, meta.excludedChecks is empty", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(stubSource()));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.meta.excludedChecks).toEqual([]);
  });

  it("a comma-joined list excludes every named check, and --explain names them", async () => {
    const onlyExcluded = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        pullRequest: {
          state: "OPEN",
          number: 9,
          mergeable: "MERGEABLE",
          isDraft: false,
          headRefOid: "cafebabe",
          headRefName: "feature/x",
          baseRefName: "main",
      baseRefOid: "basebase",
          author: { login: "someone" },
          labels: [],
          reviewRequests: [],
        },
        defaultBranch: "main",
    defaultBranchOid: "basebase",
        checkRollup: [
          { name: "readiness", status: "COMPLETED", conclusion: "SUCCESS" },
          { name: "status-summary", status: "COMPLETED", conclusion: "SUCCESS" },
        ],
        checkRollupPageInfo: { hasNextPage: false, endCursor: null },
        reviewRequests: [],
        reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
      }),
    });
    const { io, out } = capture();
    const code = await prReady(
      input({
        values: { ...input().values, "exclude-check": "readiness,status-summary" },
        booleans: new Set(["explain"]),
      }),
      io,
      stubDeps(onlyExcluded),
    );
    expect(code).toBe(1);
    const text = out.join("\n");
    expect(text).toContain("excluding checks named: readiness, status-summary");
    expect(text).toContain("no checks reported (after excluding: readiness, status-summary)");
  });

  // The false-ready hazard the flag exists to close: a typo'd --exclude-check
  // name used to be a SILENT no-op -- excluding nothing while the caller
  // believed their own check was gone. It now surfaces in meta.warnings (and
  // under --explain), and the rollup it was applied to is left intact, same
  // as ../gates/ready.test.ts pins at the composition level.
  it("a typo'd --exclude-check name warns under --explain and excludes nothing", async () => {
    const { io: explainIo, out: explainOut } = capture();
    const explainCode = await prReady(
      input({
        values: { ...input().values, "exclude-check": "ci / biuld" },
        booleans: new Set(["explain"]),
      }),
      explainIo,
      stubDeps(stubSource()),
    );
    expect(explainCode).toBe(0);
    expect(explainOut.join("\n")).toContain(
      "warning: --exclude-check 'ci / biuld' matched no check in the rollup",
    );

    // The same run in --json mode: the warning is in meta.warnings, and the
    // rollup was left untouched -- the verdict is still `ready`, same as if
    // the flag had never been passed at all.
    const { io: jsonIo, out: jsonOut } = capture();
    const jsonCode = await prReady(
      input({ values: { ...input().values, "exclude-check": "ci / biuld" } }),
      jsonIo,
      stubDeps(stubSource()),
    );
    expect(jsonCode).toBe(0);
    const report = JSON.parse(jsonOut.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("ready");
    expect(report.meta.warnings).toContain(
      "--exclude-check 'ci / biuld' matched no check in the rollup",
    );
  });
});

// ── zheref/nen#8 item 4, at the VERB level ──────────────────────────────────
//
// The unit cases above pin `resolveIdentities`. These pin what a caller of the
// verb actually SEES: which file the verdict was computed from, printed in both
// machine and human modes, and the exit code a bad `--gates` lands on.
describe("prReady -- a relative --gates is the target repository's file, and the report says which", () => {
  it("--json reports the RESOLVED absolute path, never the bare relative string", async () => {
    const previous = process.cwd();
    try {
      // Standing anywhere at all: the answer must not depend on it.
      process.chdir(tmpdir());
      const { io, out } = capture();
      // A relative path to a file OUTSIDE the --repo root, so it is the
      // caller's word (zheref/nen#372); the checkout's own nen/gates.json
      // under any spelling is read at the base instead -- tested below.
      const code = await prReady(
        input({
          values: { "gh-repo": "zheref/example", gates: join("..", "alt-repo", "nen", "gates.json") },
          repoFlag: BANKAI_REPO,
        }),
        io,
        stubDeps(stubSource()),
      );
      expect(code).not.toBe(2);
      const report = JSON.parse(out.join("\n")) as ReadyReport;
      expect(report.meta.identities.path).toBe(schemaPath(ALT_REPO, GATES_FILE));
      expect(report.meta.identities.source).toBe("schema");
      expect(report.meta.identities.read).toBe("gates-flag");
    } finally {
      process.chdir(previous);
    }
  });

  it("--explain prints the resolved path on the identities line", async () => {
    const { io, out } = capture();
    await prReady(
      input({
        values: { "gh-repo": "zheref/example", gates: join("..", "alt-repo", "nen", "gates.json") },
        booleans: new Set(["explain"]),
        repoFlag: BANKAI_REPO,
      }),
      io,
      stubDeps(stubSource()),
    );
    expect(out.join("\n")).toContain(`identities ${schemaPath(ALT_REPO, GATES_FILE)} (--gates, the caller's file)`);
  });

  it("a --gates that does not exist is exit 2 with an actionable refusal, not a raw ENOENT", async () => {
    const { io, err } = capture();
    const code = await prReady(
      input({
        values: { "gh-repo": "zheref/example", gates: join("nen", "typo.json") },
        repoFlag: BANKAI_REPO,
      }),
      io,
      stubDeps(stubSource()),
    );
    // 2, the same code every other "you asked the wrong question" from this
    // verb lands on -- a bad flag is never reported as a verdict.
    expect(code).toBe(2);
    const text = err.join("\n");
    expect(text).toMatch(/no such file/);
    expect(text).toContain(BANKAI_REPO);
    expect(text).toMatch(/absolute path/);
    expect(text).not.toMatch(/ENOENT/);
  });
});

// ── zheref/nen#248: every row, not the first failure alone ─────────────────

/** stubSource with a red check AND two unresolved threads -- the #247 shape. */
function redCheckAndThreads(): PrStateSource {
  return stubSource({
    pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
      pullRequest: {
        state: "OPEN",
        number: 9,
        mergeable: "MERGEABLE",
        isDraft: false,
        headRefOid: "cafebabe",
        headRefName: "feature/x",
        baseRefName: "main",
      baseRefOid: "basebase",
        author: { login: "someone" },
        labels: [],
        reviewRequests: [],
      },
      defaultBranch: "main",
    defaultBranchOid: "basebase",
      checkRollup: [
        { name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" },
        { name: "ci / windows", status: "COMPLETED", conclusion: "FAILURE" },
      ],
      checkRollupPageInfo: { hasNextPage: false, endCursor: null },
      reviewRequests: [],
      reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
    }),
    reviewThreadsPage: async (): Promise<ReviewThreadPage> => ({
      nodes: [
        { isResolved: false, isOutdated: false },
        { isResolved: false, isOutdated: false },
      ],
      hasNextPage: false,
      endCursor: null,
    }),
  });
}

describe("prReady -- every CON-32 row is reported, not the first failure alone (zheref/nen#248)", () => {
  it("--json: a red check AND unresolved threads are BOTH in `failing`; firstFailing and the exit code are unchanged", async () => {
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(redCheckAndThreads()));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.firstFailing).toBe("checks-green");
    expect(report.failing).toEqual(["checks-green", "unresolved-threads"]);
    expect(report.gateLine).toBe("caller-supplied judgement (not an authoritative verdict): not-ready: required checks reported but are not all green (CON-32a) — failing: ci / windows (FAILURE)");
    const threads = report.conjuncts.find((c): boolean => c.id === "unresolved-threads");
    expect(threads?.status).toBe("failed");
    expect(threads?.reason).toBe("not-ready: 2 unresolved review thread(s) (CON-32d)");
  });

  it("--explain lists every failing row, and the thread row reads FAILED rather than unevaluated", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set(["explain"]) }), io, stubDeps(redCheckAndThreads()));
    const text = out.join("\n");
    expect(text).toContain("failing rows (2): 2 CON-32(a) (checks-green), 6 CON-32(d) (unresolved-threads)");
    expect(text).toMatch(/6\s+FAILED\s+CON-32\(d\)\s+Zero unresolved review threads/);
    expect(text).not.toMatch(/unevaluated/);
  });

  it("the plain line stays the first failure; every OTHER failing row follows it", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set() }), io, stubDeps(redCheckAndThreads()));
    expect(out[0]).toBe("zheref/example#9: caller-supplied judgement (not an authoritative verdict): not-ready: required checks reported but are not all green (CON-32a) — failing: ci / windows (FAILURE)");
    expect(out).toContain("  also FAILED CON-32(d): not-ready: 2 unresolved review thread(s) (CON-32d)");
  });

  it("an unevaluated report names the missing fact on every row, never a blanket `unevaluated`", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(null));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.failing).toEqual([]);
    expect(report.judgedHead).toBeNull();
    for (const conjunct of report.conjuncts) {
      expect(conjunct.status).toBe("unevaluated");
      expect(conjunct.missing).toBe("GitHub could not be read (no usable token, so GitHub could not be read)");
    }
  });
});

// ── zheref/nen#245: the head the verdict judged ────────────────────────────

const ORIGIN = ["git@github.com:zheref/example.git"];

describe("prReady -- the judged head is always stated (zheref/nen#245)", () => {
  it("--json carries `judgedHead` as a field, equal to meta.headSha", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(stubSource()));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.judgedHead).toBe("cafebabe");
    expect(report.meta.headSha).toBe("cafebabe");
    expect(report.localHead).toBeNull();
    expect(report.meta.requiredHead).toBeNull();
  });

  it("--explain states the judged head on its second line", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set(["explain"]) }), io, stubDeps(stubSource()));
    expect(out[1]).toMatch(/^ {2}judged head: cafebabe /);
  });
});

describe("prReady -- local tip differs from GitHub's head: a warning naming both SHAs, in every mode (zheref/nen#245)", () => {
  const behind: LocalCheckout = { branch: "feature/x", sha: "0123456789abcdef", remoteUrls: ORIGIN };

  it("--json: `localHead.matches` is false and meta.warnings names both SHAs; the verdict is unchanged", async () => {
    const { io, out } = capture();
    const code = await prReady(input(), io, stubDeps(stubSource(), behind));
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("ready");
    expect(report.localHead).toEqual({ branch: "feature/x", sha: "0123456789abcdef", matches: false });
    const warning = report.meta.warnings.find((w): boolean => w.startsWith("head mismatch:"));
    expect(warning).toContain("cafebabe");
    expect(warning).toContain("0123456789abcdef");
  });

  it("plain: the warning follows the verdict line", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set() }), io, stubDeps(stubSource(), behind));
    expect(out[0]).toBe("zheref/example#9: caller-supplied judgement (not an authoritative verdict): ready");
    expect(out.join("\n")).toMatch(/warning: head mismatch: .*cafebabe.*0123456789abcdef/);
  });

  it("--explain: the warning is printed", async () => {
    const { io, out } = capture();
    await prReady(input({ booleans: new Set(["explain"]) }), io, stubDeps(stubSource(), behind));
    expect(out.join("\n")).toMatch(/warning: head mismatch: .*cafebabe.*0123456789abcdef/);
  });

  it("a matching local tip is recorded and warns about nothing", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(stubSource(), { ...behind, sha: "CAFEBABE" }));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.localHead?.matches).toBe(true);
    expect(report.meta.warnings.some((w): boolean => w.startsWith("head mismatch:"))).toBe(false);
  });

  it("a different branch is not a checkout of the PR's head branch: no localHead, no warning", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(stubSource(), { ...behind, branch: "main" }));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.localHead).toBeNull();
    expect(report.meta.warnings).toEqual([]);
  });

  it("the same branch name in a checkout whose remotes name another repository is not this PR's checkout", async () => {
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(stubSource(), { ...behind, remoteUrls: ["https://github.com/someone/else.git"] }));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.localHead).toBeNull();
  });
});

describe("prReady -- --require-head <sha> (zheref/nen#245)", () => {
  it("a NON-matching SHA exits 8 with status head-mismatch, prints both SHAs, and NO verdict", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "require-head": "0123456789abcdef" } }),
      io,
      stubDeps(stubSource()),
    );
    expect(code).toBe(EXIT_HEAD_MISMATCH);
    expect(code).toBe(8);
    const report = JSON.parse(out.join("\n")) as Record<string, unknown>;
    expect(report["contract"]).toBe(HEAD_MISMATCH_CONTRACT);
    expect(report["status"]).toBe("head-mismatch");
    expect(report["requiredHead"]).toBe("0123456789abcdef");
    expect(report["githubHead"]).toBe("cafebabe");
    // No verdict, no table: nothing a consumer could quote as ready/not-ready.
    expect(report).not.toHaveProperty("verdict");
    expect(report).not.toHaveProperty("gateLine");
    expect(report).not.toHaveProperty("conjuncts");
  });

  it("plain mode: one head-mismatch line naming both SHAs, the reason on stderr, never `ready`", async () => {
    const { io, out, err } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "require-head": "0123456" }, booleans: new Set() }),
      io,
      stubDeps(stubSource()),
    );
    expect(code).toBe(8);
    expect(out).toEqual(["zheref/example#9: head-mismatch: required 0123456, GitHub's head is cafebabe"]);
    expect(err.join("\n")).toContain("No verdict was decided");
    expect(out.join("\n")).not.toMatch(/: (not-)?ready/);
  });

  it("--explain on a mismatch prints the same head-mismatch line and no table", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "require-head": "0123456" }, booleans: new Set(["explain"]) }),
      io,
      stubDeps(stubSource()),
    );
    expect(code).toBe(8);
    expect(out.join("\n")).not.toContain("What the gate does NOT decide");
  });

  it("a MATCHING SHA (full, abbreviated, any case) leaves the verdict exactly as it would be without the flag", async () => {
    const plain = capture();
    const baseline = await prReady(input(), plain.io, stubDeps(stubSource()));
    const baselineReport = JSON.parse(plain.out.join("\n")) as ReadyReport;
    for (const sha of ["cafebabe", "CAFEBAB"]) {
      const { io, out } = capture();
      const code = await prReady(
        input({ values: { ...input().values, "require-head": sha } }),
        io,
        stubDeps(stubSource()),
      );
      expect(code).toBe(baseline);
      const report = JSON.parse(out.join("\n")) as ReadyReport;
      expect(report.verdict).toBe(baselineReport.verdict);
      expect(report.gateLine).toBe(baselineReport.gateLine);
      expect(report.conjuncts).toEqual(baselineReport.conjuncts);
      expect(report.meta.requiredHead).toBe(sha);
    }
  });

  it("a malformed SHA is a usage error (exit 2) before GitHub is read", async () => {
    const { io, err } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "require-head": "not-a-sha" } }),
      io,
      stubDeps(stubSource()),
    );
    expect(code).toBe(2);
    expect(err.join("\n")).toMatch(/--require-head takes a commit SHA/);
  });

  it("GitHub answering no head matches nothing: head-mismatch, never a verdict", async () => {
    const headless = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        pullRequest: {
          state: "OPEN",
          number: 9,
          mergeable: "MERGEABLE",
          isDraft: false,
          headRefOid: "",
          headRefName: "feature/x",
          baseRefName: "main",
      baseRefOid: "basebase",
          author: { login: "someone" },
          labels: [],
          reviewRequests: [],
        },
        defaultBranch: "main",
    defaultBranchOid: "basebase",
        checkRollup: [{ name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" }],
        checkRollupPageInfo: { hasNextPage: false, endCursor: null },
        reviewRequests: [],
        reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
      }),
    });
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "require-head": "cafebabe" } }),
      io,
      stubDeps(headless),
    );
    expect(code).toBe(8);
    const report = JSON.parse(out.join("\n")) as Record<string, unknown>;
    expect(report["githubHead"]).toBeNull();
  });
});

describe("remoteNamesRepo", () => {
  it("matches https, scp-style and ssh URLs, with or without .git, case-insensitively", () => {
    for (const url of [
      "https://github.com/zheref/example.git",
      "https://github.com/Zheref/Example",
      "git@github.com:zheref/example.git",
      "ssh://git@github.com/zheref/example/",
    ]) {
      expect(remoteNamesRepo(url, "zheref", "example")).toBe(true);
    }
    expect(remoteNamesRepo("https://github.com/zheref/example-two.git", "zheref", "example")).toBe(false);
    expect(remoteNamesRepo("https://github.com/notzheref/example.git", "zheref", "example")).toBe(false);
  });

  it("validates the HOST, never the trailing slug alone (Copilot, zheref/nen#255)", () => {
    for (const url of [
      "https://github.com.evil/zheref/example.git",
      "https://evil.example/zheref/example.git",
      "git@gitlab.com:zheref/example.git",
      "/home/someone/src/zheref/example",
      "../zheref/example",
      "C:/src/zheref/example",
      "file:///srv/git/zheref/example.git",
      "https://github.com/zheref/example/extra",
      "",
    ]) {
      expect(remoteNamesRepo(url, "zheref", "example")).toBe(false);
    }
  });

  it("accepts credentials, a port, git://, and GitHub's own ssh.github.com endpoint", () => {
    for (const url of [
      "https://x-access-token:abc@github.com/zheref/example.git",
      "ssh://git@ssh.github.com:443/zheref/example.git",
      "git://github.com/zheref/example.git",
      "github.com:zheref/example",
    ]) {
      expect(remoteNamesRepo(url, "zheref", "example")).toBe(true);
    }
  });
});

describe("prReady -- an unevaluated report never carries an unverified requiredHead (Copilot, zheref/nen#255)", () => {
  it("--require-head given, GitHub never read: meta.requiredHead is null, never the requested value", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, "require-head": "cafebabe" } }),
      io,
      stubDeps(null),
    );
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("unevaluated");
    expect(report.meta.requiredHead).toBeNull();
  });
});

describe("prReady -- declared checks.excluded (zheref/nen#249)", () => {
  const WINDOWS = 'check (Windows, ["self-hosted","Windows","X64"])';
  const FIXTURE = JSON.parse(readFileSync(schemaPath(BANKAI_REPO, GATES_FILE), "utf8")) as Record<string, unknown>;
  const RULING = {
    name: "check (Windows*",
    match: "glob",
    reason: "no Windows runner exists",
    ruled: "2024-12-01",
    until: "2025-06-30",
  };
  const NOTICE = `excluded by declaration: ${WINDOWS} — no Windows runner exists (ruled 2024-12-01, until 2025-06-30)`;
  const dirs: string[] = [];
  afterEach((): void => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function gatesText(excluded: Record<string, unknown>[] | null): string {
    return JSON.stringify(excluded === null ? FIXTURE : { ...FIXTURE, checks: { excluded } });
  }
  /** The LOCAL file under --gates: what a worktree on the PR's own head holds. */
  function localGates(excluded: Record<string, unknown>[] | null): string {
    const dir = mkdtempSync(join(tmpdir(), "nen-249-"));
    dirs.push(dir);
    const path = join(dir, "gates.json");
    writeFileSync(path, gatesText(excluded));
    return path;
  }
  /** A source with a red Windows leg, whose BASE holds `atBase` (null: no file). */
  function withRedWindows(atBase: (path: string, ref: string) => Promise<string | null>, defaultSha = "basebase"): PrStateSource {
    return stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => ({
        pullRequest: {
          state: "OPEN",
          number: 9,
          mergeable: "MERGEABLE",
          isDraft: false,
          headRefOid: "cafebabe",
          headRefName: "feature/x",
          baseRefName: "main",
          baseRefOid: "basebase",
          author: { login: "someone" },
          labels: [],
          reviewRequests: [],
        },
        defaultBranch: "main",
    defaultBranchOid: defaultSha,
        checkRollup: [
          { name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" },
          { name: WINDOWS, status: "COMPLETED", conclusion: "FAILURE" },
        ],
        checkRollupPageInfo: { hasNextPage: false, endCursor: null },
        reviewRequests: [],
        reviewRequestsPageInfo: { hasNextPage: false, endCursor: null },
      }),
      fileAtRef: async (_repo: PrRef, path: string, ref: string): Promise<string | null> => atBase(path, ref),
    });
  }
  const baseDeclares =
    (excluded: Record<string, unknown>[] | null) =>
    async (path: string, ref: string): Promise<string | null> => {
      expect(path).toBe("nen/gates.json");
      expect(ref).toBe("basebase");
      return excluded === null ? null : gatesText(excluded);
    };
  const run = async (
    source: PrStateSource | null,
    local: Record<string, unknown>[] | null,
    mode: "json" | "explain" | "plain" = "json",
  ): Promise<{ code: number; out: string[]; report: ReadyReport | null }> => {
    const { io, out } = capture();
    const code = await prReady(
      input({
        values: { ...input().values, gates: localGates(local) },
        booleans: new Set(mode === "plain" ? [] : [mode]),
      }),
      io,
      stubDeps(source),
    );
    return { code, out, report: mode === "json" ? (JSON.parse(out.join("\n")) as ReadyReport) : null };
  };

  it.each(["base-only", "default-only", "changed-until", "shared"])("intersects pinned stacked-base/default declarations: %s", async (scenario) => {
    const reads: string[] = [];
    const src = withRedWindows(async (_path, ref) => {
      if (_path === "nen/workflow.json") return null;
      reads.push(ref);
      if (ref === "basebase") return gatesText(scenario === "default-only" ? [] : [RULING]);
      expect(ref).toBe("default123");
      return gatesText(scenario === "base-only" ? [] : scenario === "changed-until" ? [{ ...RULING, until: "2025-06-29" }] : [RULING]);
    }, "default123");
    const { code, report } = await run(src, [RULING]);
    expect(reads).toEqual(["basebase", "default123"]);
    expect(code).toBe(scenario === "shared" ? 0 : 1);
    expect(report?.meta.declaredExclusions).toHaveLength(scenario === "shared" ? 1 : 0);
    expect(report?.meta.declaredExclusionsSource).toBe("zheref/example@basebase and zheref/example@default123 (intersection)");
    if (scenario !== "shared") expect(report?.meta.warnings.join("\n")).toContain(scenario === "default-only" ? "pull request's base (zheref/example@basebase" : "default-branch tip (zheref/example@default123");
  });

  it.each(["missing", "failed", "absent", "malformed"])("default tip %s never authorises a base exclusion in any output mode", async (kind) => {
    for (const mode of ["json", "explain", "plain"] as const) {
      const src = withRedWindows(async (_path, ref) => {
        if (ref === "basebase") return gatesText([RULING]);
        expect(ref).toBe("default123");
        if (kind === "failed") throw new Error("HTTP 403 at default");
        return kind === "absent" ? null : "not JSON";
      }, kind === "missing" ? "" : "default123");
      const result = await run(src, [RULING], mode);
      expect(result.code).toBe(1);
      expect(result.out.join("\n")).toContain("default-branch tip");
      expect(result.out.join("\n")).toContain("NOT honoured");
    }
  });

  it("an exclusion present AT THE BASE is honoured: ready, named with its reason in --json", async () => {
    const { code, report } = await run(withRedWindows(baseDeclares([RULING])), null);
    expect(code).toBe(0);
    expect(report?.verdict).toBe("ready");
    expect(report?.meta.excludedChecks).toEqual([]);
    expect(report?.meta.declaredExclusions).toEqual([{ ...RULING, status: "honoured", matched: [WINDOWS] }]);
    expect(report?.conjuncts.find((c): boolean => c.id === "checks-green")?.note).toContain(NOTICE);
    expect(report?.meta.warnings).toContain(NOTICE);
    expect(report?.meta.declaredExclusionsSource).toBe("zheref/example@basebase and zheref/example@basebase (intersection)");
    expect(report?.meta.notes).toEqual([]);
  });

  it("without --gates, reads identities AND exclusions from the base; a base with no file gives no verdict (N8, zheref/nen#372)", async () => {
    const root = mkdtempSync(join(tmpdir(), "nen-249-checkout-"));
    dirs.push(root);
    mkdirSync(join(root, "nen"), { recursive: true });
    writeFileSync(join(root, "nen", "gates.json"), gatesText([RULING]));
    const own = async (source: PrStateSource): Promise<ReadyReport> => {
      const { io, out } = capture();
      await prReady(
        input({ values: { "gh-repo": "zheref/example" }, repoFlag: root }),
        io,
        stubDeps(source),
      );
      return JSON.parse(out.join("\n")) as ReadyReport;
    };
    const atBase = await own(withRedWindows(baseDeclares([RULING])));
    expect(atBase.meta.identities).toEqual({
      source: "schema",
      path: "zheref/example@basebase:nen/gates.json",
      read: "base",
    });
    expect(atBase.verdict).toBe("ready");
    expect(atBase.meta.declaredExclusions[0]?.status).toBe("honoured");
    // A base declaring NO file never applies the checkout's (hanten round 1,
    // Feitan 1): no verdict, and the checkout's file is named as not applied.
    const headOnly = await own(withRedWindows(baseDeclares(null)));
    expect(headOnly.verdict).toBe("unevaluated");
    expect(headOnly.meta.identities).toEqual({
      source: "schema",
      path: join(root, "nen", "gates.json"),
      read: "local-unverified",
    });
    expect(headOnly.gateLine).toMatch(/^unevaluated: no gate to apply: the pull request's base \(zheref\/example@basebase:nen\/gates\.json\) declares no nen\/gates\.json/);
  });

  it("a PR whose HEAD adds an exclusion for its own red check reads not-ready, and says why (Feitan F1)", async () => {
    const { code, report } = await run(withRedWindows(baseDeclares(null)), [RULING]);
    expect(code).toBe(1);
    expect(report?.verdict).toBe("not-ready");
    expect(report?.meta.declaredExclusions).toEqual([]);
    expect(report?.meta.warnings).toContain(
      "declared exclusion 'check (Windows*' NOT honoured: the complete declaration is not authorised by the pull request's base (zheref/example@basebase:nen/gates.json) and the default-branch tip (zheref/example@basebase:nen/gates.json). Both pinned sources must declare the same match, name, reason, ruled and until.",
    );
  });

  it("undeclared anywhere, the same rollup is not-ready", async () => {
    const { code, report } = await run(withRedWindows(baseDeclares(null)), null);
    expect(code).toBe(1);
    expect(report?.meta.declaredExclusions).toEqual([]);
    expect(report?.meta.warnings).toEqual([]);
  });

  it("a base read that FAILS honours no exclusion, and says so", async () => {
    const failing = withRedWindows(async (): Promise<string | null> => {
      throw new Error("HTTP 403: Resource not accessible by integration");
    });
    const { code, report } = await run(failing, [RULING]);
    expect(code).toBe(1);
    expect(report?.meta.declaredExclusions).toEqual([]);
    expect(report?.meta.warnings.join("\n")).toMatch(
      /declared check exclusions NOT honoured: the pull request's base could not be read \(HTTP 403[\s\S]*every check counts on CON-32\(a\)/,
    );
  });

  it("a base file with a MISSING or UNSUPPORTED version supplies no exclusion, and says so (Copilot on #359)", async () => {
    for (const version of [undefined, 2]) {
      const raw = { ...FIXTURE, version, checks: { excluded: [RULING] } };
      const source = withRedWindows(async (): Promise<string | null> => JSON.stringify(raw));
      const { code, report } = await run(source, [RULING]);
      expect(code, String(version)).toBe(1);
      expect(report?.meta.declaredExclusions, String(version)).toEqual([]);
      expect(report?.meta.warnings.join("\n"), String(version)).toMatch(/NOT honoured: [\s\S]*at version, /);
    }
  });

  it("control characters in labels and declared text never reach a rendered line; --json keeps them (Copilot on #359)", async () => {
    const EVIL = "check (Windows\u001b[2J\r\nfake: ready";
    const evil = { ...RULING, name: "check (Windows*", reason: "no runner\u001b[31m\r\ninjected", until: "2025-06-30" };
    const source = (): PrStateSource => {
      const base = withRedWindows(baseDeclares([evil]));
      return {
        ...base,
        pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => {
          const snapshot = await base.pullRequestSnapshot(repo, n);
          return {
            ...snapshot,
            checkRollup: [
              { name: "ci / build", status: "COMPLETED", conclusion: "SUCCESS" },
              { name: EVIL, status: "COMPLETED", conclusion: "FAILURE" },
            ],
          };
        },
      };
    };
    for (const mode of ["plain", "explain"] as const) {
      const { out } = await run(source(), null, mode);
      const text = out.join("\n");
      expect(text, mode).toContain("excluded by declaration: check (Windows[2Jfake: ready — no runner[31minjected");
      for (const line of out) expect(line, mode).not.toMatch(/[\u0000-\u001F\u007F-\u009F]/);
    }
    const { report } = await run(source(), null);
    expect(report?.meta.declaredExclusions[0]?.matched).toEqual([EVIL]);
    expect(report?.meta.declaredExclusions[0]?.reason).toBe(evil.reason);
    expect(report?.meta.warnings.join("\n")).toContain(EVIL);
  });

  it("a malformed block AT THE BASE honours nothing, and says so", async () => {
    const { code, report } = await run(withRedWindows(baseDeclares([{ ...RULING, until: "2025/06/30" }])), [RULING]);
    expect(code).toBe(1);
    expect(report?.meta.warnings.join("\n")).toMatch(/NOT honoured: [\s\S]*checks\.excluded\[0\]\.until/);
  });

  it("with NOTHING declared locally, a failed base read is a quiet note, not a warning -- the verdict stays strict (N3)", async () => {
    const failing = withRedWindows(async (): Promise<string | null> => {
      throw new Error("HTTP 403: Resource not accessible by integration");
    });
    const json = await run(failing, null);
    expect(json.code).toBe(1);
    expect(json.report?.meta.warnings).toEqual([]);
    expect(json.report?.meta.notes).toEqual([
      "could not confirm the pull request's base declares no exclusion: the pull request's base could not be read (HTTP 403: Resource not accessible by integration) at zheref/example@basebase:nen/gates.json. No declared exclusion was applied; every check counts on CON-32(a).",
      "could not confirm the default-branch tip declares no exclusion: the default-branch tip could not be read (HTTP 403: Resource not accessible by integration) at zheref/example@basebase:nen/gates.json. No declared exclusion was applied; every check counts on CON-32(a).",
    ]);
    const plain = await run(failing, null, "plain");
    expect(plain.out.join("\n")).not.toMatch(/could not confirm|NOT honoured/);
    const explain = await run(failing, null, "explain");
    expect(explain.out.join("\n")).toContain("  note: could not confirm the pull request's base declares no exclusion");
  });

  it("a transport that cannot read files, or a PR with no base commit, honours none", async () => {
    const noReader = withRedWindows(baseDeclares([RULING]));
    delete (noReader as { fileAtRef?: unknown }).fileAtRef;
    const a = await run(noReader, [RULING]);
    expect(a.code).toBe(1);
    expect(a.report?.meta.warnings.join("\n")).toMatch(/cannot read files at a commit/);
    const withBase = withRedWindows(baseDeclares([RULING]));
    const noBase: PrStateSource = {
      ...withBase,
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => {
        const snapshot = await withBase.pullRequestSnapshot(repo, n);
        return { ...snapshot, pullRequest: { ...snapshot.pullRequest, baseRefOid: undefined } } as PullRequestSnapshot;
      },
    };
    const b = await run(noBase, [RULING]);
    expect(b.code).toBe(1);
    expect(b.report?.meta.warnings.join("\n")).toMatch(/GitHub answered no base commit/);
  });

  it("the DEFAULT output prints the notice right after the judged-head line, once (Feitan F2)", async () => {
    const { out } = await run(withRedWindows(baseDeclares([RULING])), null, "plain");
    expect(out[0]).toBe("zheref/example#9: ready");
    expect(out[2]).toBe(`  ${NOTICE}`);
    expect(out.filter((line): boolean => line.includes("excluded by declaration")).length).toBe(1);
  });

  it("--explain names the exclusion, its reason and what it removed", async () => {
    const { out } = await run(withRedWindows(baseDeclares([RULING])), null, "explain");
    const text = out.join("\n");
    expect(text).toContain(
      `declared exclusion: glob 'check (Windows*' — no Windows runner exists (ruled 2024-12-01, until 2025-06-30) · removed from CON-32(a): ${WINDOWS}`,
    );
    expect(text).not.toContain("warning: excluded by declaration");
  });

  it("past its until date it is not honoured: not-ready, named EXPIRED in --explain and in meta.warnings", async () => {
    const expired = { ...RULING, until: "2024-12-31" };
    const json = await run(withRedWindows(baseDeclares([expired])), null);
    expect(json.code).toBe(1);
    expect(json.report?.meta.declaredExclusions[0]?.status).toBe("expired");
    expect(json.report?.meta.warnings.some((w): boolean => /EXPIRED — until 2024-12-31 has passed/.test(w))).toBe(true);
    const explain = await run(withRedWindows(baseDeclares([expired])), null, "explain");
    expect(explain.out.join("\n")).toContain(
      `declared exclusion EXPIRED, not honoured: glob 'check (Windows*' — no Windows runner exists (ruled 2024-12-01, until 2024-12-31) · labels matched but not removed by this declaration: ${WINDOWS}`,
    );
  });

  it("an unevaluated report names the local declarations as in-force, matched null -- nothing was applied (N7)", async () => {
    const { report } = await run(null, [RULING]);
    expect(report?.verdict).toBe("unevaluated");
    expect(report?.meta.declaredExclusions).toEqual([{ ...RULING, status: "in-force", matched: null }]);
    // ...marked as the LOCAL file's, never checked against the base (N5).
    expect(report?.meta.declaredExclusionsSource).toBe("local-unverified");
    const { io, out } = capture();
    await prReady(
      input({ values: { ...input().values, gates: localGates([RULING]) }, booleans: new Set(["explain"]) }),
      io,
      stubDeps(null),
    );
    expect(out.join("\n")).toContain(
      "declared exclusion (in force by its dates; not applied): glob 'check (Windows*' — no Windows runner exists (ruled 2024-12-01, until 2025-06-30) · local, not verified at base",
    );
  });

  it("a malformed LOCAL declaration is refused at load, never read as something else", async () => {
    const { io, err } = capture();
    const code = await prReady(
      input({ values: { ...input().values, gates: localGates([{ ...RULING, reason: undefined }]) } }),
      io,
      stubDeps(withRedWindows(baseDeclares(null))),
    );
    expect(code).toBe(2);
    expect(err.join("\n")).toMatch(/checks\.excluded\[0\]\.reason/);
  });
});

// ── every nen/gates.json input at the base (zheref/nen#372) ─────────────────

describe("prReady -- every nen/gates.json input is read at the PR's base (zheref/nen#372)", () => {
  const dirs: string[] = [];
  afterEach((): void => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  // The BASE's rules: one reviewer, owed a round at head, posting as exactly
  // `rev-bot[bot]`. Nothing else satisfies it.
  // A delivery author nobody here is, so the CON-40 carve-out never fires.
  const DELIVERY = { author_pattern: { pattern: "^delivery-bot\\[bot\\]$", ignoreCase: false }, head_ref_prefixes: ["integration/"], labels: [] };
  const STRICT = {
    $schema: "nen.gates/v1", version: 1,
    delivery: DELIVERY,
    reviewers: [{ name: "rev", login_pattern: { pattern: "^rev-bot\\[bot\\]$", ignoreCase: false } }],
    approval_policy: "review-round-only",
    default_approvers: [],
    base_reviewers: ["rev"],
  };
  // The HEAD's edit: the same reviewer, its pattern widened to admit the PR's
  // own author -- the shape Feitan named on #264.
  const LOOSE_LOGIN = {
    ...STRICT,
    reviewers: [{ name: "rev", login_pattern: { pattern: "^(rev-bot\\[bot\\]|intruder)$", ignoreCase: false } }],
  };
  // A quorum of two over two bots, where only one has a round.
  const QUORUM_OF_TWO = {
    $schema: "nen.gates/v1", version: 1,
    delivery: DELIVERY,
    reviewers: [
      { name: "alpha", login_pattern: { pattern: "^alpha\\[bot\\]$", ignoreCase: false } },
      { name: "beta", login_pattern: { pattern: "^beta\\[bot\\]$", ignoreCase: false } },
    ],
    approval_policy: "review-round-only",
    default_approvers: [],
    base_reviewers: ["alpha"],
    round_quorum: { any_of: ["alpha", "beta"], minimum: 2 },
  };
  const QUORUM_OF_ONE = { ...QUORUM_OF_TWO, round_quorum: { any_of: ["alpha", "beta"], minimum: 1 } };

  /** A checkout -- the PR's own head, as a worktree holds it -- carrying `local`. */
  function checkout(local: Record<string, unknown>): string {
    const root = mkdtempSync(join(tmpdir(), "nen-372-"));
    dirs.push(root);
    mkdirSync(join(root, "nen"), { recursive: true });
    writeFileSync(join(root, "nen", "gates.json"), JSON.stringify(local));
    return root;
  }
  /** A green PR reviewed at head by `logins`, whose BASE answers `atBase`. */
  function source(logins: readonly string[], atBase: () => Promise<string | null>): PrStateSource {
    return stubSource({
      reviews: async (): Promise<unknown[]> =>
        logins.map((login) => ({ user: { login }, state: "COMMENTED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" })),
      fileAtRef: async (_repo: PrRef, path: string, ref: string): Promise<string | null> => {
        expect(path).toBe("nen/gates.json");
        expect(ref).toBe("basebase");
        return atBase();
      },
    });
  }
  const declares = (value: Record<string, unknown>) => async (): Promise<string | null> => JSON.stringify(value);
  const run = async (
    root: string,
    src: PrStateSource | null,
    mode: "json" | "explain" | "plain" = "json",
    values: Record<string, string> = {},
    extra: readonly string[] = [],
  ): Promise<{ code: number; out: string[]; report: ReadyReport | null }> => {
    const { io, out, err } = capture();
    const code = await prReady(
      input({
        values: { "gh-repo": "zheref/example", ...values },
        repoFlag: root,
        booleans: new Set([...(mode === "plain" ? [] : [mode]), ...extra]),
      }),
      io,
      stubDeps(src),
    );
    // A refusal prints nothing on stdout; name it rather than failing on the parse.
    expect(code === 2 ? err.join("\n") : "", "refused").toBe("");
    return { code, out, report: mode === "json" ? (JSON.parse(out.join("\n")) as ReadyReport) : null };
  };

  it("a head that loosens login_pattern does not change the verdict: the base's pattern decides", async () => {
    const root = checkout(LOOSE_LOGIN);
    const strictBase = await run(root, source(["intruder"], declares(STRICT)));
    expect(strictBase.code).toBe(1);
    expect(strictBase.report?.verdict).toBe("not-ready");
    expect(strictBase.report?.meta.identities).toEqual({
      source: "schema",
      path: "zheref/example@basebase:nen/gates.json",
      read: "base",
    });
    expect(strictBase.report?.meta.warnings).toEqual([]);
    // The control: the SAME head, judged by its own file because the base
    // carries the loose one too, reads ready -- so it was the base's pattern,
    // and nothing else, that held the PR above.
    const looseBase = await run(root, source(["intruder"], declares(LOOSE_LOGIN)));
    expect(looseBase.report?.verdict).toBe("ready");
  });

  it("a head that loosens round_quorum does not change the verdict: the base's minimum decides", async () => {
    const root = checkout(QUORUM_OF_ONE);
    const strictBase = await run(root, source(["alpha[bot]"], declares(QUORUM_OF_TWO)));
    expect(strictBase.code).toBe(1);
    expect(strictBase.report?.verdict).toBe("not-ready");
    expect(strictBase.report?.gateLine).toMatch(/quorum/);
    const looseBase = await run(root, source(["alpha[bot]"], declares(QUORUM_OF_ONE)));
    expect(looseBase.report?.verdict).toBe("ready");
  });

  it("the base's file decides even when the checkout's is STRICTER: the base is the source, not the stricter of the two", async () => {
    const root = checkout(QUORUM_OF_TWO);
    const { report } = await run(root, source(["alpha[bot]"], declares(QUORUM_OF_ONE)));
    expect(report?.verdict).toBe("ready");
    expect(report?.meta.identities.read).toBe("base");
  });

  it("a base read that FAILS falls back to the local file, and every output says so", async () => {
    const root = checkout(LOOSE_LOGIN);
    const failing = (): PrStateSource =>
      source(["intruder"], async (): Promise<string | null> => {
        throw new Error("HTTP 403: Resource not accessible by integration");
      });
    const json = await run(root, failing());
    expect(json.report?.verdict).toBe("ready");
    expect(json.report?.meta.identities).toEqual({
      source: "schema",
      path: join(root, "nen", "gates.json"),
      read: "local-fallback",
    });
    const warning = `gate inputs read from the LOCAL ${join(root, "nen", "gates.json")}, NOT the pull request's base (zheref/example@basebase:nen/gates.json): the base could not be read (HTTP 403: Resource not accessible by integration). In a worktree the local file is the pull request's own head, so the reviewers, rounds, quorum, approvals and carve-outs this verdict applied may be ones the base has not merged; 'pr merge' and 'watch until --until ready' refuse a verdict that rests on them.`;
    expect(json.report?.meta.warnings).toEqual([warning]);
    const plain = await run(root, failing(), "plain");
    expect(plain.out).toContain(`  warning: ${warning}`);
    const explain = await run(root, failing(), "explain");
    expect(explain.out.join("\n")).toContain("(LOCAL fallback -- the base could not supply it; see the warning)");
  });

  it("a base file this build REFUSES never falls back: no verdict, whatever the checkout carries (hanten round 1, Feitan 2)", async () => {
    const root = checkout(LOOSE_LOGIN);
    for (const [label, text] of [
      ["unread key", JSON.stringify({ ...STRICT, future_stricter_rule: {} })],
      ["not JSON", "{ not json"],
      ["unsupported version", JSON.stringify({ ...STRICT, $schema: "nen.gates/v1", version: 2 })],
    ] as const) {
      const { code, report } = await run(root, source(["intruder"], async (): Promise<string | null> => text));
      expect(code, label).toBe(1);
      expect(report?.verdict, label).toBe("unevaluated");
      expect(report?.meta.identities.read, label).toBe("local-unverified");
      expect(report?.gateLine, label).toMatch(
        /^unevaluated: no gate to apply: this nen cannot read the gate the pull request's base declares \(zheref\/example@basebase:nen\/gates\.json: /,
      );
      expect(report?.remedy, label).toMatch(/^Upgrade nen to a build that reads the base's gates file/);
      expect(report?.conjuncts.every((c): boolean => c.status === "unevaluated"), label).toBe(true);
      expect(report?.conjuncts[0]?.missing, label).toMatch(/^the gate could not be established \(this nen cannot read/);
    }
  });

  it("a base that declares NO file never applies a head-added one: --reviewers decides, or there is no verdict (Feitan 1)", async () => {
    // Feitan's probe at 31a0818: the head ADDS a gates file widening rev's
    // login to the PR's own author, the base has none, the caller names its
    // own reviewer set.
    const root = checkout(LOOSE_LOGIN);
    const absent = (): PrStateSource => source(["intruder"], async (): Promise<string | null> => null);
    const flagged = await run(root, absent(), "json", { reviewers: "rev", approvers: "" });
    expect(flagged.code).toBe(1);
    expect(flagged.report?.verdict).toBe("not-ready");
    expect(flagged.report?.meta.identities).toEqual({ source: "flags", path: null, read: null });
    expect(flagged.report?.meta.warnings.join("\n")).toContain(
      `declares no nen/gates.json, so no merged ruling states a gate -- and the checkout's own file, in a worktree the pull request's head, is never applied in its place. The identities are --reviewers' own (each name the whole login); the checkout's ${join(root, "nen", "gates.json")} was ignored.`,
    );
    // The control: --reviewers' own login does satisfy the round.
    const own = await run(root, source(["rev"], async (): Promise<string | null> => null), "json", { reviewers: "rev", approvers: "" });
    expect(own.report?.verdict).toBe("ready");
    // No --reviewers: no gate anybody merged, no verdict -- never ready.
    const bare = await run(root, absent());
    expect(bare.code).toBe(1);
    expect(bare.report?.verdict).toBe("unevaluated");
    expect(bare.report?.remedy).toMatch(/^Merge a nen\/gates\.json into the base first, or pass --reviewers a,b,c/);
  });

  it("a PR with no base commit, or a transport that cannot read files, falls back with the reason", async () => {
    const root = checkout(STRICT);
    const noReader = source(["rev-bot[bot]"], declares(STRICT));
    delete (noReader as { fileAtRef?: unknown }).fileAtRef;
    const a = await run(root, noReader);
    expect(a.report?.meta.identities.read).toBe("local-fallback");
    expect(a.report?.meta.warnings.join("\n")).toMatch(/cannot read files at a commit/);
    const withBase = source(["rev-bot[bot]"], declares(STRICT));
    const noBase: PrStateSource = {
      ...withBase,
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => {
        const snapshot = await withBase.pullRequestSnapshot(repo, n);
        return { ...snapshot, pullRequest: { ...snapshot.pullRequest, baseRefOid: undefined } } as PullRequestSnapshot;
      },
    };
    const b = await run(root, noBase);
    expect(b.report?.meta.identities.read).toBe("local-fallback");
    expect(b.report?.meta.warnings.join("\n")).toMatch(/\(zheref\/example@\(unknown base\):nen\/gates\.json\): the base could not be read \(GitHub answered no base commit/);
  });

  it("echoes the BASE reviewer kind, never a local classification", async () => {
    const base = { ...STRICT, base_reviewers: ["alpha"], reviewers: [{ name: "alpha", kind: "bot", login_pattern: { pattern: "^alpha$", ignoreCase: false } }] };
    const root = checkout({ ...base, reviewers: [{ name: "alpha", kind: "human", login_pattern: { pattern: "^alpha$", ignoreCase: false } }] });
    const result = await run(root, source([], declares(base)));
    expect(result.report?.conjuncts.find((row) => row.id === "rounds-owed")?.owedRounds).toEqual([
      { reviewer: "alpha", reason: "no-round-at-head", coveredByQuorum: false, kind: "bot" },
    ]);
  });

  it("the base is read ONCE, and its checks.excluded and identities come from that one read", async () => {
    const root = checkout(STRICT);
    let reads = 0;
    const src = source(["rev-bot[bot]"], async (): Promise<string | null> => {
      reads += 1;
      return JSON.stringify(STRICT);
    });
    const { report } = await run(root, src);
    expect(report?.verdict).toBe("ready");
    expect(reads).toBe(1);
    expect(report?.meta.declaredExclusionsSource).toBe("zheref/example@basebase and zheref/example@basebase (intersection)");
  });

  it("the base's round_policy.stallMinutes is the one applied, not the head's", async () => {
    // Copilot-shaped: bounded-exempt, a request pending since 2024-12-31T23:00Z,
    // judged at 2025-01-01T00:00Z -- 60 minutes. The head declares a 120-minute
    // bound (not stalled); the base 30 (stalled).
    const exempt = (stallMinutes: number): Record<string, unknown> => ({
      $schema: "nen.gates/v1", version: 1,
      delivery: DELIVERY,
      reviewers: [{ name: "bot", login_pattern: { pattern: "^bot\\[bot\\]$", ignoreCase: false }, bounded_policy_exempt: true }],
      approval_policy: "review-round-only",
      default_approvers: [],
      base_reviewers: ["bot"],
      round_policy: { stallMinutes },
    });
    const root = checkout(exempt(120));
    const pending = (atBase: number): PrStateSource => {
      const base = stubSource();
      return {
        ...base,
        reviews: async (): Promise<unknown[]> => [],
        pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => {
          const snapshot = await base.pullRequestSnapshot(repo, n);
          return { ...snapshot, reviewRequests: [{ login: "bot[bot]" }] };
        },
        timeline: async (): Promise<unknown[]> => [
          { event: "review_requested", created_at: "2024-12-31T23:00:00Z", requested_reviewer: { login: "bot[bot]" } },
        ],
        fileAtRef: async (): Promise<string | null> => JSON.stringify(exempt(atBase)),
      };
    };
    const stalled = await run(root, pending(30));
    const notStalled = await run(root, pending(120));
    const row = (report: ReadyReport | null): string | undefined =>
      report?.conjuncts.find((c): boolean => c.id === "round-stalled")?.status;
    expect(stalled.report?.meta.identities.read).toBe("base");
    expect(row(stalled.report)).toBe("failed");
    expect(row(notStalled.report)).toBe("ready");
  });

  it("an explicit --gates is the caller's word: its identities win, and checks.excluded is still the base's", async () => {
    const root = checkout(STRICT);
    const elsewhere = mkdtempSync(join(tmpdir(), "nen-372-caller-"));
    dirs.push(elsewhere);
    const callerFile = join(elsewhere, "caller-gates.json");
    writeFileSync(callerFile, JSON.stringify(LOOSE_LOGIN));
    let reads = 0;
    const src = source(["intruder"], async (): Promise<string | null> => {
      reads += 1;
      return JSON.stringify(STRICT);
    });
    const { report } = await run(root, src, "json", { gates: callerFile });
    expect(report?.verdict).toBe("ready");
    expect(report?.meta.identities).toEqual({ source: "schema", path: callerFile, read: "gates-flag" });
    expect(report?.meta.warnings).toEqual([]);
    // Read once, for the exclusions alone (zheref/nen#249).
    expect(reads).toBe(1);
    expect(report?.meta.declaredExclusionsSource).toBe("zheref/example@basebase and zheref/example@basebase (intersection)");
  });

  it("a --gates naming the checkout's OWN nen/gates.json is the head's file by another spelling: read at the base", async () => {
    const root = checkout(LOOSE_LOGIN);
    for (const spelling of ["nen/gates.json", "./nen/gates.json", join(root, "nen", "gates.json")]) {
      const { report } = await run(root, source(["intruder"], declares(STRICT)), "json", { gates: spelling });
      expect(report?.verdict, spelling).toBe("not-ready");
      expect(report?.meta.identities.read, spelling).toBe("base");
    }
  });

  it("the same FILE under another name -- a hard link, a case-folded spelling -- is still the checkout's own (Feitan 4)", async () => {
    const root = checkout(LOOSE_LOGIN);
    const elsewhere = mkdtempSync(join(tmpdir(), "nen-372-link-"));
    dirs.push(elsewhere);
    const link = join(elsewhere, "linked-gates.json");
    linkSync(join(root, "nen", "gates.json"), link);
    const spellings = [link];
    // Only on a case-insensitive volume (APFS, NTFS) does the folded spelling name the file at all.
    const folded = join(root, "NEN", "GATES.JSON");
    if (existsSync(folded)) spellings.push(folded);
    for (const spelling of spellings) {
      const { report } = await run(root, source(["intruder"], declares(STRICT)), "json", { gates: spelling });
      expect(report?.verdict, spelling).toBe("not-ready");
      expect(report?.meta.identities.read, spelling).toBe("base");
    }
  });

  it("any OTHER --gates file inside the checkout is head content: applied as given, marked local-fallback, warned (Feitan 4)", async () => {
    const root = checkout(STRICT);
    mkdirSync(join(root, "contracts"));
    const inside = join(root, "contracts", "gates.json");
    writeFileSync(inside, JSON.stringify(LOOSE_LOGIN));
    let reads = 0;
    const src = source(["intruder"], async (): Promise<string | null> => {
      reads += 1;
      return JSON.stringify(STRICT);
    });
    const { report } = await run(root, src, "json", { gates: join("contracts", "gates.json") });
    expect(report?.verdict).toBe("ready");
    expect(report?.meta.identities).toEqual({ source: "schema", path: inside, read: "local-fallback" });
    expect(report?.meta.warnings.join("\n")).toContain(
      `--gates '${inside}' names a file inside the --repo checkout (${root}), which in a worktree may be the pull request's own head: it is applied as given, but as possible head content rather than the caller's word`,
    );
    expect(reads).toBe(1);
  });

  it("an unevaluated report AFTER the base was read keeps the base's route and source (Nobunaga 11)", async () => {
    const root = checkout(STRICT);
    const base = source(["rev-bot[bot]"], declares(STRICT));
    const paging: PrStateSource = {
      ...base,
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => {
        const snapshot = await base.pullRequestSnapshot(repo, n);
        return { ...snapshot, checkRollupPageInfo: { hasNextPage: true, endCursor: "c1" } };
      },
      checkRollupPage: async (): Promise<CheckRollupPage> => {
        throw new Error("HTTP 502 on page two");
      },
    };
    const { report } = await run(root, paging);
    expect(report?.verdict).toBe("unevaluated");
    expect(report?.meta.identities).toEqual({
      source: "schema",
      path: "zheref/example@basebase:nen/gates.json",
      read: "base",
    });
    expect(report?.meta.declaredExclusionsSource).toBe("zheref/example@basebase");
  });

  it("an unevaluated report names the local file as local-unverified: the base was never read", async () => {
    const root = checkout(STRICT);
    const { report } = await run(root, null);
    expect(report?.verdict).toBe("unevaluated");
    expect(report?.meta.identities).toEqual({
      source: "schema",
      path: join(root, "nen", "gates.json"),
      read: "local-unverified",
    });
  });

  // ── a head that DELETES its gates file (round 2, Feitan 1) ───────────────
  /** A checkout carrying NO nen/gates.json -- the head removed it. */
  function bare(): string {
    const root = mkdtempSync(join(tmpdir(), "nen-372-bare-"));
    dirs.push(root);
    return root;
  }

  it("a head that removed its gates file does not turn --reviewers into a replacement: the base's quorum still decides", async () => {
    let reads = 0;
    const src = source(["alpha[bot]"], async (): Promise<string | null> => {
      reads += 1;
      return JSON.stringify(QUORUM_OF_TWO);
    });
    const { code, report } = await run(bare(), src, "json", { reviewers: "alpha[bot]" });
    expect(reads).toBe(1);
    expect(code).toBe(1);
    expect(report?.verdict).toBe("not-ready");
    expect(report?.gateLine).toMatch(/quorum/);
    expect(report?.meta.identities).toEqual({ source: "schema", path: "zheref/example@basebase:nen/gates.json", read: "base" });
    expect(report?.meta.warnings).toContain(
      "the checkout carries no nen/gates.json, but the pull request's base does (zheref/example@basebase:nen/gates.json): the base's gate applies, and --reviewers only narrows its configured reviewer set, as it does beside a file. A pull request that removes its gates file does not remove the base's gate.",
    );
    // The control: the same flags against a base declaring a quorum of one read ready.
    const one = await run(bare(), source(["alpha[bot]"], declares(QUORUM_OF_ONE)), "json", { reviewers: "alpha[bot]" });
    expect(one.report?.verdict).toBe("ready");
  });

  it("--reviewers with no gates file anywhere: the base is read, declares none, and the flags are the gate (read null, no warning)", async () => {
    let reads = 0;
    const src = source(["rev"], async (): Promise<string | null> => {
      reads += 1;
      return null;
    });
    const { code, report } = await run(bare(), src, "json", { reviewers: "rev", approvers: "" });
    expect(reads).toBe(1);
    expect(code).toBe(0);
    expect(report?.meta.identities).toEqual({ source: "flags", path: null, read: null });
    expect(report?.meta.warnings).toEqual([]);
  });

  it.each(["json", "plain", "explain"] as const)("caller-supplied gates without base configuration are non-authoritative in %s (#532)", async (mode) => {
    const root = bare();
    const absent = (): PrStateSource => source(["rev"], async (): Promise<string | null> => null);
    const flags = await run(root, absent(), mode, { reviewers: "rev", approvers: "" });
    expect(flags.code).toBe(0);
    expect(flags.out.join("\n")).toContain("caller-supplied judgement (not an authoritative verdict): ready");
    if (mode === "json") {
      expect(flags.report?.authority).toBe("caller-supplied");
      expect(flags.report?.verdict).toBe("ready");
    }
    const elsewhere = mkdtempSync(join(tmpdir(), "nen-532-caller-"));
    dirs.push(elsewhere);
    const callerFile = join(elsewhere, "gates.json");
    writeFileSync(callerFile, JSON.stringify(STRICT));
    const file = await run(root, source(["rev-bot[bot]"], async (): Promise<string | null> => null), mode, { gates: callerFile });
    expect(file.out.join("\n")).toContain("caller-supplied judgement (not an authoritative verdict): ready");
    const unknown = await run(checkout(STRICT), absent(), mode);
    expect(unknown.code).toBe(1);
    expect(unknown.out.join("\n")).toContain("unevaluated: no gate to apply");
  });

  it("--reviewers with no gates file and a base that could not be READ: flags-unverified, warned, and --require-base-gates refuses it", async () => {
    const failing = (): PrStateSource =>
      source(["rev"], async (): Promise<string | null> => {
        throw new Error("HTTP 403");
      });
    const { code, report } = await run(bare(), failing(), "json", { reviewers: "rev", approvers: "" });
    expect(code).toBe(0);
    expect(report?.verdict).toBe("ready");
    expect(report?.meta.identities).toEqual({ source: "flags", path: null, read: "flags-unverified" });
    expect(report?.meta.warnings).toEqual([
      "the pull request's base (zheref/example@basebase:nen/gates.json) could not be read (HTTP 403), so it is unknown whether it declares a gate --reviewers would only narrow: the identities are --reviewers' own, unverified; 'pr merge', 'watch until --until ready' and --require-base-gates refuse a verdict that rests on them.",
    ]);
    const strict = await run(bare(), failing(), "json", { reviewers: "rev", approvers: "" }, ["require-base-gates"]);
    expect(strict.code).toBe(1);
    expect(strict.report?.verdict).toBe("unevaluated");
    expect(strict.report?.gateLine).toBe(
      "unevaluated: --require-base-gates: the gate inputs were not the pull request's base's (meta.identities.read: flags-unverified)",
    );
  });

  it("--reviewers with no gates file and a base file this build refuses: no verdict", async () => {
    const { code, report } = await run(bare(), source(["rev"], async (): Promise<string | null> => "{ not json"), "json", { reviewers: "rev", approvers: "" });
    expect(code).toBe(1);
    expect(report?.verdict).toBe("unevaluated");
    expect(report?.gateLine).toMatch(/^unevaluated: no gate to apply: this nen cannot read the gate the pull request's base declares/);
  });

  it("--require-base-gates: a base-judged or --gates-judged ready stands; a local-fallback ready is unevaluated, exit 1, naming the route (Feitan 2)", async () => {
    const root = checkout(LOOSE_LOGIN);
    const base = await run(root, source(["rev-bot[bot]"], declares(STRICT)), "json", {}, ["require-base-gates"]);
    expect(base.code).toBe(0);
    expect(base.report?.verdict).toBe("ready");
    const elsewhere = mkdtempSync(join(tmpdir(), "nen-372-req-"));
    dirs.push(elsewhere);
    writeFileSync(join(elsewhere, "g.json"), JSON.stringify(LOOSE_LOGIN));
    const flag = await run(root, source(["intruder"], declares(STRICT)), "json", { gates: join(elsewhere, "g.json") }, ["require-base-gates"]);
    expect(flag.code).toBe(0);
    const failing = (): PrStateSource =>
      source(["intruder"], async (): Promise<string | null> => {
        throw new Error("HTTP 403");
      });
    // Without the flag the fallback ready still exits 0 -- the reason the flag exists.
    expect((await run(root, failing())).code).toBe(0);
    const strict = await run(root, failing(), "json", {}, ["require-base-gates"]);
    expect(strict.code).toBe(1);
    expect(strict.report?.verdict).toBe("unevaluated");
    expect(strict.report?.gateLine).toBe(
      "unevaluated: --require-base-gates: the gate inputs were not the pull request's base's (meta.identities.read: local-fallback)",
    );
    expect(strict.report?.meta.identities.read).toBe("local-fallback");
    expect(strict.report?.conjuncts.every((c): boolean => c.status === "unevaluated")).toBe(true);
    expect(strict.report?.meta.warnings.join("\n")).toMatch(/^gate inputs read from the LOCAL /);
  });
});

// ── round_policy.minRounds / maxRounds, counted (zheref/nen#240) ─────────────

describe("prReady -- review rounds counted against round_policy (zheref/nen#240)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  // The bankai fixture, plus the two adopted keys and the Copilot-or-Bugbot
  // quorum, written to a scratch file the verb reads through --gates.
  const gatesWith = (extra: Record<string, unknown>): string => {
    const dir = mkdtempSync(join(tmpdir(), "nen-pr-ready-rounds-"));
    dirs.push(dir);
    const gates = JSON.parse(readFileSync(schemaPath(BANKAI_REPO, GATES_FILE), "utf8")) as Record<string, unknown>;
    const path = join(dir, "gates.json");
    writeFileSync(path, JSON.stringify({ ...gates, ...extra }));
    return path;
  };
  const CAPS = {
    round_policy: { minRounds: 1, maxRounds: 3 },
    round_quorum: { any_of: ["copilot", "bugbot"], minimum: 1 },
  };
  const requested = (login: string, at: string): unknown => ({
    event: "review_requested",
    created_at: at,
    requested_reviewer: { login, node_id: `id-${login}` },
  });
  // THREE requested Copilot rounds, one posted; one sasuke request; and a team
  // request, which names no reviewer and counts toward nobody.
  const threeRounds = (): PrStateSource =>
    stubSource({
      reviews: async (): Promise<unknown[]> => [
        { user: { login: "sasuke" }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
        { user: { login: "tenma" }, state: "APPROVED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" },
        {
          user: { login: "copilot-pull-request-reviewer[bot]" },
          state: "COMMENTED",
          commit_id: "0ldhead",
          submitted_at: "2024-12-31T00:00:00Z",
        },
      ],
      timeline: async (): Promise<unknown[]> => [
        requested("Copilot", "2024-12-30T00:00:00Z"),
        requested("sasuke", "2024-12-30T00:01:00Z"),
        requested("Copilot", "2024-12-30T01:00:00Z"),
        { event: "review_requested", created_at: "2024-12-30T01:30:00Z", requested_team: { slug: "acme" } },
        { event: "commented" },
        requested("Copilot", "2024-12-30T02:00:00Z"),
      ],
    });

  it("--explain prints each reviewer's requested and posted rounds against min and max, on a PR with three requested rounds", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, gates: gatesWith(CAPS) }, booleans: new Set(["explain"]) }),
      io,
      stubDeps(threeRounds()),
    );
    expect(code).toBe(0); // counted, never a conjunct: the verdict is unchanged
    const text = out.join("\n");
    expect(text).toContain(
      "  review rounds (round_policy minRounds 1, maxRounds 3; counted, never a conjunct, zheref/nen#240):",
    );
    expect(text).toContain(
      "    copilot: requested 3 of max 3 (ceiling reached: no further request) · rounds 1 of min 1 (met)",
    );
    expect(text).toContain("    sasuke: requested 1 of max 3 (another request allowed) · rounds 1 of min 1 (met)");
    expect(text).toContain("    tenma: requested 0 of max 3 (another request allowed) · rounds 1 of min 1 (met)");
    // bugbot is not configured on this PR but is a quorum member: short of
    // minRounds, and covered by the met quorum (#361) -- no round check in flight.
    expect(text).toContain(
      "    bugbot: requested 0 of max 3 (another request allowed) · rounds 0 of min 1 (fulfilled by the met round quorum)",
    );
  });

  it("--json carries the same counts under meta.roundCounts", async () => {
    const { io, out } = capture();
    await prReady(input({ values: { ...input().values, gates: gatesWith(CAPS) } }), io, stubDeps(threeRounds()));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.meta.roundCounts?.minRounds).toBe(1);
    expect(report.meta.roundCounts?.maxRounds).toBe(3);
    expect(report.meta.roundCounts?.requestsRead).toBe(true);
    expect(report.meta.roundCounts?.reviewers.find((entry) => entry.reviewer === "copilot")).toEqual({
      reviewer: "copilot",
      requested: 3,
      posted: 1,
      rounds: 1,
      pendingRequest: false,
      min: "met",
      max: "reached",
    });
  });

  it("an unreadable timeline is 'requests could not be counted', never zero requested, and says so", async () => {
    const { io, out } = capture();
    const source = stubSource({
      timeline: async (): Promise<unknown[]> => {
        throw new Error("HTTP 502");
      },
    });
    await prReady(
      input({ values: { ...input().values, gates: gatesWith(CAPS) }, booleans: new Set(["explain"]) }),
      io,
      stubDeps(source),
    );
    const text = out.join("\n");
    expect(text).toContain("    copilot: requested ? of max 3 (requests could not be counted)");
    expect(text).toContain("timeline could not be read, so the review rounds requested of each reviewer are not counted");
  });

  it.each([
    { label: "capped, no event", capped: true, events: [], count: "0", blocker: true },
    { label: "capped, out-of-verb event", capped: true, events: [requested("Copilot", "2024-12-31T23:50:00Z")], count: "1", blocker: false },
    { label: "capped, unreadable history", capped: true, events: null, count: "?", blocker: false },
    { label: "uncapped, no pending request", capped: false, events: [], count: null, blocker: false },
  ])("reports request evidence for an owed Copilot round ($label) (#722)", async ({ capped, events, count, blocker }) => {
    const base = stubSource();
    let timelineReads = 0;
    const source: PrStateSource = {
      ...base,
      pullRequestSnapshot: async (repo, pr): Promise<PullRequestSnapshot> => ({
        ...(await base.pullRequestSnapshot(repo, pr)),
        headObservedAt: "2024-12-31T23:55:00Z",
      }),
      timeline: async (): Promise<unknown[]> => {
        timelineReads += 1;
        if (events === null) throw new Error("HTTP 502");
        return events;
      },
    };
    const gates = gatesWith({
      base_reviewers: ["copilot"],
      round_quorum: { any_of: ["copilot"], minimum: 1 },
      round_policy: capped ? CAPS.round_policy : {},
    });
    const { io, out } = capture();
    const code = await prReady(
      input({ values: { ...input().values, gates }, booleans: new Set(["explain"]) }),
      io,
      stubDeps(source),
    );
    expect(code).toBe(1);
    expect(timelineReads).toBe(capped ? 1 : 0);
    const text = out.join("\n");
    expect(text).toMatch(/4 +FAILED +CON-32\(b\) +No configured reviewer's round owed/);
    expect(text).toContain("cannot distinguish a delayed listing from an unrecorded request");
    expect(text.includes("copilot: no request ever recorded, round owed")).toBe(blocker);
    expect(text.includes("wait up to 25 min")).toBe(!blocker);
    if (count === null) {
      expect(text).toContain("pr ready skipped request history because neither round_policy.minRounds nor maxRounds is declared and no request is pending.");
    } else {
      expect(text).toContain(`copilot: requested ${count} of max 3`);
      expect(text).not.toContain("pr ready skipped request history");
    }
  });

  it("N11: the stall bound, the round counts and the own-request reading share ONE timeline read", async () => {
    let timelineReads = 0;
    const base = threeRounds();
    const source: PrStateSource = {
      ...base,
      // A pending request for the bounded_policy_exempt copilot: the stall
      // bound reads the timeline, and so do the counts and the reading.
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => ({
        ...(await base.pullRequestSnapshot(repo, n)),
        reviewRequests: [{ login: "Copilot" }],
      }),
      timeline: async (repo: PrRef, n: number): Promise<unknown[]> => {
        timelineReads += 1;
        return await base.timeline(repo, n);
      },
    };
    const { io } = capture();
    await prReady(input({ values: { ...input().values, gates: gatesWith(CAPS) } }), io, stubDeps(source));
    expect(timelineReads).toBe(1);
  });

  it("a file stating neither key gets no roundCounts and makes no timeline read for them", async () => {
    let timelineReads = 0;
    const source = stubSource({
      timeline: async (): Promise<unknown[]> => {
        timelineReads += 1;
        return [];
      },
    });
    const { io, out } = capture();
    await prReady(input(), io, stubDeps(source));
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect("roundCounts" in report.meta).toBe(false);
    expect(timelineReads).toBe(0);
    const explained = capture();
    const code = await prReady(input({ booleans: new Set(["explain"]) }), explained.io, stubDeps(source));
    expect(code).toBe(0);
    expect(timelineReads).toBe(0);
    expect(explained.out.join("\n")).toContain("pr ready skipped request history");
    expect(explained.out.join("\n")).not.toContain("review rounds");
  });
});

// ── the own-request reading, end to end (zheref/nen#240, criterion 4) ────────

describe("prReady -- the rounds-owed row's own-request reading (zheref/nen#240)", () => {
  const withPendingSasuke = (overrides: Partial<PrStateSource>): PrStateSource => {
    const base = stubSource(overrides);
    return {
      ...base,
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => {
        const snapshot = await base.pullRequestSnapshot(repo, n);
        return { ...snapshot, reviewRequests: [{ login: "sasuke" }] };
      },
    };
  };
  const timeline = async (): Promise<unknown[]> => [
    { event: "review_requested", actor: { login: "zheref" }, requested_reviewer: { login: "sasuke" } },
  ];

  it("names the running identity when it made the only pending request; the verdict and exit code do not move", async () => {
    const { io, out } = capture();
    const code = await prReady(
      input(),
      io,
      stubDeps(withPendingSasuke({ timeline, viewerLogin: async (): Promise<string> => "zheref" })),
    );
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.verdict).toBe("not-ready");
    expect(report.firstFailing).toBe("rounds-owed");
    expect(report.gateLine).toBe(
      "caller-supplied judgement (not an authoritative verdict): not-ready: a configured reviewer's round is still owed at the current head (CON-32b): sasuke (review requested, not yet posted)" +
        " — pending request only: no owed reviewer lacks a round at any head; each is owed because a review request for it is still pending (zheref/nen#240)" +
        "; own-request: every pending request was made by zheref, the identity running this gate" +
        " — reviewer evidence: sasuke: request registered, round pending and still owed. Next action: stop for the maintainer to restore a reviewer that can post the required round.",
    );
  });

  it("an identity the token cannot name (an App token) gets the pending-request reading only", async () => {
    const { io, out } = capture();
    await prReady(
      input(),
      io,
      stubDeps(
        withPendingSasuke({
          timeline,
          viewerLogin: async (): Promise<string> => {
            throw new Error("HTTP 403");
          },
        }),
      ),
    );
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(report.gateLine).toMatch(/pending request only: .*\(zheref\/nen#240\) — reviewer evidence: sasuke: request registered/);
    expect(report.gateLine).not.toContain("own-request");
  });

  it("with no pending request, neither the identity nor the request timeline is read for it", async () => {
    let viewerReads = 0;
    let timelineReads = 0;
    const { io } = capture();
    await prReady(
      input(),
      io,
      stubDeps(
        stubSource({
          viewerLogin: async (): Promise<string> => {
            viewerReads += 1;
            return "zheref";
          },
          timeline: async (): Promise<unknown[]> => {
            timelineReads += 1;
            return [];
          },
        }),
      ),
    );
    expect(viewerReads).toBe(0);
    expect(timelineReads).toBe(0);
  });
});

// ── Copilot on zheref/nen#388, thread B: the AC4 reading under strict, end to end ──

describe("prReady -- the pending-request reading reads earlier-head round checks under strict, for the reading only", () => {
  const earlierRun = {
    name: "bisky / review",
    status: "completed",
    conclusion: "success",
    pull_requests: [
      {
        number: 9,
        url: "https://api.github.com/repos/zheref/example/pulls/9",
        base: { ref: "main", repo: { id: 1, name: "example", url: "https://api.github.com/repos/zheref/example" } },
      },
    ],
  };
  const strictWithPendingBisky = (calls: string[]): PrStateSource => {
    const base = stubSource({
      pullRequestCommits: async (): Promise<unknown[]> => {
        calls.push("commits");
        return [{ sha: "0ldhead" }, { sha: "cafebabe" }];
      },
      commitCheckRuns: async (_repo: PrRef, sha: string): Promise<unknown> => {
        calls.push(sha);
        return { total_count: 1, check_runs: sha === "0ldhead" ? [earlierRun] : [] };
      },
    });
    return {
      ...base,
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => ({
        ...(await base.pullRequestSnapshot(repo, n)),
        reviewRequests: [{ login: "bisky" }],
      }),
    };
  };
  const strictInput = (): PrReadyInput =>
    input({ values: { ...input().values, "round-policy": "strict", reviewers: "sasuke,tenma,bisky" } });

  it("bisky's earlier-head SUCCESS makes the reading 'pending request only', while the STRICT verdict still owes bisky", async () => {
    const calls: string[] = [];
    const { io, out } = capture();
    const code = await prReady(strictInput(), io, stubDeps(strictWithPendingBisky(calls)));
    expect(code).toBe(1);
    const report = JSON.parse(out.join("\n")) as ReadyReport;
    expect(calls).toEqual(["commits", "0ldhead"]);
    const row = report.conjuncts.find((conjunct) => conjunct.id === "rounds-owed");
    expect(row?.status).toBe("failed");
    expect(row?.reason).toBe(
      "not-ready: a configured reviewer's round is still owed at the current head (CON-32b): bisky (review requested, not yet posted)" +
        " — pending request only: no owed reviewer lacks a round at any head; each is owed because a review request for it is still pending (zheref/nen#240)" +
        " — reviewer evidence: bisky: request registered, round pending and still owed. Next action: stop for the maintainer to restore a reviewer that can post the required round.",
    );
  });

  it("with no pending request, strict reads no earlier commit at all", async () => {
    const calls: string[] = [];
    const base = strictWithPendingBisky(calls);
    const source: PrStateSource = {
      ...base,
      pullRequestSnapshot: async (repo: PrRef, n: number): Promise<PullRequestSnapshot> => ({
        ...(await base.pullRequestSnapshot(repo, n)),
        reviewRequests: [],
      }),
    };
    const { io } = capture();
    await prReady(strictInput(), io, stubDeps(source));
    expect(calls).toEqual([]);
  });
});

describe("pr ready trusted aiReviewers policy (#408)", () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const gates = (kind: "bot" | "human" | null = "bot", pattern = "^robot$"): Record<string, unknown> => ({
    $schema: "nen.gates/v1", version: 1, reviewers: [{ name: "robot", ...(kind === null ? {} : { kind }), login_pattern: { pattern, ignoreCase: false } }],
    base_reviewers: ["robot"], default_approvers: [], approval_policy: "review-round-only",
    round_quorum: { any_of: ["robot"], minimum: 1 },
    delivery: { author_pattern: { pattern: "^delivery$", ignoreCase: false }, head_ref_prefixes: ["delivery/"] },
  });
  async function runPolicy(basePolicy: unknown, defaultPolicy: unknown, defaultGates = gates(), mode = "json"): Promise<{ code: number; report: ReadyReport | null; out: string[]; reads: string[] }> {
    const root = mkdtempSync(join(tmpdir(), "nen-408-")); roots.push(root);
    mkdirSync(join(root, "nen")); writeFileSync(join(root, "nen/gates.json"), JSON.stringify(gates("bot", "^head$")));
    // Local/head declares off; only immutable remote reads may relax the gate.
    writeFileSync(join(root, "nen/workflow.json"), '{"aiReviewers":"off"}');
    const plain = stubSource(); const reads: string[] = [];
    const source = stubSource({
      pullRequestSnapshot: async (ref, number) => ({ ...(await plain.pullRequestSnapshot(ref, number)), defaultBranchOid: "defaulttip" }),
      reviews: async () => [],
      fileAtRef: async (_ref, path, sha) => {
        reads.push(`${sha}:${path}`);
        if (path === "nen/gates.json") return JSON.stringify(sha === "basebase" ? gates() : defaultGates);
        return JSON.stringify({ aiReviewers: sha === "basebase" ? basePolicy : defaultPolicy });
      },
    });
    const { io, out } = capture();
    const code = await prReady(input({ repoFlag: root, values: { "gh-repo": "zheref/example" }, booleans: new Set(mode === "plain" ? [] : [mode]) }), io, stubDeps(source));
    return { code, report: mode === "json" ? JSON.parse(out.join("\n")) as ReadyReport : null, out, reads };
  }
  it.each(["optional", "off"])("%s waives trusted bot missing rounds and quorum with exact provenance", async (policy) => {
    const { code, report, reads } = await runPolicy(policy, policy);
    expect(code).toBe(0); expect(report?.meta.identities.read).toBe("base");
    expect(report?.meta.aiReviewers).toEqual({ effective: policy, base: { sha: "basebase", policy, fallback: null }, defaultTip: { sha: "defaulttip", policy, fallback: null } });
    expect(report?.conjuncts.find((row) => row.id === "rounds-owed")?.owedRounds?.[0]).toMatchObject({ reviewer: "robot", waivedByAiPolicy: policy });
    expect(reads).toEqual(["basebase:nen/gates.json", "defaulttip:nen/gates.json", "basebase:nen/workflow.json", "defaulttip:nen/workflow.json"]);
  });
  it.each([["off", "required"], ["required", "off"], ["off", "invalid"], [null, "off"]])("head policy cannot loosen trusted %s/%s", async (a, b) => {
    const { code, report } = await runPolicy(a, b);
    expect(code).toBe(1); expect(report?.meta.aiReviewers?.effective).toBe("required");
    expect(report?.failing).toContain("rounds-owed");
  });
  it("missing/human/conflicting default identity stays binding despite both policies allowing waivers", async () => {
    for (const other of [gates(null), gates("human"), gates("bot", "^other$")]) {
      const { code, report } = await runPolicy("off", "off", other);
      expect(code).toBe(1); expect(report?.conjuncts.find((row) => row.id === "rounds-owed")?.owedRounds?.[0]).not.toHaveProperty("waivedByAiPolicy");
    }
  });
  it.each(["plain", "explain"])("%s names policy provenance and waived reviewers", async (mode) => {
    const { code, out } = await runPolicy("optional", "off", gates(), mode);
    expect(code).toBe(0); expect(out.join("\n")).toContain("aiReviewers optional; base basebase: optional; default tip defaulttip: off");
    expect(out.join("\n")).toContain("waived bot round: robot");
  });
});


describe("prReady placeholder diagnostics (#532)", () => {
  it.each(["json", "plain", "explain"] as const)("names failed and undetermined checks despite an earlier failure in %s", async (mode) => {
    const src = stubSource({
      pullRequestSnapshot: async (): Promise<PullRequestSnapshot> => {
        const base = await stubSource().pullRequestSnapshot({ owner: "zheref", repo: "example" }, 9);
        if (base.pullRequest === undefined) throw new Error("fixture has no pull request");
        return {
          ...base,
          pullRequest: { ...base.pullRequest, mergeable: "CONFLICTING" },
          checkRollup: [
            { name: "readiness / verdict", title: "readiness undetermined — the verdict step did not report", status: "COMPLETED", conclusion: "SUCCESS" },
            { name: "readiness / run-a", status: "COMPLETED", conclusion: "FAILURE" },
            { name: "readiness / run-b", status: "COMPLETED", conclusion: "FAILURE" },
          ],
        };
      },
    });
    const { io, out } = capture();
    const code = await prReady(input({ booleans: new Set(mode === "plain" ? [] : [mode]) }), io, stubDeps(src));
    expect(code).toBe(1);
    const text = out.join("\n");
    for (const name of ["readiness / verdict", "readiness / run-a", "readiness / run-b"]) expect(text).toContain(name);
    if (mode === "json") {
      const report = JSON.parse(text) as ReadyReport;
      expect(report.verdict).toBe("not-ready");
      expect(report.conjuncts.find((row) => row.id === "checks-green")?.status).toBe("unevaluated");
    }
  });
});

describe("terminal pull requests (#531)", () => {
  it("answers merged/closed distinctly without readiness-only reads or synthetic unknown rows", async () => {
    for (const state of ["MERGED", "CLOSED"]) {
      const source = stubSource();
      const snapshot = await source.pullRequestSnapshot({ owner: "o", repo: "n" }, 9);
      if (snapshot.pullRequest === undefined) throw new Error("fixture PR is absent");
      const pull = snapshot.pullRequest;
      const terminal = stubSource({
        pullRequestSnapshot: async () => ({ ...snapshot, pullRequest: { ...pull, state, mergeCommitOid: state === "MERGED" ? "1".repeat(40) : null }, checkRollup: undefined }),
        reviews: async () => { throw new Error("terminal PR must not read reviews"); },
        timeline: async () => { throw new Error("terminal PR must not read timeline"); },
      });
      const { io, out, err } = capture();
      const code = await prReady(input(), io, stubDeps(terminal));
      expect(code, err.join("\n")).toBe(10);
      const report = JSON.parse(out.join("\n"));
      expect(report.verdict).toBe(state.toLowerCase());
      expect(report.terminal.mergeCommit).toBe(state === "MERGED" ? "1".repeat(40) : null);
      expect(report.conjuncts).toEqual([]);
      const text = capture();
      expect(await prReady(input({ booleans: new Set() }), text.io, stubDeps(terminal))).toBe(10);
      expect(text.out).toHaveLength(2);
      expect(report.judgedHead).toBe("cafebabe");
      expect(text.out[1]).toContain("judged head: cafebabe");
      expect(text.out[0]).toContain(`${state.toLowerCase()}: merge commit`);
    }
  });
});

it("reports non-green names/conclusions and raw excluded checks apart in human/JSON output (#531)", async () => {
  const source = stubSource(); const snapshot = await source.pullRequestSnapshot({ owner: "o", repo: "n" }, 9);
  const red = stubSource({ pullRequestSnapshot: async () => ({ ...snapshot, checkRollup: [
    { name: "ubuntu regression", status: "COMPLETED", conclusion: "FAILURE" },
    { name: "mac waiting", status: "QUEUED", conclusion: null },
    { name: "offline windows", status: "QUEUED", conclusion: null },
  ] }) });
  for (const mode of [new Set<string>(), new Set(["json"])]) {
    const { io, out } = capture();
    expect(await prReady(input({ values: { ...input().values, "exclude-check": "offline windows" }, booleans: mode }), io, stubDeps(red))).toBe(1);
    if (mode.has("json")) {
      const checks = JSON.parse(out.join("\n")).conjuncts.find((row: { id: string }) => row.id === "checks-green").checks;
      expect(checks).toContainEqual({ name: "offline windows", conclusion: "PENDING", excluded: true });
    } else {
      expect(out).toContain("  EXCLUDED offline windows: PENDING");
      expect(out).toContain("  CHECK ubuntu regression: FAILURE");
      expect(out).toContain("  CHECK mac waiting: PENDING");
    }
  }
});

it("refuses to report a merged state with an invalid merge commit (#531)", async () => {
  const source = stubSource(); const snapshot = await source.pullRequestSnapshot({ owner: "o", repo: "n" }, 9);
  if (snapshot.pullRequest === undefined) throw new Error("missing fixture PR");
  const pull = snapshot.pullRequest;
  const invalid = stubSource({ pullRequestSnapshot: async () => ({ ...snapshot, pullRequest: { ...pull, state: "MERGED", mergeCommitOid: "invalid" } }) });
  const { io, out } = capture();
  expect(await prReady(input(), io, stubDeps(invalid))).toBe(1);
  const report = JSON.parse(out.join("\n"));
  expect(report.verdict).toBe("unevaluated");
  expect(report.terminal).toBeUndefined();
  expect(report.gateLine).toContain("merge commit SHA");
});

it("honours the requested head before reporting a terminal state (#531)", async () => {
  const source = stubSource(); const snapshot = await source.pullRequestSnapshot({ owner: "o", repo: "n" }, 9);
  if (snapshot.pullRequest === undefined) throw new Error("missing fixture PR");
  const pull = snapshot.pullRequest;
  for (const state of ["MERGED", "CLOSED"]) {
    const terminal = stubSource({ pullRequestSnapshot: async () => ({ ...snapshot, pullRequest: { ...pull, state, mergeCommitOid: state === "MERGED" ? "1".repeat(40) : null } }) });
    const { io, out } = capture();
    expect(await prReady(input({ values: { ...input().values, "require-head": "abcdef0" } }), io, stubDeps(terminal))).toBe(8);
    expect(JSON.parse(out.join("\n")).status).toBe("head-mismatch");
  }
});

 it.each([undefined, null, "UNKNOWN", "open", 123])("refuses missing or foreign PR state %s (#531)", async (state) => {
  const source = stubSource();
  const snapshot = await source.pullRequestSnapshot({ owner: "o", repo: "n" }, 9);
  if (snapshot.pullRequest === undefined) throw new Error("missing fixture PR");
  const invalid = stubSource({ pullRequestSnapshot: async () => ({ ...snapshot, pullRequest: { ...snapshot.pullRequest!, state } }) });
  const { io, out } = capture();
  expect(await prReady(input(), io, stubDeps(invalid))).toBe(1);
  expect(JSON.parse(out.join("\n")).verdict).toBe("unevaluated");
 });


describe("human merge reporting (NEN-661/AC-2, AC-4)", () => {
  const config = readFileSync(new URL("../schema/fixtures/human-merge/nen/gates.json", import.meta.url), "utf8");
  const humanRoot = makeTempDir("nen-human-merge-");
  mkdirSync(join(humanRoot, "nen"));
  writeFileSync(join(humanRoot, "nen/gates.json"), config);
  const ownInput = (json = true): PrReadyInput => input({ repoFlag: humanRoot, values: { "gh-repo": "zheref/example" }, booleans: new Set(json ? ["json"] : []) });
  const humanSource = async (state = "OPEN", mergedBy: unknown = { login: "solo-maintainer", __typename: "User" }): Promise<PrStateSource> => {
    const snapshot = await stubSource().pullRequestSnapshot({ owner: "zheref", repo: "example" }, 9);
    if (!snapshot.pullRequest) throw new Error("missing fixture");
    return stubSource({
      pullRequestSnapshot: async () => ({ ...snapshot, pullRequest: { ...snapshot.pullRequest!, state, author: { login: "solo-maintainer", __typename: "User" }, mergedBy, mergeCommitOid: state === "MERGED" ? "1".repeat(40) : null } }),
      reviews: async () => { if (state !== "OPEN") throw new Error("terminal review read"); return [{ user: { login: "review-bot" }, state: "COMMENTED", commit_id: "cafebabe", submitted_at: "2025-01-01T00:00:00Z" }]; },
      fileAtRef: async () => config,
    });
  };
  it("reads the author type and retains the named approver in JSON", async () => {
    const result = capture();
    expect(await prReady(ownInput(), result.io, stubDeps(await humanSource()))).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.meta.approvers).toEqual(["maintainer"]);
    expect(report.gateLine).toContain("no human approval is inferred and no merge has occurred");
  });
  it.each([true, false])("reports a verified human merge without creating a review (JSON %s)", async (json) => {
    const result = capture();
    expect(await prReady(ownInput(json), result.io, stubDeps(await humanSource("MERGED")))).toBe(10);
    expect(result.out.join("\n")).toContain("GitHub recorded maintainer (solo-maintainer) as the merger");
    expect(result.out.join("\n")).toContain("under the recorded PR base declaration at");
    expect(result.out.join("\n")).toContain("merge-time policy was not verified");
  });
  it.each([null, { login: "other-human", __typename: "User" }, { login: "solo-maintainer", __typename: "Bot" }, { login: "solo-maintainer" }])("does not substitute or infer a merger: %j", async (merger) => {
    const result = capture();
    expect(await prReady(ownInput(), result.io, stubDeps(await humanSource("MERGED", merger)))).toBe(10);
    expect(result.out.join("\n")).toContain("human approval decision not confirmed");
  });
  it("does not treat closure as approval", async () => {
    const result = capture();
    expect(await prReady(ownInput(), result.io, stubDeps(await humanSource("CLOSED")))).toBe(10);
    expect(result.out.join("\n")).toContain("human approval decision not confirmed");
  });
  it("refuses an alternate checkout-local declaration for terminal approval", async () => {
    const path = join(humanRoot, "alternate.json");
    writeFileSync(path, config);
    const result = capture();
    expect(await prReady({ ...ownInput(), values: { "gh-repo": "zheref/example", gates: path } }, result.io, stubDeps(await humanSource("MERGED")))).toBe(10);
    expect(result.out.join("\n")).toContain("human approval decision not confirmed");
    expect(result.out.join("\n")).not.toContain("counts as the human approval decision");
  });
  it("identifies an external caller-supplied declaration in terminal approval", async () => {
    const path = join(makeTempDir("nen-human-caller-"), "gates.json");
    writeFileSync(path, config);
    const result = capture();
    expect(await prReady({ ...ownInput(), values: { "gh-repo": "zheref/example", gates: path } }, result.io, stubDeps(await humanSource("MERGED")))).toBe(10);
    expect(result.out.join("\n")).toContain("under the caller-supplied gates declaration");
    expect(result.out.join("\n")).toContain("merge-time policy was not verified");
  });
  it("does not trust local policy after a failed base read", async () => {
    const source = await humanSource("MERGED");
    const result = capture();
    expect(await prReady(ownInput(), result.io, stubDeps({ ...source, fileAtRef: async () => { throw new Error("unread"); } }))).toBe(10);
    expect(result.out.join("\n")).not.toContain("counts as the human approval decision");
  });
});
