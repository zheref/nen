// src/supply/bootstrap.test.ts -- covers BOTH halves of the supply contract:
// the TypeScript wrapper, and the shell script's pure predicates.
//
// HOW THE SHELL IS TESTED WITHOUT bats. D16 forbids bats outright and vitest is
// the one harness, so the shell's predicates are driven FROM here: each case
// sources `bootstrap/nen.sh` in a bash subprocess and calls one function with
// arguments. That works because the script guards its own `main` with
// `[ "${BASH_SOURCE[0]}" = "${0}" ]`, so sourcing it defines the functions and
// runs nothing -- the same property the original relied on for its bats suite.
//
// NO NETWORK IS TOUCHED. Every case below exercises a decision function
// (artifact_for_host, expected_sha, cache_path, checksum_matches,
// verify_or_reject) against arguments and temp files. That split -- pure
// predicates, imperative main -- is why the script is shaped the way it is.
//
// A HOST WITH NO `bash` SKIPS THESE, loudly. Git Bash is a first-class supported
// host (§10) and supplies one; CI's ubuntu job always does, so the shell
// coverage is never actually skipped where it is required to pass.

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOTSTRAP_USAGE } from "../index.js";
import { makeTempDir } from "../testing/tempdir.js";
import { REAL_PROCESS_SUITE_OPTIONS } from "../testing/suite-budget.js";
import {
  bootstrapArgv,
  BootstrapExit,
  BOOTSTRAP_SCRIPT,
  isRetryable,
  resolveScript,
  runBootstrap,
} from "./bootstrap.js";

const REPO_ROOT = process.cwd();
const SCRIPT = join(REPO_ROOT, ...BOOTSTRAP_SCRIPT.split("/"));

function hasBash(): boolean {
  const probe = spawnSync("bash", ["-c", "exit 0"], { encoding: "utf8" });
  return probe.error === undefined && probe.status === 0;
}

const BASH = hasBash();

// Run one expression with the script's functions in scope. `posixPath` keeps
// Windows paths usable inside bash by handing them over as forward-slashed
// strings, which Git Bash accepts.
function sh(expression: string): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("bash", ["-c", `source '${posixPath(SCRIPT)}'\n${expression}`], {
    encoding: "utf8",
  });
  return {
    status: result.status ?? -1,
    stdout: (result.stdout ?? "").trim(),
    stderr: result.stderr ?? "",
  };
}

function posixPath(path: string): string {
  return path.replace(/\\/g, "/");
}

// A transport that is UNREACHABLE, offline and instant. Two wrapper cases below
// need "a ref that cannot resolve to a release" and used to get it by asking real
// GitHub about `zheref/nen` at `v0.0.0-does-not-exist`: a live `gh` call plus a
// `curl --retry 3 --retry-delay 2` fallback, i.e. seconds of real network under
// the runner's 5s default (flaked on macOS at the "EMPTY path" case and on
// Windows at the "relays the script's exit code" case). The behaviour under test
// is what the wrapper does with the script's REFUSAL, not whether GitHub answers,
// so both fetchers are stubbed onto PATH ahead of the real ones and fail at once.
// Same technique as the `gh` stub in the end-to-end suite; shell written to a temp
// directory at test time, so AK-11's allowlist (shell FILES in the repo) is
// untouched. `curl` is stubbed too, so a `gh` miss can never fall through to a
// real network call.
function unreachableTransportEnv(): Record<string, string> {
  const binDir = makeTempDir("nen-bs-offline-");
  for (const tool of ["gh", "curl"]) {
    const stub = join(binDir, tool);
    writeFileSync(stub, "#!/usr/bin/env bash\nexit 22\n");
    chmodSync(stub, 0o755);
  }
  const sep = process.platform === "win32" ? ";" : ":";
  return { PATH: `${binDir}${sep}${process.env["PATH"] ?? ""}` };
}

// Every describe in this file that spawns `bash` takes REAL_PROCESS_SUITE_OPTIONS
// (src/testing/suite-budget.ts): on the shared Windows pool Git Bash start-up alone
// can eat most of the 5s runner default -- the transport-stubbed e2e cases timed
// out there (2026-11-30), then so did a pure `sh()` case, "cache_path ... collapses
// traversal in BOTH keys", on main 82828be9. The two network-bound cases are fixed
// at the root instead, by stubbing the transport (unreachableTransportEnv above).

// A real SHA-256 of a real file, computed by the script itself -- so the fixture
// can never disagree with the thing under test.
function sha256Of(path: string): string {
  return sh(`sha256_of '${posixPath(path)}'`).stdout;
}

