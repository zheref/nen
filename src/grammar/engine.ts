// src/grammar/engine.ts -- the shared invocation-grammar engine.
//
// WHY IT EXISTS. Seven bankai-core skills carry the SAME grammar rules, written
// out separately in each, and the audit's finding was that they are "a grammar,
// specified verbatim in each skill" and re-improvised every run. The rules
// themselves are four sentences, and every one of them is a bug someone hit:
//
//   1. THE SEPARATOR IS THE LAST WHOLE-WORD OCCURRENCE, matched
//      case-insensitively. izanami §1 states the reason exactly: "a task
//      description containing the word 'until' in prose is a real thing someone
//      types, so match the LAST occurrence... A wrong split silently watches for
//      the wrong condition." futon §1 says the same of `then`: "an issue title
//      containing the word cannot be mistaken for one."
//
//   2. ECHO THE PARSE BACK BEFORE ACTING. izanagi §1: "Echo the full parse
//      before the first iteration -- task, condition, cap -- and take ONE
//      confirmation... it must show exactly what will happen N times."
//
//   3. AN UNPARSEABLE INVOCATION IS REFUSED WITH THE CORRECTED LINE READY TO
//      PASTE, never run as "the closest valid reading to see" (futon §1,
//      izanagi §1). The corrected line is the product, not the error message:
//      a refusal a caller cannot act on costs a round trip.
//
//   4. RESOLVE OR REFUSE, NEVER GUESS. An enumerated slot given a value outside
//      its set is an error that lists the set.
//
// THE GRAMMAR IS WRITTEN THE WAY THE SKILLS WRITE IT. A template here is the
// same line those documents already publish -- `<repo>@<gate> [every <mode>]` --
// so the specification and the parser cannot drift apart. That is the ONE design
// decision in this file worth defending: the alternative, a hand-built clause
// list per skill, would mean the documented grammar and the implemented grammar
// are two artefacts, and the whole finding was that duplicated grammars diverge.
//
// PER-SKILL GRAMMARS ARE NOT HERE. This ships the engine and the template
// language; registering the futon/izanagi/izanami templates is zheref/nen#4's,
// deliberately, so that a skill's grammar arrives with the verb that uses it.
//
// SLOTS ARE PARSED RIGHT TO LEFT. A template's clauses appear in the order they
// are typed, so the RIGHTMOST separator is resolved first against the whole
// line and each earlier one against what is left. Left-to-right would let an
// earlier slot swallow a later separator -- exactly the "wrong split" rule 1 is
// about, reintroduced by the traversal order. Literal-only optional clauses
// (`[then sweep]`) take part in the SAME right-to-left resolution: they are what
// stops an earlier slot's capture, so dropping them (as this engine did before
// zheref/nen#30) let the first slot swallow the caller's clause verbatim and
// report the swallow as a successful parse.
//
// A TEMPLATE THE ENGINE CANNOT PARSE UNAMBIGUOUSLY IS REFUSED, LOUDLY, AT
// parseTemplate TIME (zheref/nen#30). The alternative -- accepting the template
// and mis-splitting the line -- is the silent-`ok:true` failure mode that issue
// documents, and a silent mis-parse is strictly worse than a refusal that names
// the unsupported shape and the rewrite that avoids it.

/**
 * One way a slot may be filled (zheref/nen#410). A slot written
 * `<gate:G1|G2>{+}|<severity:high|low>[+]|<label>` has three; a plain `<repo>`
 * has exactly one, itself. Tried in template order, see `resolveSlot`.
 */
export interface Alternative {
  readonly name: string;
  readonly values: readonly string[];
  /** A literal suffix this alternative may carry once, e.g. `[+]`. */
  readonly suffix: string | null;
  /** `{+}` / `{&}`: ONE OR MORE values joined by this literal, each checked. */
  readonly joiner: string | null;
}

export interface Slot {
  /** An explicitly first-anchored trailing free-text clause. */
  readonly firstAnchored?: boolean;
  /** A hyphen introducer separated from the preceding slot in the template. */
  readonly separatorRequiresSpace?: boolean;
  /**
   * The position's name: its one alternative's name, or every alternative's
   * name joined by '|' (`gate|severity|label`) when the template alternates.
   */
  readonly name: string;
  /** Allowed values, case-insensitively, when the template enumerates them. */
  readonly values: readonly string[];
  /** The separator that introduces this slot, or null for an unintroduced leading slot. */
  readonly separator: string | null;
  /** `word` separators match on a whole-word boundary; `symbol` ones do not. */
  readonly separatorKind: "word" | "symbol" | null;
  /**
   * True when the separator itself sits inside `[ ... ]` (`[@<gate>]`), so a
   * line may omit separator and slot together -- but a WORD separator present
   * with no value after it refuses (amended #366). False for a separator
   * written OUTSIDE the brackets (`onto [<target-branch>]`): the leading
   * literal refuses an empty line, and may be omitted only when nothing in the
   * grammar is required and a later clause supplies the line (#170, #366).
   */
  readonly separatorOptional: boolean;
  readonly optional: boolean;
  /** A literal suffix the slot may carry, e.g. futon's `[+]`. */
  readonly suffix: string | null;
  /** The list joiner of a `{+}`/`{&}` slot, or null. */
  readonly joiner: string | null;
  /** Every way to fill this position, in template order; length 1 unless it alternates. */
  readonly alternatives: readonly Alternative[];
}

/**
 * A `[ ... ]` clause holding literal words and no slot at all, e.g. futon's
 * `[then sweep]`. It captures nothing; its whole meaning is whether the line
 * carries it. It exists as its own kind (zheref/nen#30) because it also bounds
 * the slot to its left -- without it the leading slot has nothing to stop at.
 */
export interface OptionalClause {
  /** The literal words, exactly as the template writes them inside `[ ... ]`. */
  readonly literal: string;
  /** How many slots are declared to its left; fixes its place in the right-to-left resolution. */
  readonly slotsBefore: number;
}

export interface Grammar {
  /** The template exactly as written. */
  readonly template: string;
  readonly slots: readonly Slot[];
  readonly clauses: readonly OptionalClause[];
}

export class GrammarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrammarError";
  }
}

