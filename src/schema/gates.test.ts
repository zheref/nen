import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ALT_REPO, BANKAI_REPO, EVENT_REPO } from "./fixtures/paths.js";
import { fileURLToPath } from "node:url";
import {
  GATES_KNOWN_KEYS,
  GatesUnknownKeyError,
  NEXT_RELEASE,
  loadGateIdentities,
  parseCheckExclusions,
  parseGateIdentities,
  parseRoundCaps,
  parseGatesText,
  findDuplicateKey,
  findDuplicateKeys,
  GatesDuplicateKeyError,
  visibleKey,
  pointerSegment,
  type GatesKeyLevel,
  type RoundCheckProducer,
  DEFAULT_BRANCH_DEFINITION_EVENTS,
  producerOptInWarnings,
} from "./gates.js";
import { SchemaError } from "./errors.js";
import { VERSION } from "../version.js";

it("requires nen.gates/v1 even when the integer version is 1", () => {
  expect(() => parseRoundCaps("nen/gates.json", { version: 1 })).toThrow(/\$schema.*nen\.gates\/v1/);
});

it("refuses a legacy gates schema and accepts the v1 id with version 1", () => {
  expect(() => parseRoundCaps("nen/gates.json", { $schema: "nen.gates/v0.1", version: 1 }))
    .toThrow(/\$schema.*nen\.gates\/v1/);
  expect(parseRoundCaps("nen/gates.json", { $schema: "nen.gates/v1", version: 1 }))
    .toEqual({ minRounds: null, maxRounds: null });
});

describe("loadGateIdentities -- reads the TARGET repository", () => {
  it("reads whichever reviewers the target repo declares", () => {
    const bankai = loadGateIdentities(BANKAI_REPO);
    const alt = loadGateIdentities(ALT_REPO);
    expect(bankai.reviewers.map((r): string => r.name)).toEqual([
      "sasuke",
      "tenma",
      "copilot",
      "bisky",
      "bugbot",
    ]);
    expect(alt.reviewers.map((r): string => r.name)).toEqual([
      "itachi",
      "kisame",
      "scribe",
      "sentry",
    ]);
    expect(bankai.reviewer("itachi")).toBeUndefined();
    expect(alt.reviewer("sasuke")).toBeUndefined();
  });

  it("compiles each pattern with the case-sensitivity the FILE states", () => {
    const bisky = loadGateIdentities(BANKAI_REPO).reviewer("bisky");
    // The asymmetry is the data's, and it is load-bearing: the enrolment check
    // is anchored and case-SENSITIVE so a sibling probe job cannot enrol the
    // reviewer, while the round check is case-insensitive.
    expect(bisky?.enrolmentCheckPattern?.flags).toBe("");
    expect(bisky?.roundCheckPattern?.flags).toBe("i");
    expect(bisky?.enrolmentCheckPattern?.test("bisky / review")).toBe(true);
    expect(bisky?.enrolmentCheckPattern?.test("Bisky / Review")).toBe(false);
    expect(bisky?.roundCheckPattern?.test("Bisky / Review")).toBe(true);

    const bugbot = loadGateIdentities(BANKAI_REPO).reviewer("bugbot");
    expect(bugbot?.enrolmentCheckPattern?.flags).toBe("i");
    expect(bugbot?.enrolmentCheckPattern?.test("Cursor Bugbot")).toBe(true);
  });

  it("carries the two structural flags", () => {
    const bankai = loadGateIdentities(BANKAI_REPO);
    expect(bankai.reviewer("copilot")?.boundedPolicyExempt).toBe(true);
    expect(bankai.reviewer("sasuke")?.boundedPolicyExempt).toBe(false);
    expect(bankai.reviewer("sasuke")?.deliveryHolisticPass).toBe(true);
    expect(bankai.reviewer("bisky")?.deliveryHolisticPass).toBe(false);

    const alt = loadGateIdentities(ALT_REPO);
    expect(alt.reviewer("scribe")?.boundedPolicyExempt).toBe(true);
    expect(alt.reviewer("itachi")?.deliveryHolisticPass).toBe(true);
  });

  it("carries a delivery convention that differs per repository", () => {
    const bankai = loadGateIdentities(BANKAI_REPO);
    expect(bankai.delivery.headRefPrefixes).toEqual(["integration/"]);
    expect(bankai.delivery.labels).toEqual(["bankai:epic"]);
    expect(bankai.delivery.authorPattern.test("app/roy-bankai")).toBe(true);
    expect(bankai.delivery.authorPattern.test("roy-bankai-evil")).toBe(false);

    const alt = loadGateIdentities(ALT_REPO);
    expect(alt.delivery.headRefPrefixes).toEqual(["train/"]);
    expect(alt.delivery.labels).toEqual(["akatsuki:migration"]);
    expect(alt.delivery.authorPattern.test("train-bot[bot]")).toBe(true);
    expect(alt.delivery.authorPattern.test("app/roy-bankai")).toBe(false);
  });

  it("is a LOUD error when the file is absent -- there is no built-in reviewer set", () => {
    // The most dangerous fallback available: judging readiness against another
    // repository's reviewers while reporting success.
    expect(() => loadGateIdentities("/definitely/not/a/repo")).toThrow(/no such file/);
  });
});