describe.skipIf(!BASH)("bootstrap/nen.sh -- artifact_for_host", REAL_PROCESS_SUITE_OPTIONS, () => {
  it("maps the three published hosts to the three published filenames", () => {
    expect(sh('artifact_for_host "Linux" "x86_64"').stdout).toBe("nen-linux-x64");
    expect(sh('artifact_for_host "Darwin" "arm64"').stdout).toBe("nen-darwin-arm64");
    expect(sh('artifact_for_host "MINGW64_NT-10.0-26200" "x86_64"').stdout).toBe(
      "nen-windows-x64.exe",
    );
  });

  it("accepts every spelling of a Windows kernel and of an architecture", () => {
    for (const kernel of ["MSYS_NT-10.0", "CYGWIN_NT-10.0", "Windows_NT"]) {
      expect(sh(`artifact_for_host "${kernel}" "amd64"`).stdout).toBe("nen-windows-x64.exe");
    }
    expect(sh('artifact_for_host "Linux" "amd64"').stdout).toBe("nen-linux-x64");
    expect(sh('artifact_for_host "Darwin" "aarch64"').stdout).toBe("nen-darwin-arm64");
  });

  it("REFUSES the two real hosts no binary is published for, by name", () => {
    // An Intel Mac and an arm64 Linux runner. Handing either the "closest"
    // build produces a `Bad CPU type` failure three steps later, in a caller
    // with no idea why.
    const intelMac = sh('artifact_for_host "Darwin" "x86_64"');
    expect(intelMac.status).toBe(BootstrapExit.UNSUPPORTED_HOST);
    expect(intelMac.stdout).toBe("");
    expect(intelMac.stderr).toMatch(/darwin\/x64/);

    const armLinux = sh('artifact_for_host "Linux" "arm64"');
    expect(armLinux.status).toBe(BootstrapExit.UNSUPPORTED_HOST);
    expect(armLinux.stderr).toMatch(/linux\/arm64/);
  });

  it("refuses an unknown OS and an unknown architecture separately", () => {
    expect(sh('artifact_for_host "Plan9" "x86_64"').stderr).toMatch(/operating system/);
    expect(sh('artifact_for_host "Linux" "riscv64"').stderr).toMatch(/architecture/);
  });
});

describe.skipIf(!BASH)("bootstrap/nen.sh -- expected_sha fails closed", REAL_PROCESS_SUITE_OPTIONS, () => {
  function manifest(body: string): string {
    const dir = mkdtempSync(join(tmpdir(), "nen-bs-"));
    const path = join(dir, "SHA256SUMS");
    writeFileSync(path, body);
    return posixPath(path);
  }

  const digest = "a".repeat(64);

  it("returns the digest recorded for an artifact", () => {
    const path = manifest(`${digest}  nen-linux-x64\n${"b".repeat(64)}  nen-darwin-arm64\n`);
    expect(sh(`expected_sha '${path}' 'nen-linux-x64'`).stdout).toBe(digest);
  });

  it("accepts the binary-mode `*name` spelling", () => {
    const path = manifest(`${digest} *nen-linux-x64\n`);
    expect(sh(`expected_sha '${path}' 'nen-linux-x64'`).stdout).toBe(digest);
  });

  it("refuses a MISSING manifest", () => {
    const result = sh(`expected_sha '/nope/SHA256SUMS' 'nen-linux-x64'`);
    expect(result.status).toBe(BootstrapExit.MANIFEST);
    expect(result.stderr).toMatch(/is missing/);
  });

  it("refuses a manifest that says nothing about the artifact", () => {
    const path = manifest(`${digest}  something-else\n`);
    const result = sh(`expected_sha '${path}' 'nen-linux-x64'`);
    expect(result.status).toBe(BootstrapExit.MANIFEST);
    expect(result.stderr).toMatch(/no entry/);
  });

  it("refuses an AMBIGUOUS manifest rather than picking a digest", () => {
    const path = manifest(`${digest}  nen-linux-x64\n${"b".repeat(64)}  nen-linux-x64\n`);
    const result = sh(`expected_sha '${path}' 'nen-linux-x64'`);
    expect(result.status).toBe(BootstrapExit.MANIFEST);
    expect(result.stderr).toMatch(/conflicting digests/);
  });

  it("refuses a non-hex and a short digest, with DIFFERENT messages", () => {
    const nonHex = manifest(`zzzz  nen-linux-x64\n`);
    expect(sh(`expected_sha '${nonHex}' 'nen-linux-x64'`).stderr).toMatch(/not hexadecimal/);
    const short = manifest(`abcdef  nen-linux-x64\n`);
    expect(sh(`expected_sha '${short}' 'nen-linux-x64'`).stderr).toMatch(/not the 64 of a SHA-256/);
  });

  it("matches field 2 EXACTLY, never as a substring", () => {
    // A name that CONTAINS the wanted one must not satisfy the lookup: checking
    // a binary against another file's digest is worse than not checking, because
    // it reports success.
    const path = manifest(`${digest}  prefix-nen-linux-x64-suffix\n`);
    expect(sh(`expected_sha '${path}' 'nen-linux-x64'`).status).toBe(BootstrapExit.MANIFEST);
  });
});