// --- the template language ---------------------------------------------------
//
//   <name>              a free slot
//   <name:a|b|c>        an enumerated slot; the values are matched case-insensitively
//   <a|b|c>             the same, named after its first value
//   word(s) <slot>      the words are the separator that introduces the slot
//   @ or # before <slot>  a SYMBOL separator: no whitespace or word boundary needed
//   [ ... ]             an optional trailing clause -- a separator plus its slot
//                       (`[@<gate>]`, `[every <mode>]`), a slot behind a literal
//                       written outside the brackets (`onto [<target-branch>]`),
//                       or literal words alone (`[then sweep]`). An empty
//                       invocation requires the leading literal itself to
//                       be bracketed; optional values do not make it optional.
//                       A bracketed word introducer present with no value
//                       (`[to <target>]` + 'x to') refuses.
//   [+]                 an optional literal suffix on the slot just declared,
//                       recognised by its bracket group holding NOTHING ELSE
//   <slot>{+}           a LIST slot (zheref/nen#410): one or more values joined
//                       by the literal inside the braces ('+', '&', ...). An
//                       enumerated list checks EVERY item; an empty item (a
//                       trailing or doubled joiner) is refused
//   <a:..>|<b:..>[+]|<c>
//                       an ALTERNATION: one position, filled by the first
//                       alternative the value fits, in template order. A free
//                       alternative (no value set) may only come LAST, and it
//                       is taken only when NO piece of the value is a value of
//                       an enumerated alternative -- so a token that mixes
//                       them is refused, never read as free text. It is the
//                       generic form of futon's '<severity>[+]|<label>'

const TOKEN = /<([^<>]+)>|\[|\]|\{ \}|\{[^{}\s<>[\]|]+\}|\||[^\s<>[\]{}|]+/g;

/**
 * A literal word waiting for the slot it will introduce, TAGGED WITH THE BRACKET
 * DEPTH IT WAS TYPED AT. The depth is what tells `onto [<target-branch>]` (the
 * literal is required, only the slot is optional) apart from `[then sweep]`
 * (the literal IS the optional clause) when a `]` closes -- zheref/nen#30.
 */
interface PendingWord {
  readonly word: string;
  readonly depth: number;
}

