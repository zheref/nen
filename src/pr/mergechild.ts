// Explicit opt-in child route; delivery's live guards remain shared and intact.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commonDirOrNull } from "../ledger/home.js";
import { withLedgerLock, writeLedgerAtomically } from "../ledger/lock.js";
import { NEN_COMMON_ROOT } from "../ledger/roots.js";
import { containedOn } from "../canon/paths.js";
import { mergeDelivery, type MergeDeliveryOptions, type MergeDeliveryOutcome } from "./mergedelivery.js";
export const CHILD_MERGE_LEDGER_CONTRACT = "nen.pr.child-merge-ledger/v0.1";
export interface ChildMergeRecord { readonly repo: string; readonly pr: number; readonly base: string; readonly judgedSha: string; readonly verdict: string; readonly at: string }
function append(commonDir: string, record: ChildMergeRecord): string {
  const path = join(commonDir, ...NEN_COMMON_ROOT, "child-merges.json");
  const guard = (): void => { if (!containedOn(commonDir, path, process.platform)) throw new Error("child merge ledger leaves the Git common directory through a symbolic link"); };
  guard();
  return withLedgerLock(path, (): string => {
    guard();
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && !stat.isFile()) throw new Error("child merge ledger must be a regular file");
    const current: unknown = stat === undefined ? { contract: CHILD_MERGE_LEDGER_CONTRACT, records: [] } : JSON.parse(readFileSync(path, "utf8"));
    if (current === null || typeof current !== "object" || (current as { contract?: unknown }).contract !== CHILD_MERGE_LEDGER_CONTRACT || !Array.isArray((current as { records?: unknown }).records)) throw new Error("child merge ledger is not a valid durable record");
    const records = (current as { records: unknown[] }).records;
    writeLedgerAtomically(path, { contract: CHILD_MERGE_LEDGER_CONTRACT, records: [...records, record] });
    return path;
  });
}

function outcomeVerdict(report: MergeDeliveryOutcome["report"]): string {
  if (report.ok && report.state === "MERGED") return "merged";
  if (report.spawnFailed) return "merge command could not start";
  if (!report.ran) return "merge not confirmed: gh exited nonzero";
  if (report.outsideAuthority) return `merge authority unconfirmed: ${report.state ?? "unreadable"}`;
  return `merge not confirmed: ${report.state ?? "unreadable"}`;
}

export async function mergeChild(options: MergeDeliveryOptions): Promise<MergeDeliveryOutcome & { readonly ledgerError?: string }> {
  const intent: { saved?: { commonDir: string; record: Omit<ChildMergeRecord, "verdict" | "at"> } } = {};
  const result = await mergeDelivery({ ...options, child: true, beforeMerge: (fact) => {
    const commonDir = commonDirOrNull(options.root, options.seams, "child merge ledger");
    if (commonDir === null) throw new Error("child merge requires a Git common directory for its durable ledger");
    const record = { repo: fact.target, pr: fact.pr, base: fact.base, judgedSha: fact.judgedSha };
    append(commonDir, { ...record, verdict: "ready: prepared for head-matched merge", at: options.seams.now().toISOString() });
    intent.saved = { commonDir, record };
  } });
  if (intent.saved !== undefined) {
    try {
      const path = append(intent.saved.commonDir, { ...intent.saved.record, verdict: outcomeVerdict(result.report), at: options.seams.now().toISOString() });
      return { report: result.report, lines: [...result.lines, `child merge ledger: ${path}`] };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { report: { ...result.report, ok: false }, lines: [...result.lines, `CHILD MERGE LEDGER FAILED AFTER MERGE ATTEMPT: ${why}; inspect PR state before retrying`], ledgerError: why };
    }
  }
  return result;
}