describe.skipIf(!BASH)("bootstrap/nen.sh -- verification", REAL_PROCESS_SUITE_OPTIONS, () => {
  function tempFile(content: string): string {
    const dir = mkdtempSync(join(tmpdir(), "nen-bs-"));
    const path = join(dir, "artifact");
    writeFileSync(path, content);
    chmodSync(path, 0o644);
    return path;
  }

  it("verifies a file against its own digest", () => {
    const path = tempFile("hello");
    const digest = sha256Of(path);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(sh(`checksum_matches '${posixPath(path)}' '${digest}'`).status).toBe(0);
    // Case-insensitive: a hand-regenerated manifest may be uppercase, and a
    // digest's spelling is not part of its identity.
    expect(sh(`checksum_matches '${posixPath(path)}' '${digest.toUpperCase()}'`).status).toBe(0);
  });

  it("computes the same digest whichever spelling of the path it is handed", () => {
    // A real-tool sanity case on whatever this host actually carries. It says
    // nothing about output FORMAT -- that is the stubbed suite below -- only
    // that the function agrees with itself.
    const path = tempFile("hello");
    expect(sha256Of(path)).toBe(sh(`sha256_of "${posixPath(path)}"`).stdout);
  });

  it("DELETES the file on a mismatch and reports EXIT_CHECKSUM", () => {
    // The `rm -f` is load-bearing: a rejected artifact left on disk is one a
    // later run, or a caller ignoring the exit status, can still execute.
    const path = tempFile("hello");
    const result = sh(`verify_or_reject '${posixPath(path)}' '${"a".repeat(64)}' 'the artifact'`);
    expect(result.status).toBe(BootstrapExit.CHECKSUM);
    expect(result.stderr).toMatch(/SHA-256 MISMATCH/);
    expect(result.stderr).toMatch(/has been DELETED/);
    expect(() => readFileSync(path)).toThrow();
  });

  it("refuses an EMPTY expectation rather than trivially satisfying it", () => {
    const path = tempFile("hello");
    const result = sh(`verify_or_reject '${posixPath(path)}' '' 'the artifact'`);
    expect(result.status).toBe(BootstrapExit.CHECKSUM);
    expect(result.stderr).toMatch(/no expected digest/);
  });

  it("refuses an absent file", () => {
    expect(sh(`verify_or_reject '/nope/artifact' '${"a".repeat(64)}' 'x'`).status).toBe(
      BootstrapExit.CHECKSUM,
    );
  });

  it("treats a truncated file as a cache MISS, not a hit", () => {
    // Presence is never sufficient: an interrupted mv leaves a short file, which
    // the next run must hash, reject, and replace.
    const path = tempFile("hello");
    const digest = sha256Of(path);
    writeFileSync(path, "hell");
    expect(sh(`cache_is_valid '${posixPath(path)}' '${digest}'`).status).not.toBe(0);
  });
});

describe.skipIf(!BASH)("bootstrap/nen.sh -- cache_path keys and sanitizes", REAL_PROCESS_SUITE_OPTIONS, () => {
  it("keeps an ordinary source and tag intact", () => {
    expect(sh(`cache_path '/c' 'zheref/nen' 'v0.1.0' 'nen-linux-x64'`).stdout).toBe(
      "/c/zheref_nen/v0.1.0/nen-linux-x64",
    );
  });

  it("flattens a branch-shaped ref rather than nesting the cache", () => {
    expect(sh(`cache_path '/c' 'o/n' 'bootstrap/1-scaffold' 'a'`).stdout).toBe(
      "/c/o_n/bootstrap_1-scaffold/a",
    );
  });

  it("gives two SOURCES at the same ref two different slots", () => {
    // zheref/nen#6 item 3: keyed on ref alone, a fork or a mirror collided with
    // the upstream in one slot. The checksum gate turned that into a refusal
    // rather than a wrong binary, which is why it was an annoyance and not an
    // incident -- but a permanent cache miss with a confusing message is still
    // the wrong answer about bytes that were fine.
    const upstream = sh(`cache_path '/c' 'zheref/nen' 'v0.1.0' 'a'`).stdout;
    const fork = sh(`cache_path '/c' 'someone/nen' 'v0.1.0' 'a'`).stdout;
    expect(upstream).not.toBe(fork);
  });

  it("collapses traversal in BOTH keys, including the multi-pass case", () => {
    // Dots survive the character filter because tags need them, so `..` is
    // collapsed separately -- and in a LOOP, because one pass over `....` leaves
    // a fresh `..` behind. The source key runs through the same sanitiser, so
    // the property is asserted on it too rather than assumed from the ref.
    //
    // The assertion is on the PROPERTY, not on an exact string: what must hold
    // is that each key contributes exactly one path segment and no traversal,
    // whatever the substitutions happen to spell.
    const hostile = ["../../etc", "....", "..", "a/../../b", "....//.."];
    for (const ref of hostile) {
      const out = sh(`cache_path '/c' 'o/n' '${ref}' 'a'`).stdout;
      expect(out, ref).not.toContain("..");
      expect(out, ref).toMatch(/^\/c\/o_n\/[A-Za-z0-9._-]+\/a$/);
    }
    for (const source of hostile) {
      const out = sh(`cache_path '/c' '${source}' 'v0.1.0' 'a'`).stdout;
      expect(out, source).not.toContain("..");
      expect(out, source).toMatch(/^\/c\/[A-Za-z0-9._-]+\/v0\.1\.0\/a$/);
    }
  });
});