export function parseTemplate(template: string): Grammar {
  const slots: Slot[] = [];
  const clauses: OptionalClause[] = [];
  let pendingWords: PendingWord[] = [];
  let pendingSymbol: { readonly symbol: string; readonly depth: number; readonly requiresSpace: boolean } | null = null;
  let depth = 0;
  // `|` seen after a slot: the NEXT slot is another way to fill that position
  // (zheref/nen#410), not a new position.
  let alternationPending = false;
  const amendLast = (change: Partial<Alternative>): void => {
    const last = slots[slots.length - 1];
    if (last === undefined) return;
    const alternatives = last.alternatives.map((alternative, index): Alternative =>
      index === last.alternatives.length - 1 ? { ...alternative, ...change } : alternative,
    );
    const first = alternatives[0] as Alternative;
    slots[slots.length - 1] = { ...last, alternatives, suffix: first.suffix, joiner: first.joiner };
  };

  TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN.exec(template)) !== null) {
    const raw = match[0];
    if (raw === "[") {
      depth += 1;
      continue;
    }
    if (raw === "]") {
      if (depth === 0) throw new GrammarError(`template '${template}' closes a '[' that was never opened`);
      if (alternationPending) {
        throw new GrammarError(`template '${template}' is refused: a '|' alternation ends at ']' with no <slot> after it. Put the alternative's <slot> after the '|', or drop it.`);
      }
      if (pendingSymbol !== null && pendingSymbol.depth >= depth) {
        // `[@]`-shapes reach the suffix rule below; this is `[x @<eof-of-group>`:
        // a symbol that introduces nothing. Refuse the TEMPLATE rather than
        // guess which neighbour the symbol belonged to.
        throw new GrammarError(
          `template '${template}' is refused: its '[ ... ]' clause ends with the separator '${pendingSymbol.symbol}' introducing no <slot>. Put a <slot> after the separator, or drop it.`,
        );
      }
      // Words still pending when their bracket group closes are a LITERAL-ONLY
      // optional clause, e.g. `[then sweep]`. Before zheref/nen#30 they were
      // silently dropped, which left the leading slot nothing to stop its
      // capture at -- `<repo> [then sweep]` + 'BC then sweep' reported
      // repo='BC then sweep', ok:true. Words from OUTSIDE this group (a lower
      // depth) are someone else's separator and stay pending.
      const inside = pendingWords.filter((pending): boolean => pending.depth >= depth);
      if (inside.length > 0) {
        const literal = inside.map((pending): string => pending.word).join(" ");
        if (slots.length === 0) {
          throw new GrammarError(
            `template '${template}' is refused: the literal clause '[${literal}]' appears before any <slot>, and a clause with nothing to its left bounds nothing. Declare a <slot> first, or drop the brackets.`,
          );
        }
        clauses.push({ literal, slotsBefore: slots.length });
        pendingWords = pendingWords.filter((pending): boolean => pending.depth < depth);
      }
      depth -= 1;
      continue;
    }

    const inner = match[1];
    if (inner === undefined && raw === "|") {
      const last = slots[slots.length - 1];
      if (last === undefined || pendingWords.length > 0 || pendingSymbol !== null || alternationPending) {
        throw new GrammarError(
          `template '${template}' is refused: '|' alternates one <slot> with the next, and here it follows no <slot>. Write '<a:..>|<b>' -- the alternation joins two slots directly.`,
        );
      }
      alternationPending = true;
      continue;
    }
    if (raw === "{first}" && template.slice(0, match.index).trimEnd().endsWith("]")) {
      const last = slots[slots.length - 1];
      if (depth !== 0 || last === undefined || !last.optional || !last.separatorOptional || last.separatorKind !== "word" || last.values.length > 0 || last.joiner !== null || last.suffix !== null || last.alternatives.length !== 1 || clauses.some((clause) => clause.slotsBefore >= slots.length) || template.slice(TOKEN.lastIndex).trim() !== "") {
        throw new GrammarError("{first} requires a final optional word-introduced free-text clause: '[literal <text>]{first}'");
      }
      slots[slots.length - 1] = { ...last, firstAnchored: true };
      continue;
    }
    if (inner === undefined && raw.startsWith("{") && raw.endsWith("}")) {
      const last = slots[slots.length - 1];
      const joiner = raw.slice(1, -1);
      const alternative = last?.alternatives[last.alternatives.length - 1];
      if (alternative === undefined || pendingWords.length > 0 || pendingSymbol !== null || alternationPending) {
        throw new GrammarError(
          `template '${template}' is refused: '${raw}' makes the <slot> just declared a list, and here it follows no <slot>. Write '<name>${raw}' with nothing between.`,
        );
      }
      if (alternative.joiner !== null || alternative.suffix !== null) {
        throw new GrammarError(
          `template '${template}' is refused: <${alternative.name}> already carries ${alternative.joiner !== null ? `the list joiner '{${alternative.joiner}}'` : `the suffix '[${alternative.suffix}]'`}, and a slot takes one or the other, once. A list whose last item may carry a suffix cannot be split unambiguously.`,
        );
      }
      amendLast({ joiner });
      continue;
    }
    if (inner === undefined) {
      // A literal.
      if (/^[^\p{L}\p{N}]+$/u.test(raw)) {
        // `[+]` -- an optional literal suffix on the slot just declared -- is
        // recognised by its bracket group holding NOTHING ELSE: the next thing
        // after the literal must be the closing ']'. Requiring that lookahead is
        // zheref/nen#30's fix. The old test ("bracketed and non-alphanumeric")
        // also matched the '@' of `[@<gate>]`, consumed it as a suffix on the
        // PREVIOUS slot, and left <gate> with no separator at all -- which is
        // exactly how the whole line ended up inside the first slot.
        const closesImmediately = depth > 0 && /^\s*\]/.test(template.slice(TOKEN.lastIndex));
        if (closesImmediately && slots.length > 0 && pendingWords.length === 0 && pendingSymbol === null && !alternationPending) {
          const last = slots[slots.length - 1];
          const alternative = last?.alternatives[last.alternatives.length - 1];
          if (alternative !== undefined && alternative.joiner !== null) {
            throw new GrammarError(
              `template '${template}' is refused: <${alternative.name}> is a '{${alternative.joiner}}' list, and a list whose last item may carry the suffix '[${raw}]' cannot be split unambiguously. Give the slot one or the other.`,
            );
          }
          amendLast({ suffix: raw });
          continue;
        }
        // A symbol like `@` or `#` glued to the next slot arrives as its own
        // token because TOKEN stops at `<`.
        pendingSymbol = { symbol: raw, depth, requiresSpace: /^-+$/.test(raw) && /\s/.test(template[match.index - 1] ?? "") };
        continue;
      }
      pendingWords.push({ word: raw, depth });
      continue;
    }

    // A slot.
    const colon = inner.indexOf(":");
    const name = colon === -1 ? inner.split("|")[0]?.trim() ?? inner : inner.slice(0, colon).trim();
    const valueSource = colon === -1 ? (inner.includes("|") ? inner : "") : inner.slice(colon + 1);
    const values = valueSource
      .split("|")
      .map((value): string => value.trim())
      .filter((value): boolean => value !== "");

    if (alternationPending) {
      // ANOTHER WAY TO FILL THE POSITION JUST DECLARED (zheref/nen#410). It
      // shares that slot's separator and brackets, so nothing may introduce it.
      if (pendingWords.length > 0 || pendingSymbol !== null) {
        throw new GrammarError(
          `template '${template}' is refused: the alternative <${name}> is introduced by its own separator, but an alternative shares the separator of the slot it alternates with. Write '<a>|<${name}>' with nothing between.`,
        );
      }
      const last = slots[slots.length - 1] as Slot;
      slots[slots.length - 1] = {
        ...last,
        alternatives: [...last.alternatives, { name, values, suffix: null, joiner: null }],
      };
      alternationPending = false;
      continue;
    }

    if (pendingSymbol !== null && pendingWords.length > 0) {
      throw new GrammarError(
        `template '${template}' is refused: words and a symbol both introduce <${name}>; one would discard the other. Use one introducer per slot, e.g. '${pendingWords.map((pending): string => pending.word).join(" ")} [<${name}>]' or '[${pendingSymbol.symbol}<${name}>]'.`,
      );
    }

    if (pendingSymbol === null && new Set(pendingWords.map((pending): number => pending.depth)).size > 1) {
      // `foo [bar <slot>]`: are the introducing words 'foo bar' (with 'bar'
      // omissible) or is 'foo' required and 'bar <slot>' the optional part?
      // The engine cannot know, and a guess is a mis-parse -- refuse the
      // template with the rewrite that resolves it (zheref/nen#30).
      throw new GrammarError(
        `template '${template}' is refused: the words introducing <${name}> cross a '[' boundary, so the engine cannot tell which of them the line may omit. Keep a slot's introducing words on ONE side of the bracket, e.g. 'foo [bar <${name}>]' -> 'foo bar [<${name}>]' or '[foo bar <${name}>]'.`,
      );
    }

    const separator =
      pendingSymbol?.symbol ?? (pendingWords.length > 0 ? pendingWords.map((pending): string => pending.word).join(" ") : null);
    const separatorDepth = pendingSymbol !== null ? pendingSymbol.depth : pendingWords[0]?.depth ?? null;
    // A bracketed slot is optional -- INCLUDING a leading one, so long as a
    // literal anchors it (`onto [<target-branch>]`: 'onto' alone is a valid
    // line, zheref/nen#30). A leading slot that is bracketed AND unintroduced
    // (`[<repo>]...`) is refused instead: an omitted value and a mistyped one
    // would read identically, and every skill that omits its subject resolves
    // it from the working directory, not from an optional slot
    // (see ../repo/resolve.ts).
    const optional = depth > 0;
    if (slots.length > 0 && separator === null) {
      // A LATER SLOT WITH NOTHING INTRODUCING IT (zheref/nen#419). The slots
      // are resolved right to left by their separators, so one with none is
      // never captured, never checked and never reported missing: the slot
      // before it swallows the whole tail and the parse answers ok:true --
      // a required or enumerated <${name}> included. That is the silent
      // mis-parse this engine exists to refuse, so the TEMPLATE is refused.
      // '<a> {x} <b>' lands here too: '{x}' is <a>'s list joiner (#410),
      // never a separator.
      const previous = slots[slots.length - 1] as Slot;
      throw new GrammarError(
        `template '${template}' is refused: <${name}> follows <${previous.name}> with no separator -- no literal word and no symbol introduces it -- so it could never be told apart from the end of <${previous.name}> and would be silently dropped. Introduce it with a word or a symbol, e.g. '<${previous.name}> then <${name}>' or '<${previous.name}>@<${name}>'; to alternate the two, write '<${previous.name}>|<${name}>'.`,
      );
    }
    if (optional && slots.length === 0 && separator === null) {
      throw new GrammarError(
        `template '${template}' is refused: its leading slot <${name}> is bracketed but nothing introduces it, so an omitted value cannot be told apart from a mistyped one. Anchor it behind a literal ('word [<${name}>]') or drop the brackets.`,
      );
    }
    slots.push({
      name,
      values,
      separator,
      separatorKind: separator === null ? null : pendingSymbol !== null ? "symbol" : "word",
      ...(pendingSymbol?.requiresSpace === true ? { separatorRequiresSpace: true } : {}),
      separatorOptional: separatorDepth !== null && separatorDepth > 0,
      optional,
      suffix: null,
      joiner: null,
      alternatives: [{ name, values, suffix: null, joiner: null }],
    });
    pendingWords = [];
    pendingSymbol = null;
  }

  if (depth !== 0) throw new GrammarError(`template '${template}' has an unclosed '['`);
  if (alternationPending) {
    throw new GrammarError(`template '${template}' is refused: it ends with a '|' that alternates with nothing. Put the alternative's <slot> after it, or drop it.`);
  }
  if (slots.length === 0) throw new GrammarError(`template '${template}' declares no <slot>`);
  return { template, slots: slots.map((slot): Slot => checkAlternation(template, slot)), clauses };
}

