import { describe, expect, it } from "vitest";
import { parseInvocation, parseTemplate, splitLastSymbol, splitLastWord } from "./engine.js";

describe("splitLastWord", () => {
  it("splits at the LAST whole-word occurrence, case-insensitively", () => {
    expect(splitLastWord("do the thing until it works until noon", "until")).toEqual({
      head: "do the thing until it works ",
      tail: " noon",
    });
  });

  it("does not split inside a word", () => {
    expect(splitLastWord("cauliflower", "flow")).toBeNull();
  });

  it("returns null when the phrase does not occur", () => {
    expect(splitLastWord("nothing here", "until")).toBeNull();
  });
});

describe("splitLastSymbol", () => {
  it("splits at the last occurrence with no word boundary needed", () => {
    expect(splitLastSymbol("a@b@c", "@")).toEqual({ head: "a@b", tail: "c" });
  });
});

describe("parseTemplate", () => {
  it("parses a leading slot plus word-separated and enumerated slots", () => {
    const grammar = parseTemplate("<repo> then <mode:build|watch>");
    expect(grammar.slots.map((s): string => s.name)).toEqual(["repo", "mode"]);
    expect(grammar.slots[1]?.separator).toBe("then");
    expect(grammar.slots[1]?.values).toEqual(["build", "watch"]);
  });

  it("parses an optional trailing clause and a [+] suffix", () => {
    const grammar = parseTemplate("<repo>@<gate> [every <mode>[+]]");
    const mode = grammar.slots.find((s): boolean => s.name === "mode");
    expect(mode?.optional).toBe(true);
    expect(mode?.suffix).toBe("+");
  });

  it("refuses a template with no slot", () => {
    expect(() => parseTemplate("no slots here")).toThrow();
  });

  it("refuses an unbalanced bracket", () => {
    expect(() => parseTemplate("<a> [unclosed")).toThrow();
    expect(() => parseTemplate("<a> unopened]")).toThrow();
  });
});

describe("parseInvocation", () => {
  const grammar = parseTemplate("<repo>@<gate:G1|G2|G3> [every <mode:turn|state-change|once>]");

  it("parses right to left and normalizes enumerated values to the template's spelling", () => {
    const result = parseInvocation("myskill", grammar, "bc@g2 every TURN");
    expect(result.ok).toBe(true);
    expect(result.slots).toEqual([
      { name: "repo", value: "bc", suffix: false },
      { name: "gate", value: "G2", suffix: false },
      { name: "mode", value: "turn", suffix: false },
    ]);
  });

  it("echoes the parse, one clause per line -- including the optional ones nobody filled", () => {
    // zheref/nen#170: a slot simply MISSING from the echo cannot be told apart
    // from a template that never declared it.
    const result = parseInvocation("myskill", grammar, "bc@g2");
    expect(result.echo).toEqual(["repo: bc", "gate: G2", "mode: (clause absent)"]);
  });

  it("refuses an unparseable enumerated value and lists the valid set", () => {
    const result = parseInvocation("myskill", grammar, "bc@g9");
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/G1 \| G2 \| G3/);
  });

  it("hands back a corrected line that keeps what the caller got right", () => {
    const result = parseInvocation("myskill", grammar, "bc@g9");
    // 'bc' was understood and is kept; only the failed <gate> slot is re-prompted.
    expect(result.corrected).toContain("bc@");
    expect(result.corrected).toContain("<gate: G1 | G2 | G3>");
  });

  it("reports a missing required slot", () => {
    const result = parseInvocation("myskill", grammar, "");
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("gate");
  });

  it("a task title containing the separator word is not mistaken for the separator", () => {
    // "until" in prose must not be mistaken for a real 'until' separator --
    // here the analogous case is 'every' appearing inside the repo slot text
    // BEFORE the real trailing 'every' clause; the LAST occurrence wins.
    const g = parseTemplate("<task> until <condition>");
    const result = parseInvocation("s", g, "ship the widget until launch until the tests pass");
    expect(result.slots.find((s): boolean => s.name === "condition")?.value).toBe("the tests pass");
    expect(result.slots.find((s): boolean => s.name === "task")?.value).toBe("ship the widget until launch");
  });
});