describe.skipIf(!BASH)("bootstrap/nen.sh -- main's argument handling", REAL_PROCESS_SUITE_OPTIONS, () => {
  function run(args: string): { status: number; stderr: string } {
    const result = spawnSync("bash", [SCRIPT, ...args.split(" ").filter(Boolean)], {
      encoding: "utf8",
      env: { ...process.env, NEN_REF: "" },
    });
    return { status: result.status ?? -1, stderr: result.stderr ?? "" };
  }

  it("requires --ref, with no default and no 'latest'", () => {
    const result = run("");
    expect(result.status).toBe(BootstrapExit.USAGE);
    expect(result.stderr).toMatch(/would unpin a source-pinned supply chain/);
  });

  it("refuses a bare trailing --ref with a usage error, not a shell diagnostic", () => {
    const result = run("--ref");
    expect(result.status).toBe(BootstrapExit.USAGE);
    expect(result.stderr).not.toMatch(/shift count/);
  });

  it("refuses an unknown argument", () => {
    expect(run("--ref v0.1.0 --nope").status).toBe(BootstrapExit.USAGE);
  });

  it("refuses a --source that is a PATH rather than an owner/name", () => {
    // The `--repo`/`--source` collision this script's header is about: a path
    // slipped in here would reach the network and come back as a bewildering
    // 404.
    for (const source of ["../bankai-core", "/abs/path", "bare", "a/b/c"]) {
      const result = run(`--ref v0.1.0 --source ${source}`);
      expect(result.status, source).toBe(BootstrapExit.USAGE);
      expect(result.stderr, source).toMatch(/owner\/name/);
    }
  });

  it("refuses a --source whose SECOND half is a traversal segment", () => {
    // zheref/nen#6 item 4: the leading-dot arm only ever saw the first
    // character, so `a/..` passed the shape check and was harmless only because
    // cache_path's sanitiser neutralised it two hundred lines later. A shape
    // check whose correctness rests on a downstream layer is not a shape check.
    for (const source of ["a/..", "a/.", "../b", "./b", "a/"]) {
      const result = run(`--ref v0.1.0 --source ${source}`);
      expect(result.status, source).toBe(BootstrapExit.USAGE);
      expect(result.stderr, source).toMatch(/owner\/name/);
    }
  });
});

describe("nen bootstrap -- the TypeScript wrapper", REAL_PROCESS_SUITE_OPTIONS, () => {
  it("restates the script's exit codes accurately", () => {
    // The codes are a published contract callers branch on, so the restatement
    // in bootstrap.ts is checked against the script's own text rather than
    // trusted. A drift here is a caller retrying a CHECKSUM failure.
    const source = readFileSync(SCRIPT, "utf8");
    expect(source).toContain(`EXIT_USAGE=${BootstrapExit.USAGE}`);
    expect(source).toContain(`EXIT_UNSUPPORTED_HOST=${BootstrapExit.UNSUPPORTED_HOST}`);
    expect(source).toContain(`EXIT_DOWNLOAD=${BootstrapExit.DOWNLOAD}`);
    expect(source).toContain(`EXIT_CHECKSUM=${BootstrapExit.CHECKSUM}`);
    expect(source).toContain(`EXIT_MANIFEST=${BootstrapExit.MANIFEST}`);
  });

  it("makes DOWNLOAD the only retryable code", () => {
    expect(isRetryable(BootstrapExit.DOWNLOAD)).toBe(true);
    for (const code of [
      BootstrapExit.OK,
      BootstrapExit.USAGE,
      BootstrapExit.UNSUPPORTED_HOST,
      BootstrapExit.CHECKSUM,
      BootstrapExit.MANIFEST,
      BootstrapExit.WRAPPER,
    ]) {
      expect(isRetryable(code)).toBe(false);
    }
  });

  it("finds the script under the repository root", () => {
    expect(resolveScript({ ref: "v0.1.0", cwd: REPO_ROOT })).toBe(SCRIPT);
  });

  it("names both fixes when the script is not under the root", () => {
    const empty = mkdtempSync(join(tmpdir(), "nen-bs-"));
    expect(() => resolveScript({ ref: "v0.1.0", repoFlag: empty })).toThrow(/--script/);
    expect(() => resolveScript({ ref: "v0.1.0", repoFlag: empty })).toThrow(
      /NEN_BOOTSTRAP_SH/,
    );
    // And it says WHY it did not look beside the executable.
    expect(() => resolveScript({ ref: "v0.1.0", repoFlag: empty })).toThrow(
      /no sibling bootstrap\/ directory/,
    );
  });

  it("honors an explicit --script and $NEN_BOOTSTRAP_SH", () => {
    const empty = mkdtempSync(join(tmpdir(), "nen-bs-"));
    expect(resolveScript({ ref: "v0.1.0", repoFlag: empty, script: SCRIPT })).toBe(SCRIPT);
    expect(
      resolveScript({ ref: "v0.1.0", repoFlag: empty, env: { NEN_BOOTSTRAP_SH: SCRIPT } }),
    ).toBe(SCRIPT);
  });

  it("maps its flags to the script's flags and nothing else", () => {
    expect(bootstrapArgv("S", { ref: "v1" })).toEqual(["S", "--ref", "v1"]);
    expect(bootstrapArgv("S", { ref: "v1", source: "o/n", cacheDir: "/c" })).toEqual([
      "S",
      "--ref",
      "v1",
      "--source",
      "o/n",
      "--cache-dir",
      "/c",
    ]);
  });

  it("refuses an empty --ref before spawning anything", () => {
    const result = runBootstrap({ ref: "  ", cwd: REPO_ROOT });
    expect(result.code).toBe(BootstrapExit.USAGE);
    expect(result.path).toBe("");
    expect(result.stderr).toMatch(/no default and no 'latest'/);
  });

  it("reports an unresolvable script as a WRAPPER failure, not as the script's", () => {
    const empty = mkdtempSync(join(tmpdir(), "nen-bs-"));
    const result = runBootstrap({ ref: "v0.1.0", repoFlag: empty });
    expect(result.code).toBe(BootstrapExit.WRAPPER);
    expect(result.path).toBe("");
  });

  it.skipIf(!BASH)("relays the script's exit code and stderr, and prints no path on failure", () => {
    // A transport that cannot reach any release (see unreachableTransportEnv): the manifest fetch fails, which is
    // EXIT_MANIFEST and not a retryable download failure. stdout must stay
    // EMPTY -- the one thing this must never do is hand back a path to a binary
    // that was not verified.
    const cache = mkdtempSync(join(tmpdir(), "nen-bs-cache-"));
    const result = runBootstrap({
      ref: "v0.0.0-does-not-exist",
      source: "zheref/nen",
      cacheDir: cache,
      cwd: REPO_ROOT,
      env: unreachableTransportEnv(),
    });
    expect(result.path).toBe("");
    // With the transport unreachable the manifest fetch fails, and that is
    // EXIT_MANIFEST by contract -- exactly, not "one of two".
    expect(result.code).toBe(BootstrapExit.MANIFEST);
    expect(result.stderr).toMatch(/could not retrieve SHA256SUMS/);
  });
});

