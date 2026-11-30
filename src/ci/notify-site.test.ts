import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

// zheref/nen#660: a published release notifies the Bankai site. The workflow
// cannot run here, so these pin its shape (AC-2, AC-4, the injection hygiene)
// and execute its two scripts under bash (AC-1's payload, AC-3's failures).
const FILE = join(process.cwd(), ".github", "workflows", "notify-site.yml");
const SOURCE = readFileSync(FILE, "utf8");
type Row = Record<string, unknown>;
const workflow = parse(SOURCE) as Row;
const job = (workflow.jobs as Row).notify as Row;
const steps = job.steps as Row[];
const step = (name: string): Row => {
  const found = steps.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no step named ${name}`);
  return found;
};
const CREDENTIAL = step("Require the Jiraiya App credential");
const TOKEN = step("Mint a token for zheref/bankai-site only");
const DISPATCH = step("Send source-released to zheref/bankai-site");
const REFUSED = step("Say the site was not notified when the token was refused");
const RELEASE_GUARD = "github.event.release.draft == false && github.event.release.prerelease == false";

const HAVE_JQ = process.platform !== "win32" && spawnSync("jq", ["--version"]).status === 0;
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function bash(script: string, env: Record<string, string>, path?: string): { status: number | null; out: string } {
  const result = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, ...env, ...(path ? { PATH: `${path}:${process.env.PATH ?? ""}` } : {}) },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/** A fake `gh` that records its argv and stdin, then exits with `code`. */
function fakeGh(code: number): string {
  const dir = mkdtempSync(join(tmpdir(), "nen-notify-site-"));
  temps.push(dir);
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${dir}/argv"\ncat > "${dir}/stdin"\n[ ${code} -eq 0 ] || echo 'gh: Resource not accessible by integration (HTTP 403)' >&2\nexit ${code}\n`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  return dir;
}

describe("notify-site.yml (zheref/nen#660)", () => {
  it("runs on a published release only, with no GITHUB_TOKEN permission and one run per tag", () => {
    expect(workflow.on).toEqual({ release: { types: ["published"] } });
    expect(workflow.permissions).toEqual({});
    expect(job.permissions).toBeUndefined();
    expect(workflow.concurrency).toEqual({
      group: "notify-site-${{ github.event.release.tag_name }}",
      "cancel-in-progress": false,
    });
    expect(Object.keys(workflow.jobs as Row)).toEqual(["notify"]);
    expect(job["runs-on"]).toBe("ubuntu-latest");
    expect(job["timeout-minutes"]).toBe(5);
  });

  it("AC-2: every step that could send is skipped for a draft or a prerelease", () => {
    for (const candidate of [CREDENTIAL, TOKEN, DISPATCH]) expect(candidate.if).toBe(RELEASE_GUARD);
    // The reporter runs only after a refused mint, which a skipped step never is.
    expect(REFUSED.if).toBe("failure() && steps.token.outcome == 'failure'");
    expect(steps).toHaveLength(4);
  });

  it("AC-4: the token is minted for zheref/bankai-site alone, contents write alone, by a pinned action", () => {
    expect(TOKEN.uses).toBe("actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc");
    expect(SOURCE).toContain("actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0");
    expect(TOKEN.with).toEqual({
      "app-id": "${{ secrets.JIRAIYA_APP_ID }}",
      "private-key": "${{ secrets.JIRAIYA_APP_PRIVATE_KEY }}",
      owner: "zheref",
      repositories: "bankai-site",
      "permission-contents": "write",
    });
    for (const line of SOURCE.split("\n").filter((text) => /^\s*(-\s+)?uses:/.test(text))) {
      expect(line).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d/);
    }
    expect(DISPATCH.env).toEqual({
      GH_TOKEN: "${{ steps.token.outputs.token }}",
      SOURCE_REPOSITORY: "${{ github.repository }}",
      RELEASE_TAG: "${{ github.event.release.tag_name }}",
    });
    expect(String(DISPATCH.run)).toContain("repos/zheref/bankai-site/dispatches");
  });

  it("keeps every expression, secret and event text out of the run scripts", () => {
    for (const candidate of steps.filter((row) => typeof row.run === "string")) {
      expect(String(candidate.run), String(candidate.name)).not.toContain("${{");
    }
    // The credential check sees only whether each secret is set, never its value.
    expect(CREDENTIAL.env).toEqual({
      HAS_APP_ID: "${{ secrets.JIRAIYA_APP_ID != '' }}",
      HAS_APP_PRIVATE_KEY: "${{ secrets.JIRAIYA_APP_PRIVATE_KEY != '' }}",
    });
  });

  it.skipIf(process.platform === "win32").each([
    ["false", "true", "JIRAIYA_APP_ID"],
    ["true", "false", "JIRAIYA_APP_PRIVATE_KEY"],
    ["false", "false", "JIRAIYA_APP_ID and JIRAIYA_APP_PRIVATE_KEY"],
  ])("AC-3: HAS_APP_ID=%s HAS_APP_PRIVATE_KEY=%s fails naming %s, and says the site was not notified", (id, key, named) => {
    const run = bash(String(CREDENTIAL.run), { HAS_APP_ID: id, HAS_APP_PRIVATE_KEY: key });
    expect(run.status).toBe(1);
    expect(run.out).toContain(`::error title=Bankai site not notified::The repository secret ${named} is not set`);
    expect(run.out).toContain("NOT notified");
  });

  it.skipIf(process.platform === "win32")("passes the credential check when both secrets are set", () => {
    expect(bash(String(CREDENTIAL.run), { HAS_APP_ID: "true", HAS_APP_PRIVATE_KEY: "true" }).status).toBe(0);
  });

  it.skipIf(!HAVE_JQ)("AC-1: sends one source-released dispatch to the site, the tag passed as inert data", () => {
    const dir = fakeGh(0);
    const tag = 'v1.2.3$(touch pwned)`id`"';
    const run = bash(String(DISPATCH.run), { GH_TOKEN: "t", SOURCE_REPOSITORY: "zheref/nen", RELEASE_TAG: tag }, dir);
    expect(run.status).toBe(0);
    expect(readFileSync(join(dir, "argv"), "utf8").split("\n").slice(0, 5)).toEqual([
      "api",
      "--method",
      "POST",
      "repos/zheref/bankai-site/dispatches",
      "--input",
    ]);
    expect(JSON.parse(readFileSync(join(dir, "stdin"), "utf8"))).toEqual({
      event_type: "source-released",
      client_payload: { repository: "zheref/nen", tag },
    });
  });

  it.skipIf(!HAVE_JQ)("AC-3: a refused dispatch fails the run saying the site was not notified", () => {
    const run = bash(String(DISPATCH.run), { GH_TOKEN: "t", SOURCE_REPOSITORY: "zheref/nen", RELEASE_TAG: "v1.2.3" }, fakeGh(1));
    expect(run.status).toBe(1);
    expect(run.out).toContain("::error title=Bankai site not notified::zheref/bankai-site refused the source-released dispatch");
    expect(run.out).toContain("HTTP 403");
  });

  it("AC-3: a refused mint is reported as the site not notified", () => {
    expect(String(REFUSED.run)).toContain("::error title=Bankai site not notified::");
  });
});
