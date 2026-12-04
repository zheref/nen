import { describe, expect, it } from "vitest";
import { ScriptedSeams } from "../seam/scripted.js";
import type { Target } from "../github/target.js";
import {
  BotResolutionError,
  botLoginArgv,
  botLoginKey,
  matchesBotLogin,
  isReviewerNodeId,
  isBotLoginInput,
  isBotLoginAlias,
  resolveBotLogin,
  EXIT_BOT_REQUEST_UNRECORDED,
  collaboratorArgv,
  fetchPrAndKnownBots,
  isCollaborator,
  parseIsCollaborator,
  parsePrAndKnownBots,
  prAndKnownBotsArgv,
  requestBotReviews,
  requestBotReviewsArgv,
} from "./bots.js";

const TARGET: Target = { owner: "zheref", repo: "nen", slug: "zheref/nen" };

describe("prAndKnownBotsArgv / parsePrAndKnownBots", () => {
  it("builds one GraphQL query call, explicit --method POST (zheref/nen#19's rule)", () => {
    const argv = prAndKnownBotsArgv(TARGET, 158);
    expect(argv[0]).toBe("api");
    expect(argv.slice(1, 4)).toEqual(["--method", "POST", "graphql"]);
    expect(argv).toContain("owner=zheref");
    expect(argv).toContain("name=nen");
    expect(argv).toContain("pr=158");
  });

  it("folds a bot from reviewRequests and a DIFFERENT bot from timelineItems into one list", () => {
    const raw = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            id: "PR_1",
            reviewRequests: {
              nodes: [{ requestedReviewer: { __typename: "Bot", login: "owed-bot", id: "BOT_owed" } }],
            },
            timelineItems: {
              nodes: [{ author: { __typename: "Bot", login: "copilot-pull-request-reviewer", id: "BOT_kgDOCnlnWA" } }],
            },
          },
        },
      },
    });
    const result = parsePrAndKnownBots(raw, "zheref/nen#158");
    expect(result.pullRequestId).toBe("PR_1");
    expect([...result.bots].sort((a, b): number => a.login.localeCompare(b.login))).toEqual([
      { login: "copilot-pull-request-reviewer", id: "BOT_kgDOCnlnWA" },
      { login: "owed-bot", id: "BOT_owed" },
    ]);
  });

  it("dedupes the SAME bot id seen in both reviewRequests and timelineItems to one entry", () => {
    const raw = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            id: "PR_1",
            reviewRequests: {
              nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer", id: "BOT_1" } }],
            },
            timelineItems: {
              nodes: [{ author: { __typename: "Bot", login: "copilot-pull-request-reviewer", id: "BOT_1" } }],
            },
          },
        },
      },
    });
    expect(parsePrAndKnownBots(raw, "what").bots).toHaveLength(1);
  });

  // A User or a Team requestedReviewer/author -- the __typename this pull
  // request most commonly carries -- must be SKIPPED, not crash the whole
  // read: this is a best-effort name-to-id lookup, never a readiness gate.
  it("skips a requestedReviewer/author that is a User or a Team, and keeps reading", () => {
    const raw = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            id: "PR_1",
            reviewRequests: {
              nodes: [
                { requestedReviewer: { __typename: "User", login: "sasuke" } },
                { requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer", id: "BOT_1" } },
              ],
            },
            timelineItems: { nodes: [] },
          },
        },
      },
    });
    const result = parsePrAndKnownBots(raw, "what");
    expect(result.bots).toEqual([{ login: "copilot-pull-request-reviewer", id: "BOT_1" }]);
  });

  it("throws BotResolutionError when the pull request node itself did not read (no pullRequestId to mutate against)", () => {
    const raw = JSON.stringify({ data: { repository: { pullRequest: null } } });
    expect(() => parsePrAndKnownBots(raw, "zheref/nen#158")).toThrow(BotResolutionError);
    expect(() => parsePrAndKnownBots(raw, "zheref/nen#158")).toThrow(/zheref\/nen#158/);
  });

  it("throws BotResolutionError on unparseable JSON", () => {
    expect(() => parsePrAndKnownBots("not json", "what")).toThrow(BotResolutionError);
  });

  it("fetchPrAndKnownBots runs the call through Seams and parses it", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${prAndKnownBotsArgv(TARGET, 158).join(" ")}`,
        result: {
          stdout: JSON.stringify({
            data: { repository: { pullRequest: { id: "PR_1", reviewRequests: { nodes: [] }, timelineItems: { nodes: [] } } } },
          }),
        },
      },
    ]);
    expect(fetchPrAndKnownBots(seams, TARGET, 158)).toEqual({ pullRequestId: "PR_1", headRefOid: null, bots: [], baseRefOid: "", defaultBranch: null });
  });

  it("fetchPrAndKnownBots throws (never returns a partial result) when gh itself fails", () => {
    const seams = new ScriptedSeams([
      { match: `gh ${prAndKnownBotsArgv(TARGET, 158).join(" ")}`, result: { code: 1, stderr: "rate limited" } },
    ]);
    expect(() => fetchPrAndKnownBots(seams, TARGET, 158)).toThrow(/rate limited/);
  });
});

describe("collaboratorArgv / parseIsCollaborator / isCollaborator", () => {
  it("filters collaborators by an EXACT login, not a search", () => {
    const argv = collaboratorArgv(TARGET, "sasuke");
    expect(argv).toContain("login=sasuke");
  });

  it("true when the login answers back a node; false when the connection is empty", () => {
    expect(
      parseIsCollaborator(JSON.stringify({ data: { repository: { collaborators: { nodes: [{ login: "sasuke", id: "U_1" }] } } } }), "what"),
    ).toBe(true);
    expect(parseIsCollaborator(JSON.stringify({ data: { repository: { collaborators: { nodes: [] } } } }), "what")).toBe(false);
  });

  it("throws BotResolutionError on unparseable JSON", () => {
    expect(() => parseIsCollaborator("not json", "what")).toThrow(BotResolutionError);
  });

  it("isCollaborator throws (never answers false) when gh itself fails", () => {
    const seams = new ScriptedSeams([
      { match: `gh ${collaboratorArgv(TARGET, "sasuke").join(" ")}`, result: { code: 1, stderr: "no network" } },
    ]);
    expect(() => isCollaborator(seams, TARGET, "sasuke")).toThrow(/no network/);
  });
});

describe("requestBotReviewsArgv / requestBotReviews", () => {
  it("carries every botId as its own repeated botIds[]=<id> field, explicit --method POST", () => {
    const argv = requestBotReviewsArgv("PR_1", ["BOT_1", "BOT_2"]);
    expect(argv.slice(0, 3)).toEqual(["api", "--method", "POST"]);
    expect(argv).toContain("prId=PR_1");
    expect(argv.filter((token): boolean => token === "botIds[]=BOT_1" || token === "botIds[]=BOT_2")).toEqual([
      "botIds[]=BOT_1",
      "botIds[]=BOT_2",
    ]);
  });

  it("reports success from the MUTATION'S OWN reviewRequests, not from the ids this call sent", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1"]).join(" ")}`,
        result: {
          stdout: JSON.stringify({
            data: {
              requestReviews: {
                pullRequest: {
                  reviewRequests: {
                    nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer", id: "BOT_1" } }],
                  },
                },
              },
            },
          }),
        },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1"]);
    expect(result.ok).toBe(true);
    expect(result.pendingBotLogins).toEqual(["copilot-pull-request-reviewer"]);
    expect(result.message).toMatch(/copilot-pull-request-reviewer/);
  });

  // Verified live the day this landed: the identical call answered NOT_FOUND
  // for a botId under one token and succeeded under another -- a
  // permission-scoped difference in what a token can resolve, not a flake.
  // `gh api graphql` turns a GraphQL `errors` entry into a non-zero exit, and
  // this module's failure branch relays that stderr VERBATIM, exactly like
  // ../pr/reviewers.ts's and ../pr/retarget.ts's own failure branches.
  it("relays gh's own stderr verbatim on failure, rather than claiming success", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1"]).join(" ")}`,
        result: { code: 1, stderr: "Could not resolve to a node with the global id of 'BOT_1'" },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1"]);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Could not resolve to a node with the global id of 'BOT_1'/);
    expect(result.pendingBotLogins).toEqual([]);
  });

  // AN EXIT-0 CALL IS NOT, BY ITSELF, A PROMISE that every botId sent was
  // actually added: this is the exact shape the module header describes --
  // never echo the request back as the report; read what the mutation's own
  // response says landed. zheref/nen#277: until then this exact response was
  // `ok: true` with "(none reported back)", which is what zheref/hatsu#123,
  // #128 and #130 received for Copilot's id while GitHub recorded nothing.
  it("reports NOT recorded (ok false), naming the bot, when the accepted mutation's response lists no pending request for it (zheref/nen#277)", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_kgDOCnlnWA"]).join(" ")}`,
        result: {
          stdout: JSON.stringify({ data: { requestReviews: { pullRequest: { reviewRequests: { nodes: [] } } } } }),
        },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_kgDOCnlnWA"]);
    expect(result.ok).toBe(false);
    expect(result.pendingBotLogins).toEqual([]);
    expect(result.unrecordedBots).toEqual([{ id: "BOT_kgDOCnlnWA", login: null }]);
    expect(result.message).toMatch(/GitHub accepted the bot review request but its response did not list it for BOT_kgDOCnlnWA/);
    expect(result.message).toContain("unconfirmed");
    expect(result.message).toContain("cannot determine allowance exhaustion versus an otherwise unrecorded request");
    expect(result.message).toContain("first:100");
    expect(result.message).not.toMatch(/none will arrive/);
    expect(result.message).not.toMatch(/none reported back/);
  });

  it("names an unrecorded bot by its login when this pull request already knows it, never guessing one from the id", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1"]).join(" ")}`,
        result: {
          stdout: JSON.stringify({ data: { requestReviews: { pullRequest: { reviewRequests: { nodes: [] } } } } }),
        },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1"], [
      { login: "copilot-pull-request-reviewer", id: "BOT_1" },
    ]);
    expect(result.ok).toBe(false);
    expect(result.unrecordedBots).toEqual([{ id: "BOT_1", login: "copilot-pull-request-reviewer" }]);
    expect(result.message).toMatch(/copilot-pull-request-reviewer \(BOT_1\)/);
  });

  it("partially recorded: names ONLY the bot that did not land, and lists the one that did as pending", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1", "BOT_2"]).join(" ")}`,
        result: {
          stdout: JSON.stringify({
            data: {
              requestReviews: {
                pullRequest: {
                  reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Bot", login: "first-bot", id: "BOT_1" } }] },
                },
              },
            },
          }),
        },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1", "BOT_2"]);
    expect(result.ok).toBe(false);
    expect(result.pendingBotLogins).toEqual(["first-bot"]);
    expect(result.unrecordedBots).toEqual([{ id: "BOT_2", login: null }]);
    expect(result.message).toMatch(/its response did not list it for BOT_2 --/);
    expect(result.message).toMatch(/Pending bot review requests it does list: first-bot\./);
  });

  it("matches a recorded bot BY ID: a different bot pending in the response does not stand in for the one requested", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_2"]).join(" ")}`,
        result: {
          stdout: JSON.stringify({
            data: {
              requestReviews: {
                pullRequest: {
                  reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Bot", login: "some-other-bot", id: "BOT_1" } }] },
                },
              },
            },
          }),
        },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_2"]);
    expect(result.ok).toBe(false);
    expect(result.unrecordedBots).toEqual([{ id: "BOT_2", login: null }]);
  });

  it("a response with no reviewRequests list at all is 'could not read' (unrecordedBots empty), not 'read, and absent'", () => {
    const seams = new ScriptedSeams([
      {
        match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1"]).join(" ")}`,
        result: { stdout: JSON.stringify({ data: { requestReviews: null } }) },
      },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1"]);
    expect(result.ok).toBe(false);
    expect(result.unrecordedBots).toEqual([]);
    expect(result.message).toMatch(/carries no reviewRequests list/);
  });

  it("a failed gh call carries no unrecordedBots -- nothing was read that could say which bot landed", () => {
    const seams = new ScriptedSeams([
      { match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1"]).join(" ")}`, result: { code: 1, stderr: "NOT_FOUND" } },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1"]);
    expect(result.ok).toBe(false);
    expect(result.unrecordedBots).toEqual([]);
  });

  it("EXIT_BOT_REQUEST_UNRECORDED is 9 -- distinct from 1 (a failed call), 2 (usage) and pr ready's 8", () => {
    expect(EXIT_BOT_REQUEST_UNRECORDED).toBe(9);
  });

  it("fails rather than crashing when gh exits 0 but answers something that is not JSON", () => {
    const seams = new ScriptedSeams([
      { match: `gh ${requestBotReviewsArgv("PR_1", ["BOT_1"]).join(" ")}`, result: { stdout: "not json" } },
    ]);
    const result = requestBotReviews(seams, TARGET, 9, "PR_1", ["BOT_1"]);
    expect(result.ok).toBe(false);
    expect(result.pendingBotLogins).toEqual([]);
  });
});


describe("bot logins resolved without prior PR history (#160)", () => {
  it.each(["copilot", "COPILOT", "copilot[bot]", "copilot-pull-request-reviewer", "copilot-pull-request-reviewer[bot]"])("resolves %s through the Bot endpoint", (login) => {
    expect(botLoginKey(login)).toBe("copilot-pull-request-reviewer");
    expect(botLoginArgv(login)).toEqual(["api", "--method", "GET", "users/copilot-pull-request-reviewer%5Bbot%5D"]);
    const seams = new ScriptedSeams([{ match: `gh ${botLoginArgv(login).join(" ")}`, result: { stdout: JSON.stringify({ type: "Bot", login: "Copilot", node_id: "BOT_real" }) } }]);
    expect(resolveBotLogin(seams, login)).toEqual({ login: "copilot-pull-request-reviewer", id: "BOT_real" });
  });

  it("matches verified bot logins against short and REST patterns", () => {
    expect(matchesBotLogin(/^github-actions$/i, "github-actions")).toBe(true);
    expect(matchesBotLogin(/^github-actions\[bot\]$/i, "github-actions")).toBe(true);
    expect(matchesBotLogin(/^other\[bot\]$/i, "github-actions")).toBe(false);
  });

  it("treats only own API data entries as aliases", () => {
    expect(isBotLoginAlias("COPILOT")).toBe(true);
    expect(isBotLoginAlias("constructor")).toBe(false);
    expect(botLoginKey("constructor")).toBe("constructor");
    expect(botLoginKey("__proto__")).toBe("__proto__");
  });

  it("resolves other bot handles and keeps opaque node ids distinguishable", () => {
    const seams = new ScriptedSeams([{ match: "gh api --method GET users/review-helper%5Bbot%5D", result: { stdout: JSON.stringify({ type: "Bot", login: "review-helper[bot]", node_id: "BOT_other" }) } }]);
    expect(resolveBotLogin(seams, "review-helper")).toEqual({ login: "review-helper", id: "BOT_other" });
    expect(isReviewerNodeId("BOT_kgDOCnlnWA")).toBe(true);
    expect(isReviewerNodeId(Buffer.from("03:Bot123").toString("base64"))).toBe(true);
    expect(isReviewerNodeId("review-helper")).toBe(false);
  });

  it("returns missing only on HTTP 404 and never calls an endpoint-shaped input", () => {
    const seams = new ScriptedSeams([{ match: "gh api --method GET users/missing%5Bbot%5D", result: { code: 1, stderr: "gh: Not Found (HTTP 404)" } }]);
    expect(resolveBotLogin(seams, "missing")).toBeNull();
    expect(resolveBotLogin(new ScriptedSeams([]), "../../users/admin")).toBeNull();
  });

  it.each([
    { code: 1, stderr: "HTTP 403 forbidden" },
    { stdout: "not JSON" },
    { stdout: "null" },
    { stdout: JSON.stringify({ type: "User", login: "review-helper", node_id: "U_1" }) },
    { stdout: JSON.stringify({ type: "Bot", login: "another[bot]", node_id: "BOT_wrong" }) },
    { stdout: JSON.stringify({ type: "Bot", login: "review-helper[bot]" }) },
  ])("refuses unreadable, non-Bot or mismatched answers %#", (result) => {
    const seams = new ScriptedSeams([{ match: "gh api --method GET users/review-helper%5Bbot%5D", result }]);
    expect(() => resolveBotLogin(seams, "review-helper")).toThrow(BotResolutionError);
  });
});


describe("Bot reviewer identity syntax", () => {
  const legacy = Buffer.from("03:Bot1").toString("base64");
  it.each(["BOT_1", "BOT_kgDOCnlnWA", "BOT_a-b_C9", legacy, Buffer.from("03:Bot123").toString("base64")])("retains valid modern and canonical legacy Bot ids: %s", (id) => {
    expect(isReviewerNodeId(id)).toBe(true);
    const seams = new ScriptedSeams([{ match: "gh api --method GET users/review-helper%5Bbot%5D", result: { stdout: JSON.stringify({ type: "Bot", login: "review-helper[bot]", node_id: id }) } }]);
    expect(resolveBotLogin(seams, "review-helper")?.id).toBe(id);
  });
  it.each([
    "U_123", "PR_123", "ANYTHING_not-a-bot", "BOT_", "BOT_bad!", "BOT_a=b", "BOT_a b", "BOT_a/", "BOT_a\n",
    "not-an-id", "", Buffer.from("04:User123").toString("base64"), Buffer.from("03:Bot").toString("base64"),
    Buffer.from("03:Bot1extra").toString("base64"), Buffer.from("03:Bot1\n").toString("base64"),
    legacy.slice(0, -1), legacy.replace("MQ==", "MR=="), `!${legacy}`, `${legacy}junk`,
  ])("refuses non-Bot or malformed ids from explicit and REST identity boundaries: %s", (id) => {
    expect(isReviewerNodeId(id)).toBe(false);
    const seams = new ScriptedSeams([{ match: "gh api --method GET users/review-helper%5Bbot%5D", result: { stdout: JSON.stringify({ type: "Bot", login: "review-helper[bot]", node_id: id }) } }]);
    expect(() => resolveBotLogin(seams, "review-helper")).toThrow(BotResolutionError);
  });
  it("keeps handles resolvable without treating a global-node shape as a login", () => {
    for (const login of ["review-helper", "review-helper[bot]", "copilot"]) expect(isBotLoginInput(login)).toBe(true);
    for (const input of ["U_123", "BOT_", "org/team", Buffer.from("04:User123").toString("base64"), legacy.slice(0, -1)]) expect(isBotLoginInput(input)).toBe(false);
  });
});