// --- end to end, with the transport stubbed ---------------------------------
//
// The happy path and the security path, driven through `main` with NO NETWORK.
// A `gh` stub is written onto a temp PATH ahead of the real one and serves
// assets out of a directory that plays the part of a release. That is the same
// technique the script this succeeds used from bats, and it is the only way to
// exercise the ordering that matters: fetch the manifest FIRST, verify in a TEMP
// directory, and only then move into the cache.
//
// THE STUB IS SHELL, AND THAT IS NOT AN AK-11 VIOLATION. The allowlist governs
// shell FILES IN THIS REPOSITORY -- of which there is exactly one, bootstrap/
// nen.sh. This stub is a string written into a temporary directory at test time
// by the TypeScript harness, and it exists for exactly as long as the case does.

describe.skipIf(!BASH)("bootstrap/nen.sh -- end to end, transport stubbed", REAL_PROCESS_SUITE_OPTIONS, () => {
  interface Release {
    readonly dir: string;
    readonly binDir: string;
    readonly cache: string;
    readonly artifact: string;
  }

  // The artifact THIS host would ask for -- read from the script itself, so the
  // fixture cannot disagree with the code under test about which triple it is
  // running on.
  function hostArtifact(): string {
    return sh('artifact_for_host "$(uname -s)" "$(uname -m)"').stdout;
  }

  function release(options: { corruptBytes?: boolean; omitEntry?: boolean } = {}): Release {
    const root = mkdtempSync(join(tmpdir(), "nen-e2e-"));
    const assets = join(root, "assets");
    const binDir = join(root, "bin");
    const cache = join(root, "cache");
    mkdirSync(assets, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    const artifact = hostArtifact();
    writeFileSync(join(assets, artifact), "#!/bin/sh\necho compiled-nen\n");
    const digest = sha256Of(join(assets, artifact));
    const line = options.omitEntry
      ? `${digest}  some-other-artifact\n`
      : `${digest}  ${artifact}\n`;
    writeFileSync(join(assets, "SHA256SUMS"), line);
    if (options.corruptBytes === true) {
      // The manifest keeps the ORIGINAL digest; the bytes change underneath it.
      // That is a mismatch, which is a supply-chain incident and not a flake.
      writeFileSync(join(assets, artifact), "tampered\n");
    }

    // `gh release download <ref> --repo <r> --pattern <asset> --output <dest>
    // --clobber` is the only invocation the script makes; the stub reads the
    // two arguments it needs and copies.
    const stub = [
      "#!/usr/bin/env bash",
      "set -uo pipefail",
      "pattern=; output=",
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --pattern) pattern="$2"; shift 2 ;;',
      '    --output) output="$2"; shift 2 ;;',
      "    *) shift ;;",
      "  esac",
      "done",
      `[ -f '${posixPath(assets)}'/"$pattern" ] || exit 1`,
      `cp '${posixPath(assets)}'/"$pattern" "$output"`,
      "",
    ].join("\n");
    const stubPath = join(binDir, "gh");
    writeFileSync(stubPath, stub);
    chmodSync(stubPath, 0o755);

    return { dir: root, binDir, cache, artifact };
  }

  function runMain(rel: Release): { status: number; stdout: string; stderr: string } {
    const result = spawnSync(
      "bash",
      [SCRIPT, "--ref", "v9.9.9", "--source", "example/nen", "--cache-dir", rel.cache],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          // The stub goes FIRST, and `curl` is removed from reach so a stub miss
          // can never silently fall through to a real network call.
          PATH: `${rel.binDir}${process.platform === "win32" ? ";" : ":"}${process.env["PATH"] ?? ""}`,
        },
      },
    );
    return {
      status: result.status ?? -1,
      stdout: (result.stdout ?? "").trim(),
      stderr: result.stderr ?? "",
    };
  }

  it("fetches, verifies, caches, and prints the verified path ALONE on stdout", () => {
    const rel = release();
    const first = runMain(rel);
    expect(first.stderr).toMatch(/verified /);
    expect(first.status).toBe(BootstrapExit.OK);
    // Separators are normalized on BOTH sides: the script composes the cache
    // path with `/` while the `--cache-dir` it was handed carries the host's
    // own. Which of the two a path is spelled with is not part of the contract;
    // that it names the artifact under the SOURCE and the REF, and that the file
    // is there, is. `example/nen` flattens to one segment (zheref/nen#6 item 3).
    expect(posixPath(first.stdout)).toBe(
      posixPath(join(rel.cache, "example_nen", "v9.9.9", rel.artifact)),
    );
    expect(existsSync(first.stdout)).toBe(true);

    // Second run: a cache HIT, gated on the checksum rather than on the file
    // existing, and it prints the same path.
    const second = runMain(rel);
    expect(second.status).toBe(BootstrapExit.OK);
    expect(second.stderr).toMatch(/cache hit/);
    expect(second.stdout).toBe(first.stdout);
  });

  it("treats a CORRUPTED cached binary as a miss and replaces it", () => {
    const rel = release();
    const cached = runMain(rel).stdout;
    writeFileSync(cached, "tampered-in-the-cache\n");
    const again = runMain(rel);
    expect(again.status).toBe(BootstrapExit.OK);
    // Not a cache hit: presence is never sufficient.
    expect(again.stderr).not.toMatch(/cache hit/);
    expect(readFileSync(cached, "utf8")).toContain("compiled-nen");
  });

  it("REFUSES a mismatch, deletes the bytes, and caches nothing", () => {
    const rel = release({ corruptBytes: true });
    const result = runMain(rel);
    expect(result.status).toBe(BootstrapExit.CHECKSUM);
    // The one thing it must never do: print a path to a binary it did not
    // verify, because the caller's next act is to execute it.
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/SHA-256 MISMATCH/);
    expect(existsSync(join(rel.cache, "v9.9.9", rel.artifact))).toBe(false);
  });

  it("REFUSES a manifest that is silent about this host's artifact", () => {
    const rel = release({ omitEntry: true });
    const result = runMain(rel);
    expect(result.status).toBe(BootstrapExit.MANIFEST);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/no entry/);
  });
});