/**
 * An alternation the engine could not resolve UNAMBIGUOUSLY is refused at
 * template time, on the file header's rule: a free alternative only LAST (a
 * free one earlier would take every value), with no suffix (a free value
 * already keeps its trailing characters), and no value in two enumerations.
 */
function checkAlternation(template: string, slot: Slot): Slot {
  if (slot.alternatives.length === 1) return slot;
  const names = slot.alternatives.map((alternative): string => alternative.name);
  if (new Set(names).size !== names.length) {
    throw new GrammarError(`template '${template}' is refused: the alternation <${names.join("|")}> names one alternative twice, so the echo could not say which one a value filled.`);
  }
  slot.alternatives.forEach((alternative, index): void => {
    if (alternative.values.length > 0) return;
    if (index !== slot.alternatives.length - 1) {
      throw new GrammarError(`template '${template}' is refused: the free alternative <${alternative.name}> takes any value, so every alternative after it could never be reached. Put it last.`);
    }
    if (alternative.suffix !== null) {
      throw new GrammarError(`template '${template}' is refused: the free alternative <${alternative.name}> keeps a value exactly as typed, trailing characters included, so a '[${alternative.suffix}]' suffix on it means nothing. Drop the suffix.`);
    }
  });
  const owner = new Map<string, string>();
  for (const alternative of slot.alternatives) {
    for (const value of alternative.values) {
      const key = value.toLowerCase();
      const previous = owner.get(key);
      if (previous !== undefined) {
        throw new GrammarError(`template '${template}' is refused: '${value}' is a value of both <${previous}> and <${alternative.name}>, so a line carrying it could fill either. Give each value to one alternative.`);
      }
      owner.set(key, alternative.name);
    }
  }
  return { ...slot, name: names.join("|") };
}

// --- the split ---------------------------------------------------------------

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The LAST whole-word occurrence of `phrase`, case-insensitively. Returns the
 * text before it and the text after it, or null when it does not occur.
 *
 * Internal whitespace in a multi-word phrase (`up to`) is matched flexibly, so a
 * caller who typed two spaces is not refused for a reason nobody would guess.
 */
export function splitLastWord(text: string, phrase: string): { head: string; tail: string } | null {
  const words = phrase.trim().split(/\s+/).map(escapeRegex);
  const pattern = new RegExp(`(?<!\\S)${words.join("\\s+")}(?=\\s|$)`, "gi");
  return lastSplit(text, pattern);
}

/** Marked clauses use futon's whitespace-delimited, case-sensitive anchor. */
function firstWordPattern(phrase: string, leading = false): RegExp {
  const words = phrase.trim().split(/\s+/).map(escapeRegex);
  return new RegExp(`${leading ? "^" : "(?<!\\S)"}${words.join("\\s+")}(?=\\s|$)`);
}

export function splitFirstWord(text: string, phrase: string): { head: string; tail: string } | null {
  const hit = firstWordPattern(phrase).exec(text);
  return hit === null ? null : { head: text.slice(0, hit.index), tail: text.slice(hit.index + hit[0].length) };
}

/** The LAST occurrence of a symbol separator. No word boundary: `@` and `#` have none. */
export function splitLastSymbol(text: string, symbol: string): { head: string; tail: string } | null {
  return lastSplit(text, new RegExp(escapeRegex(symbol), "g"));
}

function lastSplit(text: string, pattern: RegExp): { head: string; tail: string } | null {
  let found: RegExpExecArray | null = null;
  let match: RegExpExecArray | null;
  pattern.lastIndex = 0;
  while ((match = pattern.exec(text)) !== null) {
    found = match;
    if (match.index === pattern.lastIndex) pattern.lastIndex += 1;
  }
  if (found === null) return null;
  return {
    head: text.slice(0, found.index),
    tail: text.slice(found.index + found[0].length),
  };
}

/**
 * Strip `separator` from the FRONT of `text`, or return null when it is not
 * there. The leading slot's separator anchors at the start -- unlike every
 * later separator, which is the LAST occurrence -- because everything to its
 * left has, by construction, already been resolved away.
 */
function stripLeading(text: string, separator: string, kind: "word" | "symbol" | null, caseSensitive = false): string | null {
  if (kind === "symbol") {
    return text.startsWith(separator) ? text.slice(separator.length) : null;
  }
  const words = separator.trim().split(/\s+/).map(escapeRegex);
  const pattern = caseSensitive ? firstWordPattern(separator, true) : new RegExp(`^${words.join("\\s+")}(?=\\s|$)`, "i");
  const hit = pattern.exec(text);
  if (hit === null) return null;
  return text.slice(hit[0].length);
}

// --- the parse ---------------------------------------------------------------

export interface SlotValue {
  readonly name: string;
  readonly value: string;
  /** True when the template's `[+]` suffix was present on this slot. */
  readonly suffix: boolean;
  /**
   * Which alternative filled the slot -- present ONLY on a slot that
   * alternates (zheref/nen#410), so a plain slot's JSON is what it always was.
   */
  readonly alternative?: string;
  /** The items of a `{+}`/`{&}` list, normalised -- present only on a list. */
  readonly items?: readonly string[];
}

/** One literal-only `[ ... ]` clause and whether the line carried it. */
export interface ClauseValue {
  readonly literal: string;
  readonly present: boolean;
}

export interface ParseResult {
  readonly skill: string;
  readonly template: string;
  readonly line: string;
  readonly ok: boolean;
  readonly slots: readonly SlotValue[];
  /** Every literal-only clause the template declares, present or not. */
  readonly clauses: readonly ClauseValue[];
  /** Required slots the line did not supply. */
  readonly missing: readonly string[];
  /** One line per problem, in the order they were found. */
  readonly problems: readonly string[];
  /** A deterministic rewrite, or null when structured input has no unique complete repair. */
  readonly corrected: string | null;
  /** The echo: the parse restated, one clause per line. */
  readonly echo: readonly string[];
}

/**
 * Slots and literal clauses interleaved back into TEMPLATE order, so the
 * right-to-left resolution (and the corrected line, and the echo) walk one
 * sequence instead of two arrays whose relative order was lost.
 */
type TemplateEntry =
  | { readonly kind: "slot"; readonly index: number }
  | { readonly kind: "clause"; readonly index: number };

