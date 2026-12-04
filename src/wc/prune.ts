import { refuseExtraPositionals } from "../cli/command.js";
// Explicit-plan cleanup only. No discovery grants permission to remove a target.
// Dry runs never mutate caller resources; transport uses private scratch only.
// Base refreshes use private scratch only; no caller refs, global prune, reset or GC.
import { existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { VerbUsageError, requireRepoFlag, requireValue, type CommandContext } from "../cli/command.js";
import { readTextFile, resolveAgainstRepo } from "../cli/inputs.js";
import { plainLine } from "../cli/plain.js";
import { comparable, samePath } from "../canon/paths.js";
import { assertRepoRoot } from "../repo/root.js";
import { isRecord } from "../schema/errors.js";
import { loadWorkflow } from "../schema/workflow.js";
import { GIT, redactRemoteCredentials, type CommandResult, type Seams } from "../seam/exec.js";
import { isTrunk } from "./publish.js";
import { scrubbedGitEnv } from "./worktree.js";

export const PRUNE_CONTRACT = "nen.wc.prune/v0.1";
export type PruneItem =
  | { readonly kind: "worktree"; readonly path: string; readonly base: string }
  | { readonly kind: "local-branch"; readonly ref: string; readonly base: string }
  | { readonly kind: "remote-branch" | "remote-ref"; readonly remote: string; readonly ref: string; readonly base: string }
  | { readonly kind: "host-link"; readonly path: string };
export interface PruneBaseProof { readonly ref:string; readonly remote:string; readonly source:string; readonly commit:string }
export interface PruneOutcome {
  readonly baseProof?:PruneBaseProof;
  readonly item: PruneItem;
  readonly status: "would-remove" | "removed" | "missing" | "refused" | "failed" | "read-link";
  readonly message: string;
  readonly freedBytes: number | null;
  readonly measuredBytes: number | null;
  readonly linkTarget: string | null;
}
export interface PruneReport {
  readonly contract: typeof PRUNE_CONTRACT;
  readonly dryRun: boolean;
  readonly bytesBasis: "logical-file-bytes";
  readonly physicalFreedBytes: null;
  readonly freedBytes: number | null;
  readonly items: readonly PruneOutcome[];
}
class Refused extends Error {}

/** A cleanup base is one remote-tracking ref; a local branch is never fresh remote authority. */
const REMOTE_BASE = /^refs\/remotes\/[A-Za-z0-9][A-Za-z0-9._-]*\/.+$/;
const baseUsage = (index: number | null, base: string): string =>
  `${index === null ? "" : `--plan [${index}] `}base '${base}' must be refs/remotes/<remote>/<branch>: the remote-tracking ref whose fetch mapping names the remote branch to fetch. A local branch is never used as fresh remote authority.`;

/**
 * Git's C-style quoting for one GIT_ALTERNATE_OBJECT_DIRECTORIES entry. An
 * unquoted entry is split on ':' (';' on Windows), so a separator inside the
 * caller's path would otherwise name a different, trusted object store.
 */
export function quoteAlternate(path: string): string {
  let out = '"';
  for (const ch of path) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\" || ch === '"') out += `\\${ch}`;
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/**
 * Base fetches decide whether a branch may be deleted, so they must not travel
 * over an unauthenticated, unencrypted transport (git://, http://) where a
 * man in the middle could serve a forged base. Filesystem paths (file URLs
 * are already converted), HTTPS, SSH URLs and scp-like SSH are accepted.
 */
export function securedBaseEndpoint(endpoint: string, absolute: boolean): boolean {
  if (absolute) return true;
  if (/^(?:https|ssh):\/\//i.test(endpoint)) return true;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(endpoint)) return false;
  return /^(?:[^@/:]+@)?[^/:]+:/.test(endpoint);
}

/**
 * Prove the first protocol packet is the v2 greeting. Smart HTTPS can log
 * an upload-pack service announcement and flush before that packet. Only
 * Git's packet trace supplies evidence; transport stderr never reaches it.
 */
export function answeredV2(trace: string, https = false): boolean {
  const [first, flush, greeting] = trace.matchAll(/\bpacket:[\t ]+(\S+)< ([^\r\n]*)/g);
  if (first?.[2] === "version 2") return true;
  return https && first?.[2] === "# service=git-upload-pack" &&
    flush?.[2] === "0000" && flush[1] === first[1] &&
    greeting?.[2] === "version 2" && greeting[1] === first[1];
}

/** Reject malformed/unknown rows whole, before any operation can remove anything. */
export function parsePrunePlan(value: unknown): readonly PruneItem[] {
  if (!Array.isArray(value)) throw new VerbUsageError("--plan must be a JSON array of explicit cleanup items.");
  return value.map((row: unknown, index): PruneItem => {
    const fail = (): never => { throw new VerbUsageError(`--plan [${index}] has an unknown kind, field, or missing non-empty string. Expected worktree{path,base}, local-branch{ref,base}, remote-branch{remote,ref,base}, remote-ref{remote,ref,base}, or host-link{path}.`); };
    if (!isRecord(row)) return fail();
    const kind = row["kind"];
    const fields = kind === "worktree" ? ["path", "base"] : kind === "host-link" ? ["path"] : (kind === "remote-branch" || kind === "remote-ref") ? ["ref", "base", "remote"] : kind === "local-branch" ? ["ref", "base"] : null;
    if (fields === null || Object.keys(row).some((key) => key !== "kind" && !fields.includes(key)) || fields.some((key) => typeof row[key] !== "string" || row[key] === "" || /[\r\n\0]/.test(row[key]))) return fail();
    if (kind !== "host-link" && !REMOTE_BASE.test(row["base"] as string)) throw new VerbUsageError(baseUsage(index, row["base"] as string));
    return row as unknown as PruneItem;
  });
}

interface Registration { readonly path: string; readonly head: string | null; readonly branch: string | null; readonly locked: boolean; }
function registrations(text: string): Registration[] {
  const rows: Registration[] = [];
  let current: { path: string; head: string | null; branch: string | null; locked: boolean } | null = null;
  for (const token of text.split("\0")) {
    if (token.startsWith("worktree ")) { current = { path: token.slice(9), head: null, branch: null, locked: false }; rows.push(current); }
    else if (current !== null && token.startsWith("HEAD ")) current.head = token.slice(5);
    else if (current !== null && token.startsWith("branch ")) current.branch = token.slice(7);
    else if (current !== null && (token === "locked" || token.startsWith("locked "))) current.locked = true;
  }
  return rows;
}

export function prune(seams: Seams, root: string, plan: readonly PruneItem[], dryRun: boolean, trunk: string): PruneReport {
  const env = { ...seams.env, ...scrubbedGitEnv(seams.env), GIT_NO_REPLACE_OBJECTS:"1", GIT_NO_LAZY_FETCH:"1" };
  const call = (args: readonly string[], cwd: string = root): CommandResult => seams.run(GIT, [...args], { cwd, env });
  const git = (args: readonly string[], cwd: string = root): string => {
    const result = call(args, cwd);
    if (result.spawnFailed || result.code !== 0) throw new Error(`git ${args[0] ?? ""} failed (${result.code}): ${redactRemoteCredentials(result.stderr.trim())}`);
    return result.stdout.trim();
  };
  // Freeze the effective Git configuration once, in memory. Transport runs in
  // a private bare context with no remotes, rewrite rules, includes or ambient
  // config files. Passing a resolved URL back to the caller's repository would
  // apply URL rewriting again and could update unlisted tracking refs.
  let transportRoot: string | null = null;
  let snapshot: readonly [string, string][] | null = null;
  // Git documents /dev/null for config suppression on every supported host;
  // Node's Windows \\.\\nul device spelling is not Git's config-path API.
  const frozenEnv: Record<string, string | undefined> = { ...seams.env, ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG: undefined };
  // Ask the installed Git for its complete local-environment inventory rather
  // than assume --git-dir alone excludes common-dir/worktree/config redirects.
  for (const name of git(["rev-parse", "--local-env-vars"]).split(/\r?\n/)) frozenEnv[name] = undefined;
  frozenEnv["GIT_NO_REPLACE_OBJECTS"]="1";
  frozenEnv["GIT_NO_LAZY_FETCH"]="1";
  const rawStdout = (result: CommandResult): string => {
    try {
      // The real runner supplies bytes; mock seams may supply text only. Do
      // not normalize CRLF, strip a pathname BOM, or replace invalid bytes.
      // ignoreBOM means treat U+FEFF as data, rather than consume a signature.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
    } catch { throw new Refused("Git endpoint/config records must be valid UTF-8"); }
  };
  const endpointRecord = (value: string): void => {
    if (value === "" || /[\r\n\0]/.test(value)) throw new Refused("endpoint record must be nonempty and contain no CR, LF or NUL bytes");
  };
  const readSnapshot = (): readonly [string, string][] => {
    if (snapshot === null) {
      const result = seams.run(GIT, ["config", "--null", "--list", "--includes"], { cwd: root, env: { ...env, GIT_CONFIG: undefined }, bytes: true });
      if (result.spawnFailed || result.code !== 0) throw new Refused("cannot snapshot Git transport configuration");
      snapshot = rawStdout(result).split("\0").filter((row) => row !== "").map((row): [string, string] => {
        const end = row.indexOf("\n");
        return end === -1 ? [row, "true"] : [row.slice(0, end), row.slice(end + 1)];
      });
    }
    return snapshot;
  };
  const transportConfig = (key: string): boolean => /^(?:https?|credential|protocol|ssh)\./i.test(key) || ["core.sshcommand", "core.askpass", "core.gitproxy"].includes(key.toLowerCase());
  const fetchRemote = "nen-prune-base";
  let lastPacketTrace = ""; // Packet trace of the last traced call, from a private file; never printed.
  let traceCounter = 0;
  const transportGit = (args: readonly string[], rewrite: "insteadof" | "pushinsteadof" | null = null, fetchEndpoint: string | null = null, secureOnly = false, tracePackets = false): string => {
    const settings = readSnapshot();
    if (transportRoot === null) {
      transportRoot = mkdtempSync(join(tmpdir(), "nen-prune-transport-"));
      const result = seams.run(GIT, ["init", "--bare", "--template=", transportRoot], { cwd: transportRoot, env: { ...frozenEnv, GIT_CONFIG_COUNT: "0" } });
      if (result.spawnFailed || result.code !== 0) throw new Refused("cannot initialize isolated Git transport context");
    }
    const entries = settings.flatMap(([key, value]): [string, string][] => {
      if (transportConfig(key)) return [[key, value]];
      if (rewrite !== null && /^url\./i.test(key) && key.toLowerCase().endsWith(`.${rewrite}`)) {
        endpointRecord(key); // A rewrite base/prefix cannot introduce a record separator.
        if (/[\r\n\0]/.test(value)) throw new Refused("endpoint rewrite record contains CR, LF or NUL bytes");
        return [[key.slice(0, -rewrite.length) + "insteadof", value]];
      }
      return [];
    });
    if (fetchEndpoint !== null) {
      // Filtered fetch needs a valid promisor remote NAME: an absolute URL/path
      // is not such a name. Bind one private name to the already-resolved URL
      // in memory only, without caller remotes, rewrites or tracking refspecs.
      entries.push([`remote.${fetchRemote}.url`, fetchEndpoint], [`remote.${fetchRemote}.promisor`, "true"],
        [`remote.${fetchRemote}.partialclonefilter`, "blob:none"]);
    }
    // A base read must not be downgraded by an HTTPS redirect to http:// or a
    // git:// hop, and must speak protocol v2, the only version that advertises
    // every symbolic ref. Appended last, so a caller's protocol.* cannot win.
    if (secureOnly) entries.push(["protocol.http.allow", "never"], ["protocol.git.allow", "never"], ["protocol.version", "2"]);
    const configEnv: Record<string, string | undefined> = { ...frozenEnv, GIT_CONFIG_COUNT: String(entries.length) };
    entries.forEach(([key, value], index) => { configEnv[`GIT_CONFIG_KEY_${index}`] = key; configEnv[`GIT_CONFIG_VALUE_${index}`] = value; });
    // The trace goes to a fresh file inside the private transport context, not
    // to stderr, which an SSH banner, a ProxyCommand or the server can write to.
    const tracePath = tracePackets ? join(transportRoot, `packet-trace-${traceCounter++}`) : null;
    if (tracePath !== null) {
      if (existsSync(tracePath)) throw new Refused("private packet trace path already exists");
      configEnv["GIT_TRACE_PACKET"] = tracePath;
    }
    const result = seams.run(GIT, [...args], { cwd: transportRoot, env: configEnv, bytes: true });
    lastPacketTrace = "";
    if (tracePath !== null) {
      try { lastPacketTrace = readFileSync(tracePath, "utf8"); } catch { lastPacketTrace = ""; }
      rmSync(tracePath, { force: true });
    }
    if (result.spawnFailed || result.code !== 0) throw new Error(`isolated git ${args[0] ?? ""} failed (${result.code}); transport stderr withheld because authentication configuration may contain secrets`);
    return rawStdout(result);
  };
  const endpoints = new Map<string, string>();
  const refuseDriveRelative = (value: string): void => {
    if (seams.platform === "win32" && /^[A-Za-z]:(?![\\/])/.test(value)) throw new Refused("Windows drive-relative endpoints cannot be bound independently of per-drive working directories");
  };
  const endpointAbsolute = (value: string): boolean => seams.platform === "win32" ? win32.isAbsolute(value) : isAbsolute(value);
  const remoteUrl = (remote: string, push: boolean): string => {
    const key = JSON.stringify([remote, push]); const cached = endpoints.get(key);
    if (cached !== undefined) return cached;
    const settings = readSnapshot();
    const declared = (name: string): string[] => settings.filter(([key]) => key === `remote.${remote}.${name}`).map(([, value]) => value);
    const pushUrls = push ? declared("pushurl") : [];
    const urls = pushUrls.length > 0 ? pushUrls : declared("url");
    if (urls.length !== 1 || urls[0] === "") throw new Refused(`remote must have exactly one configured ${push ? "push" : "fetch"} URL`);
    const raw = urls[0]!;
    endpointRecord(raw);
    refuseDriveRelative(raw); // Before Git can classify a DOS prefix as local.
    const noEmbeddedCredentials = (value: string): void => {
      if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) return;
      let url: URL;
      try { url = new URL(value); } catch { throw new Refused("malformed transport URL"); }
      if (url.password !== "" || /https?:/.test(url.protocol) && url.username !== "") throw new Refused("embedded URL credentials are unsupported; configure a credential helper or SSH authentication instead");
    };
    noEmbeddedCredentials(raw); // Never put raw credentials in --get-url argv.
    const rewrite = push && pushUrls.length === 0 && settings.some(([key, value]) => /^url\./i.test(key) && key.toLowerCase().endsWith(".pushinsteadof") && raw.startsWith(value)) ? "pushinsteadof" : "insteadof";
    // Git's --get-url resolves insteadOf without contacting a server. Explicit
    // pushurl ignores pushInsteadOf; otherwise matching pushInsteadOf wins.
    const output = transportGit(["ls-remote", "--get-url", "--", raw], rewrite);
    if (!output.endsWith("\n")) throw new Refused("Git endpoint record is missing its output terminator");
    let endpoint = output.slice(0, -1); // Exactly one Git-added LF, never trim spaces.
    // Windows text output may add CRLF. Raw inputs and rewrite records above
    // have no CR/LF, so this CR cannot be part of the configured endpoint.
    if (seams.platform === "win32" && endpoint.endsWith("\r")) endpoint = endpoint.slice(0, -1);
    endpointRecord(endpoint);
    refuseDriveRelative(endpoint); // Rewrites must not reintroduce C:relative authority.
    noEmbeddedCredentials(endpoint);
    let filesystem = endpointAbsolute(endpoint);
    if (/^file:/i.test(endpoint)) {
      filesystem = true;
      try { endpoint = fileURLToPath(endpoint); } catch { throw new Refused("unsupported file URL endpoint"); }
      endpointRecord(endpoint); // Includes percent-encoded record separators.
      refuseDriveRelative(endpoint);
    } else if (!endpointAbsolute(endpoint) && !/^[^/]+:/.test(endpoint)) {
      if (endpoint.startsWith("~")) throw new Refused("tilde filesystem endpoints cannot be bound; configure an absolute path");
      endpoint = resolve(root, endpoint);
      filesystem = true;
    }
    if (seams.platform === "win32" && filesystem && endpoint.split(/[\\/]/).some((component) => /[ .]$/.test(component))) throw new Refused("Windows filesystem endpoint components ending in space or period cannot be bound without path normalization");
    // Helpers are executable routing, not a literal URL this boundary supports.
    if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(endpoint) || /^(?!https?:|ssh:|git:)[A-Za-z][A-Za-z0-9+.-]*:\/\//i.test(endpoint)) throw new Refused("unsupported transport endpoint; use a filesystem path, file URL, HTTP(S), SSH or Git URL");
    endpoints.set(key, endpoint); return endpoint;
  };
  try {
  const fullRef = (ref: string): boolean => ref.startsWith("refs/") && call(["check-ref-format", ref]).code === 0;
  // Refname/namespace validation is whole-plan, and never calls a write command.
  for (const item of plan) {
    if (item.kind === "host-link") continue;
    if (!fullRef(item.base) || !REMOTE_BASE.test(item.base)) throw new VerbUsageError(baseUsage(null, item.base));
    if (item.kind === "worktree") continue;
    const prefix = item.kind === "remote-ref" ? "refs/remotes/" : "refs/heads/";
    if (!item.ref.startsWith(prefix) || !fullRef(item.ref)) throw new VerbUsageError(`invalid ${item.kind} ref '${item.ref}': expected ${prefix}<name>.`);
    if ((item.kind === "remote-branch" || item.kind === "remote-ref") && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.remote)) throw new VerbUsageError(`invalid configured remote name '${item.remote}'.`);
  }
  // Reject duplicate destructive identities before the first write. Different
  // configured names may still address the same push endpoint and source ref.
  const targets = new Set<string>();
  for (const item of plan) {
    if (item.kind === "host-link") continue;
    let key: string;
    if (item.kind === "worktree") key = JSON.stringify(["worktree", comparable(resolveAgainstRepo(root, item.path), seams.platform)]);
    else if (item.kind === "remote-branch") {
      let endpoint: string;
      try { endpoint = remoteUrl(item.remote, true); }
      catch { endpoint = item.remote; } // The per-item guard reports the refusal.
      key = JSON.stringify(["remote", endpoint, item.ref]);
    } else key = JSON.stringify(["local-ref", item.ref]);
    if (targets.has(key)) throw new VerbUsageError("--plan contains a duplicate destructive target; list each worktree, local ref or exact remote endpoint/source ref only once.");
    targets.add(key);
  }
  if (!samePath(git(["rev-parse", "--show-toplevel"]), root, seams.platform)) throw new VerbUsageError("--repo must name this checkout's root.");
  const readRegistrations = (): Registration[] => registrations(git(["worktree", "list", "--porcelain", "-z"]));
  const initial = readRegistrations();
  const primary = initial[0]?.path;
  const outcome: PruneOutcome[] = [];
  const refSha = (ref: string): string | null => {
    const symbolic = call(["symbolic-ref", "-q", ref]);
    if (symbolic.code === 0) throw new Refused(`symbolic ref '${ref}' is not a removable branch or immutable base`);
    if (symbolic.code !== 1) throw new Error(`could not determine whether '${ref}' is symbolic: ${symbolic.stderr.trim()}`);
    const exists = call(["show-ref", "--verify", "--quiet", ref]);
    if (!exists.spawnFailed && exists.code === 1) return null;
    if (exists.spawnFailed || exists.code !== 0) throw new Error(`could not check '${ref}': ${exists.stderr.trim()}`);
    const result = call(["show-ref", "--verify", "--hash", ref]);
    if (result.spawnFailed || result.code !== 0) throw new Error(`could not read '${ref}': ${result.stderr.trim()}`);
    const sha = result.stdout.trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`invalid object id for '${ref}'`);
    return sha;
  };
  const refreshedBases = new Map<string,PruneBaseProof>();
  const baseAuthorities = new Map<string, { readonly remote: string; readonly source: string; readonly endpoint: string }>();
  const baseAuthority = (base: string): { readonly remote: string; readonly source: string; readonly endpoint: string } => {
    const cached = baseAuthorities.get(base); if (cached !== undefined) return cached;
    const match = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(base);
    if (match === null || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(match[1] ?? "")) throw new Refused("cleanup base must name one explicit refs/remotes/<remote>/<branch> fetched authority, never a possibly stale local trunk");
    const remote = match[1]!; const source = trackingSource(remote, base, true);
    if (!fullRef(source) || source === "refs/heads/HEAD") throw new Refused("cleanup base source must be one exact remote branch");
    const authority = { remote, source, endpoint: remoteUrl(remote, false) };
    baseAuthorities.set(base, authority); return authority;
  };
  let objectStore:string|null=null;
  let scratchCounter = 0; // Always increments, so no two fetches share a scratch ref.
  const refreshedBase = (base:string):PruneBaseProof => {
    if (plan.some(item=>item.kind !== "worktree" && item.kind !== "host-link" && item.ref === base))throw new Refused(`base '${base}' is itself listed for removal`);
    const cached=refreshedBases.get(base);if(cached!==undefined)return cached;
    const { remote, source, endpoint } = baseAuthority(base);
    if (!securedBaseEndpoint(endpoint, endpointAbsolute(endpoint))) throw new Refused(`cleanup base '${base}' would be fetched from remote '${remote}' over an unencrypted transport (git:// or http://); configure an HTTPS, SSH or filesystem URL for that remote`);
    // A server-side symbolic ref can make the base resolve to the very branch
    // being deleted, so the branch would prove itself merged. Refuse a base
    // source the server advertises as symbolic, before any fetch or push.
    // Only protocol v2 advertises every symref, so v2 is forced and proven from
    // the packet trace; a server that answers in v0/v1 fails closed. merged()
    // also refuses a base whose tip IS the deleted commit, on any protocol.
    let advertised: string;
    try {
      advertised = transportGit(["ls-remote", "--symref", "--", endpoint, source], null, null, true, true);
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Error(`could not inspect cleanup base '${base}' (${source} from remote '${remote}'); nothing was removed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!answeredV2(lastPacketTrace, /^https:\/\//i.test(endpoint))) throw new Refused(`cannot prove whether remote '${remote}' advertises ${source} as a symbolic ref: the server did not answer in Git protocol v2, so cleanup base '${base}' is not trusted and the plan item is retained`);
    if (advertised.split(/\r?\n/).some((row) => row.startsWith("ref: ") && row.split("\t")[1] === source)) throw new Refused(`cleanup base '${base}' names ${source}, which remote '${remote}' advertises as a symbolic ref; a symbolic base could resolve to a branch this plan deletes, so the plan item is retained`);
    const scratch=`refs/nen/prune-base-${scratchCounter++}`;
    // Keep complete commit ancestry; servers may ignore the blob filter, so
    // this requests reduced transfer without promising zero blob downloads.
    try {
      transportGit(["fetch","--filter=blob:none","--no-tags","--no-write-fetch-head","--recurse-submodules=no","--",fetchRemote,`${source}:${scratch}`], null, endpoint, true);
    } catch (error) {
      throw new Error(`could not fetch cleanup base '${base}' (${source} from remote '${remote}'); nothing was removed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const commit=transportGit(["rev-parse","--verify","--end-of-options",`${scratch}^{commit}`]).trim();
    if(!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))throw new Refused("fetched cleanup base did not resolve to a full commit OID");
    const proof={ref:base,remote,source,commit};refreshedBases.set(base,proof);return proof;
  };
  const merged = (sha: string, base: string): PruneBaseProof => {
    if (plan.some((item) => item.kind !== "worktree" && item.kind !== "host-link" && item.ref === base)) throw new Refused(`base '${base}' is itself listed for removal`);
    const proof=refreshedBase(base);
    // A base whose tip IS the commit being deleted proves nothing: a symbolic
    // or aliased base resolves to exactly this, on every protocol. The cost is
    // that a local --ff-only merge whose base has not moved since is retained.
    if (proof.commit === sha) throw new Refused(`freshly fetched '${base}' is at ${sha}, the very commit being deleted; a base that has not moved past the branch could be the branch itself under another name, so it is retained`);
    // The base lives in the private fetch store. Caller objects are read-only
    // alternates so unmerged local commits can be distinguished from missing data.
    objectStore ??= git(["rev-parse","--path-format=absolute","--git-path","objects"]);
    const result=seams.run(GIT,["merge-base","--is-ancestor",sha,proof.commit],{cwd:transportRoot!,env:{...frozenEnv,GIT_CONFIG_COUNT:"0",GIT_ALTERNATE_OBJECT_DIRECTORIES:quoteAlternate(objectStore)}});
    if (result.code === 1) throw new Refused(`commit ${sha} is not merged into freshly fetched '${base}' at ${proof.commit}; unpublished or unmerged work is retained`);
    if (result.spawnFailed || result.code !== 0) throw new Refused(`cannot prove ${sha} merged into freshly fetched '${base}' at ${proof.commit}; unreadable objects are retained`);
    return proof;
  };
  const remoteSha = (remote: string, ref: string, destination: string = remote): string | null => {
    const text = transportGit(["ls-remote", "--heads", "--", destination, ref]);
    const rows = text === "" ? [] : text.split(/\r?\n/);
    const match = rows.find((row) => row.split(/\s+/)[1] === ref);
    if (match === undefined) { if (rows.length !== 0) throw new Error("remote answered an unexpected ref"); return null; }
    const sha = match.split(/\s+/)[0] ?? "";
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error("remote answered an invalid object id");
    return sha;
  };
  const trackingSource = (remote: string, destination: string, forBase = false): string => {
    const declared = forBase ? readSnapshot().filter(([key])=>key === `remote.${remote}.fetch`).map(([,value])=>value) : null;
    const result = declared === null ? call(["config", "--get-all", `remote.${remote}.fetch`]) : {code:declared.length>0?0:1,stdout:declared.join("\n"),stderr:"",spawnFailed:false};
    if (result.spawnFailed || result.code !== 0 || result.stdout.trim() === "") throw new Refused("remote-ref requires configured fetch refspecs");
    const sources = new Set<string>();
    const excluded: string[] = [];
    const capture = (pattern: string, value: string): string | null => {
      const parts = pattern.split("*");
      if (parts.length > 2 || !fullRef(pattern.replace("*", "wildcard"))) throw new Refused("unsupported fetch refspec pattern");
      if (parts.length === 1) return pattern === value ? "" : null;
      return value.startsWith(parts[0]!) && value.endsWith(parts[1]!) && value.length >= parts[0]!.length + parts[1]!.length ? value.slice(parts[0]!.length, value.length - parts[1]!.length) : null;
    };
    for (const raw of result.stdout.trim().split(/\r?\n/)) {
      if (raw.startsWith("^")) {
        const pattern = raw.slice(1);
        capture(pattern, ""); // validate even when no candidate eventually matches
        excluded.push(pattern);
        continue;
      }
      const spec = raw.startsWith("+") ? raw.slice(1) : raw;
      const parts = spec.split(":");
      if (parts.length !== 2 || (parts[0]!.includes("*") !== parts[1]!.includes("*"))) throw new Refused("unsupported fetch refspec; a source and destination with matching wildcard shape are required");
      capture(parts[0]!, "");
      const middle = capture(parts[1]!, destination);
      if (middle !== null) sources.add(parts[0]!.replace("*", middle));
    }
    if (sources.size !== 1) throw new Refused("tracking ref must reverse to exactly one source through the named remote's fetch refspecs");
    const source = [...sources][0]!;
    if (!source.startsWith("refs/heads/") || !fullRef(source)) throw new Refused("tracking ref source must be one full refs/heads branch");
    if (excluded.some((pattern) => capture(pattern, source) !== null)) throw new Refused("tracking ref source is excluded by a negative fetch refspec");
    if ((!forBase && isTrunk(source.slice("refs/heads/".length), trunk)) || source === "refs/heads/HEAD") throw new Refused("tracking ref maps to a protected base branch or HEAD");
    return source;
  };
  // Whole-plan authority check: no earlier row may delete a branch used as
  // any row's fetched base, even when remote names or tracking names differ.
  // URL resolution here is offline (--get-url); no base fetch/write has run.
  if (plan.some((item) => item.kind === "remote-branch")) {
    try {
      const identities = new Map<string, string | null>();
      const endpointIdentity = (endpoint: string): string | null => {
        if (identities.has(endpoint)) return identities.get(endpoint)!;
        // Different network spellings/protocols cannot prove distinct backing
        // repositories. Only a local Git common directory supplies that proof.
        if (!endpointAbsolute(endpoint)) { identities.set(endpoint, null); return null; }
        const result = seams.run(GIT, ["-C", endpoint, "rev-parse", "--path-format=absolute", "--git-common-dir"],
          { cwd: root, env: { ...frozenEnv, GIT_CONFIG_COUNT: "0" } });
        if (result.spawnFailed || result.code !== 0) throw new Refused("cannot establish filesystem endpoint's Git common repository identity; whole plan retained");
        const common = rawStdout(result).replace(/\r?\n$/, "");
        endpointRecord(common);
        if (!endpointAbsolute(common)) throw new Refused("filesystem endpoint Git common directory must be absolute");
        const identity = comparable(realpathSync.native(common), seams.platform);
        identities.set(endpoint, identity); return identity;
      };
      const pushes = plan.flatMap((item) => item.kind === "remote-branch"
        ? [{ identity: endpointIdentity(remoteUrl(item.remote, true)), ref: item.ref }] : []);
      const knownPushes = new Set<string>();
      for (const push of pushes) {
        if (push.identity === null) continue;
        const key = JSON.stringify([push.identity, push.ref]);
        if (knownPushes.has(key)) throw new Refused("planned push targets alias the same Git repository/ref; whole plan retained");
        knownPushes.add(key);
      }
      for (const item of plan) {
        if (item.kind === "host-link") continue;
        const authority = baseAuthority(item.base);
        const identity = endpointIdentity(authority.endpoint);
        for (const push of pushes) {
          if (push.ref !== authority.source) continue;
          if (identity === null || push.identity === null) throw new Refused("same-source-ref network authority separation is unsupported; whole plan retained");
          if (identity === push.identity) throw new Refused("cleanup base fetch endpoint/source overlaps a planned push endpoint/ref; whole plan retained");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { contract: PRUNE_CONTRACT, dryRun, bytesBasis: "logical-file-bytes", physicalFreedBytes: null, freedBytes: 0,
        items: plan.map((item) => ({ item, status: error instanceof Refused ? "refused" : "failed", message,
          freedBytes: 0, measuredBytes: null, linkTarget: null })) };
    }
  }
  for (const item of plan) {
    const measured: number | null = null;
    let writeStarted = false;
    let baseProof:PruneBaseProof|undefined;
    const record = (status: PruneOutcome["status"], message: string, freedBytes: number | null = 0, linkTarget: string | null = null): void => { outcome.push({ item, status, message, freedBytes, measuredBytes: measured, linkTarget, ...(baseProof === undefined ? {} : {baseProof}) }); };
    try {
      if (item.kind === "host-link") {
        const path = resolveAgainstRepo(root, item.path);
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (stat === undefined) record("missing", "host link is absent");
        else if (!stat.isSymbolicLink()) throw new Refused("host-link path is not a symlink; nothing is removed");
        else record("read-link", "host link read only", 0, readlinkSync(path));
        continue;
      }
      if (plan.some((other) => other.kind !== "worktree" && other.kind !== "host-link" && other.ref === item.base)) throw new Refused(`base '${item.base}' is itself listed for removal`);
      if (item.kind === "worktree") {
        const path = resolveAgainstRepo(root, item.path);
        if (samePath(path, root, seams.platform) || (primary !== undefined && samePath(path, primary, seams.platform))) throw new Refused("current or primary worktree is protected");
        const row = readRegistrations().find((entry) => samePath(entry.path, path, seams.platform));
        if (row === undefined) throw new Refused("path is not a registered worktree of this repository");
        if (row.locked) throw new Refused("worktree is locked");
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (stat === undefined) throw new Refused("registered worktree directory is missing; no global registration prune is permitted");
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Refused("worktree path must be a real directory, not a symlink");
        const canonical = realpathSync.native(path);
        if (git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"], canonical) !== "") throw new Refused("worktree has tracked, untracked or ignored dirt; nothing is discarded");
        if (row.head === null) throw new Refused("worktree has no readable HEAD");
        if (row.branch !== null && isTrunk(row.branch.slice("refs/heads/".length), trunk)) throw new Refused("worktree holds a protected base branch");
        // No base fetch here: this row cannot act, so it never contacts a
        // remote and an unreachable base cannot turn its refusal into a failure.
        // Neither a status/size snapshot nor moving the directory prevents an
        // already-open writer from adding ignored bytes before recursive removal.
        // Refuse in both preview and execution; no discarded bytes are guessed.
        throw new Refused("worktree removal is unsupported without a safe writer-quiescence boundary; directory and registration retained");
      }
      const branch = item.kind === "remote-ref" ? item.ref.split("/").slice(3).join("/") : item.ref.slice("refs/heads/".length);
      if (branch === "" || isTrunk(branch, trunk) || branch === "HEAD" || item.ref === item.base) throw new Refused("protected base branch or HEAD ref");
      let pushUrl: string | undefined;
      if (item.kind === "remote-branch") {
        pushUrl = remoteUrl(item.remote, true);
      }
      let sha: string | null;
      // Observe and lease the actual push destination, which can differ from
      // the fetch URL used by a remote name.
      if (item.kind === "remote-branch") sha = remoteSha(item.remote, item.ref, pushUrl);
      else sha = refSha(item.ref);
      if (sha === null) { record("missing", "named ref is absent"); continue; }
      // Only a row that can act fetches its base. Local-branch and remote-ref
      // rows always refuse below, so they never contact the base's remote.
      if (item.kind === "remote-branch") { baseProof=refreshedBase(item.base); merged(sha, item.base); }
      if (item.kind === "local-branch") {
        const held = readRegistrations().find((row) => row.branch === item.ref);
        if (held !== undefined) throw new Refused(`branch is checked out at '${held.path}'`);
        // Ref transactions cannot serialize all native checkout variants, and
        // post-delete repair would expose an unborn HEAD/configuration window.
        // Preserve both the ref and its routing configuration without mutation.
        throw new Refused("local-branch removal is unsupported without a safe checkout-serialization boundary; ref and branch configuration retained");
      } else if (item.kind === "remote-branch") {
        // A push by configured remote NAME would also delete its unlisted
        // local tracking ref. Use its one configured push URL so that only
        // the explicitly named remote branch is touched.
        if (!dryRun) { writeStarted = true; transportGit(["push", "--no-follow-tags", "--recurse-submodules=no", `--force-with-lease=${item.ref}:${sha}`, "--", pushUrl!, `:${item.ref}`]); }
      } else {
        // Validate the row offline (one configured URL, one reversible fetch
        // mapping), then refuse: a remote-ref row cannot act, so it never
        // contacts its remote and an unreachable remote cannot fail it.
        remoteUrl(item.remote, false);
        trackingSource(item.remote, item.ref);
        // An expected OID does not bind the ref's mutable fetch authority. Git
        // offers no transaction spanning config remaps and local ref deletion.
        throw new Refused("remote-ref removal is unsupported without fetch-authority serialization; tracking ref and configuration retained");
      }
      record(dryRun ? "would-remove" : "removed", "only the named merged ref; no object GC", 0);
    } catch (error) {
      record(error instanceof Refused ? "refused" : "failed", error instanceof Error ? error.message : String(error), writeStarted ? null : 0);
    }
  }
  return { contract: PRUNE_CONTRACT, dryRun, bytesBasis: "logical-file-bytes", physicalFreedBytes: null, freedBytes: outcome.some((item) => item.freedBytes === null) ? null : outcome.reduce((sum, item) => sum + (item.freedBytes ?? 0), 0), items: outcome };
  } finally {
    // Only the private empty transport context, never any caller resource.
    if (transportRoot !== null) rmSync(transportRoot, { recursive: true, force: true });
  }
}

export function runPrune(context: CommandContext): number {
  const root = assertRepoRoot({ repoFlag: requireRepoFlag(context, "It is the repository whose explicitly listed resources may be removed.") });
  refuseExtraPositionals(context.args, 2);
  if (context.args.booleans.has("run") && context.args.booleans.has("dry-run")) throw new VerbUsageError("--run and --dry-run conflict.");
  const allowed = new Set(["plan", "repo"]);
  for (const flag of Object.keys(context.args.values)) if (!allowed.has(flag)) throw new VerbUsageError(`--${flag} is not read by wc prune; targets and bases belong in --plan.`);
  for (const flag of Object.keys(context.args.lists)) if ((context.args.lists[flag] ?? []).length > 0) throw new VerbUsageError(`--${flag} is not read by wc prune.`);
  for (const flag of context.args.booleans) if (!["run", "dry-run", "json", "help"].includes(flag)) throw new VerbUsageError(`--${flag} is not read by wc prune.`);
  const path = requireValue(context.args, "plan", "It is the JSON array of explicit cleanup items; relative paths resolve against --repo.");
  let value: unknown;
  try { value = JSON.parse(readTextFile(path, root, "A missing cleanup plan cannot be treated as permission to discover targets.")) as unknown; }
  catch (error) { if (error instanceof VerbUsageError) throw error; throw new VerbUsageError("--plan is not valid JSON."); }
  const plan = parsePrunePlan(value);
  const report = prune(context.seams, root, plan, !context.args.booleans.has("run"), loadWorkflow(root).workflow.branch.base);
  if (context.json) context.io.out(JSON.stringify(report, null, 2));
  else {
    for (const item of report.items) context.io.out(plainLine(`${item.item.kind}: ${item.status} -- ${item.message}${item.linkTarget === null ? "" : ` -> ${item.linkTarget}`}`));
    context.io.out(`freedBytes: ${report.freedBytes ?? "unknown"} (logical file bytes; physical capacity unknown)`);
  }
  return report.items.some((item) => item.status === "failed") ? 1 : report.items.some((item) => item.status === "refused") ? 2 : 0;
}