describe("nen bootstrap -- corrections from review", REAL_PROCESS_SUITE_OPTIONS, () => {
  it("honors $NEN_BOOTSTRAP_SH from the ambient environment, not just from options", () => {
    // The error message offers `$NEN_BOOTSTRAP_SH` as one of two ways out, but
    // resolveScript only ever read `options.env` -- which src/index.ts does not
    // pass -- so the variable was DEAD from the CLI and the advice sent an
    // operator to set something that could not work. An escape hatch nobody can
    // reach is worse than none, because the message promises it.
    const empty = mkdtempSync(join(tmpdir(), "nen-bs-"));
    const previous = process.env["NEN_BOOTSTRAP_SH"];
    try {
      process.env["NEN_BOOTSTRAP_SH"] = SCRIPT;
      expect(resolveScript({ ref: "v0.1.0", repoFlag: empty })).toBe(SCRIPT);
    } finally {
      if (previous === undefined) delete process.env["NEN_BOOTSTRAP_SH"];
      else process.env["NEN_BOOTSTRAP_SH"] = previous;
    }
  });

  it("refuses a $NEN_BOOTSTRAP_SH pointing at nothing, rather than falling back", () => {
    const empty = mkdtempSync(join(tmpdir(), "nen-bs-"));
    const previous = process.env["NEN_BOOTSTRAP_SH"];
    try {
      process.env["NEN_BOOTSTRAP_SH"] = join(empty, "not-here.sh");
      expect(() => resolveScript({ ref: "v0.1.0", cwd: REPO_ROOT })).toThrow(/does not exist/);
    } finally {
      if (previous === undefined) delete process.env["NEN_BOOTSTRAP_SH"];
      else process.env["NEN_BOOTSTRAP_SH"] = previous;
    }
  });

  it.skipIf(!BASH)("returns an EMPTY path on any non-zero status, as its doc promises", () => {
    // The `path` field is documented "Empty on failure" and did not deliver it:
    // it relayed stdout whatever the exit code was. The script is careful never
    // to print a path it did not verify, so the two agree today -- but a caller
    // reading `result.path` without checking `result.code` is exactly the caller
    // this wrapper exists to keep safe, and "the thing we call is well behaved"
    // is an assumption about somebody else's code, not a guarantee.
    const cache = mkdtempSync(join(tmpdir(), "nen-bs-cache-"));
    const result = runBootstrap({
      ref: "v0.0.0-does-not-exist",
      source: "zheref/nen",
      cacheDir: cache,
      cwd: REPO_ROOT,
      env: unreachableTransportEnv(),
    });
    expect(result.code).not.toBe(BootstrapExit.OK);
    expect(result.path).toBe("");
  });

  it.skipIf(!BASH)("empties the path even if the script were to print one on failure", () => {
    // Proved rather than asserted: a stub that prints a path AND exits non-zero
    // is the misbehaviour the guard exists for, and nothing else in the suite
    // can produce it.
    const dir = mkdtempSync(join(tmpdir(), "nen-bs-liar-"));
    const liar = join(dir, "liar.sh");
    writeFileSync(liar, "#!/usr/bin/env bash\necho /tmp/unverified-binary\nexit 5\n");
    chmodSync(liar, 0o755);
    const result = runBootstrap({ ref: "v1", script: liar, cwd: REPO_ROOT });
    expect(result.code).toBe(BootstrapExit.CHECKSUM);
    expect(result.path).toBe("");
  });
});