function templateOrder(grammar: Grammar): TemplateEntry[] {
  const entries: TemplateEntry[] = [];
  let clause = 0;
  for (let index = 0; index <= grammar.slots.length; index += 1) {
    while (clause < grammar.clauses.length && grammar.clauses[clause]?.slotsBefore === index) {
      entries.push({ kind: "clause", index: clause });
      clause += 1;
    }
    if (index < grammar.slots.length) entries.push({ kind: "slot", index });
  }
  return entries;
}

interface InvocationParse {
  readonly result: ParseResult;
  readonly values: ReadonlyMap<string, SlotValue>;
  readonly attempted: ReadonlySet<string>;
  readonly clausePresent: readonly boolean[];
  readonly structuredFailures: readonly { readonly slot: Slot; readonly text: string }[];
  /** A bracketed word introducer was present with no value (amended #366). */
  readonly dangling: boolean;
}

export function parseInvocation(skill: string, grammar: Grammar, line: string): ParseResult {
  const parsed = parseInvocationOnce(skill, grammar, line);
  const { result, structuredFailures, clausePresent } = parsed;
  const incomplete = grammar.slots.some((slot) =>
    !slot.optional && (slot.alternatives.length > 1 || slot.joiner !== null) &&
    !parsed.values.has(slot.name) && !structuredFailures.some((failure) => failure.slot === slot),
  );
  if (incomplete) return { ...result, corrected: null };
  // Legacy-only refusals keep their placeholders. Structured recovery must
  // account for every problem before it can offer a concrete whole line.
  if (structuredFailures.length === 0) {
    // A dangling-introducer correction drops the introducer; with a repeated
    // one ('src to to', 'a to b to') the dropped form can refuse again or move
    // a value between slots. Offer it only when it reparses to the same slots
    // and clauses this parse read -- the rule structured corrections follow.
    if (!parsed.dangling || result.corrected === null) return result;
    const reparsed = parseInvocationOnce(skill, grammar, result.corrected.slice(skill.length).trimStart()).result;
    const same = reparsed.ok && reparsed.slots.length === result.slots.length &&
      reparsed.slots.every((value, index) => sameSlotValue(value, result.slots[index]!)) &&
      reparsed.clauses.every((clause, index) => clause.present === result.clauses[index]?.present);
    return same ? result : { ...result, corrected: null };
  }
  if (result.problems.length !== structuredFailures.length) return { ...result, corrected: null };
  const correctionValues = new Map(parsed.values);
  const attempted = new Set(parsed.attempted);
  const additions = new Map<string, SlotValue>();
  for (const { slot, text } of structuredFailures) {
    const repair = repairStructured(slot, text, grammar.slots[grammar.slots.indexOf(slot) + 1]);
    if (repair === undefined) return { ...result, corrected: null };
    correctionValues.set(slot.name, repair.own);
    if (repair.following !== undefined) additions.set(repair.following.name, repair.following);
  }
  for (const [name, addition] of additions) {
    const existing = correctionValues.get(name);
    const items = [...addition.items!, ...(existing?.items ?? [])];
    const next = grammar.slots.find((slot) => slot.name === name)!;
    correctionValues.set(name, { ...addition, value: items.join(next.joiner!), items });
    attempted.add(name);
  }
  const corrected = correctedLine(skill, grammar, correctionValues, attempted, clausePresent);
  // The validation pass never generates repairs or calls this wrapper again.
  // A syntactically valid rewrite can still move a separator and silently
  // choose another alternative: compare the intended normalized meaning too.
  const roundTrip = parseInvocationOnce(skill, grammar, corrected.slice(skill.length).trimStart()).result;
  const expected = grammar.slots.flatMap((slot) => {
    const value = correctionValues.get(slot.name);
    return value === undefined ? [] : [value];
  });
  const preserved = roundTrip.ok && roundTrip.slots.length === expected.length &&
    roundTrip.slots.every((value, index) => sameSlotValue(value, expected[index]!)) &&
    roundTrip.clauses.length === result.clauses.length &&
    roundTrip.clauses.every((clause, index) => clause.literal === result.clauses[index]?.literal && clause.present === result.clauses[index]?.present);
  return { ...result, corrected: preserved ? corrected : null };
}

function sameSlotValue(actual: SlotValue, expected: SlotValue): boolean {
  const items = actual.items === undefined ? expected.items === undefined :
    expected.items !== undefined && actual.items.length === expected.items.length && actual.items.every((item, index) => item === expected.items?.[index]);
  return actual.name === expected.name && actual.value === expected.value && actual.suffix === expected.suffix &&
    actual.alternative === expected.alternative && items;
}

/**
 * A bracketed word introducer present with nothing after it (`[to <target>]`
 * + 'src to'): the caller started the clause and left it empty, so it refuses
 * rather than reading as absent (amended #366). An introducer written OUTSIDE
 * the brackets (`at [<gate>]`) is complete on its own, and symbol introducers
 * (`<repo>[@<gate>]` + 'hatsu@') keep their accepted empty segment.
 */
function danglingIntroducer(slot: Slot, value: string): boolean {
  return slot.separatorOptional && slot.separatorKind === "word" && value.trim() === "";
}

function danglingProblem(slot: Slot): string {
  return `<${slot.name}> is introduced by '${slot.separator ?? ""}' but the line gives it no value. Supply <${slot.name}> after '${slot.separator ?? ""}', or drop '${slot.separator ?? ""}' to omit the clause.`;
}