// zheref/nen#30: with only one slot ahead of a `[ ... ]` clause, the engine
// swallowed the whole line into that slot and reported ok:true. Every shape the
// issue names is pinned here so the collapse cannot come back quietly.
describe("parseInvocation -- single-slot templates with a bracketed clause (zheref/nen#30)", () => {
  const slot = (result: ReturnType<typeof parseInvocation>, name: string): string | undefined =>
    result.slots.find((s): boolean => s.name === name)?.value;

  describe("<repo>[@<gate:...>] -- a bracketed symbol-separated enumerated slot", () => {
    const grammar = parseTemplate("<repo>[@<gate:G1|G1-M|G2|G3|G4|G5|all>]");

    it("template parse: the '@' is <gate>'s separator, never a [+]-style suffix on <repo>", () => {
      expect(grammar.slots[0]?.suffix).toBeNull();
      expect(grammar.slots[1]?.separator).toBe("@");
      expect(grammar.slots[1]?.separatorKind).toBe("symbol");
      expect(grammar.slots[1]?.optional).toBe(true);
    });

    it("splits 'BC@G4' into repo=BC, gate=G4", () => {
      const result = parseInvocation("backlog-state", grammar, "BC@G4");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC");
      expect(slot(result, "gate")).toBe("G4");
    });

    it("parses a bare 'BC' with the optional gate simply absent", () => {
      const result = parseInvocation("backlog-state", grammar, "BC");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC");
      expect(slot(result, "gate")).toBeUndefined();
      expect(result.missing).toEqual([]);
    });

    it("REFUSES 'BC@G9' on the enumeration -- never swallows it into <repo>", () => {
      const result = parseInvocation("backlog-state", grammar, "BC@G9");
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(/G1 \| G1-M \| G2 \| G3 \| G4 \| G5 \| all/);
      expect(slot(result, "repo")).toBe("BC");
      // The corrected line keeps the repo AND re-prompts the gate the caller
      // attempted, rather than pretending they never typed one.
      expect(result.corrected).toContain("BC@<gate:");
    });
  });

  describe("<repo>[@<gate>] -- the same shape, unconstrained", () => {
    const grammar = parseTemplate("<repo>[@<gate>]");

    it("splits 'BC@G4' into repo=BC, gate=G4", () => {
      const result = parseInvocation("backlog-state", grammar, "BC@G4");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC");
      expect(slot(result, "gate")).toBe("G4");
    });

    it("parses a bare 'BC' with the gate absent", () => {
      const result = parseInvocation("backlog-state", grammar, "BC");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC");
      expect(slot(result, "gate")).toBeUndefined();
    });
  });

  describe("kazaana's typed --idle -- the same flag, carried as a literal clause (zheref/nen#491 AC-3)", () => {
    const grammar = parseTemplate("<repo> [on <line:claude|gpt|gemini|grok|composer>] [--idle]");

    it("reads --idle after the optional line clause and with it absent", () => {
      for (const [line, repo] of [["hatsu on claude --idle", "hatsu"], ["hatsu --idle", "hatsu"]] as const) {
        const result = parseInvocation("kazaana", grammar, line);
        expect(result.ok, line).toBe(true);
        expect(slot(result, "repo"), line).toBe(repo);
        expect(result.clauses, line).toEqual([{ literal: "--idle", present: true }]);
      }
    });

    it("reports the flag absent on a line without it", () => {
      const result = parseInvocation("kazaana", grammar, "hatsu on gpt");
      expect(result.ok).toBe(true);
      expect(result.clauses).toEqual([{ literal: "--idle", present: false }]);
    });
  });

  describe("<repo> [then sweep] -- a literal-only optional clause", () => {
    const grammar = parseTemplate("<repo> [then sweep]");

    it("template parse: the clause is recorded, not dropped", () => {
      expect(grammar.clauses).toEqual([{ literal: "then sweep", slotsBefore: 1 }]);
    });

    it("recognises the clause and stops <repo>'s capture before it", () => {
      const result = parseInvocation("futon", grammar, "BC then sweep");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC");
      expect(result.clauses).toEqual([{ literal: "then sweep", present: true }]);
      expect(result.echo).toContain("[then sweep]: present");
      expect(result.corrected).toBe("futon BC then sweep");
    });

    it("parses a bare 'BC' with the clause absent", () => {
      const result = parseInvocation("futon", grammar, "BC");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC");
      expect(result.clauses).toEqual([{ literal: "then sweep", present: false }]);
    });

    it("matches the clause on whole words: 'then sweeper' is repo prose, not the clause", () => {
      const result = parseInvocation("futon", grammar, "BC then sweeper");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC then sweeper");
      expect(result.clauses[0]?.present).toBe(false);
    });

    it("matches the LAST occurrence, so the clause's words in prose stay in <repo>", () => {
      const result = parseInvocation("futon", grammar, "BC then sweep then sweep");
      expect(result.ok).toBe(true);
      expect(slot(result, "repo")).toBe("BC then sweep");
      expect(result.clauses[0]?.present).toBe(true);
    });

    it("refuses trailing text after the clause instead of swallowing it", () => {
      const result = parseInvocation("futon", grammar, "BC then sweep twice");
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(/nothing later in the grammar consumes/);
    });

    it("the refusal does not claim the grammar ends at the clause when it does not", () => {
      // '<repo> [then sweep] [every <mode>]' DOES define an entry after the
      // literal clause. The old wording ("the grammar defines nothing after
      // it") was flatly wrong here; the refusal itself stays right -- 'nightly'
      // is not consumable because no 'every' introduces it.
      const multi = parseTemplate("<repo> [then sweep] [every <mode>]");
      const result = parseInvocation("futon", multi, "BC then sweep nightly");
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(/nothing later in the grammar consumes/);
      expect(result.problems[0]).not.toMatch(/defines nothing after it/);
      // The same template with the later clause actually used parses cleanly.
      const used = parseInvocation("futon", multi, "BC then sweep every nightly");
      expect(used.ok).toBe(true);
      expect(slot(used, "mode")).toBe("nightly");
    });
  });

  describe("onto [<target-branch>] -- a required literal introducing an optional leading slot", () => {
    const grammar = parseTemplate("onto [<target-branch>]");

    it("a bare 'onto' leaves <target-branch> ABSENT -- the literal is never the value", () => {
      const result = parseInvocation("tensho", grammar, "onto");
      expect(result.ok).toBe(true);
      expect(result.slots).toEqual([]);
      expect(result.missing).toEqual([]);
      // 'onto' alone is a complete valid line, and the corrected line keeps it.
      expect(result.corrected).toBe("tensho onto");
    });

    it("captures the value after the literal", () => {
      const result = parseInvocation("tensho", grammar, "onto main");
      expect(result.ok).toBe(true);
      expect(slot(result, "target-branch")).toBe("main");
    });

    it("refuses a line that does not open with the literal", () => {
      const result = parseInvocation("tensho", grammar, "main");
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(/must open with the literal 'onto'/);
      expect(result.corrected).toBe("tensho onto");
    });

    it("requires the unbracketed introducing literal on an empty line", () => {
      const empty = parseInvocation("tensho", grammar, "");
      expect(empty.ok).toBe(false);
      expect(empty.slots).toEqual([]);
      expect(empty.problems.join(" ")).toContain("literal 'onto'");
      expect(empty.corrected).toBe("tensho onto");
      expect(parseInvocation("tensho", grammar, "onto").ok).toBe(true);
    });
  });

  describe("an empty line, against a grammar that requires something (zheref/nen#170)", () => {
    it("still refuses, naming the required slot", () => {
      const grammar = parseTemplate("<repo>[@<gate:G1|G2>]");
      const result = parseInvocation("backlog-state", grammar, "");
      expect(result.ok).toBe(false);
      expect(result.problems.join(" ")).toMatch(/<repo> is required and the line does not supply it/);
      expect(result.corrected).toBe("backlog-state <repo>");
    });

    it("refuses one required slot even when every OTHER clause is optional", () => {
      const grammar = parseTemplate("at [<gate:G2|G4>] until <condition>");
      const result = parseInvocation("jutaisho", grammar, "");
      expect(result.ok).toBe(false);
      expect(result.problems.join(" ")).toMatch(/<condition> is required/);
    });
  });

  describe("templates the engine cannot split unambiguously are refused LOUDLY", () => {
    it("refuses a bracketed leading slot that nothing introduces", () => {
      // An omitted value and a mistyped one would read identically; the refusal
      // names the anchored rewrite.
      expect(() => parseTemplate("[<repo>]")).toThrow(/nothing introduces it/);
      expect(() => parseTemplate("[<repo>]@<gate>")).toThrow(/nothing introduces it/);
    });

    it("refuses a literal clause that appears before any slot", () => {
      expect(() => parseTemplate("[then sweep] <repo>")).toThrow(/before any <slot>/);
    });

    it("refuses introducing words that cross a '[' boundary", () => {
      expect(() => parseTemplate("<repo> foo [bar <mode>]")).toThrow(/cross a '\[' boundary/);
    });

    it("refuses a bracketed clause ending in a separator that introduces nothing", () => {
      expect(() => parseTemplate("<repo> [x @]")).toThrow(/introducing no <slot>/);
    });
  });

  describe("[word <slot>] -- the separator itself inside the brackets", () => {
    const grammar = parseTemplate("[onto <target-branch>]");

    it("an empty line parses with the whole clause absent", () => {
      const result = parseInvocation("tensho", grammar, "");
      expect(result.ok).toBe(true);
      expect(result.slots).toEqual([]);
    });

    it("a line carrying the clause supplies the slot", () => {
      const result = parseInvocation("tensho", grammar, "onto main");
      expect(result.ok).toBe(true);
      expect(slot(result, "target-branch")).toBe("main");
    });

    it("a line that is neither the clause nor empty is refused", () => {
      const result = parseInvocation("tensho", grammar, "main");
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(/omit that clause entirely/);
    });

    it("the introducer alone refuses, naming the slot, and the corrected line drops it (amended #366)", () => {
      const result = parseInvocation("tensho", grammar, "onto");
      expect(result.ok).toBe(false);
      expect(result.problems).toEqual([expect.stringContaining("<target-branch> is introduced by 'onto'")]);
      expect(result.corrected).toBe("tensho");
      expect(parseInvocation("tensho", grammar, "").ok).toBe(true);
    });
  });

  describe("an unbracketed leading clause beside later optional clauses (#170, #366)", () => {
    const grammar = parseTemplate("on [<lane>] against [<base>]");

    it("may be omitted when a later clause supplies the line", () => {
      const result = parseInvocation("hatsu", grammar, "against origin/main");
      expect(result.ok).toBe(true);
      expect(result.slots).toEqual([{ name: "base", value: "origin/main", suffix: false }]);
      expect(result.echo).toEqual(["lane: (clause absent)", "base: origin/main"]);
    });

    it("still refuses an empty line, offering the leading literal", () => {
      const result = parseInvocation("hatsu", grammar, " ");
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(/must open with the literal 'on'/);
    });

    it("refuses leftover text that is not the leading clause", () => {
      expect(parseInvocation("hatsu", grammar, "main against origin/main").ok).toBe(false);
    });
  });

  it("the fix does not regress the two-slot template the issue shows working", () => {
    const grammar = parseTemplate("<repo>@<gate:G1|G1-M|G2|G3|G4|G5|all>");
    const result = parseInvocation("backlog-state", grammar, "BC@G4");
    expect(result.ok).toBe(true);
    expect(result.slots).toEqual([
      { name: "repo", value: "BC", suffix: false },
      { name: "gate", value: "G4", suffix: false },
    ]);
  });

  it("the [+] suffix is still a suffix: its bracket group holds nothing else", () => {
    const grammar = parseTemplate("<repo>@<severity>[+] [then <terminal>]");
    expect(grammar.slots[1]?.suffix).toBe("+");
    const result = parseInvocation("futon", grammar, "BC@high+ then tag");
    expect(result.ok).toBe(true);
    expect(result.slots).toEqual([
      { name: "repo", value: "BC", suffix: false },
      { name: "severity", value: "high", suffix: true },
      { name: "terminal", value: "tag", suffix: false },
    ]);
  });
});