describe("parseGateIdentities -- validation", () => {
  const at = "/fake/nen/gates.json";
  const minimal = {
    $schema: "nen.gates/v1", version: 1,
    reviewers: [
      { name: "a", login_pattern: { pattern: "a", ignoreCase: true } },
    ],
    default_approvers: ["a"],
    base_reviewers: ["a"],
    delivery: {
      author_pattern: { pattern: "bot", ignoreCase: true },
      head_ref_prefixes: ["x/"],
    },
  };

  it.each(["bot", "human"] as const)("accepts optional declared kind %s", (kind) => {
    const identities = parseGateIdentities(at, { ...minimal, reviewers: [{ ...minimal.reviewers[0], kind }] });
    expect(identities.reviewer("a")?.kind).toBe(kind);
    expect(parseGateIdentities(at, minimal).reviewer("a")).not.toHaveProperty("kind");
    expect(GATES_KNOWN_KEYS["reviewers"]?.items?.["kind"]?.introducedIn).toBe(NEXT_RELEASE);
  });
  it.each(["ai", "BOT", "", 1, false, null, [], {}])("refuses kind %j by exact pointer", (kind) => {
    expect(() => parseGateIdentities(at, { ...minimal, reviewers: [{ ...minimal.reviewers[0], kind }] }))
      .toThrow(/reviewers\[0\]\.kind, expected 'bot' or 'human'/);
  });
  it("keeps a broad anchored login pattern valid: kind declares classification, it does not narrow matching", () => {
    const root = fileURLToPath(new URL("./fixtures/reviewer-kind", import.meta.url));
    const reviewer = loadGateIdentities(root).reviewer("declared-bot");
    expect(reviewer?.kind).toBe("bot");
    expect(reviewer?.loginPattern.test("copilot")).toBe(true);
    expect(reviewer?.loginPattern.test("any-human-login")).toBe(true);
  });

  it("accepts a minimal file", () => {
    const identities = parseGateIdentities(at, minimal);
    expect(identities.reviewers.length).toBe(1);
    expect(identities.version).toBe(1);
    expect(identities.defaultApprovers).toEqual(["a"]);
    expect(identities.approvalPolicy).toBe("required");
    expect(identities.baseReviewers).toEqual(["a"]);
    // No round_policy declared: null, so the CALLER's own default applies --
    // not a silently substituted number (zheref/nen#214 item 2).
    expect(identities.stallMinutes).toBeNull();
  });

  it("loads a separate enrolment grace, including zero, and rejects a negative grace", () => {
    expect(parseGateIdentities(at, { ...minimal, round_policy: { enrolmentGraceMinutes: 0 } }).enrolmentGraceMinutes).toBe(0);
    expect(parseGateIdentities(at, { ...minimal, round_policy: { enrolmentGraceMinutes: 12, stallMinutes: 5 } }).enrolmentGraceMinutes).toBe(12);
    expect(() => parseGateIdentities(at, { ...minimal, round_policy: { enrolmentGraceMinutes: -1 } })).toThrow(/round_policy.enrolmentGraceMinutes/);
  });

  describe("round_policy.stallMinutes (zheref/nen#214 item 2)", () => {
    it("is null when the block is absent", () => {
      expect(parseGateIdentities(at, minimal).stallMinutes).toBeNull();
    });

    it("is null when round_policy is declared but stallMinutes is not", () => {
      const identities = parseGateIdentities(at, { ...minimal, round_policy: {} });
      expect(identities.stallMinutes).toBeNull();
    });

    it("reads a declared override", () => {
      const identities = parseGateIdentities(at, {
        ...minimal,
        round_policy: { stallMinutes: 10 },
      });
      expect(identities.stallMinutes).toBe(10);
    });

    it("accepts zero -- a repository that wants an immediate stall verdict", () => {
      const identities = parseGateIdentities(at, {
        ...minimal,
        round_policy: { stallMinutes: 0 },
      });
      expect(identities.stallMinutes).toBe(0);
    });

    it("REFUSES a negative number", () => {
      expect(() =>
        parseGateIdentities(at, { ...minimal, round_policy: { stallMinutes: -1 } }),
      ).toThrow(/stallMinutes/);
    });

    it("REFUSES a non-number", () => {
      expect(() =>
        parseGateIdentities(at, { ...minimal, round_policy: { stallMinutes: "30" } }),
      ).toThrow(/stallMinutes/);
    });

    it("REFUSES a round_policy that is not an object (minRounds/maxRounds read it too)", () => {
      expect(() => parseGateIdentities(at, { ...minimal, round_policy: "bounded" })).toThrow(
        /round_policy/,
      );
    });
  });

  describe("round_policy.minRounds / maxRounds (zheref/nen#240)", () => {
    it("are null when unstated, in an absent block and in a declared one", () => {
      expect(parseGateIdentities(at, minimal).minRounds).toBeNull();
      expect(parseGateIdentities(at, minimal).maxRounds).toBeNull();
      const declared = parseGateIdentities(at, { ...minimal, round_policy: { stallMinutes: 5 } });
      expect(declared.minRounds).toBeNull();
      expect(declared.maxRounds).toBeNull();
    });

    it("read both, independently of stallMinutes", () => {
      const identities = parseGateIdentities(at, { ...minimal, round_policy: { minRounds: 1, maxRounds: 3 } });
      expect(identities.minRounds).toBe(1);
      expect(identities.maxRounds).toBe(3);
      expect(identities.stallMinutes).toBeNull();
    });

    it("read either one alone", () => {
      expect(parseGateIdentities(at, { ...minimal, round_policy: { maxRounds: 2 } }).maxRounds).toBe(2);
      expect(parseGateIdentities(at, { ...minimal, round_policy: { minRounds: 2 } }).minRounds).toBe(2);
    });

    it("accept zero as a statement, never as unset", () => {
      const identities = parseGateIdentities(at, { ...minimal, round_policy: { minRounds: 0, maxRounds: 0 } });
      expect(identities.minRounds).toBe(0);
      expect(identities.maxRounds).toBe(0);
    });

    it("accept minRounds equal to maxRounds", () => {
      expect(parseGateIdentities(at, { ...minimal, round_policy: { minRounds: 2, maxRounds: 2 } }).maxRounds).toBe(2);
    });

    it("REFUSE a negative, fractional, non-finite or non-number value, by pointer", () => {
      for (const key of ["minRounds", "maxRounds"]) {
        for (const bad of [-1, 1.5, Number.POSITIVE_INFINITY, "1", true, [1], {}]) {
          let refused: unknown = null;
          try {
            parseGateIdentities(at, { ...minimal, round_policy: { [key]: bad } });
          } catch (error) {
            refused = error;
          }
          expect(refused, `${key}=${String(bad)}`).toBeInstanceOf(SchemaError);
          expect((refused as SchemaError).message, `${key}=${String(bad)}`).toContain(
            `at round_policy.${key}, expected a non-negative integer`,
          );
        }
      }
    });

    it("REFUSE minRounds above maxRounds, naming both", () => {
      expect(() =>
        parseGateIdentities(at, { ...minimal, round_policy: { minRounds: 4, maxRounds: 3 } }),
      ).toThrow(/round_policy\.minRounds, is 4, above round_policy\.maxRounds \(3\)/);
    });

    it("the base-only ceiling reader applies the version guard, the key sweep and the same validation", () => {
      expect(parseRoundCaps(at, { $schema: "nen.gates/v1", version: 1, round_policy: { minRounds: 1, maxRounds: 3 } })).toEqual({
        minRounds: 1,
        maxRounds: 3,
      });
      expect(parseRoundCaps(at, { $schema: "nen.gates/v1", version: 1 })).toEqual({ minRounds: null, maxRounds: null });
      expect(() => parseRoundCaps(at, { $schema: "nen.gates/v1", round_policy: { maxRounds: 3 } })).toThrow(/version/);
      expect(() => parseRoundCaps(at, { $schema: "nen.gates/v1", version: 1, round_policy: { maxRound: 3 } })).toThrow(GatesUnknownKeyError);
      expect(() => parseRoundCaps(at, { $schema: "nen.gates/v1", version: 1, round_policy: { maxRounds: -1 } })).toThrow(/maxRounds/);
    });
  });

  it("REFUSES an omitted or empty default_approvers -- it would OPEN the approve limb", () => {
    // MERGE-BLOCKING CORRECTION. `reviewsAllApprovedAtHead` is vacuously true
    // over an empty approver set (deliberately -- it reproduces jq's `all` over
    // an empty list). Pairing that with a silently-defaulted `[]` here meant a
    // gates.json that simply forgot the key left CON-32(b)'s approve limb OPEN:
    // a pull request read ready with nobody having approved it. An earlier
    // version of this very suite asserted the empty default as correct.
    const withoutKey = { ...minimal, default_approvers: undefined };
    expect(() => parseGateIdentities(at, withoutKey)).toThrow(/default_approvers/);
    expect(() => parseGateIdentities(at, withoutKey)).toThrow(/VACUOUSLY TRUE/);
    expect(() => parseGateIdentities(at, { ...minimal, default_approvers: [] })).toThrow(
      /is empty/,
    );
  });

  it("allows an explicitly empty approver set only with review-round-only policy", () => {
    const identities = parseGateIdentities(at, {
      ...minimal,
      approval_policy: "review-round-only",
      default_approvers: [],
    });
    expect(identities.approvalPolicy).toBe("review-round-only");
    expect(identities.defaultApprovers).toEqual([]);
    expect(() =>
      parseGateIdentities(at, { ...minimal, approval_policy: "unknown", default_approvers: [] }),
    ).toThrow(/approval_policy/);
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        approval_policy: "review-round-only",
        default_approvers: undefined,
      }),
    ).toThrow(/is required/);
    expect(() =>
      parseGateIdentities(at, { ...minimal, approval_policy: "review-round-only" }),
    ).toThrow(/must be empty/);
  });

  it("reads CON-30's dependabot_carve_out when the file declares one", () => {
    const identities = parseGateIdentities(at, {
      ...minimal,
      dependabot_carve_out: {
        author_pattern: { pattern: "^dependabot(\\[bot\\])?$", ignoreCase: true },
        satisfied_by_context: ["x / audit", "y / review"],
      },
    });
    expect(identities.dependabotCarveOut?.satisfiedByContext).toEqual(["x / audit", "y / review"]);
    expect(identities.dependabotCarveOut?.authorPattern.test("dependabot[bot]")).toBe(true);
    expect(identities.dependabotCarveOut?.authorPattern.test("alice")).toBe(false);
  });

  it("refuses broad or human-shaped carve-out authors by pointer (#404)", () => {
    for (const pattern of ["^.+$", "^.*$", "^[a-z0-9-]+$", "^alice$", "dependabot", "^dependabot.*$", "^.*\\[bot\\]$", "^(dependabot|alice)$", "^alice(\\[bot\\])?$"]) {
      expect(() => parseGateIdentities(at, {
        ...minimal,
        dependabot_carve_out: { author_pattern: { pattern, ignoreCase: true }, satisfied_by_context: ["audit"] },
      }), pattern).toThrow(/dependabot_carve_out\.author_pattern\.pattern/);
    }
  });

  it("admits literal bot forms and still excludes human logins (#404)", () => {
    for (const [pattern, login] of [
      ["^dependabot$", "dependabot"],
      ["^renovate$", "renovate"],
      ["^release-bot$", "release-bot"],
      ["^release-bot(?:\\[bot\\])?$", "release-bot[bot]"],
      ["^acme-app\\[bot\\]$", "acme-app[bot]"],
    ]) {
      const compiled = parseGateIdentities(at, {
        ...minimal,
        dependabot_carve_out: { author_pattern: { pattern, ignoreCase: true }, satisfied_by_context: ["audit"] },
      }).dependabotCarveOut?.authorPattern;
      expect(compiled?.test(login ?? ""), pattern).toBe(true);
      expect(compiled?.test("alice"), pattern).toBe(false);
      expect(compiled?.test("release-bot-maintainer"), pattern).toBe(false);
    }
  });

  it("leaves the carve-out NULL when the file declares none -- it is optional", () => {
    // A repository with no dependency bot says nothing and the gate behaves
    // exactly as it always has. `nen schema check` reported `ok` on a file
    // carrying this block long before any build parsed it (zheref/nen#18); this
    // is the other direction of the same compatibility.
    expect(parseGateIdentities(at, minimal).dependabotCarveOut).toBeNull();
  });

  it("REFUSES an EMPTY satisfied_by_context -- it would clear the rounds on no evidence", () => {
    // Same shape and same reasoning as the empty-approver-set refusal above: a
    // carve-out satisfied by NO context is satisfied by nothing at all, so it
    // fires on every pull request that author opens and opens CON-32(b) outright
    // for the one author whose whole premise is that nobody reviews its work.
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        dependabot_carve_out: {
          author_pattern: { pattern: "bot", ignoreCase: true },
          satisfied_by_context: [],
        },
      }),
    ).toThrow(/satisfied by no context/);
  });

  it("REFUSES a carve-out with no author_pattern", () => {
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        dependabot_carve_out: { satisfied_by_context: ["x / audit"] },
      }),
    ).toThrow(/dependabot_carve_out\.author_pattern/);
  });

  it("REFUSES an omitted or empty base_reviewers", () => {
    const withoutKey = { ...minimal, base_reviewers: undefined };
    expect(() => parseGateIdentities(at, withoutKey)).toThrow(/base_reviewers/);
    expect(() => parseGateIdentities(at, { ...minimal, base_reviewers: [] })).toThrow(/is empty/);
  });

  it("requires a version, and refuses one it does not understand", () => {
    const withoutVersion = { ...minimal, version: undefined };
    expect(() => parseGateIdentities(at, withoutVersion)).toThrow(/version[\s\S]*is required/);
    expect(() => parseGateIdentities(at, { ...minimal, $schema: "nen.gates/v1", version: 2 })).toThrow(
      /understands version 1 only/,
    );
    expect(() => parseGateIdentities(at, { ...minimal, version: "1" })).toThrow(
      /understands version 1 only/,
    );
  });

  it("reads the version BEFORE interpreting any field", () => {
    // A version mismatch diagnosed as five unrelated field defects is a version
    // mismatch nobody recognises as one.
    expect(() => parseGateIdentities(at, { $schema: "nen.gates/v1", version: 99, reviewers: "not-an-array" })).toThrow(
      /version/,
    );
  });

  it("requires a login pattern for every declared reviewer", () => {
    expect(() => parseGateIdentities(at, { ...minimal, reviewers: [{ name: "a" }] })).toThrow(
      /login_pattern[\s\S]*required/,
    );
  });

  it("requires ignoreCase to be stated rather than assumed", () => {
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        reviewers: [{ name: "a", login_pattern: { pattern: "a" } }],
      }),
    ).toThrow(/Case-sensitivity decides which checks match/);
  });

  it("refuses an unparseable pattern instead of letting it match nothing", () => {
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        reviewers: [{ name: "a", login_pattern: { pattern: "a(", ignoreCase: true } }],
      }),
    ).toThrow(/silently excuses a reviewer from every round/);
  });

  // ── the ReDoS / `.*` guard, at the one seam a pattern is compiled ──────────
  //
  // zheref/nen#8 item 3 and zheref/nen#6 item 2 are the same code path. The
  // reasoning lives in ./pattern.ts's header; these cases pin that it is
  // actually WIRED, for every one of the five pattern fields, and that the
  // refusal is path- and pointer-bearing like every other refusal in this
  // loader.

  const reviewerWith = (field: string, pattern: string): unknown => ({
    ...minimal,
    reviewers: [
      {
        name: "a",
        login_pattern: { pattern: "a", ignoreCase: true },
        [field]: { pattern, ignoreCase: true },
      },
    ],
  });

  it("refuses a catastrophic login_pattern at LOAD, before any pull request is judged", () => {
    // The issue's own example. `new RegExp("(a+)+$","i").test("a".repeat(30)+"!")`
    // was measured at ~300ms in this runtime -- exponential, so a 39-character
    // login (GitHub's documented maximum) is 2**39 steps. It never runs.
    const started = performance.now();
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        reviewers: [{ name: "a", login_pattern: { pattern: "(a+)+$", ignoreCase: true } }],
      }),
    ).toThrow(/exponential-backtracking/);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("refuses a catastrophic pattern in EVERY one of the five fields, not just the login", () => {
    for (const field of [
      "review_check_pattern",
      "round_check_pattern",
      "enrolment_check_pattern",
    ]) {
      expect(() => parseGateIdentities(at, reviewerWith(field, "(a|a)+$")), field).toThrow(
        /exponential-backtracking/,
      );
    }
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        delivery: { ...minimal.delivery, author_pattern: { pattern: "(x+)+", ignoreCase: true } },
      }),
    ).toThrow(/exponential-backtracking/);
  });

  it("names the file, the pointer and the offending fragment", () => {
    try {
      parseGateIdentities(at, {
        ...minimal,
        reviewers: [{ name: "a", login_pattern: { pattern: "^z(a+)+$", ignoreCase: true } }],
      });
      expect.unreachable();
    } catch (error) {
      const schemaError = error as { path: string; pointer: string | null; message: string };
      expect(schemaError.path).toBe(at);
      expect(schemaError.pointer).toBe("reviewers[0].login_pattern.pattern");
      // The FRAGMENT, so the author can find it inside a long pattern.
      expect(schemaError.message).toContain("'(a+)+'");
    }
  });

  it("refuses a pattern that matches the EMPTY string -- unanchored, it matches everything", () => {
    // Not a broad pattern: the constant `true`. On login_pattern every login on
    // earth satisfies the reviewer's round and joins the approval set; on
    // round_check_pattern every green check clears a round nobody posted.
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        reviewers: [{ name: "a", login_pattern: { pattern: ".*", ignoreCase: true } }],
      }),
    ).toThrow(/EMPTY string/);
    expect(() => parseGateIdentities(at, reviewerWith("round_check_pattern", "x?"))).toThrow(
      /EMPTY string/,
    );
  });

  it("still accepts the ordinary, anchored and unanchored patterns both fixtures ship", () => {
    // The guard's cost has to be zero on real reviewer identities, or it is a
    // worse defect than the one it closes. Both shipped fixtures load unchanged
    // -- asserted here as well as in loadGateIdentities' own cases above,
    // because THIS is the assertion that goes red if the guard tightens.
    expect(() => loadGateIdentities(BANKAI_REPO)).not.toThrow();
    expect(() => loadGateIdentities(ALT_REPO)).not.toThrow();
    expect(() =>
      parseGateIdentities(at, reviewerWith("review_check_pattern", "^a / audit$")),
    ).not.toThrow();
  });

  it("refuses a duplicate reviewer name", () => {
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        reviewers: [
          { name: "a", login_pattern: { pattern: "a", ignoreCase: true } },
          { name: "a", login_pattern: { pattern: "b", ignoreCase: true } },
        ],
      }),
    ).toThrow(/duplicates reviewers\[0\]\.name/);
  });

  it("refuses an approver or base reviewer that is not a declared reviewer", () => {
    expect(() => parseGateIdentities(at, { ...minimal, default_approvers: ["ghost"] })).toThrow(
      /not declared in 'reviewers'/,
    );
    expect(() => parseGateIdentities(at, { ...minimal, base_reviewers: ["ghost"] })).toThrow(
      /not declared in 'reviewers'/,
    );
  });

  it("refuses a delivery block that could never match anything", () => {
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        delivery: { author_pattern: { pattern: "bot", ignoreCase: true } },
      }),
    ).toThrow(/carve-out is unreachable/);
  });

  it("requires a delivery author pattern", () => {
    expect(() =>
      parseGateIdentities(at, { ...minimal, delivery: { head_ref_prefixes: ["x/"] } }),
    ).toThrow(/delivery\.author_pattern[\s\S]*required/);
  });
});

