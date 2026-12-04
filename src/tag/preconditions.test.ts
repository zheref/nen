import { describe, expect, it } from "vitest";
import { ScriptedSeams, type ScriptedCall } from "../seam/scripted.js";
import { checkTagPreconditions } from "./preconditions.js";
import { ORIGIN, SHA as sha, PREVIOUS_SHA as previous } from "./fixtures.js";
const git = (args: string, result: ScriptedCall["result"] = {}): ScriptedCall => ({ match: `git --no-replace-objects --no-lazy-fetch ${args}`, result });
const defaultBranch = { match: "gh repo view zheref/example --json defaultBranchRef --jq .defaultBranchRef.name", result: { stdout: "main" } };
const readOrigin = git("remote get-url origin", { stdout: ORIGIN });
function trunkReads(fetchCode = 0, ancestorCode = 0): ScriptedCall[] {
  return [
    git("fetch --no-tags --refmap= origin refs/heads/main:refs/remotes/origin/main", { code: fetchCode }),
    ...(fetchCode === 0 ? [git(`merge-base --is-ancestor ${sha} refs/remotes/origin/main`, { code: ancestorCode })] : []),
  ];
}

function script(options: { hold?: string; previousCode?: number; fetchCode?: number; ancestorCode?: number; fragments?: string; release?: boolean } = {}): ScriptedCall[] {
  const calls = [readOrigin, { match: "gh variable get RELEASE_HOLD --repo zheref/example", result: { stdout: options.hold ?? "false" } }];
  if (options.hold === "true") return calls;
  calls.push(defaultBranch, git("rev-parse --verify --quiet refs/tags/v0.9.0^{commit}", { code: options.previousCode ?? 0, stdout: previous }));
  if (options.previousCode) return calls;
  calls.push(
    git("ls-remote --tags origin refs/tags/v0.9.0 refs/tags/v0.9.0^{}", { stdout: `${previous}\trefs/tags/v0.9.0\n` }),
    git("rev-parse --verify --end-of-options HEAD^{commit}", { stdout: sha }),
    git(`ls-tree -r --name-only -z ${sha} -- :(literal)changelog.d`, { stdout: options.fragments ?? "" }),
  );
  if (!options.release) calls.push(...trunkReads(options.fetchCode, options.ancestorCode));
  return calls;
}
const predecessorCheck = git(`merge-base --is-ancestor ${previous} ${sha}`);
const fullHistory = git("rev-parse --is-shallow-repository", { stdout: "false\n" });
const base = {previousTag:"v0.9.0", mode:"marker" as const};
describe("CON-41 immutable mode preconditions", () => {
  it("resolves a moving symbolic input once before refreshing trunk, then uses only its immutable SHA", () => {
    const seams = new ScriptedSeams(script({fragments:"changelog.d/123.md\0"}));
    expect(checkTagPreconditions(seams,"/repo","HEAD","v1.0.0",base)).toEqual({ok:true,sha,mode:"marker",fragmentCount:1});
    expect(seams.calls.filter(c=>c.args.includes("HEAD^{commit}"))).toHaveLength(1);
  });
  for (const [label,options,exit] of [["HOLD",{hold:"true"},1],["missing previous",{previousCode:1},1],["unreadable previous",{previousCode:128},2],["fetch failure",{fetchCode:128},2],["off trunk",{ancestorCode:1},1],["unreadable ancestry",{ancestorCode:128},2]] as const) {
    it(`refuses ${label} with exit ${exit}`,()=>{ const seams=new ScriptedSeams(script(options)); expect(checkTagPreconditions(seams,"/repo","HEAD","v1.0.0",base)).toMatchObject({ok:false,exit}); expect(seams.calls.some(c=>c.args.includes("-a"))).toBe(false); });
  }
  it("release mode refuses uncollated immutable fragments before any fetch", () => {
    const seams = new ScriptedSeams(script({ fragments: "changelog.d/1.md\0", release: true }));
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" })).toMatchObject({ ok: false, exit: 1 });
    expect(seams.calls.some((call) => call.args.includes("fetch"))).toBe(false);
  });
  it("checks the standard fragment directory even when an additional path is supplied", () => {
    const calls = script({ release: true });
    calls[calls.length - 1] = git(`ls-tree -r --name-only -z ${sha} -- :(literal)changelog.d :(literal)docs/notes`, { stdout: "changelog.d/1.md\0" });
    expect(checkTagPreconditions(new ScriptedSeams(calls), "/repo", "HEAD", "v1.0.0", { ...base, mode: "release", fragmentDir: "docs/notes" }))
      .toMatchObject({ ok: false, exit: 1, reason: expect.stringContaining("uncollated") });
  });
  it("fails closed when the variable is missing but repository access is unreadable", () => {
    const seams = new ScriptedSeams([
      readOrigin,
      { match: "gh variable get RELEASE_HOLD --repo zheref/example", result: { code: 1, stderr: "variable RELEASE_HOLD was not found" } },
      { match: "gh variable list --repo zheref/example --json name", result: { code: 1, stderr: "HTTP 404" } },
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", base)).toMatchObject({ ok: false, exit: 2 });
  });
  it("uses the default branch as trunk authority", () => {
    expect(checkTagPreconditions(new ScriptedSeams(script().slice(0, 3)), "/repo", "HEAD", "v1.0.0", { ...base, trunk: "integration/release" }))
      .toMatchObject({ ok: false, exit: 1, reason: "--trunk must identify origin's default branch" });
  });
  it("refuses when the previous local tag resolves differently on origin", () => {
    const seams = new ScriptedSeams([
      ...script().slice(0, 4),
      git("ls-remote --tags origin refs/tags/v0.9.0 refs/tags/v0.9.0^{}", { stdout: `${sha}\trefs/tags/v0.9.0\n` }),
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", base))
      .toMatchObject({ ok: false, exit: 1, reason: expect.stringContaining("resolves to another commit") });
  });
  it("refuses an origin push destination outside the repository whose hold is checked", () => {
    const seams = new ScriptedSeams([readOrigin, git("remote get-url --push --all origin", { stdout: "git@github.com:zheref/elsewhere.git" })]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, push: true }))
      .toMatchObject({ ok: false, exit: 2, reason: expect.stringContaining("same GitHub host and repository") });
  });
  it("refuses option-shaped trunk before any process",()=>{const seams=new ScriptedSeams([]);expect(checkTagPreconditions(seams,"/repo","HEAD","v1.0.0",{...base,trunk:"--upload-pack=evil"})).toMatchObject({ok:false,exit:2});expect(seams.calls).toHaveLength(0);});
});

describe("release section reconciliation",()=>{
  const text = (body:string):string=>`# Changelog\n\n## Unreleased\n_(nothing awaiting release.)_\n\n## v1.0.0 — 2026-11-03\n${body}\n## v0.9.0 — 2026-10-01\n- Old ([#42](https://github.com/zheref/example/pull/42))\n`;
  function release(content:string, terminal?:ScriptedCall["result"]):ScriptedSeams {
    return new ScriptedSeams([...script({release:true}),git(`show ${sha}:CHANGELOG.md`,{stdout:content}),fullHistory,predecessorCheck,git(`log --merges --format=%s --end-of-options ${previous}..${sha}`,{stdout:"Merge pull request #42 from fix\n"}),...(terminal ? [git(`log -1 --no-show-signature --format=%H%x09%P%x09%s --end-of-options ${sha}^{commit} --`,terminal)] : trunkReads())]);
  }
  it("counts citations in deeper change subsections",()=>{const result=checkTagPreconditions(release(text("### Added\n- Feature ([#42](https://github.com/zheref/example/pull/42))")),"/repo","HEAD","v1.0.0",{...base,mode:"release"});expect(result,JSON.stringify(result)).toMatchObject({ok:true,mode:"release"});});
  it("old section citations cannot satisfy the new section",()=>{const seams=release(text("### Added\n- Feature"),{stdout:`${sha}\t${previous}\tordinary commit\n`});expect(checkTagPreconditions(seams,"/repo","HEAD","v1.0.0",{...base,mode:"release"})).toMatchObject({ok:false,exit:1,reason:expect.stringContaining("42")});});
  it("terminal allowance read failure is unreadable, not unmet",()=>{const seams=release(text("- Feature"),{code:128,stderr:"missing history"});expect(checkTagPreconditions(seams,"/repo","HEAD","v1.0.0",{...base,mode:"release"})).toMatchObject({ok:false,exit:2});});
  it("uncollated Unreleased refuses before history reads",()=>{const seams=new ScriptedSeams([...script({release:true}),git(`show ${sha}:CHANGELOG.md`,{stdout:text("- Feature ([#42](https://github.com/zheref/example/pull/42))").replace("_(nothing awaiting release.)_","- Pending")})]);expect(checkTagPreconditions(seams,"/repo","HEAD","v1.0.0",{...base,mode:"release"})).toMatchObject({ok:false,exit:1});});
  it("treats nested change headings below Unreleased as part of its contents", () => {
    const content = text("- Feature").replace("_(nothing awaiting release.)_", "_(nothing awaiting release.)_\n\n### Added\n- Pending");
    const seams = new ScriptedSeams([...script({release:true}), git(`show ${sha}:CHANGELOG.md`, { stdout: content })]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" }))
      .toMatchObject({ ok: false, exit: 1, reason: "CHANGELOG Unreleased is not empty after collation" });
  });
  it("allows a fully collated changelog with no Unreleased section", () => {
    const content = text("- Feature ([#42](https://github.com/zheref/example/pull/42))")
      .replace("## Unreleased\n_(nothing awaiting release.)_\n\n", "");
    expect(checkTagPreconditions(release(content), "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" }))
      .toMatchObject({ ok: true });
  });
  it("bounds the target at the next version heading even when the older one is deeper", () => {
    const content = text("### Added\n- Feature").replace("## v0.9.0", "### v0.9.0");
    const seams = release(content, { stdout: `${sha}\t${previous}\tordinary commit\n` });
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" }))
      .toMatchObject({ ok: false, exit: 1, reason: expect.stringContaining("42") });
  });
  it("refuses a release range with no earlier ancestor at its previous tag", () => {
    const seams = new ScriptedSeams([
      ...script({ release: true }),
      git(`show ${sha}:CHANGELOG.md`, { stdout: text("- Feature") }),
      fullHistory,
      { ...predecessorCheck, result: { code: 1 } },
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" }))
      .toMatchObject({ ok: false, exit: 1, reason: expect.stringContaining("earlier ancestor") });
  });
  it("accepts a themed release heading emitted by the collator", () => {
    const content = text("- Feature ([#42](https://github.com/zheref/example/pull/42))")
      .replace("## v1.0.0 — 2026-11-03", "### v1.0.0 — Reliability");
    expect(checkTagPreconditions(release(content), "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" })).toMatchObject({ ok: true });
  });
  it("refuses release sections carrying only a version without a date or theme", () => {
    const content = text("- Feature").replace("## v1.0.0 — 2026-11-03", "## v1.0.0");
    const seams = new ScriptedSeams([
      ...script({ release: true }),
      git(`show ${sha}:CHANGELOG.md`, { stdout: content }),
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" }))
      .toMatchObject({ ok: false, exit: 1, reason: expect.stringContaining("a release date or theme") });
  });
  it("refuses release reconciliation when Git cannot provide the full merge history", () => {
    const seams = new ScriptedSeams([
      ...script({ release: true }),
      git(`show ${sha}:CHANGELOG.md`, { stdout: text("- Feature") }),
      git("rev-parse --is-shallow-repository", { stdout: "true\n" }),
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" }))
      .toMatchObject({ ok: false, exit: 2, reason: expect.stringContaining("full Git history") });
    expect(seams.calls.some((call) => call.args.includes("log") || call.args.includes("fetch"))).toBe(false);
  });
  it("reconciles PR citations against the GitHub Enterprise origin host", () => {
    const content = text("- Feature ([#42](https://git.example.net/zheref/example/pull/42))");
    const calls = script({ release: true });
    calls[0] = git("remote get-url origin", { stdout: "https://git.example.net/zheref/example.git" });
    const seams = new ScriptedSeams([
      ...calls,
      git(`show ${sha}:CHANGELOG.md`, { stdout: content }),
      fullHistory,
      predecessorCheck,
      git(`log --merges --format=%s --end-of-options ${previous}..${sha}`, { stdout: "Merge pull request #42 from fix\n" }),
      ...trunkReads(),
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release" })).toMatchObject({ ok: true });
  });
  it("reads terminal collation history at the target-tree path even when that path is absent locally", () => {
    const content = text("- Feature");
    const side = "c".repeat(40);
    const blob = "d".repeat(40);
    const path = "release/CHANGELOG.md";
    const seams = new ScriptedSeams([
      ...script({release:true}),
      git(`ls-tree -z ${sha} -- CHANGELOG.md`),
      git(`show ${sha}:${path}`, { stdout: content }),
      fullHistory,
      predecessorCheck,
      git(`log --merges --format=%s --end-of-options ${previous}..${sha}`, { stdout: "Merge pull request #42 from collation\n" }),
      git(`log -1 --no-show-signature --format=%H%x09%P%x09%s --end-of-options ${sha}^{commit} --`, {
        stdout: `${sha}\t${previous} ${side}\tMerge pull request #42 from collation\n`,
      }),
      git(`ls-tree -z ${sha} -- ${path}`, { stdout: `100644 blob ${blob}\t${path}\0` }),
      git(`cat-file blob ${blob}`, { stdout: content }),
      git(`ls-tree -z ${previous} -- ${path}`),
      git(`log --merges --no-show-signature --format=%H%x09%P%x09%s --end-of-options ${previous}..${side} --`),
      ...trunkReads(),
    ]);
    expect(checkTagPreconditions(seams, "/repo", "HEAD", "v1.0.0", { ...base, mode: "release", changelog: path }))
      .toMatchObject({ ok: true });
  });
});