/** Parse only: no correction generation beyond legacy placeholders, no recovery. */
function parseInvocationOnce(skill: string, grammar: Grammar, line: string): InvocationParse {
  const found = new Map<string, SlotValue>();
  const missing: string[] = [];
  const problems: string[] = [];
  const clausePresent: boolean[] = grammar.clauses.map((): boolean => false);
  let dangling = false;
  // Brackets apply only to what they enclose: `at [<gate>]` requires `at` on
  // an EMPTY line, while `[at <gate>]` may be omitted altogether (NN#366). A
  // line that supplies a later clause may still omit an unbracketed leading
  // clause when nothing in the grammar is required (zheref/nen#170):
  // `on [<lane>] against [<base>]` + 'against main' parses with <lane> absent.
  const nothingRequired = grammar.slots.every((slot): boolean => slot.optional);
  const lineEmpty = line.trim() === "";

  // RIGHT TO LEFT (see the header). Each separator -- and each literal-only
  // clause, which is resolved exactly like a separator that captures nothing --
  // is resolved against what the entries to its right have not already taken.
  let remaining = line.trim();
  const first = grammar.slots[0];
  // The required leading word belongs to the first slot even when a later
  // optional clause repeats it. Reserve it before right-to-left splitting.
  const leadingTail = first !== undefined && first.separator !== null && first.separatorKind === "word" && !first.separatorOptional
    ? stripLeading(remaining, first.separator, first.separatorKind, first.firstAnchored === true)
    : null;
  if (leadingTail !== null) remaining = leadingTail.trim();
  const order = templateOrder(grammar);
  for (let at = order.length - 1; at >= 0; at -= 1) {
    const entry = order[at];
    if (entry === undefined) continue;

    if (entry.kind === "clause") {
      const clause = grammar.clauses[entry.index];
      if (clause === undefined) continue;
      const split = splitLastWord(remaining, clause.literal);
      if (split === null) continue; // literal clauses are optional by construction: absence parses
      if (split.tail.trim() !== "") {
        // The message asserts only that the tail is UNCONSUMABLE, not that the
        // grammar ends here: entries to the clause's right resolve first (the
        // right-to-left rule above), so text still standing after the literal
        // is text none of them accounted for -- but later optional entries may
        // well exist ('<repo> [then sweep] [every <mode>]'), and claiming "the
        // grammar defines nothing after it" would be flatly wrong there.
        problems.push(
          `'[${clause.literal}]' is a literal clause, but the line continues past it with '${split.tail.trim()}', which nothing later in the grammar consumes. Drop the trailing text, or move it before '${clause.literal}'.`,
        );
      }
      clausePresent[entry.index] = true;
      remaining = split.head;
      continue;
    }

    if (entry.index === 0) continue; // the leading slot takes what is left, below
    const slot = grammar.slots[entry.index];
    if (slot === undefined || slot.separator === null) continue;
    const split =
      slot.separatorKind === "symbol"
        ? slot.separatorRequiresSpace === true
          ? lastSplit(remaining, new RegExp(`(?<!\\S)${escapeRegex(slot.separator)}`, "g"))
          : splitLastSymbol(remaining, slot.separator)
        : slot.firstAnchored === true ? splitFirstWord(remaining, slot.separator) : splitLastWord(remaining, slot.separator);
    if (split === null) {
      if (!slot.optional) missing.push(slot.name);
      continue;
    }
    remaining = split.head;
    if (danglingIntroducer(slot, split.tail)) {
      problems.push(danglingProblem(slot));
      dangling = true;
      continue;
    }
    found.set(slot.name, { name: slot.name, value: split.tail.trim(), suffix: false });
  }

  // THE LEADING SLOT. Whatever the later entries left behind is its region --
  // which, before zheref/nen#30, included its own introducing literal, so
  // `onto [<target-branch>]` + 'onto' reported target-branch: onto. The literal
  // is stripped (or its absence ruled on) FIRST, so the separator can never be
  // read as the value.
  if (first !== undefined) {
    let text: string | null = remaining.trim();
    if (first.separator !== null && leadingTail === null) {
      const stripped = stripLeading(text, first.separator, first.separatorKind, first.firstAnchored === true);
      if (stripped !== null) {
        text = stripped.trim();
        if (danglingIntroducer(first, text)) {
          problems.push(danglingProblem(first));
          dangling = true;
          text = null;
        }
      } else if (first.optional && (first.separatorOptional || (nothingRequired && !lineEmpty && text === ""))) {
        // The whole clause is omissible: the template bracketed the separator
        // too (`[onto <slot>]`), or the separator sits outside the brackets
        // (`on [<lane>]`), nothing is required, and the later clauses consumed
        // a non-empty line. An empty line against an unbracketed leading
        // literal falls through to the refusal below (NN#366 AC-2).
        // Text that is neither the clause nor nothing belongs to no slot.
        if (text !== "") {
          problems.push(
            `the line must open with '${first.separator}' to supply <${first.name}>, or omit that clause entirely -- '${text}' is neither.`,
          );
        }
        text = null;
      } else {
        problems.push(
          `the line must open with the literal '${first.separator}' -- it is what introduces <${first.name}>${text === "" ? "" : `, and '${text}' does not carry it`}.`,
        );
        text = null;
      }
    }
    // An optional leading slot whose region is empty was simply omitted; a
    // required one records the empty capture so the pass below reports it.
    if (text !== null && (text !== "" || !first.optional)) {
      found.set(first.name, { name: first.name, value: text, suffix: false });
    }
  }

  // Suffixes and enumerations, in template order, so problems read in the order
  // the caller typed them.
  const slots: SlotValue[] = [];
  const structuredFailures: { slot: Slot; text: string }[] = [];
  for (const slot of grammar.slots) {
    const value = found.get(slot.name);
    if (value === undefined) continue;
    if (slot.alternatives.length > 1 || slot.joiner !== null) {
      const text = value.value.trim();
      if (text === "") {
        if (!slot.optional) missing.push(slot.name);
        continue;
      }
      const resolved = resolveSlot(slot, text);
      if (typeof resolved === "string") {
        problems.push(resolved);
        structuredFailures.push({ slot, text });
      }
      else slots.push(resolved);
      continue;
    }
    let text = value.value;
    let suffix = false;
    if (slot.suffix !== null && text.endsWith(slot.suffix)) {
      text = text.slice(0, text.length - slot.suffix.length).trim();
      suffix = true;
    }
    if (text === "" && !slot.optional) {
      missing.push(slot.name);
      continue;
    }
    if (text === "") continue;
    if (slot.values.length > 0) {
      const hit = slot.values.find((candidate): boolean => candidate.toLowerCase() === text.toLowerCase());
      if (hit === undefined) {
        problems.push(
          `<${slot.name}> is one of ${slot.values.join(" | ")} (case-insensitively), and '${text}' is none of them. It is resolved, never guessed at: the closest match is not the answer.`,
        );
        continue;
      }
      // NORMALIZED TO THE TEMPLATE'S OWN SPELLING. Every skill states the
      // grammar is case-insensitive; carrying the caller's casing forward would
      // make two identical invocations compare unequal downstream.
      text = hit;
    }
    slots.push({ name: slot.name, value: text, suffix });
  }

  for (const name of missing) {
    problems.push(`<${name}> is required and the line does not supply it.`);
  }

  const byName = new Map(slots.map((slot): [string, SlotValue] => [slot.name, slot]));
  // ATTEMPTED = the line supplied SOMETHING for the slot, valid or not. It is
  // what keeps a refused optional slot in the corrected line: a caller who
  // typed 'BC@G9' against `<repo>[@<gate:...>]` is corrected to
  // 'BC@<gate: ...>', not to a line that pretends they never typed a gate.
  const attempted = new Set<string>();
  for (const [name, value] of found) {
    if (value.value.trim() !== "") attempted.add(name);
  }
  const corrected = correctedLine(skill, grammar, byName, attempted, clausePresent);

  const clauses = grammar.clauses.map(
    (clause, index): ClauseValue => ({ literal: clause.literal, present: clausePresent[index] === true }),
  );
  const echo: string[] = [];
  for (const entry of templateOrder(grammar)) {
    if (entry.kind === "clause") {
      const clause = grammar.clauses[entry.index];
      if (clause !== undefined && clausePresent[entry.index] === true) echo.push(`[${clause.literal}]: present`);
      continue;
    }
    const slot = grammar.slots[entry.index];
    if (slot === undefined) continue;
    const value = byName.get(slot.name);
    if (value !== undefined) {
      echo.push(`${value.alternative ?? value.name}: ${value.value}${value.suffix ? ` (${slotSuffix(slot, value) ?? "+"})` : ""}`);
      continue;
    }
    // AN OPTIONAL SLOT NOBODY FILLED IS ECHOED AS ABSENT, rather than left out
    // (zheref/nen#170). The echo exists because "a split nobody noticed" is the
    // whole failure mode, and a slot that is simply MISSING from the echo is
    // indistinguishable from a template that never declared it -- which, on a
    // grammar whose only clause is optional, made the successful parse print
    // nothing at all. `slots[]` still carries only what was supplied; this line
    // is the report, not the data. A REQUIRED slot never reaches here with no
    // value: `missing` has already turned that into a problem, and an echo is
    // only ever printed for a parse that succeeded.
    if (slot.optional) echo.push(`${slot.name}: (clause absent)`);
  }

  return {
    result: {
      skill,
      template: grammar.template,
      line,
      ok: problems.length === 0,
      slots,
      clauses,
      missing,
      problems,
      corrected,
      echo,
    },
    values: byName,
    attempted,
    clausePresent,
    structuredFailures,
    dangling,
  };
}