// ── round_quorum (maintainer ruling 2026-09-29) ─────────────────────────────
//
// "Copilot credits are exhausted. Expect Cursor instead. Let's make it canon on
// the repo so that we solve at least one round of reviews from both Copilot OR
// Cursor (or both) as applicable." The quorum is OPTIONAL and additive; what is
// proved here is that a malformed one is refused AT LOAD, BY POINTER, and never
// reaches a verdict as a rule that silently means something else.
describe("parseGateIdentities -- round_quorum", () => {
  const at = "/fake/nen/gates.json";
  const twoReviewers = {
    $schema: "nen.gates/v1", version: 1,
    reviewers: [
      { name: "copilot", login_pattern: { pattern: "^copilot$", ignoreCase: true } },
      {
        name: "bugbot",
        login_pattern: { pattern: "^(cursor|bugbot)(\\[bot\\])?$", ignoreCase: true },
        round_check_pattern: { pattern: "^Cursor Bugbot$", ignoreCase: true },
      },
    ],
    approval_policy: "review-round-only",
    default_approvers: [],
    base_reviewers: ["copilot"],
    delivery: {
      author_pattern: { pattern: "^maintainer$", ignoreCase: true },
      head_ref_prefixes: ["codex/"],
    },
  };
  const withQuorum = (quorum: unknown): Record<string, unknown> => ({
    ...twoReviewers,
    round_quorum: quorum,
  });

  /** The refusal a malformed quorum produces -- a SchemaError, never a pass. */
  function refusal(quorum: unknown): SchemaError {
    try {
      parseGateIdentities(at, withQuorum(quorum));
    } catch (error) {
      if (error instanceof SchemaError) return error;
      throw error;
    }
    throw new Error("expected a SchemaError, but the file was accepted");
  }

  it("is null when the file declares none -- the gate is then exactly what it was", () => {
    expect(parseGateIdentities(at, twoReviewers).roundQuorum).toBeNull();
    expect(parseGateIdentities(at, withQuorum(null)).roundQuorum).toBeNull();
  });

  it("reads a valid quorum, in the file's order, with its $comment ignored", () => {
    const identities = parseGateIdentities(
      at,
      withQuorum({ $comment: "why", any_of: ["bugbot", "copilot"], minimum: 1 }),
    );
    expect(identities.roundQuorum).toEqual({ anyOf: ["bugbot", "copilot"], minimum: 1 });
  });

  it("accepts minimum equal to the group's size -- 'all of them' is a legitimate quorum", () => {
    const identities = parseGateIdentities(at, withQuorum({ any_of: ["copilot", "bugbot"], minimum: 2 }));
    expect(identities.roundQuorum?.minimum).toBe(2);
  });

  it("REFUSES a quorum that is not an object", () => {
    expect(refusal(["copilot"]).pointer).toBe("round_quorum");
    expect(refusal("copilot").pointer).toBe("round_quorum");
  });

  it("REFUSES a missing or non-array any_of, by pointer", () => {
    const missing = refusal({ minimum: 1 });
    expect(missing.pointer).toBe("round_quorum.any_of");
    expect(missing.message).toMatch(/is required/);
    expect(refusal({ any_of: "copilot", minimum: 1 }).pointer).toBe("round_quorum.any_of");
  });

  it("REFUSES an EMPTY any_of -- a quorum over nobody has no path out", () => {
    const error = refusal({ any_of: [], minimum: 1 });
    expect(error.pointer).toBe("round_quorum.any_of");
    expect(error.message).toMatch(/is empty/);
  });

  it("REFUSES a member that is not a non-empty string, at that member's pointer", () => {
    expect(refusal({ any_of: ["copilot", 7], minimum: 1 }).pointer).toBe("round_quorum.any_of[1]");
    expect(refusal({ any_of: [""], minimum: 1 }).pointer).toBe("round_quorum.any_of[0]");
  });

  it("REFUSES a member that is not a declared reviewer, naming the declared set", () => {
    const error = refusal({ any_of: ["copilot", "ghost"], minimum: 1 });
    expect(error.pointer).toBe("round_quorum.any_of[1]");
    expect(error.message).toMatch(/'ghost', which is not declared in 'reviewers'/);
    expect(error.message).toMatch(/Declared: copilot, bugbot/);
  });

  it("REFUSES a DUPLICATE member -- one round would count twice toward the minimum", () => {
    const error = refusal({ any_of: ["bugbot", "copilot", "bugbot"], minimum: 2 });
    expect(error.pointer).toBe("round_quorum.any_of[2]");
    expect(error.message).toMatch(/duplicates round_quorum\.any_of\[0\] \('bugbot'\)/);
  });

  it("REFUSES a missing or non-integer minimum -- it is stated, never defaulted", () => {
    for (const minimum of [undefined, null, "1", 1.5, Number.NaN, Number.POSITIVE_INFINITY, true]) {
      const error = refusal({ any_of: ["copilot", "bugbot"], minimum });
      expect(error.pointer).toBe("round_quorum.minimum");
      expect(error.message).toMatch(/must be an integer/);
    }
  });

  it("REFUSES a minimum below 1 -- met by nobody having reviewed", () => {
    for (const minimum of [0, -1]) {
      const error = refusal({ any_of: ["copilot", "bugbot"], minimum });
      expect(error.pointer).toBe("round_quorum.minimum");
      expect(error.message).toMatch(/below 1 is met by nobody having reviewed/);
    }
  });

  it("REFUSES a minimum above the group's size -- met by no set of rounds", () => {
    const error = refusal({ any_of: ["copilot", "bugbot"], minimum: 3 });
    expect(error.pointer).toBe("round_quorum.minimum");
    expect(error.message).toMatch(/names only 2 reviewer\(s\)/);
  });

  it("refuses AT LOAD, so the error names the file as well as the pointer", () => {
    expect(refusal({ any_of: ["ghost"], minimum: 1 }).message).toMatch(
      /^\/fake\/nen\/gates\.json: at round_quorum\.any_of\[0\], /,
    );
  });
});