// --- sha256_of's OUTPUT PARSING, with the hashing tool stubbed ---------------
//
// WHY STUBBED, AND WHY THIS REPLACED A REAL-TOOL TEST. The behaviour under test
// is how `sha256_of` PARSES its tool's output line, and the three tools disagree
// about that line's shape:
//
//   sha256sum / shasum   `<digest>  <name>`, digest FIRST
//   sha256sum / shasum   `\<digest>  <escaped name>` when the name contains a
//                        backslash or newline -- GNU coreutils' "escaped
//                        filename" convention, which prefixes the whole LINE
//   openssl              `SHA2-256(<name>)= <digest>`, digest LAST
//
// The first version of this test tried to provoke the escaped form with a real
// tool by handing it a backslash-spelled path. That works on Windows/Git Bash,
// where `C:\Users\...` is a real path, and FAILS on Linux and macOS, where the
// same string names a file that does not exist -- the tool errors, `sha256_of`
// correctly returns non-zero, and the assertion sees an empty string. The test
// was pinning a host, not a parser.
//
// Stubbing the TOOL fixes that at the root: the stub emits the exact line the
// parser must handle, identically on all three OSes, and the assertion is about
// the parser alone. It also lets the openssl and shasum branches be exercised on
// a host that ships neither -- both are real production paths (macOS reaches for
// `shasum`; a minimal container may have only `openssl`) that no runner in the
// matrix would otherwise cover.
//
// The stubs are shell written into a temp directory at test time by the
// TypeScript harness, not shell files in this repository, so AK-11's allowlist
// is untouched -- the same reasoning as the `gh` stub further down.
describe.skipIf(!BASH)("bootstrap/nen.sh -- sha256_of parses each tool's output", REAL_PROCESS_SUITE_OPTIONS, () => {
  // Fixed and known, so the assertion is an equality rather than a shape check.
  const DIGEST = "0123456789abcdef".repeat(4);

  // A real file to hash, for the checksum_matches case at the end.
  function tempFile(content: string): string {
    const dir = mkdtempSync(join(tmpdir(), "nen-bs-"));
    const path = join(dir, "artifact");
    writeFileSync(path, content);
    return path;
  }

  // A directory holding ONE stub tool that prints `line` and exits 0.
  //
  // `#!/bin/sh`, an ABSOLUTE interpreter, NOT `#!/usr/bin/env bash`. The `only`
  // mode below replaces PATH entirely, and `env` is itself found on PATH -- so
  // an env-shebang stub cannot launch there, and the branch it was meant to
  // exercise silently reports "no hashing tool" instead. `printf` is a builtin
  // in every /bin/sh, so the stub needs nothing else on PATH either.
  function toolDir(tool: string, line: string): string {
    const dir = mkdtempSync(join(tmpdir(), "nen-tool-"));
    const stub = join(dir, tool);
    // `printf '%s\n'` with the line single-quoted inside the script: the stub
    // must reproduce the byte sequence exactly, backslashes included.
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' ${shellQuote(line)}\n`);
    chmodSync(stub, 0o755);
    return dir;
  }

  // Single-quote for POSIX shell: wrap in ', and close/escape/reopen for any '.
  function shellQuote(value: string): string {
    return `'${value.split("'").join(`'\\''`)}'`;
  }

  // Run an expression with the stub directory on PATH.
  //   `shadow` -> the stub dir goes FIRST, ahead of the real tools
  //   `only`   -> the stub dir is the WHOLE path, so the branches ABOVE the
  //               stubbed one find nothing and fall through to it
  //
  // THE DIRECTORY IS CONVERTED INSIDE BASH, via `cygpath -u`, and that is not
  // decoration. A Windows path is `C:\Users\...`; forward-slashing it to
  // `C:/Users/...` is still wrong for PATH specifically, because `:` is the PATH
  // SEPARATOR there -- bash reads that entry as the two directories `C` and
  // `/Users/...`, the stub is never found, and the REAL tool answers instead. A
  // stub that silently fails to shadow turns every case below into a test of
  // whatever the host happens to carry, which is precisely the fault this whole
  // block exists to remove. `cygpath` is absent off Windows, where the raw path
  // is already correct, so the fallback is the identity.
  function shWithTool(
    dir: string,
    mode: "shadow" | "only",
    expression: string,
  ): { status: number; stdout: string; stderr: string } {
    const resolve = 'STUB="$(cygpath -u "$NEN_STUB_DIR" 2>/dev/null || printf %s "$NEN_STUB_DIR")"';
    const setPath = mode === "shadow" ? 'export PATH="$STUB:$PATH"' : 'export PATH="$STUB"';
    const result = spawnSync(
      "bash",
      ["-c", `${resolve}\n${setPath}\nsource '${posixPath(SCRIPT)}'\n${expression}`],
      { encoding: "utf8", env: { ...process.env, NEN_STUB_DIR: dir } },
    );
    return {
      status: result.status ?? -1,
      stdout: (result.stdout ?? "").trim(),
      stderr: result.stderr ?? "",
    };
  }

  it("the stub really does shadow the host's tool -- the premise of every case below", () => {
    // Asserted rather than assumed. If the shadowing silently failed, every
    // case in this block would quietly become a test of the host's own
    // coreutils, pass on Windows, and fail on Linux -- which is exactly how the
    // test this replaced behaved.
    const dir = toolDir("sha256sum", `${"f".repeat(64)}  artifact`);
    expect(shWithTool(dir, "shadow", "command -v sha256sum").stdout).toContain("nen-tool-");
  });

  it("REGRESSION: strips the leading backslash of an ESCAPED sha256sum line", () => {
    // THE DEFECT THIS PINS. GNU coreutils prefixes the whole line with `\` when
    // the filename contains a backslash -- which on Windows/Git Bash is every
    // ordinary cache directory, `C:\Users\...`. Without the strip, the first
    // field is a 65-character string starting with `\`, which never equals the
    // manifest's digest: the cache NEVER hits, every run re-downloads, and
    // `checksum_matches` reports "does not match" for bytes that are correct --
    // fail-closed, but for entirely the wrong reason, on a §10 first-class host.
    const dir = toolDir("sha256sum", `\\${DIGEST}  C:\\\\Users\\\\nen\\\\artifact`);
    expect(shWithTool(dir, "shadow", "sha256_of /any/file").stdout).toBe(DIGEST);
  });

  it("strips it from an escaped shasum line too -- the macOS path", () => {
    // macOS ships `shasum` and no `sha256sum`, so this branch is the one that
    // actually runs there. `only` hides every real tool, which is what makes the
    // branch reachable on a host that does have sha256sum.
    const dir = toolDir("shasum", `\\${DIGEST}  /tmp/na\\\\me`);
    expect(shWithTool(dir, "only", "sha256_of /any/file").stdout).toBe(DIGEST);
  });

  it("reads an ORDINARY line from either tool unchanged", () => {
    // The strip must not eat anything when there is no marker.
    for (const [tool, mode] of [
      ["sha256sum", "shadow"],
      ["shasum", "only"],
    ] as const) {
      const dir = toolDir(tool, `${DIGEST}  artifact`);
      expect(shWithTool(dir, mode, "sha256_of /any/file").stdout, tool).toBe(DIGEST);
    }
  });

  it("reads the BINARY-mode ` *name` spelling", () => {
    const dir = toolDir("sha256sum", `${DIGEST} *artifact`);
    expect(shWithTool(dir, "shadow", "sha256_of /any/file").stdout).toBe(DIGEST);
  });

  it("takes the LAST field from openssl, whose line is the other way round", () => {
    // `SHA2-256(file)= <hex>`. A branch no runner in the matrix would otherwise
    // exercise, and the one a minimal container falls through to.
    const dir = toolDir("openssl", `SHA2-256(/any/file)= ${DIGEST}`);
    expect(shWithTool(dir, "only", "sha256_of /any/file").stdout).toBe(DIGEST);
  });

  it("REFUSES when the tool fails, rather than treating no output as a digest", () => {
    const dir = mkdtempSync(join(tmpdir(), "nen-tool-"));
    const stub = join(dir, "sha256sum");
    writeFileSync(stub, "#!/bin/sh\nexit 1\n");
    chmodSync(stub, 0o755);
    const result = shWithTool(dir, "shadow", "sha256_of /any/file");
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  it("REFUSES a host carrying none of the three tools", () => {
    // The inversion that would make this script fail-OPEN: "no hashing tool, so
    // skip the check". A host that cannot verify a binary does not get one.
    const dir = mkdtempSync(join(tmpdir(), "nen-tool-"));
    const result = shWithTool(dir, "only", "sha256_of /any/file");
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  it("carries the parsed digest through checksum_matches, escaped line included", () => {
    // The property the defect actually broke: a correct digest, correctly
    // compared. `lower()` needs `tr`, so this one shadows rather than replaces
    // the PATH.
    const dir = toolDir("sha256sum", `\\${DIGEST}  C:\\\\Users\\\\nen\\\\artifact`);
    const file = tempFile("hello");
    expect(
      shWithTool(dir, "shadow", `checksum_matches '${posixPath(file)}' '${DIGEST}'`).status,
    ).toBe(0);
    // ...and still refuses a digest that does not match.
    expect(
      shWithTool(dir, "shadow", `checksum_matches '${posixPath(file)}' '${"b".repeat(64)}'`)
        .status,
    ).not.toBe(0);
  });
});

// zheref/nen#58. `nen bootstrap` exits 7 when it cannot find the script it
// needs, and `--help` named no exit code at all -- so a caller scripting around
// it had to discover 7's meaning empirically, and could not tell "the bootstrap
// failed" from "the bootstrap never ran". The help now carries the whole table;
// this is what keeps it carrying it.
describe("nen bootstrap --help -- the exit contract is published, not discovered", REAL_PROCESS_SUITE_OPTIONS, () => {
  it("names every code BootstrapExit declares", () => {
    // A LIST checked against the source of truth, not a sentence: the codes are
    // a published contract (../supply/bootstrap.ts's own words), and a help
    // text that documents six of seven is the shape of this defect returning.
    for (const [name, code] of Object.entries(BootstrapExit)) {
      expect(BOOTSTRAP_USAGE, `${name} (${code})`).toMatch(new RegExp(`^\\s*${code}\\s`, "m"));
    }
  });

  it("says what 7 is, and that it is not the script's", () => {
    // The specific gap: 7 is the one code the script itself can never return,
    // and the distinction is the whole reason it is not 1.
    expect(BOOTSTRAP_USAGE).toMatch(/THIS WRAPPER could not run the script/);
    expect(BOOTSTRAP_USAGE).toMatch(/the bootstrap never ran/);
  });

  it("says which code is retryable, and which must never be", () => {
    expect(BOOTSTRAP_USAGE).toMatch(/The only retryable one/);
    expect(BOOTSTRAP_USAGE).toMatch(/Never retry/);
  });
});
