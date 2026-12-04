// src/grammar/command.ts -- `nen parse <skill>`, and (verbs/4-remainders,
// zheref/nen#4) three concrete skills' own grammars: futon, izanagi, izanami.
//
// THE SKILL NAME IS AN ARGUMENT, NOT A SWITCH -- for every skill EXCEPT these
// three. Nen carries no other skill's grammar: the template arrives with the
// invocation (`--grammar`), which is what lets the same engine serve seven
// skills without learning any of their names.
//
// FUTON/IZANAGI/IZANAMI ARE A DELIBERATE EXCEPTION, NOT A LEFTOVER DUPLICATE
// OF THE ENGINE BELOW. Each does strictly more than "parse a line against a
// template and echo it": futon RESOLVES its repo token against the target
// repository's nen/repos.json registry and refuses a terminal clause
// against a repo that is not the caller's own; izanami CLASSIFIES every
// parsed command against its read-only allow/refuse table; izanagi enforces
// that 'up to <N>' is present, never defaulted. None of that domain logic
// exists in ./engine.ts, so these three keep their own parsers
// (../parse/futon.ts, ../parse/izanagi.ts, ../parse/izanami.ts) rather than
// being force-fit through parseTemplate()/parseInvocation(). Any OTHER skill
// name falls through to the generic --grammar/--line engine below, exactly
// as before this merge.