describe("loadGateIdentities -- THIS repository's own nen/gates.json (ruling 2026-09-29)", () => {
  // vitest's cwd is the repository root (see ./fixtures/paths.ts), so this is
  // the file the maintainer's gate actually reads -- not a fixture of it.
  const own = loadGateIdentities(process.cwd());

  it("declares copilot and bugbot, copilot exempt, base set copilot, rounds-only approval", () => {
    expect(own.reviewers.map((r): string => r.name)).toEqual(["copilot", "bugbot"]);
    expect(own.reviewer("copilot")?.boundedPolicyExempt).toBe(true);
    expect(own.reviewer("bugbot")?.boundedPolicyExempt).toBe(false);
    expect(own.baseReviewers).toEqual(["copilot"]);
    expect(own.approvalPolicy).toBe("review-round-only");
    expect(own.defaultApprovers).toEqual([]);
  });

  it("declares the quorum: at least one of copilot, bugbot", () => {
    expect(own.roundQuorum).toEqual({ anyOf: ["copilot", "bugbot"], minimum: 1 });
  });

  it("matches Cursor Bugbot's BOT logins, anchored -- REST's cursor[bot], GraphQL's cursor, and bugbot[bot]", () => {
    const login = own.reviewer("bugbot")?.loginPattern;
    for (const author of ["cursor", "cursor[bot]", "bugbot[bot]", "Cursor[bot]", "BugBot[bot]"]) {
      expect(login?.test(author), author).toBe(true);
    }
    for (const author of ["cursor-evil", "evilcursor", "cursor[bot]x", "copilot", "", "cursorbugbot"]) {
      expect(login?.test(author), author).toBe(false);
    }
  });

  it("M2: does NOT match the bare 'bugbot' -- a HUMAN GitHub account (User 7030920) on a public repository", () => {
    // `gh api users/bugbot` answers `BugBot`, type User. With the earlier
    // `^(cursor|bugbot)(\[bot\])?$` and ignoreCase, a review that account
    // posted would have been Cursor Bugbot's round.
    const login = own.reviewer("bugbot")?.loginPattern;
    for (const author of ["bugbot", "BugBot", "BUGBOT"]) {
      expect(login?.test(author), author).toBe(false);
    }
  });

  it("keeps copilot's login pattern, and the two never match each other's logins", () => {
    const copilot = own.reviewer("copilot")?.loginPattern;
    const bugbot = own.reviewer("bugbot")?.loginPattern;
    for (const author of ["copilot-pull-request-reviewer[bot]", "copilot-pull-request-reviewer", "Copilot"]) {
      expect(copilot?.test(author)).toBe(true);
      expect(bugbot?.test(author)).toBe(false);
    }
    expect(copilot?.test("cursor[bot]")).toBe(false);
  });

  it("enrols and rounds bugbot on exactly the 'Cursor Bugbot' check, case-insensitively", () => {
    const bugbot = own.reviewer("bugbot");
    for (const pattern of [bugbot?.roundCheckPattern, bugbot?.enrolmentCheckPattern]) {
      expect(pattern?.flags).toBe("i");
      expect(pattern?.test("Cursor Bugbot")).toBe(true);
      expect(pattern?.test("cursor bugbot")).toBe(true);
      expect(pattern?.test("Cursor Bugbot / probe")).toBe(false);
      expect(pattern?.test("Bugbot")).toBe(false);
    }
  });
});

