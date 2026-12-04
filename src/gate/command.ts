// src/gate/command.ts -- `nen gate derive`.

import {
  emit,
  requireSubcommand,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { changedFiles, changedFilesUsage, CHANGED_FILE_FLAGS, resolveAgainstRepo, splitList } from "../cli/inputs.js";
import { resolveRepoRoot } from "../repo/root.js";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { plainLine } from "../cli/plain.js";
import { refuseDuplicateKeyWithin } from "../schema/gates.js";
import { derive } from "./derive.js";

const USAGE = `nen gate derive (--policy-paths <a,b> --process-paths <c,d> | --paths-from <file> --row <owner/name>) (--files ... | --files-from ... | --range ...) [--asserted <G2|G4>]

Derive the gate a pull request's DIFF sits at: the changed-file set against two
path sets.

${changedFilesUsage()}
  --policy-paths <a,b>   Policy/spec paths. A hit derives G4: only the human
                         merges policy. Required unless --paths-from.
  --process-paths <c,d>  Process-surface paths. A hit derives G4 too, for a
                         different reason: in a repository whose product is its
                         process, a process change IS a policy change.
                         Required unless --paths-from.
  --paths-from <file> --row <owner/name>  Read gateDerive[row].policyPaths/processPaths
                         from the caller-named declaration (a regular JSON file
                         of at most 1 MB); never inferred, never combined with
                         --policy-paths/--process-paths.
  --asserted <G2|G4>     The gate the caller believes this is. When it disagrees
                         with the derivation, the disagreement is reported and
                         the DERIVED gate stands: the gate is a property of the
                         diff, not of the request.

A pattern is an exact path, a directory prefix ending '/', or a glob whose '*'
CROSSES '/' -- the shell spelling the sources use, where 'handbooks/*' covers any
depth beneath it rather than one level.

There are no built-in path sets. They are the target repository's canon, and a
binary carrying one repository's sets would derive that repository's gates
everywhere it was pointed.

This derives the DIFF's half only. A pull request that is not ready has no gate.

  --repo <path>    The checkout used to resolve relative input paths and Git
                   changed-file ranges. Defaults to the current directory;
                   it supplies no implicit path sets.`;

export const gateCommand: Command = {
  name: "gate",
  subcommands: ["derive"],
  summary: "Derive G2/G4 from a changed-file set and two path sets.",
  usage: USAGE,
  flags: {
    values: [
      CHANGED_FILE_FLAGS.files,
      CHANGED_FILE_FLAGS.filesFrom,
      CHANGED_FILE_FLAGS.range,
      "paths-from",
      "row",
      "policy-paths",
      "process-paths",
      "asserted",
    ],
  },
  run(context: CommandContext): number {
    requireSubcommand("gate", context.args, ["derive"]);
    const root = resolveRepoRoot({ repoFlag: context.repoFlag });
    const changed = changedFiles(context, root);
    // BOTH FLAGS MUST BE PRESENT (review finding, blocker-adjacent): an
    // ABSENT flag and an explicitly-empty one must not read the same. Forget
    // --process-paths and its set silently contributes no hits -- a diff that
    // touches only the process surface then derives G2 (agent-mergeable)
    // instead of G4, and the basis line went on to claim "the diff touches
    // neither path set", an affirmative statement that both were consulted
    // when one never was. `--policy-paths ""` / `--process-paths ""` stay
    // legal: that is a caller's explicit assertion that the set is empty, not
    // an omission.
    const policyPathsRaw = context.args.values["policy-paths"];
    const processPathsRaw = context.args.values["process-paths"];
    const declaration = context.args.values["paths-from"];
    const row = context.args.values["row"];
    let declared: DeclaredPaths | null = null;
    if (declaration !== undefined || row !== undefined) {
      const named = declaration !== undefined && declaration.trim() !== "" && row !== undefined && row.trim() !== "";
      if (!named) throw new VerbUsageError("--paths-from and --row must both name a declaration and row");
      if (policyPathsRaw !== undefined || processPathsRaw !== undefined) throw new VerbUsageError("--paths-from cannot be combined with explicit --policy-paths or --process-paths");
      declared = declaredPaths(readDeclaration(resolveAgainstRepo(root, declaration), declaration), declaration, row);
    }
    if (declared === null && policyPathsRaw === undefined) {
      throw new VerbUsageError(
        "--policy-paths is required. An absent flag would silently contribute zero hits and could derive G2 for a policy change nen never checked; pass --policy-paths '' to explicitly assert this repository has none.",
      );
    }
    if (declared === null && processPathsRaw === undefined) {
      throw new VerbUsageError(
        "--process-paths is required. Same reasoning as --policy-paths: an absent flag must never derive G2 by silently checking nothing; pass --process-paths '' to explicitly assert this repository has none.",
      );
    }
    const policy = declared?.policy ?? splitList(policyPathsRaw ?? "");
    const process = declared?.process ?? splitList(processPathsRaw ?? "");
    const asserted = context.args.values["asserted"] ?? null;
    if (asserted !== null && asserted !== "G2" && asserted !== "G4") {
      throw new VerbUsageError(`--asserted takes G2 or G4, got '${asserted}'.`);
    }

    // GateError IS LEFT AT EXIT 1, deliberately, unlike RefError next door
    // (zheref/nen#10 item 3 asks the question explicitly). The malformed
    // `--asserted` case the issue names is ALREADY exit 2 -- it is the
    // VerbUsageError six lines above. The only refusal ./derive.ts can still
    // raise is "both path sets are empty", and reaching it takes a caller who
    // typed BOTH flags correctly and explicitly asserted `''` for each: the
    // invocation is well-formed and understood, and what failed is the
    // derivation itself, which is what exit 1 means. Relabelling it a typo
    // would tell a retry wrapper to stop retrying a run that a corrected
    // repository canon would make succeed.
    const derivation = derive(changed, { policy, process }, asserted);
    const lines = [derivation.gate, derivation.basis];
    if (derivation.corrected) {
      lines.push(
        `correction: the invocation asserted ${String(derivation.asserted)}; the diff derives ${derivation.gate}, and the derived gate stands.`,
      );
    }
    lines.push(derivation.readinessNote);
    emit(context.io, context.json, derivation, lines);
    return 0;
  },
};

/** The --paths-from cap: a gate-derivation declaration is a small JSON file. */
export const PATHS_FROM_MAX_BYTES = 1024 * 1024;

interface DeclaredPaths { readonly policy: string[]; readonly process: string[] }

/**
 * Read the caller-named declaration: opened first, then checked as a regular
 * file on the SAME descriptor (`O_NONBLOCK` so a FIFO cannot hang the open),
 * then read to at most the cap plus one byte. Every refusal is exit 2 and
 * names the flag, never echoing a parser's or the OS's message.
 */
function readDeclaration(path: string, shown: string): unknown {
  const label = `--paths-from '${plainLine(shown)}'`;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw new VerbUsageError(`${label} cannot be opened`);
  }
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new VerbUsageError(`${label} is not a regular file`);
    if (stat.size > PATHS_FROM_MAX_BYTES) throw new VerbUsageError(`${label} is larger than ${PATHS_FROM_MAX_BYTES} bytes`);
    const cap = PATHS_FROM_MAX_BYTES + 1;
    const buffer = Buffer.alloc(Math.min(stat.size, PATHS_FROM_MAX_BYTES) + 1);
    let read = 0;
    for (let n = -1; n !== 0 && read < buffer.length; read += n) n = readSync(fd, buffer, read, buffer.length - read, null);
    if (read >= cap || read > stat.size) throw new VerbUsageError(`${label} changed or grew while it was read`);
    text = buffer.subarray(0, read).toString("utf8");
  } catch (error) {
    if (error instanceof VerbUsageError) throw error;
    throw new VerbUsageError(`${label} cannot be read`);
  } finally {
    closeSync(fd);
  }
  let declaration: unknown;
  try {
    declaration = JSON.parse(text);
  } catch {
    throw new VerbUsageError(`${label} is not valid JSON`);
  }
  try {
    refuseDuplicateKeyWithin(path, text, "gateDerive");
  } catch {
    throw new VerbUsageError(`${label} declares a key twice in gateDerive`);
  }
  return declaration;
}

/** gateDerive[row]'s two path lists, read as OWN properties only. */
function declaredPaths(raw: unknown, declaration: string, row: string): DeclaredPaths {
  const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
  const rows = isObject(raw) && Object.hasOwn(raw, "gateDerive") ? raw["gateDerive"] : null;
  if (!isObject(rows) || !Object.hasOwn(rows, row)) throw new VerbUsageError(`--paths-from '${plainLine(declaration)}' has no gateDerive['${plainLine(row)}'] row`);
  const entry = rows[row];
  if (!isObject(entry)) throw new VerbUsageError(`gateDerive['${plainLine(row)}'] is not an object`);
  const isPattern = (value: unknown): boolean => typeof value === "string" && value.trim() !== "" && !/[\0\r\n]/.test(value);
  const read = (key: string): string[] => {
    const list = Object.hasOwn(entry, key) ? entry[key] : undefined;
    if (!Array.isArray(list) || !list.every(isPattern)) throw new VerbUsageError(`gateDerive['${plainLine(row)}'].${key} must be an array of nonempty path patterns without NULs or newlines`);
    return list as string[];
  };
  return { policy: read("policyPaths"), process: read("processPaths") };
}