import { targetFromRemote } from "../github/target.js";
import { assertRepoRoot } from "../repo/root.js";
import { classifyRepo } from "../repo/classify.js";
import { loadRepoRegistry } from "../schema/repos.js";
import { DEFAULT_ADVANCE_GO, loadWorkflow } from "../schema/workflow.js";
import {
  emit,
  requireRepoFlag,
  requireValue,
  VerbUsageError,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { plainLine } from "../cli/plain.js";
import { GrammarError, parseInvocation, parseTemplate, type Grammar } from "./engine.js";
import { FutonResolveError, formatFutonSelector, parseFutonInvocation, resolveFutonRepo, type FutonStep } from "../parse/futon.js";
import { parseIzanagiInvocation } from "../parse/izanagi.js";
import { classifyInvocation, parseIzanamiInvocation } from "../parse/izanami.js";

const SKILL_GRAMMARS = new Set(["futon", "izanagi", "izanami"]);

export const KAGE_BUNSHIN_GRAMMAR = "<urls>{ } --<mode:sequential|parallel> [--cap <cap>]";

const USAGE = `nen parse <skill> --grammar <template> --line <invocation>
nen parse futon --repo <path> "<repo>@<severity>[+]|<repo>@<label> [--idle] [--dry-run] [then <tag|tag+fanout|skill[@target][+skill...]|prose>]" [--self <owner/name>]
nen parse izanagi "<task> until <condition> up to <N>"
nen parse izanami "<task> until <condition>"
nen parse kage-bunshin "<url> [<url> ...] --<sequential|parallel> [--cap <n>]"

Parse a skill invocation against the grammar that skill publishes, echo the
parse, and refuse an unparseable line with the corrected line ready to paste.

  <skill>            The skill name, used only to build the corrected line --
                     UNLESS it is 'futon', 'izanagi' or 'izanami', each of
                     which carries its own grammar and additional domain
                     logic (see this file's header) and takes no --grammar.
                     kage-bunshin defaults to its published template; an
                     explicit --grammar remains supported.
  --grammar <t>      The template, written the way the skill documents it:
                       <name>            a slot
                       <name:a|b|c>      a slot with an enumerated value set
                       word(s) <slot>    the words introduce the slot, matched
                                         as the LAST whole-word occurrence
                       @<slot> #<slot>   a symbol separator, last occurrence
                       [ ... ]           an optional trailing clause
                       [word <text>]{first}  first case-sensitive whole-word
                                         anchor; trailing free text kept intact
                       [+]               an optional literal suffix on the
                                         slot just declared
                       <slot>{+}         a LIST slot: one or more values
                                         joined by the literal in the braces
                                         ('{+}', '{&}', '{ }'); every item of an
                                         enumerated list is checked, and an
                                         empty item is refused
                       <a:..>{+}|<b:..>[+]|<c>
                                         an ALTERNATION: one position, filled
                                         by the first alternative the value
                                         fits, in template order. A free
                                         alternative comes last and is taken
                                         only when no piece of the value is
                                         an enumerated value, so '@g4+model/gpt'
                                         is refused, never read as free text;
                                         '@c++' is free text. --json names the
                                         'alternative' that filled it and a
                                         list's 'items'
                     Every slot after the first needs a word or a symbol
                     in front of it: '<a> <b>', '<a> [<b>]' and '<a> {x} <b>'
                     are refused at exit 2 (zheref/nen#419) -- such a slot
                     could never be told apart from the end of the one
                     before it, and was silently dropped at ok:true.
  --line <text>      The invocation to parse. MAY BE EMPTY only when every
                     clause, including its introducing literal, is optional:
                     '[at <gate>]' accepts an empty line, but the leading 'at' in
                     'at [<gate>]' is required (only its value is optional). Missing required
                     literals refuse at exit 2 with a corrected line. A line that
                     supplies a later clause may omit an unbracketed leading one
                     when nothing is required: 'on [<lane>] against [<base>]'
                     parses 'against main' with <lane> absent. A bracketed word
                     introducer with no value refuses, naming the slot:
                     '<src> [to <target>]' + 'x to' is corrected to 'x'; a bare
                     'at' against 'at [<gate>]' still parses. Word literals
                     match whole whitespace-delimited tokens: 'backlog-loop' does
                     not supply the literal 'backlog'. Symbol separators retain
                     their declared adjacency rules.

The echo names every clause the template declares, filled or not: a supplied
slot as '<name>: <value>', one nobody filled as '<name>: (clause absent)', and
a literal-only clause the line carried as '[<literal>]: present'.

Exit 0 when the line parses, 2 when it does not -- a refusal is a usage error,
and a deterministic corrected line is printed on stderr where one exists.
Ambiguous or incomplete structured repairs have corrected:null and no heading.

futon:
  Parses the futon invocation grammar and resolves its repo token against
  --repo's nen/repos.json registry. '+' means this severity band OR
  HIGHER; a bare severity is that band alone; any other token is a label,
  matched exactly. The 'then' clause starts at the FIRST whole-word 'then'
  after the '@': 'tag' / 'tag+fanout' are terminals, kebab skill tokens
  joined by '+' (each optionally plugin-prefixed and '@<target>'-suffixed)
  are a skill chain, anything else is prose kept
  verbatim -- skill and prose are classified, never authorized, here.
  An optional '--idle' (HR-5), the first or last token before 'then',
  marks an idle batch: reported as 'idle: yes' / --json 'idle: true',
  never acted on here; after 'then' it is refused with the line moved.
  An optional '--dry-run' (#520) follows the same rules beside it, in
  either order: reported as 'dry-run: yes' / --json 'dryRun: true', never
  acted on here; after 'then' or typed twice it is refused at exit 2. Any
  other flag-shaped word in the scope (a near miss such as '--dryrun', an
  unknown '--option', a flag left inside the selector) is refused, never
  read into the label: quote the label to keep such a word. A leading flag
  is its own argv word: a quoted line that begins with '--' is refused by
  the argv reader as an unknown option. Anything after '--' is refused.
  A tag terminal is refused unless
  the resolved repo IS the one you are standing in (or --self names it) --
  a consumer's release is a different job than the registry owner's.
  Exits 2 on an unparseable or unresolvable invocation, with a corrected
  line where one can be offered.

izanagi:
  Parses the MUTATING loop's grammar. 'up to <N>' is REQUIRED, never
  defaulted -- an invocation without it is refused, with a corrected line.

izanami:
  Parses the READ-ONLY loop's grammar (no cap; izanami needs none) and
  classifies the task command(s) against izanami's own allow/refuse table.
  Exits 1 when any command classifies as mutating or unknown -- 'refuse
  the WHOLE run, not the offending step'.`;

export const parseCommand: Command = {
  name: "parse",
  summary: "Parse a skill invocation against its published grammar (or futon/izanagi/izanami's own).",
  usage: USAGE,
  flags: { values: ["grammar", "line", "self"], booleans: ["idle", "dry-run"] },
  run(context: CommandContext): number {
    const skill = context.args.positionals[1];
    if (context.args.booleans.has("idle") && skill !== "futon") {
      throw new VerbUsageError("--idle belongs to 'parse futon' alone: it is a flag of futon's grammar (HR-5).");
    }
    if (context.args.booleans.has("dry-run") && skill !== "futon") {
      throw new VerbUsageError("--dry-run belongs to 'parse futon' alone: it is a flag of futon's grammar (zheref/nen#520), never a preview of 'parse', which writes nothing.");
    }
    if (skill === undefined) {
      throw new VerbUsageError(
        "'parse' needs the skill whose grammar is being applied, e.g. 'parse my-skill --grammar ... --line ...' (or 'parse futon|izanagi|izanami ...').",
      );
    }

    if (SKILL_GRAMMARS.has(skill)) {
      // These three take the REST of positionals[2..] (space- or
      // newline-joined) as their own invocation string, not --line -- exactly
      // as they did before this merge (verbs/4-remainders' own parse/verb.ts).
      const rest = context.args.positionals.slice(2);
      // `--idle` and `--dry-run` typed as their own argv words reach here as
      // boolean flags, not as text; each is put back in front of the scope,
      // where the grammar reads it, so a quoted line and an unquoted one parse
      // the same. Each argv copy is put back, so a flag typed twice -- as two
      // words, or once as a word and once in the line -- is refused as given
      // twice rather than collapsed into one.
      if (skill === "futon") {
        // Text after a bare `--` is never part of the line: dropping it would
        // lose a typed `--dry-run` and read the run as live (Feitan F2 on
        // zheref/nen#562), so it is refused by name.
        if (context.args.passthrough.length > 0) {
          throw new VerbUsageError(
            `'parse futon' takes nothing after '--' (got '${plainLine(context.args.passthrough.join(" "))}'): type the line, and any '--idle' or '--dry-run', before it.`,
          );
        }
        const words = (["idle", "dry-run"] as const).flatMap((flag): string[] =>
          context.args.booleans.has(flag) ? new Array<string>(context.args.booleanCounts?.get(flag) ?? 1).fill(`--${flag} `) : [],
        );
        return futon(context, `${words.join("")}${rest.join(" ")}`);
      }
      if (skill === "izanagi") return izanagi(context, rest.join(" "));
      return izanami(context, rest.join("\n"));
    }

    if (skill === "kage-bunshin") {
      if (context.args.values["line"] !== undefined && context.args.positionals.length > 2) throw new VerbUsageError("parse kage-bunshin takes --line OR a positional invocation, never both.");
      if (context.args.passthrough.length > 0) throw new VerbUsageError("parse kage-bunshin takes nothing after '--'; include the complete invocation in --line or one quoted positional string.");
    }

    const template = context.args.values["grammar"] ?? (skill === "kage-bunshin" ? KAGE_BUNSHIN_GRAMMAR : requireValue(
      context.args,
      "grammar",
      "This skill needs a --grammar template from the skill that publishes it.",
    ));
    const line = context.args.values["line"] ?? (skill === "kage-bunshin" ? context.args.positionals.slice(2).join(" ") : undefined);
    if (line === undefined) {
      throw new VerbUsageError("--line is required. It is the invocation to parse.");
    }

    // A REFUSED TEMPLATE IS A USAGE ERROR (2), not a failure (1): `--grammar`
    // is caller-typed input, and a template the engine cannot split
    // unambiguously is refused loudly (zheref/nen#30) with the rewrite in the
    // message -- the same contract a refused --line already has.
    // Typed explicitly: an unannotated `let` here would be an evolving `any`,
    // and the whole point of the parseTemplate/parseInvocation seam is that a
    // template's shape stays checked between the two calls.
    let grammar: Grammar;
    try {
      grammar = parseTemplate(template);
    } catch (error) {
      if (error instanceof GrammarError) throw new VerbUsageError(error.message);
      throw error;
    }
    const result = parseInvocation(skill, grammar, line);

    if (context.json) {
      context.io.out(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 2;
    }

    if (result.ok) {
      // THE ECHO. Every skill that carries this grammar also carries the rule
      // that the parse is restated before anything happens, because the whole
      // failure mode is a split nobody noticed.
      emit(context.io, false, result, result.echo);
      return 0;
    }

    for (const problem of result.problems) context.io.err(`nen parse: ${problem}`);
    if (result.corrected !== null) {
      context.io.err("");
      context.io.err("Corrected line:");
      context.io.err(`  ${result.corrected}`);
    }
    return 2;
  },
};

function izanagi(context: CommandContext, raw: string): number {
  if (raw.trim() === "") {
    throw new VerbUsageError("parse izanagi takes the invocation string, e.g. 'retry the build until it is green up to 3'.");
  }
  const parsed = parseIzanagiInvocation(raw);
  if (!parsed.ok) {
    if (context.json) {
      context.io.out(JSON.stringify({ ok: false, error: parsed.error }, null, 2));
      return 2;
    }
    context.io.err(`nen: ${parsed.error.message}`);
    if (parsed.error.correctedLine !== null) context.io.err(`  try: ${parsed.error.correctedLine}`);
    return 2;
  }
  if (context.json) {
    context.io.out(JSON.stringify(parsed.value, null, 2));
    return 0;
  }
  context.io.out(`task: ${parsed.value.task}`);
  context.io.out(`until: ${parsed.value.condition}`);
  context.io.out(`cap: ${parsed.value.cap}`);
  return 0;
}

function izanami(context: CommandContext, raw: string): number {
  if (raw.trim() === "") {
    throw new VerbUsageError("parse izanami takes the invocation string, e.g. 'gh pr checks 42 until it is green'.");
  }
  const parsed = parseIzanamiInvocation(raw);
  if (!parsed.ok) {
    context.io.err(`nen: ${parsed.error.message}`);
    return 2;
  }
  const classified = classifyInvocation(parsed.value);
  if (context.json) {
    context.io.out(JSON.stringify(classified, null, 2));
    return classified.ok ? 0 : 1;
  }
  context.io.out(`until: ${classified.condition}`);
  for (const entry of classified.commands) {
    context.io.out(`  [${entry.classification.classification}] ${entry.command}`);
  }
  if (!classified.ok) {
    context.io.err(
      "nen: at least one command does not classify as read-only -- the WHOLE run is refused. Use 'nen parse izanagi <task> until <condition> up to <N>' for a loop that must act.",
    );
    return 1;
  }
  return 0;
}

function futon(context: CommandContext, raw: string): number {
  if (raw.trim() === "") {
    throw new VerbUsageError("parse futon takes the invocation string as its argument, e.g. 'BC@high+ then tag'.");
  }
  const parsed = parseFutonInvocation(raw);
  if (!parsed.ok) {
    if (context.json) {
      context.io.out(JSON.stringify({ ok: false, error: parsed.error }, null, 2));
      return 2;
    }
    // The message and the corrected line echo caller text; the terminal gets
    // it with control bytes stripped (plainLine), --json keeps the bytes
    // escaped (Feitan F4 on zheref/nen#562).
    context.io.err(`nen: ${plainLine(parsed.error.message)}`);
    if (parsed.error.correctedLine !== null) {
      context.io.err(`  try: ${plainLine(parsed.error.correctedLine)}`);
    }
    return 2;
  }

  // This verb's usage line lists --repo unbracketed, so omitting it is refused
  // by name at exit 2 rather than silently defaulting to the call site's cwd
  // (zheref/nen#28) -- and BEFORE the try below, so the refusal goes out with
  // runFamily's standard usage-error trailer rather than this catch's bare one.
  const repoFlag = requireRepoFlag(
    context,
    "It is the checkout whose nen/repos.json the invocation's repo token resolves against.",
  );
  let root: string;
  try {
    root = assertRepoRoot({ repoFlag });
  } catch (error) {
    context.io.err(`nen: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const registry = loadRepoRegistry(root);
  const currentSlug = context.args.values["self"] ?? targetFromRemote(context.seams, root).slug;

  let resolved;
  try {
    resolved = resolveFutonRepo(registry, parsed.value.repoToken, currentSlug);
  } catch (error) {
    if (error instanceof FutonResolveError) {
      context.io.err(`nen: ${plainLine(error.message)}`);
      return 2;
    }
    throw error;
  }

  if (parsed.value.terminal !== null && !resolved.isSelf) {
    context.io.err(plainLine(
      `nen: 'then ${parsed.value.terminal}' is refused against '${resolved.slug}' -- the terminal is that repository's own release machinery, and it is not the one you are standing in (${currentSlug}). Try the corrected build-only line:`,
    ));
    context.io.err(plainLine(`  try: ${parsed.value.repoToken ?? resolved.slug}@${formatFutonSelector(parsed.value)}`));
    return 2;
  }

  // ── advance-go gate (maintainer's ruling, 2026-09-26): "make the three
  // things that are still judged by reading rather than by a nen command be
  // deterministic". A `then` clause naming a SKILL CHAIN is annotated,
  // step by step, against --repo's nen/workflow.json `futon.advanceGo` --
  // skill name -> the repo kinds it may advance-go against. A skill this
  // map does not name is left UNANNOTATED (no `gate` field at all), exactly
  // as ../review/scopes.ts raises a scope only for a path a declared
  // pattern claims. THE KIND IS ../repo/classify.ts's OWN VERDICT, derivable
  // only when the resolved repo IS the checkout `--repo` names (its origin
  // remote matches) -- otherwise `unknown`, and `unknown` FAILS CLOSED: an
  // unclassifiable target is never treated as allowed. A REFUSED STEP DOES
  // NOT FAIL THE PARSE -- exit stays 0, and the refusal is reported inline
  // (`gate.allowed: false`, plus a `refused: <skill> (<reason>)` line in the
  // plain rendering) so the calling skill can act on it without nen ever
  // deciding whether the chain may proceed.
  const then = parsed.value.then;
  // DECLARED-VS-DEFAULT (maintainer's ruling, 2026-09-28): a repository that
  // states NO 'futon.advanceGo' at all (the key, or the whole workflow file,
  // is absent -- loadWorkflow's default already answers that with an empty
  // record) never gets "no gate" -- it gets DEFAULT_ADVANCE_GO, the built-in
  // floor for the three skills that carry side effects outside the checkout.
  // A repository that declares ANY entry of its own has made a real decision
  // about which skills it gates, and that decision REPLACES the default
  // wholesale rather than merging with it -- so the switch is on the whole
  // map being empty, not on any one skill's absence from it.
  const declaredAdvanceGo = loadWorkflow(root).workflow.futon.advanceGo;
  const advanceGoDeclared = Object.keys(declaredAdvanceGo).length > 0;
  const advanceGo = advanceGoDeclared ? declaredAdvanceGo : DEFAULT_ADVANCE_GO;
  const gateSource: "declared" | "default" = advanceGoDeclared ? "declared" : "default";
  const gatedThen =
    then !== null && then.kind === "skills"
      ? {
          kind: "skills" as const,
          steps: then.steps.map((step): FutonStep & { readonly gate?: { readonly allowed: boolean; readonly kind: string; readonly reason: string; readonly source: "declared" | "default" } } => {
            // Strip ANY namespace prefix, not just 'plugin:' -- a step like
            // 'hatsu:mugetsu' names the same skill as 'mugetsu' and must be
            // looked up under the same key parseFutonPolicy normalizes to,
            // or the gate fails open for every namespace but one.
            const bareSkill = step.skill.replace(/^[a-z0-9][a-z0-9-]*:/i, "");
            const allowedKinds = advanceGo[bareSkill];
            if (allowedKinds === undefined) return step;
            const classification = classifyRepo({ seams: context.seams, root, target: resolved.slug });
            const kind = classification.kind;
            const allowed = kind !== "unknown" && (allowedKinds as readonly string[]).includes(kind);
            const reason =
              kind === "unknown"
                ? `${resolved.slug}'s repo kind is unknown (its contract is not this checkout's, or declares none) -- an unclassifiable target is never treated as allowed`
                : allowed
                  ? `'${kind}' is an allowed repo kind for '${bareSkill}'`
                  : `'${kind}' is not an allowed repo kind for '${bareSkill}' (allowed: ${allowedKinds.join(", ")})`;
            return { ...step, gate: { allowed, kind, reason, source: gateSource } };
          }),
        }
      : then;

  const result = {
    repo: resolved.slug,
    code: resolved.code,
    isSelf: resolved.isSelf,
    band: parsed.value.band,
    label: parsed.value.label,
    terminal: parsed.value.terminal,
    then: gatedThen,
    idle: parsed.value.idle,
    dryRun: parsed.value.dryRun,
  };
  if (context.json) {
    context.io.out(JSON.stringify(result, null, 2));
    return 0;
  }
  context.io.out(plainLine(`repo: ${result.repo}${result.code === null ? "" : ` (${result.code})`}`));
  if (result.band !== null) {
    context.io.out(`band: ${result.band.severity}${result.band.plus ? "+" : ""} -> ${result.band.severities.join(", ")}`);
  } else {
    context.io.out(`label: ${plainLine(result.label ?? "")} (exact match, no expansion)`);
  }
  if (result.idle) context.io.out("idle: yes (--idle: an idle batch under the repository's typed idle profile, HR-5)");
  if (result.dryRun) context.io.out("dry-run: yes (--dry-run: the calling skill decides what a dry futon run does)");
  const renderedThen = result.then;
  if (renderedThen === null) context.io.out("terminal: (none -- build-only)");
  else if (renderedThen.kind === "terminal") context.io.out(`terminal: ${renderedThen.terminal}`);
  else if (renderedThen.kind === "skills") {
    const chain = renderedThen.steps.map((step): string => (step.target === null ? step.skill : `${step.skill}@${step.target}`)).join(" -> ");
    context.io.out(`then: skills ${plainLine(chain)} (existence and authority are the caller's to check)`);
    for (const step of renderedThen.steps) {
      if (step.gate === undefined) continue;
      context.io.out(
        step.gate.allowed
          ? plainLine(`  gate: ${step.skill} allowed (${step.gate.reason}) [${step.gate.source}]`)
          : plainLine(`  refused: ${step.skill} (${step.gate.reason}) [${step.gate.source}]`),
      );
    }
  }
  else context.io.out(`then: prose "${plainLine((renderedThen as { readonly text: string }).text)}" (verbatim; the caller decides what it may run)`);
  return 0;
}