describe("parseGateIdentities -- checks.excluded (zheref/nen#249)", () => {
  const at = "/fake/nen/gates.json";
  const base = {
    $schema: "nen.gates/v1", version: 1,
    reviewers: [{ name: "a", login_pattern: { pattern: "^a$", ignoreCase: true } }],
    default_approvers: ["a"],
    base_reviewers: ["a"],
    delivery: {
      author_pattern: { pattern: "^bot$", ignoreCase: true },
      head_ref_prefixes: ["x/"],
    },
  };
  const WINDOWS = 'check (Windows, ["self-hosted","Windows","X64"])';
  const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: WINDOWS,
    reason: "no Windows runner exists",
    ruled: "2026-09-22",
    until: { condition: "a Windows runner exists" },
    ...overrides,
  });
  const withExcluded = (...entries: unknown[]): unknown => ({ ...base, checks: { excluded: entries } });

  it("absent, an absent checks.excluded, and an empty list all read as no exclusion", () => {
    expect(parseGateIdentities(at, base).excludedChecks).toEqual([]);
    expect(parseGateIdentities(at, { ...base, checks: {} }).excludedChecks).toEqual([]);
    expect(parseGateIdentities(at, withExcluded()).excludedChecks).toEqual([]);
  });

  it("reads a matrix name WHOLE -- commas, brackets and quotes are part of it -- as exact by default", () => {
    const [only] = parseGateIdentities(at, withExcluded(entry())).excludedChecks ?? [];
    expect(only).toEqual({
      name: WINDOWS,
      match: "exact",
      reason: "no Windows runner exists",
      ruled: "2026-09-22",
      until: { condition: "a Windows runner exists" },
      untilDate: null,
    });
  });

  it("a strict date until is the lapse date; a stated glob with a 3+ character prefix is kept", () => {
    const [only] =
      parseGateIdentities(at, withExcluded(entry({ name: "check (Windows*", match: "glob", until: "2026-12-31" })))
        .excludedChecks ?? [];
    expect(only?.match).toBe("glob");
    expect(only?.until).toBe("2026-12-31");
    expect(only?.untilDate).toBe("2026-12-31");
    expect(() => parseGateIdentities(at, withExcluded(entry({ name: "che*", match: "glob" })))).not.toThrow();
  });

  it("refuses every near-date until spelling, so none can be read as a never-lapsing condition", () => {
    const nearDates = [
      "2026/10/01",
      "2026-10-1",
      "2026-1-01",
      "26-10-01",
      "2026-10-01T00:00:00Z",
      "2026-10-01 ",
      "\uFF12\uFF10\uFF12\uFF16-\uFF11\uFF10-\uFF10\uFF11", // fullwidth digits
      "2026\u201010\u201001", // U+2010 HYPHEN
      "2026\u221210\u221201", // U+2212 MINUS SIGN
      "2026-02-30",
      "a Windows runner exists", // a bare condition string: conditions are { condition }
      "October 1st",
    ];
    for (const until of nearDates) {
      expect(() => parseGateIdentities(at, withExcluded(entry({ until }))), JSON.stringify(until)).toThrow(
        /checks\.excluded\[0\]\.until/,
      );
    }
  });

  it("refuses surrounding whitespace with its own message, on every field", () => {
    for (const field of ["name", "reason", "ruled", "until"]) {
      const padded = field === "ruled" || field === "until" ? " 2026-09-23" : ` x${field}`;
      expect(() => parseGateIdentities(at, withExcluded(entry({ [field]: padded }))), field).toThrow(
        /leading or trailing whitespace/,
      );
    }
    expect(() => parseGateIdentities(at, withExcluded(entry({ until: { condition: "x " } })))).toThrow(
      /until\.condition[\s\S]*leading or trailing whitespace/,
    );
  });

  it("refuses every malformed entry by pointer", () => {
    const refusals: [unknown, RegExp][] = [
      [{ ...base, checks: [] }, /checks/],
      [{ ...base, checks: { excluded: {} } }, /checks\.excluded/],
      [withExcluded("x"), /checks\.excluded\[0\]/],
      [withExcluded(entry({ name: undefined })), /checks\.excluded\[0\]\.name/],
      [withExcluded(entry({ reason: undefined })), /checks\.excluded\[0\]\.reason/],
      [withExcluded(entry({ reason: "  " })), /reason[\s\S]*is blank/],
      [withExcluded(entry({ ruled: undefined })), /\.ruled/],
      [withExcluded(entry({ until: undefined })), /\.until[\s\S]*is required/],
      [withExcluded(entry({ until: 20261001 })), /\.until[\s\S]*is required/],
      [withExcluded(entry({ until: {} })), /\.until\.condition/],
      [withExcluded(entry({ until: { condition: "" } })), /\.until\.condition[\s\S]*non-empty/],
      [withExcluded(entry({ until: { condition: "x", date: "2026-10-01" } })), /\.until[\s\S]*'date'/],
      [withExcluded(entry({ ruled: "22/09/2026" })), /\.ruled[\s\S]*YYYY-MM-DD/],
      [withExcluded(entry({ ruled: "2026-02-30" })), /\.ruled/],
      [withExcluded(entry({ until: "2026-09-21" })), /before ruled/],
      [withExcluded(entry({ name: "check *" })), /\.match[\s\S]*is required because/],
      [withExcluded(entry({ match: "regex" })), /expected 'exact' or 'glob'/],
      [withExcluded(entry(), entry({ reason: "again" })), /checks\.excluded\[1\]\.name[\s\S]*duplicates checks\.excluded\[0\]/],
    ];
    for (const [file, message] of refusals) {
      expect(() => parseGateIdentities(at, file), String(message)).toThrow(SchemaError);
      expect(() => parseGateIdentities(at, file), String(message)).toThrow(message);
    }
  });

  it("the base-only parser applies the same version guard before reading checks (Copilot on #359)", () => {
    const checks = { excluded: [entry()] };
    expect(() => parseCheckExclusions(at, { $schema: "nen.gates/v1", checks })).toThrow(/version[\s\S]*is required/);
    expect(() => parseCheckExclusions(at, { $schema: "nen.gates/v1", version: 2, checks })).toThrow(/understands version 1 only/);
    expect(() => parseCheckExclusions(at, { $schema: "nen.gates/v1", version: "1", checks })).toThrow(/understands version 1 only/);
    expect(parseCheckExclusions(at, { $schema: "nen.gates/v1", version: 1, checks })).toHaveLength(1);
  });

  it("refuses an entry key it does not define, $comment aside (N10)", () => {
    expect(() => parseGateIdentities(at, withExcluded(entry({ untill: "2026-12-31" })))).toThrow(
      /checks\.excluded\[0\][\s\S]*carries 'untill', which this build does not read/,
    );
    expect(() => parseGateIdentities(at, withExcluded(entry({ reasons: "x", owner: "y" })))).toThrow(/'reasons', 'owner'/);
    expect(() => parseGateIdentities(at, withExcluded(entry({ $comment: "the ruling of 2026-09-22" })))).not.toThrow();
  });

  it("refuses a glob whose literal prefix before the first '*' is under 3 characters (Feitan F4)", () => {
    for (const name of ["*", "**", "*)", "*e*", "* *", "?*", "ab*", "a*bcdef"]) {
      expect(() => parseGateIdentities(at, withExcluded(entry({ name, match: "glob" }))), name).toThrow(
        /literal prefix before the first '\*'/,
      );
    }
    expect(() => parseGateIdentities(at, withExcluded(entry({ name: "check (*", match: "glob" })))).not.toThrow();
  });

  it("a literal '*' is admitted when the file says exact, and the same name may be declared once per match", () => {
    const identities = parseGateIdentities(
      at,
      withExcluded(entry({ name: "abc*d", match: "exact" }), entry({ name: "abc*d", match: "glob" })),
    );
    expect(identities.excludedChecks?.map((e): string => e.match)).toEqual(["exact", "glob"]);
  });
});