// The corrected line: the template, with every slot that WAS understood filled
// in and every slot that was not left as its placeholder.
//
// IT KEEPS WHAT THE CALLER GOT RIGHT, deliberately. A refusal that hands back a
// blank template makes the caller retype the part that was already correct, and
// the part they retype is where the next typo goes.
function correctedLine(
  skill: string,
  grammar: Grammar,
  values: ReadonlyMap<string, SlotValue>,
  attempted: ReadonlySet<string>,
  clausePresent: readonly boolean[],
): string {
  let out = skill;
  for (const entry of templateOrder(grammar)) {
    if (entry.kind === "clause") {
      const clause = grammar.clauses[entry.index];
      if (clause !== undefined && clausePresent[entry.index] === true) out += ` ${clause.literal}`;
      continue;
    }
    const slot = grammar.slots[entry.index];
    if (slot === undefined) continue;
    const value = values.get(slot.name);
    if (value === undefined && slot.optional && !attempted.has(slot.name)) {
      // An untouched optional slot renders nothing -- EXCEPT its introducing
      // literal when the template writes that literal OUTSIDE the brackets
      // (`onto [<target-branch>]`): 'onto' alone is a complete valid line,
      // and a corrected line that dropped the literal would not be.
      if (slot.separator !== null && !slot.separatorOptional) {
        out += slot.separatorKind === "symbol" && !/^-+$/.test(slot.separator) ? slot.separator : ` ${slot.separator}`;
      }
      continue;
    }
    const suffixText = value === undefined ? null : slotSuffix(slot, value);
    const rendered =
      value === undefined
        ? placeholder(slot)
        : `${value.value}${value.suffix && suffixText !== null ? suffixText : ""}`;
    if (slot.separator === null) {
      out += ` ${rendered}`;
    } else if (slot.separatorKind === "symbol") {
      out += `${/^-+$/.test(slot.separator) ? " " : ""}${slot.separator}${rendered}`;
    } else {
      out += ` ${slot.separator} ${rendered}`;
    }
  }
  return out;
}

// --- lists and alternations (zheref/nen#410) ---------------------------------

/** The suffix literal of whichever alternative filled `value`. */
function slotSuffix(slot: Slot, value: SlotValue): string | null {
  if (value.alternative === undefined) return slot.suffix;
  return slot.alternatives.find((alternative): boolean => alternative.name === value.alternative)?.suffix ?? null;
}

/** The placeholder a corrected line shows for a slot nobody filled correctly. */
function placeholder(slot: Slot): string {
  return slot.alternatives
    .map((alternative): string => {
      const set = alternative.values.length > 0 ? `: ${alternative.values.join(" | ")}` : "";
      const tail = alternative.joiner !== null ? `{${alternative.joiner}}` : alternative.suffix !== null ? `[${alternative.suffix}]` : "";
      return `<${alternative.name}${set}>${tail}`;
    })
    .join("|");
}

function matchValue(alternative: Alternative, text: string): string | undefined {
  return alternative.values.find((candidate): boolean => candidate.toLowerCase() === text.toLowerCase());
}

function splitItems(text: string, joiner: string): string[] {
  return joiner === " " ? text.trim().split(/\s+/) : text.split(joiner);
}

function splitAll(text: string, separators: readonly string[]): string[] {
  let pieces = [text];
  for (const separator of separators) pieces = pieces.flatMap((piece): string[] => splitItems(piece, separator));
  return pieces;
}

interface StructuredRepair {
  readonly own: SlotValue;
  readonly following?: SlotValue;
}

/** Normalize a free list using its own joiner without changing alternatives. */
function repairFreeList(slot: Slot, text: string): SlotValue | undefined {
  const free = slot.alternatives.find((alternative) => alternative.values.length === 0);
  if (free === undefined || free.joiner === null) return undefined;
  const items = splitItems(text, free.joiner).map((item) => item.trim()).filter((item) => item !== "");
  if (items.length === 0) return undefined;
  const own = resolveSlot(slot, items.join(free.joiner));
  if (typeof own === "string" || (slot.alternatives.length > 1 && own.alternative !== free.name)) return undefined;
  return own;
}

/** Recover only concrete syntax using the caller's alternatives and separators.
 * Unknown enumerations and mixed alternatives remain unresolved. A free tail
 * can move only into an immediately following, independently declared free list. */