describe("parseTemplate -- a later slot with no separator (zheref/nen#419)", () => {
  it("refuses '<a> <b>', '<a> <b:x|y>', '<a> {x} <b>' and '<a> [<b>]', naming the rewrite", () => {
    for (const template of ["<a> <b>", "<a> <b:x|y>", "<a> {x} <b>", "<a> [<b>]"]) {
      expect(() => parseTemplate(template)).toThrow(/<b> follows <a> with no separator/);
      expect(() => parseTemplate(template)).toThrow(/'<a> then <b>' or '<a>@<b>'/);
    }
  });

  it("leaves '<a>', '<a>@<b>', '<a> then <b>', '<a>{+}' and '<a:x|y>|<b>' unchanged", () => {
    expect(parseTemplate("<a>").slots.map((s): string => s.name)).toEqual(["a"]);
    expect(parseInvocation("s", parseTemplate("<a>@<b>"), "p@q").slots.map((s) => [s.name, s.value])).toEqual([["a", "p"], ["b", "q"]]);
    expect(parseInvocation("s", parseTemplate("<a> then <b>"), "p then q").slots.map((s) => [s.name, s.value])).toEqual([["a", "p"], ["b", "q"]]);
    expect(parseTemplate("<a>{+}").slots[0]?.joiner).toBe("+");
    expect(parseTemplate("<a:x|y>|<b>").slots).toHaveLength(1);
  });
});


describe("NN#366 word separators are complete tokens", () => {
  it.each(["before-until after", "before until-after", "before until_after", "before until/after", "before éuntil after", "before untilé after"])("does not split %s", (line) => {
    expect(splitLastWord(line, "until")).toBeNull();
  });
  it("keeps case-insensitive last occurrence and flexible whitespace", () => {
    expect(splitLastWord("a UNTIL b until\tc", "until")).toEqual({ head: "a UNTIL b ", tail: "\tc" });
    expect(splitLastWord("a UP\tTO c", "up to")).toEqual({ head: "a ", tail: " c" });
  });
});