describe("unknown keys are refused, never ignored (zheref/nen#310)", () => {
  const at = "/fake/nen/gates.json";
  const minimal = {
    $schema: "nen.gates/v1", version: 1,
    reviewers: [{ name: "a", login_pattern: { pattern: "a", ignoreCase: true } }],
    default_approvers: ["a"],
    base_reviewers: ["a"],
    delivery: { author_pattern: { pattern: "bot", ignoreCase: true }, head_ref_prefixes: ["x/"] },
  };
  const refusal = (file: unknown): GatesUnknownKeyError => {
    try {
      parseGateIdentities(at, file);
    } catch (error) {
      expect(error).toBeInstanceOf(GatesUnknownKeyError);
      expect(error).toBeInstanceOf(SchemaError);
      return error as GatesUnknownKeyError;
    }
    throw new Error("expected a refusal");
  };

  it("refuses a root key it does not read, naming the key, the running version and the remedy", () => {
    const error = refusal({ ...minimal, reviewer_quorum: { any_of: ["a"] } });
    expect(error.unread).toEqual([{ pointer: "$", key: "reviewer_quorum" }]);
    expect(error.runningVersion).toBe(VERSION);
    expect(error.message).toContain("carries 'reviewer_quorum', which this build does not read");
    expect(error.message).toContain(`This is nen ${VERSION}`);
    expect(error.message).toMatch(/upgrade nen/);
    // The keys the object takes, each with the release that introduced it.
    expect(error.message).toContain("round_quorum (nen >= 0.17.0)");
    expect(error.message).toContain("approval_policy (nen >= 0.10.0)");
  });

  it("refuses at every nested level nen reads, by pointer", () => {
    const cases: [unknown, string, string][] = [
      [{ ...minimal, round_policy: { stallMinutes: 5, stall: 1 } }, "round_policy", "stall"],
      [{ ...minimal, round_quorum: { any_of: ["a"], minimum: 1, maximum: 1 } }, "round_quorum", "maximum"],
      [{ ...minimal, reviewers: [{ ...minimal.reviewers[0], weight: 2 }] }, "reviewers[0]", "weight"],
      [
        { ...minimal, reviewers: [{ name: "a", login_pattern: { pattern: "a", ignoreCase: true, flags: "u" } }] },
        "reviewers[0].login_pattern",
        "flags",
      ],
      [{ ...minimal, delivery: { ...minimal.delivery, branches: [] } }, "delivery", "branches"],
      [
        {
          ...minimal,
          dependabot_carve_out: {
            author_pattern: { pattern: "^dependabot$", ignoreCase: true },
            satisfied_by_context: ["x"],
            contexts: ["y"],
          },
        },
        "dependabot_carve_out",
        "contexts",
      ],
      [{ ...minimal, checks: { excluded: [], required: [] } }, "checks", "required"],
    ];
    for (const [file, pointer, key] of cases) {
      const error = refusal(file);
      expect(error.unread, key).toEqual([{ pointer, key }]);
      expect(error.pointer, key).toBe(pointer);
    }
  });

  it("names EVERY unread key in one refusal, and suggests the near miss", () => {
    const error = refusal({
      ...minimal,
      round_policy: { stall_minutes: 1, stallMinute: 5 },
      reviewer_quorum: {},
    });
    expect(error.unread).toEqual([
      { pointer: "round_policy", key: "stall_minutes" },
      { pointer: "round_policy", key: "stallMinute" },
      { pointer: "$", key: "reviewer_quorum" },
    ]);
    expect(error.message).toContain("'stall_minutes' -> 'stallMinutes'?");
    expect(error.message).toContain("'stallMinute' -> 'stallMinutes'?");
    expect(error.message).toContain("Also at $: 'reviewer_quorum'");
  });

  it("refuses before any field is read, so a newer file meets 'upgrade', not a field error", () => {
    // `minimum: 0` would be refused by readRoundQuorum; the unknown key wins.
    const error = refusal({ ...minimal, round_quorum: { any_of: ["a"], minimum: 0, weighted: true } });
    expect(error.unread).toEqual([{ pointer: "round_quorum", key: "weighted" }]);
  });

  it("allows any '$'-prefixed key at every level, never only $comment", () => {
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        $comment: "x",
        $check_exclusions: "Hatsu's annotation",
        reviewers: [{ ...minimal.reviewers[0], $note: "y", login_pattern: { pattern: "a", ignoreCase: true, $why: "z" } }],
        delivery: { ...minimal.delivery, $comment: "d" },
        round_policy: { $comment: "r", stallMinutes: 5 },
        round_quorum: { $comment: "q", any_of: ["a"], minimum: 1 },
      }),
    ).not.toThrow();
  });

  it("has NO consumer-owned carve-out: another tool's unprefixed data is refused (ruling of 2026-10-04)", () => {
    // The ruling's "retire 2" half: check_exclusions and reviewer_fallback are
    // nobody's nen keys. Its "adopt 2" half -- minRounds/maxRounds, beside them
    // here -- loads, because zheref/nen#240 made them nen's own.
    const error = refusal({
      ...minimal,
      round_policy: { stallMinutes: 30, minRounds: 1, maxRounds: 3 },
      check_exclusions: [],
      reviewer_fallback: { chain: ["copilot"] },
    });
    expect(error.unread).toEqual([
      { pointer: "$", key: "check_exclusions" },
      { pointer: "$", key: "reviewer_fallback" },
    ]);
    // The same data under '$' keys is an annotation, and loads.
    expect(() =>
      parseGateIdentities(at, {
        ...minimal,
        round_policy: { stallMinutes: 30, $minRounds: 1 },
        $reviewer_fallback: { chain: ["copilot"] },
      }),
    ).not.toThrow();
  });

  it("the base-only exclusions reader applies the same sweep", () => {
    expect(() => parseCheckExclusions(at, { $schema: "nen.gates/v1", version: 1, round_quorom: {} })).toThrow(GatesUnknownKeyError);
    expect(parseCheckExclusions(at, { $schema: "nen.gates/v1", version: 1, round_policy: { $note: 1 } })).toEqual([]);
  });

  it("a file carrying only known keys is unchanged: both fixtures load", () => {
    expect(loadGateIdentities(BANKAI_REPO).reviewers).toHaveLength(5);
    expect(loadGateIdentities(ALT_REPO).reviewers).toHaveLength(4);
  });

  it("THIS repository's own nen/gates.json LOADS now that zheref/nen#240 made minRounds/maxRounds nen keys", () => {
    // The flip of the refusal #310 pinned while #240 was open: the file is
    // unchanged and loads, which proves #240 legalised exactly these two keys.
    const own = fileURLToPath(new URL("../../", import.meta.url));
    const identities = loadGateIdentities(own);
    expect(identities.minRounds).toBe(1);
    expect(identities.maxRounds).toBe(3);
    expect(identities.stallMinutes).toBe(30);
  });

  it("tables minRounds and maxRounds under round_policy, introduced in the next release", () => {
    const policy = GATES_KNOWN_KEYS["round_policy"]?.object ?? {};
    expect(Object.keys(policy)).toEqual(["stallMinutes", "enrolmentGraceMinutes", "minRounds", "maxRounds"]);
    expect(policy["minRounds"]?.introducedIn).toBe("0.21.0");
    expect(policy["maxRounds"]?.introducedIn).toBe("0.21.0");
    // R1: checks.excluded DID ship in v0.20.0, and says so literally.
    expect(GATES_KNOWN_KEYS["checks"]?.introducedIn).toBe("0.20.0");
    expect(GATES_KNOWN_KEYS["checks"]?.object?.["excluded"]?.introducedIn).toBe("0.20.0");
  });

  it("still refuses a near miss of the adopted keys, naming the one meant", () => {
    const error = refusal({ ...minimal, round_policy: { maxRound: 3, minround: 1 } });
    expect(error.unread).toEqual([
      { pointer: "round_policy", key: "maxRound" },
      { pointer: "round_policy", key: "minround" },
    ]);
    expect(error.message).toContain("'maxRound' -> 'maxRounds'?");
    expect(error.message).toContain("'minround' -> 'minRounds'?");
    expect(error.message).toContain("maxRounds (nen >= 0.21.0)");
  });

  it("N6: the hint is the NEAREST key -- an exact match ignoring case, '_' and '-' wins over one two edits away", () => {
    for (const key of ["MaxRounds", "max_rounds", "MAX-ROUNDS"]) {
      const error = refusal({ ...minimal, round_policy: { [key]: 3 } });
      expect(error.message, key).toContain(`'${key}' -> 'maxRounds'?`);
      expect(error.message, key).not.toContain("-> 'minRounds'?");
    }
    expect(refusal({ ...minimal, round_policy: { minRound: 1 } }).message).toContain("'minRound' -> 'minRounds'?");
  });

  it("F2: an unknown key is escaped before it reaches any message -- ESC/CSI, a newline and a zero-width character are shown, never interpreted", () => {
    const hostile = ["evil\u001b[2J\u001b[31mkey", "line\nbreak", "max\u200bRounds"];
    const error = refusal({ ...minimal, round_policy: Object.fromEntries(hostile.map((key) => [key, 1])) });
    expect(error.message).not.toMatch(/[\u001b\n\u200b]/);
    expect(error.message).toContain('"evil\\u001b[2J\\u001b[31mkey"');
    expect(error.message).toContain('"line\\nbreak"');
    expect(error.message).toContain('"max\\u200bRounds" -> \'maxRounds\'?');
    // The raw key stays raw in the structured list, for --json.
    expect(error.unread.map((entry) => entry.key)).toEqual(hostile);
    expect(visibleKey("plain_key")).toBe("'plain_key'");
  });

  it("Copilot on #388 (C): an ANCESTOR key with an ESC and a newline is escaped inside the duplicate-key pointer", () => {
    const text = '{"version":1,"$note\\u001b[2J\\nforged":{"a":1,"a":2}}';
    let error: unknown = null;
    try {
      parseGatesText(at, text);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(GatesDuplicateKeyError);
    const message = (error as GatesDuplicateKeyError).message;
    expect(message).not.toMatch(/[\u001b\n]/);
    expect(message).toContain('at "$note\\u001b[2J\\nforged", carries the key \'a\' twice');
    expect(pointerSegment("round_policy")).toBe("round_policy");
  });

  it("F3: a key repeated in one object is refused by pointer, never read as the last value", () => {
    expect(() => parseGatesText(at, '{"version":1,"round_policy":{"maxRounds":1,"maxRounds":999}}')).toThrow(GatesDuplicateKeyError);
    let error: unknown = null;
    try {
      parseGatesText(at, '{"version":1,"reviewers":[{"name":"a"},{"name":"b","name":"c"}]}');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SchemaError);
    expect((error as SchemaError).message).toBe(
      `${at}: at reviewers[1], carries the key 'name' twice. JSON keeps only the last of the two, so the other value would be dropped without a word -- refused, so the file says one thing (Feitan F3). Remove one of them.`,
    );
    // Equal keys in DIFFERENT objects, and a key-like string VALUE, are fine.
    expect(parseGatesText(at, '{"a":{"x":1},"b":{"x":"\\"x\\"","y":"x"}}')).toEqual({ a: { x: 1 }, b: { x: '"x"', y: "x" } });
    expect(findDuplicateKey('{"a":1,"b":[{"a":1},{"a":2}]}')).toBeNull();
    expect(findDuplicateKey('{"a":1,"a":2}')).toEqual({ pointer: "$", key: "a" });
    // EVERY repeat, in document order (zheref/nen#300): the scoped refusals
    // must not be blinded by an earlier repeat outside their block.
    expect(findDuplicateKeys('{"a":1,"a":2,"b":{"c":1,"c":2}}')).toEqual([
      { pointer: "$", key: "a" },
      { pointer: "b", key: "c" },
    ]);
    expect(() => parseGatesText(at, "{nope")).toThrow(/is not valid JSON/);
  });

  it("R1: NEXT_RELEASE is derived as VERSION's next minor without a release edit", () => {
    const [major, minor] = VERSION.split(".").map(Number);
    expect(NEXT_RELEASE).toBe(`${major ?? 0}.${(minor ?? 0) + 1}.0`);
  });

  it("the table: no nen key starts with '$', and every introducedIn is a shipped release or exactly NEXT_RELEASE (N8, tightened by R1)", () => {
    const rank = (version: string): number => {
      const [major, minor, patch] = version.split(".").map(Number);
      return (major ?? 0) * 1_000_000 + (minor ?? 0) * 1_000 + (patch ?? 0);
    };
    const walk = (level: GatesKeyLevel, at: string): void => {
      for (const [key, spec] of Object.entries(level)) {
        expect(key.startsWith("$"), `${at}${key}`).toBe(false);
        expect(spec.introducedIn, `${at}${key}`).toMatch(/^\d+\.\d+\.\d+$/);
        // A key is either in a release this build is at or past (<= VERSION),
        // or tabled for the next one -- and then it is NEXT_RELEASE exactly,
        // never a number picked by hand that a release can overtake.
        if (rank(spec.introducedIn) > rank(VERSION)) {
          expect(spec.introducedIn, `${at}${key}: unshipped, so NEXT_RELEASE`).toBe(NEXT_RELEASE);
        }
        if (spec.object !== undefined) walk(spec.object, `${at}${key}.`);
        if (spec.items !== undefined) walk(spec.items, `${at}${key}[].`);
      }
    };
    walk(GATES_KNOWN_KEYS, "");
    expect(Object.keys(GATES_KNOWN_KEYS)).toEqual(
      expect.arrayContaining(["round_quorum", "round_policy", "checks", "reviewers", "approval_policy", "default_approvers", "dependabot_carve_out"]),
    );
  });
});