function repairStructured(slot: Slot, text: string, next: Slot | undefined): StructuredRepair | undefined {
  const resolved = (candidate: string): SlotValue | undefined => {
    const value = resolveSlot(slot, candidate);
    return typeof value === "string" ? undefined : value;
  };
  const enumerated = slot.alternatives.filter((alternative) => alternative.values.length > 0);
  const separators = [...new Set(enumerated.flatMap((alternative) => [alternative.joiner, alternative.suffix].filter((part): part is string => part !== null)))];
  const touched = enumerated.filter((alternative) => splitAll(text, separators).some((piece) => matchValue(alternative, piece.trim()) !== undefined));
  if (touched.length === 0) {
    const own = repairFreeList(slot, text);
    return own === undefined ? undefined : { own };
  }
  if (touched.length !== 1) return undefined;
  const alternative = touched[0]!;
  const separator = alternative.joiner ?? alternative.suffix;
  if (separator === null) return undefined;
  const parts = text.split(separator).map((item) => item.trim());
  const items = parts.filter((item) => item !== "");
  const isKnown = (item: string): boolean => matchValue(alternative, item) !== undefined;
  if (items.every(isKnown)) {
    if (alternative.joiner === null && items.length !== 1) {
      // A suffix enumeration is ordered highest-first by its template. A
      // band containing both values is the lower value with that suffix.
      if (parts.length !== 2 || items.length !== 2 || alternative.name !== "severity" || alternative.suffix !== "+" || text.endsWith(separator)) return undefined;
      const indices = items.map((item) => alternative.values.findIndex((value) => value.toLowerCase() === item.toLowerCase()));
      const own = resolved(`${alternative.values[Math.max(...indices)]}+`);
      return own === undefined ? undefined : { own };
    }
    const candidate = alternative.joiner === null ? `${items[0]}${text.endsWith(separator) ? separator : ""}` : items.join(separator);
    const own = resolved(candidate);
    return own === undefined ? undefined : { own };
  }
  const firstFree = parts.findIndex((item) => item !== "" && !isKnown(item));
  if (firstFree <= 0 || parts.slice(firstFree).some(isKnown)) return undefined;
  const prefix = parts.slice(0, firstFree).filter((item) => item !== "");
  if (prefix.length === 0 || (alternative.joiner === null && firstFree !== 1)) return undefined;
  if (next === undefined || next.separator === null || next.separatorKind !== "symbol" || next.alternatives.length !== 1 || next.values.length !== 0 || next.joiner === null) return undefined;
  const following = repairFreeList(next, parts.slice(firstFree).join(separator));
  const own = resolved(prefix.join(separator));
  return own === undefined || following === undefined ? undefined : { own, following };
}

/**
 * Fill a list or alternating slot, or return the problem that refuses it.
 *
 * THE ORDER IS THE TEMPLATE'S. Each ENUMERATED alternative is tried in turn: a
 * list fits when every item is one of its values; a single value fits when it
 * is one of them, with its suffix at most once. Only when none fits is the
 * FREE alternative considered -- and only when no piece of the value (split at
 * every enumerated joiner and suffix) is an enumerated value. That last rule is
 * what keeps 'g4+model/gpt' from reading as one free label: a value that
 * plainly MEANT an enumerated alternative and got it wrong is refused with the
 * reason, never re-read as free text (the engine's rule 4: never guess).
 * 'c++' has no enumerated piece, so it IS free text, kept as typed.
 */
function resolveSlot(slot: Slot, text: string): SlotValue | string {
  const alternates = slot.alternatives.length > 1;
  const tag = (alternative: Alternative): { alternative?: string } => (alternates ? { alternative: alternative.name } : {});
  const enumerated = slot.alternatives.filter((alternative): boolean => alternative.values.length > 0);

  for (const alternative of enumerated) {
    if (alternative.joiner !== null) {
      const items = splitItems(text, alternative.joiner).map((item): string => item.trim());
      const hits = items.map((item): string | undefined => matchValue(alternative, item));
      if (hits.every((hit): boolean => hit !== undefined)) {
        const normalised = hits as string[];
        return { name: slot.name, value: normalised.join(alternative.joiner), suffix: false, ...tag(alternative), items: normalised };
      }
      continue;
    }
    let candidate = text;
    let suffix = false;
    if (alternative.suffix !== null && candidate.endsWith(alternative.suffix)) {
      candidate = candidate.slice(0, candidate.length - alternative.suffix.length).trim();
      suffix = true;
    }
    const hit = matchValue(alternative, candidate);
    if (hit !== undefined) return { name: slot.name, value: hit, suffix, ...tag(alternative) };
  }

  // Nothing enumerated fits. Which enumerated alternatives does the value TOUCH?
  const separators = [
    ...new Set(
      enumerated.flatMap((alternative): string[] =>
        [alternative.joiner, alternative.suffix].filter((part): part is string => part !== null),
      ),
    ),
  ];
  const pieces = splitAll(text, separators).map((piece): string => piece.trim());
  const touched = enumerated.filter((alternative): boolean =>
    pieces.some((piece): boolean => matchValue(alternative, piece) !== undefined),
  );
  const free = slot.alternatives.find((alternative): boolean => alternative.values.length === 0);

  if (touched.length === 0 && free !== undefined) {
    if (free.joiner === null) return { name: slot.name, value: text, suffix: false, ...tag(free) };
    const items = splitItems(text, free.joiner).map((item): string => item.trim());
    if (items.some((item): boolean => item === "")) {
      return `<${free.name}> is one or more values joined by '${free.joiner}', and '${text}' has an empty item (a leading, trailing or doubled '${free.joiner}').`;
    }
    return { name: slot.name, value: items.join(free.joiner), suffix: false, ...tag(free), items };
  }

  if (touched.length > 1) {
    return `'${text}' mixes ${touched.map((alternative): string => `<${alternative.name}>`).join(" and ")} values in one token. Give one or the other: <${slot.name}> takes exactly one of its alternatives.`;
  }
  const alternative = touched[0] ?? enumerated[0];
  /* c8 ignore next -- an all-free slot is a plain slot and never reaches here */
  if (alternative === undefined) return `'${text}' fills no alternative of <${slot.name}>.`;
  const setText = `${alternative.values.join(" | ")} (case-insensitively)`;
  if (alternative.joiner !== null) {
    const items = splitItems(text, alternative.joiner).map((item): string => item.trim());
    if (items.some((item): boolean => item === "")) {
      return `<${alternative.name}> is one or more of ${setText} joined by '${alternative.joiner}', and '${text}' has an empty item (a leading, trailing or doubled '${alternative.joiner}').`;
    }
    const wrong = items.filter((item): boolean => matchValue(alternative, item) === undefined);
    return `<${alternative.name}> is one or more of ${setText} joined by '${alternative.joiner}', and ${wrong.map((item): string => `'${item}'`).join(", ")} ${wrong.length === 1 ? "is" : "are"} none of them. It is resolved, never guessed at: the closest match is not the answer.`;
  }
  if (alternative.suffix !== null) {
    return `<${alternative.name}> is ONE of ${setText}, optionally followed by one '${alternative.suffix}', and '${text}' is not that.`;
  }
  return `<${alternative.name}> is one of ${setText}, and '${text}' is none of them. It is resolved, never guessed at: the closest match is not the answer.`;
}
