import { emit, requireValue, VerbUsageError, type CommandContext } from "../cli/command.js";
import { plainLine } from "../cli/plain.js";
import { GH } from "../seam/exec.js";

// A query can see draft releases by pending tag name. REST's by-tag endpoint
// only finds published releases. Require a viewer allowed to see drafts before
// interpreting null as absence. viewerPermission is the USER's role, not the
// credential's scope: a token narrower than its user (a read-only fine-grained
// PAT held by a writer) is outside what this check can prove, so USAGE scopes
// a trustworthy "absent" to a credential that can push. No release/tag
// mutation or asset download.
const QUERY = `query ReleaseState($owner:String!,$name:String!,$tag:String!,$cursor:String) {
  repository(owner:$owner,name:$name,followRenames:false) {
    nameWithOwner
    viewerPermission
    release(tagName:$tag) {
      id tagName isDraft updatedAt
      releaseAssets(first:100,after:$cursor) {
        totalCount nodes { id name size }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;
type Obj = Record<string, unknown>;
const object = (value: unknown): Obj => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("malformed response");
  return value as Obj;
};
const text = (value: unknown): string => {
  if (typeof value !== "string" || value === "") throw new Error("malformed response");
  return value;
};
interface Asset { readonly id: string; readonly name: string; readonly size: number }

export function releaseState(context: CommandContext): number {
  const kind = requireValue(context.args, "kind", "The destination kind; github has readable release state.");
  if (kind !== "github") throw new VerbUsageError(`release state: destination kind '${plainLine(kind)}' has no supported state reader`);
  const repo = requireValue(context.args, "repo-slug", "The GitHub owner/name.");
  const tag = requireValue(context.args, "tag", "The exact tag's release to read.");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.split("/").some(part => part === "." || part === "..")) throw new VerbUsageError("--repo-slug must be owner/name");
  if (/[\u0000-\u0020\u007f-\u009f]/.test(tag) || tag.length > 1024) throw new VerbUsageError("--tag must be a nonempty tag without whitespace or control characters (at most 1024 characters)");
  for (const key of Object.keys(context.args.values)) if (!["kind", "repo-slug", "tag", "repo"].includes(key)) throw new VerbUsageError(`release state does not read --${key}`);
  if (context.args.positionals.length !== 2 || context.args.passthrough.length > 0) throw new VerbUsageError("release state takes flags only");
  const base = { contract: "nen.release.state/v0.1", kind, repo, tag };
  const fail = (reason: string): number => { emit(context.io, context.json, {...base,state:null,assets:null,reason:`could not look: ${reason}`}, [`release state: could not look: ${reason}`]); return 1; };
  const [owner, name] = repo.split("/");
  const assets: Asset[] = [], ids = new Set<string>(), cursors = new Set<string>();
  let cursor: string | null = null, snapshot: string | null = null;
  // The injected wall clock (not a monotonic one) so scripted seams can drive
  // the deadline; a backward jump fails closed below and spawnSync's own
  // relative timeout still bounds each child.
  let observedAt = context.seams.now().getTime();
  const deadline = observedAt + 30000;
  const budget = (): number => {
    const now = context.seams.now().getTime(), remaining = deadline - now;
    if (!Number.isFinite(remaining) || remaining <= 0 || now < observedAt) return 0;
    observedAt = now;
    return remaining;
  };
  try {
    for (let page = 0; page < 1000; page++) {
      const remaining = budget();
      if (remaining === 0) return fail("read deadline expired or clock moved backwards");
      const result = context.seams.run(GH, ["api", "graphql", "--hostname", "github.com", "--input", "-"], { timeoutMs: remaining, stdin: JSON.stringify({query:QUERY,variables:{owner,name,tag,cursor}}) });
      if (budget() === 0) return fail("read deadline expired or clock moved backwards");
      if (result.spawnFailed || result.code !== 0) return fail("GitHub query failed (credential, transport, timeout or tool failure); no release state established");
      const response = object(JSON.parse(result.stdout));
      if (response["errors"] !== undefined && (!Array.isArray(response["errors"]) || response["errors"].length !== 0)) return fail("GitHub returned query errors");
      const repository = object(object(response["data"])["repository"]);
      if (typeof repository["nameWithOwner"] !== "string" || repository["nameWithOwner"].toLowerCase() !== repo.toLowerCase()) return fail("repository identity differs from the requested destination");
      if (repository["release"] === null) {
        const permission = repository["viewerPermission"];
        if (typeof permission !== "string" || !["ADMIN","MAINTAIN","WRITE"].includes(permission)) return fail("proving absence requires authenticated repository write access for draft visibility");
        if (page !== 0) return fail("release changed during the read");
        emit(context.io, context.json, {...base,state:"absent",assets:[]}, [`release state: ${plainLine(repo)} ${plainLine(tag)}: absent`]); return 0;
      }
      const release = object(repository["release"]), connection = object(release["releaseAssets"]), info = object(connection["pageInfo"]);
      if (release["tagName"] !== tag || typeof release["isDraft"] !== "boolean") return fail("release identity or state is unreadable");
      const total = connection["totalCount"];
      if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || total > 1000 || !Array.isArray(connection["nodes"]) || typeof info["hasNextPage"] !== "boolean") return fail("asset connection is unreadable");
      if (connection["nodes"].length > 100) return fail("asset page exceeds the requested bound");
      const current = JSON.stringify([text(release["id"]),release["isDraft"],text(release["updatedAt"]),total]);
      if (snapshot !== null && snapshot !== current) return fail("release changed during asset pagination");
      snapshot = current;
      for (const node of connection["nodes"]) {
        const item = object(node), id = text(item["id"]), size = item["size"];
        if (ids.has(id) || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return fail("duplicate or malformed asset evidence");
        const asset = {id,name:text(item["name"]),size};
        ids.add(id); assets.push(asset);
      }
      if (assets.length > total) return fail("asset count changed during the read");
      if (!info["hasNextPage"]) {
        if (assets.length !== total) return fail("asset evidence is incomplete");
        const state = release["isDraft"] ? "draft" : "published";
        emit(context.io, context.json, {...base,state,assets}, [`release state: ${plainLine(repo)} ${plainLine(tag)}: ${state}; ${assets.length} asset(s)`, ...assets.map(asset => `  ${plainLine(asset.name)} (${asset.size} bytes)`)]); return 0;
      }
      if (assets.length >= total) return fail("asset pagination contradicts the declared total");
      cursor = text(info["endCursor"]);
      if (cursors.has(cursor) || connection["nodes"].length === 0) return fail("asset pagination did not advance");
      cursors.add(cursor);
    }
    return fail("asset pagination exceeded 1000 pages");
  } catch { return fail("malformed or unavailable GitHub response"); }
}