describe("reviewer wake (#440)", () => {
  it("defaults old files to request and accepts generic event lanes", () => {
    expect(loadGateIdentities(BANKAI_REPO).reviewers.every((entry): boolean => entry.wake === "request")).toBe(true);
    expect(loadGateIdentities(EVENT_REPO).reviewer("lane-a")?.wake).toBe("event");
    expect(GATES_KNOWN_KEYS.reviewers?.items?.wake?.introducedIn).toBe(NEXT_RELEASE);
  });
  it.each(["timer", null, true, 1])("refuses unknown wake %s by pointer", (wake) => {
    expect(() => parseGateIdentities("gates.json", {
      $schema: "nen.gates/v1", version: 1, reviewers: [{ name: "lane", wake }],
    })).toThrow(/reviewers\[0\]\.wake/);
  });
});

describe("round_check_producer (zheref/nen#546) -- optional, refused by pointer when malformed", () => {
  const at = "/fake/nen/gates.json";
  const roundCheck = { pattern: "^Cursor Bugbot$", ignoreCase: false };
  const file = (producer: unknown, reviewer: Record<string, unknown> = {}): unknown => ({
    $schema: "nen.gates/v1", version: 1,
    reviewers: [
      { name: "a", login_pattern: { pattern: "a", ignoreCase: true } },
      {
        name: "bugbot",
        login_pattern: { pattern: "^cursor\\[bot\\]$", ignoreCase: false },
        round_check_pattern: roundCheck,
        round_check_producer: producer,
        ...reviewer,
      },
    ],
    default_approvers: ["a"],
    base_reviewers: ["a"],
    delivery: { author_pattern: { pattern: "bot", ignoreCase: true }, head_ref_prefixes: ["x/"] },
  });
  const read = (producer: unknown, reviewer: Record<string, unknown> = {}): RoundCheckProducer | null | undefined =>
    parseGateIdentities(at, file(producer, reviewer)).reviewer("bugbot")?.roundCheckProducer;

  it("is tabled as a key of the next release, with both producer shapes", () => {
    const spec = GATES_KNOWN_KEYS.reviewers?.items?.round_check_producer;
    expect(spec?.introducedIn).toBe(NEXT_RELEASE);
    expect(Object.keys(spec?.object ?? {})).toEqual(["app", "workflow"]);
  });

  it("ABSENT is the pre-#546 reading: no producer, the name alone (AC-5)", () => {
    expect(read(undefined)).toBeNull();
    expect(loadGateIdentities(BANKAI_REPO).reviewers.every((entry): boolean => entry.roundCheckProducer === null)).toBe(true);
  });

  it("reads an App producer: slug and id", () => {
    expect(read({ app: { slug: "cursor", id: 1210556 } })).toEqual({ kind: "app", slug: "cursor", id: 1210556 });
  });

  it("reads a workflow producer: path, repository and the trusted events", () => {
    expect(
      read({ workflow: { path: ".github/workflows/review.yml", repository: "zheref/hatsu", events: ["workflow_run"] } }),
    ).toEqual({
      kind: "workflow",
      path: ".github/workflows/review.yml",
      repository: "zheref/hatsu",
      events: ["workflow_run"],
      trustsPullRequestRevision: false,
    });
  });

  it.each([
    ["neither shape", {}, /reviewers\[1\]\.round_check_producer, must declare exactly one of 'app' or 'workflow', got neither/],
    ["both shapes", { app: { slug: "cursor", id: 1 }, workflow: { path: ".github/workflows/a.yml", repository: "o/r", events: ["workflow_run"] } }, /got both/],
    ["an explicit null (F6)", null, /reviewers\[1\]\.round_check_producer, is null/],
    ["a null sibling (F6)", { app: null, workflow: { path: ".github/workflows/a.yml", repository: "o/r", events: ["workflow_run"] } }, /reviewers\[1\]\.round_check_producer\.app, is null/],
    ["a slug with no id (F4)", { app: { slug: "cursor" } }, /\.app\.id, expected a positive integer GitHub App id, got nothing.*The id is required/],
    ["a non-boolean opt-in", { workflow: { path: ".github/workflows/a.yml", repository: "o/r", events: ["workflow_run"], trusts_pull_request_revision: "yes" } }, /\.workflow\.trusts_pull_request_revision, expected a boolean/],
    ["a non-object", "cursor", /reviewers\[1\]\.round_check_producer, expected an object/],
    ["an empty slug", { app: { slug: "" } }, /reviewers\[1\]\.round_check_producer\.app\.slug, expected a non-empty string/],
    ["an upper-case slug", { app: { slug: "Cursor", id: 1 } }, /\.app\.slug, expected a GitHub App slug/],
    ["a zero id", { app: { slug: "cursor", id: 0 } }, /\.app\.id, expected a positive integer/],
    ["a string id", { app: { slug: "cursor", id: "1" } }, /\.app\.id, expected a positive integer/],
    ["a path outside .github/workflows", { workflow: { path: "scripts/review.yml", repository: "o/r", events: ["workflow_run"] } }, /\.workflow\.path, expected a workflow file path/],
    ["a nested workflow path", { workflow: { path: ".github/workflows/a/b.yml", repository: "o/r", events: ["workflow_run"] } }, /\.workflow\.path/],
    ["a repository with no owner", { workflow: { path: ".github/workflows/a.yml", repository: "nen", events: ["workflow_run"] } }, /\.workflow\.repository, expected 'owner\/name'/],
    ["no events", { workflow: { path: ".github/workflows/a.yml", repository: "o/r" } }, /\.workflow\.events, expected an array/],
    ["an empty event list", { workflow: { path: ".github/workflows/a.yml", repository: "o/r", events: [] } }, /\.workflow\.events, is empty/],
    ["a malformed event", { workflow: { path: ".github/workflows/a.yml", repository: "o/r", events: ["Pull Request"] } }, /\.workflow\.events\[0\], expected a GitHub Actions event name/],
    ["a duplicate event", { workflow: { path: ".github/workflows/a.yml", repository: "o/r", events: ["workflow_run", "workflow_run"] } }, /\.workflow\.events, names 'workflow_run' twice/],
  ])("refuses %s, naming its configuration location", (_label, producer, message) => {
    expect(() => parseGateIdentities(at, file(producer))).toThrow(message);
    expect(() => parseGateIdentities(at, file(producer))).toThrow(SchemaError);
  });

  it("refuses a producer on a reviewer with no round_check_pattern -- it would constrain nothing", () => {
    expect(() => parseGateIdentities(at, file({ app: { slug: "cursor", id: 1 } }, { round_check_pattern: undefined }))).toThrow(
      /reviewers\[1\]\.round_check_producer, is declared on a reviewer with no round_check_pattern/,
    );
  });

  it("refuses an unknown key inside the producer, as every other block does (zheref/nen#310)", () => {
    expect(() => parseGateIdentities(at, file({ app: { slug: "cursor", id: 1, name: "Cursor" } }))).toThrow(GatesUnknownKeyError);
    expect(() => parseGateIdentities(at, file({ app: { slug: "cursor", id: 1 }, url: "https://example.test" }))).toThrow(GatesUnknownKeyError);
  });

  const workflowOf = (events: unknown, extra: Record<string, unknown> = {}): unknown => ({
    workflow: { path: ".github/workflows/a.yml", repository: "o/r", events, ...extra },
  });

  it.each(DEFAULT_BRANCH_DEFINITION_EVENTS.map((event) => [event]))(
    "F7/F9 allowlist: admits '%s', which runs the default branch's definition, with no opt-in and no warning",
    (event) => {
      const identities = parseGateIdentities(at, file(workflowOf([event])));
      expect(identities.reviewer("bugbot")?.roundCheckProducer).toMatchObject({ events: [event], trustsPullRequestRevision: false });
      expect(producerOptInWarnings(identities)).toEqual([]);
    },
  );

  it.each([
    "pull_request_target",
    "pull_request",
    "push",
    "merge_group",
    "pull_request_review",
    "pull_request_review_comment",
    "workflow_dispatch",
    "create",
    "release",
    "deployment",
    "deployment_status",
    "some_future_event",
  ].map((event) => [event]))(
    "F7/F9 allowlist: refuses '%s' without the opt-in, naming its index",
    (event) => {
      expect(() => parseGateIdentities(at, file(workflowOf(["workflow_run", event])))).toThrow(
        new RegExp(`reviewers\\[1\\]\\.round_check_producer\\.workflow\\.events\\[1\\], is '${event}', which is not one of the events that run the default branch's definition`),
      );
    },
  );

  it("F7: refusing pull_request_target says that any branch writer can produce the round", () => {
    expect(() => parseGateIdentities(at, file(workflowOf(["pull_request_target"])))).toThrow(
      /on pull_request_target the base is whichever branch a writer names, so any branch writer can produce this round/,
    );
  });

  it("F3/F7: admits such an event only behind trusts_pull_request_revision: true, and every read then warns naming it", () => {
    const identities = parseGateIdentities(at, file(workflowOf(["workflow_run", "pull_request_target"], { trusts_pull_request_revision: true })));
    expect(identities.reviewer("bugbot")?.roundCheckProducer).toMatchObject({
      events: ["workflow_run", "pull_request_target"],
      trustsPullRequestRevision: true,
    });
    expect(producerOptInWarnings(identities)).toEqual([
      "round_check_producer of 'bugbot' trusts a revision the default branch did not define (trusts_pull_request_revision: true, events pull_request_target): on those events the workflow file is the one the pull request, an actor or the named base carries -- on pull_request_target the base is whichever branch a writer names -- so any branch writer can produce this round; prefer an app producer (zheref/nen#546)",
    ]);
    expect(producerOptInWarnings(parseGateIdentities(at, file({ app: { slug: "cursor", id: 1 } })))).toEqual([]);
    expect(GATES_KNOWN_KEYS.reviewers?.items?.round_check_producer?.object?.workflow?.object?.trusts_pull_request_revision?.introducedIn).toBe(NEXT_RELEASE);
  });

  it("N11: refuses the opt-in where no listed event needs it, so it never warns about nothing", () => {
    expect(() => parseGateIdentities(at, file(workflowOf(["workflow_run"], { trusts_pull_request_revision: true })))).toThrow(
      /reviewers\[1\]\.round_check_producer\.workflow\.trusts_pull_request_revision, is true, but every listed event runs the default branch's definition/,
    );
    // An empty list is refused as empty, not as an idle opt-in.
    expect(() => parseGateIdentities(at, file(workflowOf([], { trusts_pull_request_revision: true })))).toThrow(/\.workflow\.events, is empty/);
  });

  it("N7: refuses a producer on a wake: 'event' reviewer, whose round is never its round check", () => {
    expect(() => parseGateIdentities(at, file({ app: { slug: "cursor", id: 1 } }, { wake: "event" }))).toThrow(
      /reviewers\[1\]\.round_check_producer, is declared on a wake: 'event' reviewer/,
    );
  });
});


