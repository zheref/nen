import { spawnSync } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { makeTempDir } from "../testing/tempdir.js";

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
function bash(script: string, env: Record<string, string>, path?: string, cwd?: string): { status: number | null; out: string } {
  const result = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    ...(cwd ? { cwd } : {}),
    env: { ...process.env, ...env, ...(path ? { PATH: `${path}:${process.env.PATH ?? ""}` } : {}) },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/**
 * A fake `gh` that APPENDS one line to `calls` per invocation and keeps each
 * call's argv and stdin in its own numbered file, then exits with `code`, so a
 * second send is a second record, never an overwrite (Nobunaga N2).
 */
function fakeGh(code: number): string {
  const dir = makeTempDir("nen-notify-site-");
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      `rec="${dir}"`,
      'n=1; [ -f "$rec/calls" ] && n=$(( $(wc -l < "$rec/calls") + 1 ))',
      'echo call >> "$rec/calls"',
      "printf '%s\\n' \"$@\" > \"$rec/call-$n.argv\"",
      'cat > "$rec/call-$n.stdin"',
      `[ ${code} -eq 0 ] || echo 'gh: Resource not accessible by integration (HTTP 403)' >&2`,
      `exit ${code}`,
      "",
    ].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
  return dir;
}

/** How many times the fake `gh` in `dir` was called. */
function calls(dir: string): number {
  try {
    return readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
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
    expect(job.environment).toBe("bankai-site-notify");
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

  it("runs every script under bash, as the hatsu and handbooks senders do", () => {
    const runs = steps.filter((row) => typeof row.run === "string");
    expect(runs).toHaveLength(3);
    for (const candidate of runs) expect(candidate.shell, String(candidate.name)).toBe("bash");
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
    expect(run.out).toContain(`::error title=Bankai site not notified::Not set in this repository's bankai-site-notify environment: ${named}.`);
    expect(run.out).toContain("NOT notified");
  });

  it.skipIf(process.platform === "win32")("passes the credential check when both secrets are set", () => {
    expect(bash(String(CREDENTIAL.run), { HAS_APP_ID: "true", HAS_APP_PRIVATE_KEY: "true" }).status).toBe(0);
  });

  // Two hostile tags: one with unbalanced quotes (an eval of it is a parse error),
  // and one that PARSES, so an eval-type regression would really run its commands
  // and leave a file behind (Nobunaga R2-1).
  it.skipIf(!HAVE_JQ).each([
    ["unbalanced", 'v1.2.3$(touch pwned)`touch pwned`"\''],
    ["balanced", "v1.2.3$(touch pwned)`touch pwned2`"],
  ])("AC-1: sends exactly one source-released dispatch to the site, a %s hostile tag passed as inert data", (_kind, tag) => {
    const dir = fakeGh(0);
    // The script runs in an empty directory of its own: an injected command
    // would leave a file there, and nothing may.
    const work = makeTempDir("nen-notify-site-work-");
    const run = bash(String(DISPATCH.run), { GH_TOKEN: "t", SOURCE_REPOSITORY: "zheref/nen", RELEASE_TAG: tag }, dir, work);
    expect(run.status).toBe(0);
    expect(calls(dir)).toBe(1);
    expect(readdirSync(work)).toEqual([]);
    expect(readFileSync(join(dir, "call-1.argv"), "utf8").split("\n")).toEqual([
      "api",
      "--method",
      "POST",
      "repos/zheref/bankai-site/dispatches",
      "--input",
      "-",
      "",
    ]);
    expect(JSON.parse(readFileSync(join(dir, "call-1.stdin"), "utf8"))).toEqual({
      event_type: "source-released",
      client_payload: { repository: "zheref/nen", tag },
    });
  });

  it.skipIf(!HAVE_JQ)("AC-3: a refused dispatch fails the run saying the site was not notified", () => {
    const dir = fakeGh(1);
    const run = bash(String(DISPATCH.run), { GH_TOKEN: "t", SOURCE_REPOSITORY: "zheref/nen", RELEASE_TAG: "v1.2.3" }, dir, makeTempDir("nen-notify-site-work-"));
    expect(run.status).toBe(1);
    expect(calls(dir)).toBe(1);
    expect(run.out).toContain("::error title=Bankai site not notified::zheref/bankai-site refused the source-released dispatch");
    expect(run.out).toContain("HTTP 403");
  });

  it("AC-3: a refused mint is reported as the site not notified", () => {
    expect(String(REFUSED.run)).toContain("::error title=Bankai site not notified::");
  });
});