describe("merge-is-approval declaration (NEN-661/AC-1)", () => {
  const config = JSON.parse(readFileSync(new URL("./fixtures/human-merge/nen/gates.json", import.meta.url), "utf8"));
  it.each([",", "maintainer,solo", " maintainer", "maintainer\t"])("refuses aliases that could erase an owed round: %j", (name) => {
    const human = { ...config, default_approvers: [name], base_reviewers: [name, "review-bot"], reviewers: [{ ...config.reviewers[0], name }, config.reviewers[1]] };
    expect(() => parseGateIdentities("gates.json", human)).toThrow(/reviewer names without commas or surrounding whitespace/);
    const conditional = { ...config, base_reviewers: [name], reviewers: [config.reviewers[0], { ...config.reviewers[1], name, approves_when_posted_at_head: true }] };
    expect(() => parseGateIdentities("gates.json", conditional)).toThrow(/reviewer names without commas or surrounding whitespace/);
  });
  it("retains the single declared human", () => {
    const ids = parseGateIdentities("gates.json", config);
    expect(ids.defaultApprovers).toEqual(["maintainer"]);
    expect(ids.reviewer("maintainer")?.kind).toBe("human");
  });
  it.each([undefined, null, [], ["unknown"], ["maintainer", "review-bot"], ["review-bot"]])("refuses missing, empty, undeclared or nonsolo identities: %j", (names) => {
    expect(() => parseGateIdentities("gates.json", { ...config, default_approvers: names })).toThrow(/default_approvers/);
  });
  it.each([undefined, "bot"])("requires explicitly human kind: %j", (kind) => {
    expect(() => parseGateIdentities("gates.json", { ...config, reviewers: [{ ...config.reviewers[0], kind }, config.reviewers[1]] })).toThrow(/kind 'human'/);
  });
  it.each([".*", "^.+$", "solo-maintainer", "^(alice|bob)$", "^app\\[bot\\]$"])("refuses ambiguous or bot login %s", (pattern) => {
    expect(() => parseGateIdentities("gates.json", { ...config, reviewers: [{ ...config.reviewers[0], login_pattern: { pattern, ignoreCase: true } }, config.reviewers[1]] })).toThrow();
  });
});
