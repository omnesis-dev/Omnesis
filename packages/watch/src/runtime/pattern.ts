// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Regular expressions for lexical recall, on a matcher whose cost is linear in
 * the text it reads.
 *
 * A watch's pattern is written by a model, or by an agent asking for a watch,
 * and it runs against every document a watch's filter admits — mail anyone can
 * send, pages anyone can publish. JavaScript's own `RegExp` backtracks, so a
 * pattern such as `(\w+\s?)+$` against a crafted paragraph can hold a thread
 * for minutes. This module never hands a watch pattern to `RegExp`. It parses a
 * deliberately small dialect itself and runs it as an automaton: one pass over
 * the text, each character costing at most the size of the compiled pattern.
 *
 * Three bounds make that cost a constant an operator can reason about:
 *
 * - a pattern is at most {@link MAX_PATTERN_LENGTH} characters;
 * - its compiled size — every position a character can be matched at, with a
 *   counted repetition `{n,m}` counting `m` times — is at most
 *   {@link MAX_PATTERN_SIZE};
 * - at most {@link MAX_PATTERN_TEXT} characters of any one text are read.
 *
 * The dialect is JavaScript's for everything it accepts, with two deliberate
 * differences: matching always ignores case, as literal terms do, and `\w` and
 * `\b` treat a letter or digit of any script as a word character, so `\bcafé\b`
 * means what it says. What it refuses is what a linear automaton cannot do or a
 * document makes meaningless: backreferences, lookaround, and the `^`/`$`
 * anchors (a document is not a line).
 *
 * Re2 is in the gateway's dependency tree, and is not used here for two
 * measured reasons. Its WebAssembly heap is a fixed 16 MiB shared by every
 * matcher on a thread, and one counted repetition of a Unicode class
 * (`\p{L}{100}`) exhausts it at compile time, which aborts the module for the
 * whole thread — including the URL canonicalizers that share it. And its cost
 * grows with counted repetition (`.{1000}x` reads 256 KiB in about a second),
 * so it would need the same size budget anyway. This package also imports
 * nothing from the gateway.
 */

/** The longest pattern a watch may carry. */
export const MAX_PATTERN_LENGTH = 200;

/**
 * The largest compiled pattern: the number of character positions it holds once
 * counted repetitions are written out. Each character of text costs at most this
 * many steps, so it is the constant in the matcher's linear bound.
 */
export const MAX_PATTERN_SIZE = 100;

/** How many characters of one text a pattern reads. The rest is not searched. */
export const MAX_PATTERN_TEXT = 1_000_000;

/** The most patterns one lexical arm may hold. */
export const MAX_PATTERNS_PER_ARM = 10;

export type PatternProblemCode =
  "REGEX_INVALID" | "REGEX_UNSUPPORTED" | "REGEX_TOO_COMPLEX" | "REGEX_MATCHES_EMPTY";

/** Why a pattern was refused, in words a compiler model can act on. */
export interface PatternProblem {
  readonly code: PatternProblemCode;
  readonly message: string;
}

export type PatternCompilation =
  | { readonly ok: true; readonly pattern: WatchPattern }
  | { readonly ok: false; readonly problem: PatternProblem };

// ---------------------------------------------------------------------------
// Characters
// ---------------------------------------------------------------------------

type CodePointTest = (cp: number) => boolean;

const WORD = /^[\p{L}\p{N}\p{M}_]$/u;
const SPACE = /^\s$/u;
const LINE_TERMINATORS = new Set([0x0a, 0x0d, 0x2028, 0x2029]);

function isWordCodePoint(cp: number): boolean {
  if (cp < 0) return false;
  if (cp < 0x80) {
    return (
      (cp >= 0x30 && cp <= 0x39) ||
      (cp >= 0x41 && cp <= 0x5a) ||
      (cp >= 0x61 && cp <= 0x7a) ||
      cp === 0x5f
    );
  }
  return WORD.test(String.fromCodePoint(cp));
}

const isDigit: CodePointTest = (cp) => cp >= 0x30 && cp <= 0x39;
const isSpace: CodePointTest = (cp) => SPACE.test(String.fromCodePoint(cp));

/** The case variants a case-insensitive comparison treats as one character. */
function caseVariants(cp: number): number[] {
  const char = String.fromCodePoint(cp);
  const variants = [cp];
  for (const other of [char.toLowerCase(), char.toUpperCase()]) {
    // A variant that is several characters (ß → SS) is not a one-character
    // equivalent, and a one-character match cannot use it.
    const points = Array.from(other);
    if (points.length !== 1) continue;
    const point = points[0]!.codePointAt(0)!;
    if (!variants.includes(point)) variants.push(point);
  }
  return variants;
}

function foldCase(cp: number): number {
  const lower = Array.from(String.fromCodePoint(cp).toLowerCase());
  return lower.length === 1 ? lower[0]!.codePointAt(0)! : cp;
}

// ---------------------------------------------------------------------------
// Syntax
// ---------------------------------------------------------------------------

type Node =
  | { readonly kind: "char"; readonly test: CodePointTest }
  | { readonly kind: "seq"; readonly items: readonly Node[] }
  | { readonly kind: "alt"; readonly options: readonly Node[] }
  | {
      readonly kind: "repeat";
      readonly node: Node;
      readonly min: number;
      readonly max: number | null;
    }
  | { readonly kind: "boundary"; readonly word: boolean };

class PatternError extends Error {
  constructor(
    readonly code: PatternProblemCode,
    message: string,
  ) {
    super(message);
  }
}

const SYNTAX_CHARACTERS = new Set(Array.from("^$\\.*+?()[]{}|/-"));
/** A counted repetition past this is refused before it is written out. */
const MAX_REPEAT_COUNT = 1000;

/** One class item: a single code point, or a set such as `\d`. */
type ClassItem = { readonly point: number } | { readonly set: CodePointTest };

class Parser {
  private readonly chars: string[];
  private at = 0;

  constructor(private readonly source: string) {
    this.chars = Array.from(source);
  }

  parse(): Node {
    const node = this.alternation();
    if (this.at < this.chars.length) {
      // Only a stray `)` stops an alternation early.
      throw this.invalid(`'${this.source}' has a ')' with no '(' to close. Escape it as \\).`);
    }
    return node;
  }

  private peek(offset = 0): string | undefined {
    return this.chars[this.at + offset];
  }

  private invalid(message: string): PatternError {
    return new PatternError("REGEX_INVALID", message);
  }

  private unsupported(message: string): PatternError {
    return new PatternError("REGEX_UNSUPPORTED", message);
  }

  private alternation(): Node {
    const options = [this.sequence()];
    while (this.peek() === "|") {
      this.at += 1;
      options.push(this.sequence());
    }
    return options.length === 1 ? options[0]! : { kind: "alt", options };
  }

  private sequence(): Node {
    const items: Node[] = [];
    while (this.at < this.chars.length && this.peek() !== "|" && this.peek() !== ")") {
      const atom = this.atom();
      items.push(this.quantified(atom));
    }
    return items.length === 1 ? items[0]! : { kind: "seq", items };
  }

  private quantified(atom: Node): Node {
    const quantifier = this.quantifier();
    if (quantifier === null) return atom;
    if (atom.kind === "boundary") {
      throw this.invalid(`A word boundary (\\b or \\B) cannot be repeated in '${this.source}'.`);
    }
    // A lazy marker changes which match is reported, never whether one exists.
    if (this.peek() === "?") this.at += 1;
    const next = this.peek();
    if (next === "*" || next === "+" || next === "?" || (next === "{" && this.countAhead())) {
      throw this.invalid(
        `'${this.source}' repeats a repetition directly. Put the repeated part in a group, as in (?:ab+)*.`,
      );
    }
    return { kind: "repeat", node: atom, ...quantifier };
  }

  /** Whether `{` here opens a well-formed count, `{n}`, `{n,}` or `{n,m}`. */
  private countAhead(): boolean {
    let i = this.at + 1;
    while (/[0-9]/.test(this.chars[i] ?? "")) i += 1;
    if (i === this.at + 1) return false;
    if (this.chars[i] === "}") return true;
    if (this.chars[i] !== ",") return false;
    i += 1;
    while (/[0-9]/.test(this.chars[i] ?? "")) i += 1;
    return this.chars[i] === "}";
  }

  private quantifier(): { min: number; max: number | null } | null {
    const char = this.peek();
    const simple =
      char === "*"
        ? { min: 0, max: null }
        : char === "+"
          ? { min: 1, max: null }
          : char === "?"
            ? { min: 0, max: 1 }
            : null;
    if (simple !== null) {
      this.at += 1;
      return simple;
    }
    if (char !== "{" || !this.countAhead()) return null;
    this.at += 1;
    const min = this.number();
    let max: number | null = min;
    if (this.peek() === ",") {
      this.at += 1;
      max = this.peek() === "}" ? null : this.number();
    }
    this.at += 1; // the closing brace, which countAhead() saw
    if (max !== null && max < min) {
      throw this.invalid(`'{${min},${max}}' counts down. Write the smaller number first.`);
    }
    if (min > MAX_REPEAT_COUNT || (max !== null && max > MAX_REPEAT_COUNT)) {
      throw new PatternError(
        "REGEX_TOO_COMPLEX",
        `A count above ${MAX_REPEAT_COUNT} is too large. Use + or * for "one or more" or "any number".`,
      );
    }
    return { min, max };
  }

  private number(): number {
    let text = "";
    while (/[0-9]/.test(this.peek() ?? "")) text += this.chars[this.at++];
    // Parsed only after countAhead() proved digits are here.
    return Number.parseInt(text, 10);
  }

  private atom(): Node {
    const char = this.chars[this.at]!;
    switch (char) {
      case "(":
        return this.group();
      case "[":
        return this.characterClass();
      case ".":
        this.at += 1;
        return { kind: "char", test: (cp) => !LINE_TERMINATORS.has(cp) };
      case "^":
      case "$":
        throw this.unsupported(
          `'${char}' anchors to the start or end of the whole text, and a document is not a line. The pattern already matches anywhere in the title or body: drop the anchor, or use \\b for the edge of a word.`,
        );
      case "\\":
        return this.escape();
      case "*":
      case "+":
      case "?":
        throw this.invalid(`'${char}' in '${this.source}' has nothing before it to repeat.`);
      case "{":
        if (this.countAhead()) {
          throw this.invalid(`A count in '${this.source}' has nothing before it to repeat.`);
        }
        throw this.invalid(
          `'${this.source}' has a '{' that does not form a count such as {4} or {2,5}. Close the count, or escape a literal brace as \\{.`,
        );
      case "}":
      case "]":
        throw this.invalid(`A literal '${char}' must be escaped as \\${char}.`);
      default: {
        this.at += 1;
        return literal(char.codePointAt(0)!);
      }
    }
  }

  private group(): Node {
    this.at += 1; // (
    if (this.peek() === "?") {
      const kind = this.peek(1);
      const next = this.peek(2);
      if (kind === ":") {
        this.at += 2;
      } else if (kind === "=" || kind === "!" || (kind === "<" && (next === "=" || next === "!"))) {
        throw this.unsupported(
          `Lookahead and lookbehind ((?=, (?!, (?<=, (?<!) are not supported. Match the surrounding text directly, or use \\b for a word edge.`,
        );
      } else if (kind === "<") {
        // A named group is an ordinary group here: nothing reads captures.
        this.at += 2;
        let name = "";
        while (this.peek() !== undefined && this.peek() !== ">") name += this.chars[this.at++];
        if (this.peek() !== ">" || !/^[A-Za-z_$][\w$]*$/u.test(name)) {
          throw this.invalid(`'${this.source}' has a malformed group name. Use (?:...) instead.`);
        }
        this.at += 1;
      } else {
        throw this.unsupported(
          `Inline flags and other (? group forms are not supported; matching already ignores case. Use (...) or (?:...).`,
        );
      }
    }
    const inner = this.alternation();
    if (this.peek() !== ")") {
      throw this.invalid(`'${this.source}' opens a group with '(' that is never closed.`);
    }
    this.at += 1;
    return inner;
  }

  /** An escape outside a class. */
  private escape(): Node {
    const item = this.escapeItem(false);
    if ("boundary" in item) return { kind: "boundary", word: item.boundary };
    if ("set" in item) return { kind: "char", test: item.set };
    return literal(item.point);
  }

  private escapeItem(inClass: boolean): ClassItem | { readonly boundary: boolean } {
    this.at += 1; // backslash
    const char = this.chars[this.at];
    if (char === undefined) throw this.invalid(`'${this.source}' ends with a lone backslash.`);
    this.at += 1;
    switch (char) {
      case "d":
        return { set: isDigit };
      case "D":
        return { set: (cp) => !isDigit(cp) };
      case "w":
        return { set: isWordCodePoint };
      case "W":
        return { set: (cp) => !isWordCodePoint(cp) };
      case "s":
        return { set: isSpace };
      case "S":
        return { set: (cp) => !isSpace(cp) };
      case "b":
      case "B":
        if (inClass) {
          throw this.unsupported(`\\${char} inside a class [...] is not supported.`);
        }
        return { boundary: char === "b" };
      case "p":
      case "P":
        return { set: this.property(char === "P") };
      case "t":
        return { point: 0x09 };
      case "n":
        return { point: 0x0a };
      case "r":
        return { point: 0x0d };
      case "f":
        return { point: 0x0c };
      case "v":
        return { point: 0x0b };
      case "0":
        if (/[0-9]/.test(this.peek() ?? "")) {
          throw this.unsupported(`Octal escapes are not supported. Write \\xHH or \\uHHHH.`);
        }
        return { point: 0 };
      case "x":
        return { point: this.hex(2) };
      case "u":
        return { point: this.unicodeEscape() };
      case "k":
        throw this.unsupported(
          `Backreferences (\\k<name>) are not supported. Write out the text you expect, or a class such as \\d{4}.`,
        );
      default:
        if (/[1-9]/.test(char)) {
          throw this.unsupported(
            `Backreferences such as \\${char} are not supported. Write out the text you expect, or a class such as \\d{4}.`,
          );
        }
        if (SYNTAX_CHARACTERS.has(char)) return { point: char.codePointAt(0)! };
        throw this.invalid(
          `'\\${char}' is not an escape this matcher knows. Escape only punctuation, or use \\d, \\w, \\s, \\b, \\p{...}, \\xHH or \\uHHHH.`,
        );
    }
  }

  private hex(length: number): number {
    const digits = this.chars.slice(this.at, this.at + length).join("");
    if (digits.length !== length || !/^[0-9A-Fa-f]+$/.test(digits)) {
      throw this.invalid(`'${this.source}' has a malformed hexadecimal escape.`);
    }
    this.at += length;
    return Number.parseInt(digits, 16);
  }

  private unicodeEscape(): number {
    if (this.peek() !== "{") return this.hex(4);
    const close = this.chars.indexOf("}", this.at);
    const digits = close < 0 ? "" : this.chars.slice(this.at + 1, close).join("");
    const point = /^[0-9A-Fa-f]{1,6}$/.test(digits) ? Number.parseInt(digits, 16) : NaN;
    if (!(point <= 0x10ffff)) {
      throw this.invalid(`'${this.source}' has a malformed \\u{...} escape.`);
    }
    this.at = close + 1;
    return point;
  }

  /**
   * A Unicode property class, `\p{L}` or `\p{Script=Greek}`.
   *
   * Answered by the platform's own `RegExp` one character at a time: a test of
   * a single character against `^\p{...}$` has nothing to backtrack over, so
   * it is constant-time, and it keeps property names exactly the platform's.
   */
  private property(negated: boolean): CodePointTest {
    if (this.peek() !== "{") {
      throw this.invalid(`\\p needs a property in braces, as in \\p{L}.`);
    }
    const close = this.chars.indexOf("}", this.at);
    const name = close < 0 ? "" : this.chars.slice(this.at + 1, close).join("");
    if (!/^[A-Za-z_]+(?:=[A-Za-z_]+)?$/.test(name)) {
      throw this.invalid(`'${this.source}' has a malformed \\p{...} property.`);
    }
    let property: RegExp;
    try {
      property = new RegExp(`^\\p{${name}}$`, "u");
    } catch {
      throw this.invalid(`'\\p{${name}}' is not a Unicode property. Try \\p{L} for letters.`);
    }
    this.at = close + 1;
    return negated
      ? (cp) => !property.test(String.fromCodePoint(cp))
      : (cp) => property.test(String.fromCodePoint(cp));
  }

  private characterClass(): Node {
    this.at += 1; // [
    let negated = false;
    if (this.peek() === "^") {
      negated = true;
      this.at += 1;
    }
    const items: ClassItem[] = [];
    const ranges: Array<[number, number]> = [];
    let first = true;
    for (;;) {
      const char = this.peek();
      if (char === undefined) {
        throw this.invalid(`'${this.source}' opens a class with '[' that is never closed.`);
      }
      if (char === "]") {
        this.at += 1;
        break;
      }
      first = false;
      const item = this.classItem();
      if (this.peek() === "-" && this.peek(1) !== undefined && this.peek(1) !== "]") {
        this.at += 1;
        const upper = this.classItem();
        if (!("point" in item) || !("point" in upper)) {
          throw this.invalid(
            `A range in '${this.source}' runs between classes. Ranges join two characters, as in a-z.`,
          );
        }
        if (upper.point < item.point) {
          throw this.invalid(
            `The range in '${this.source}' runs backwards. Write the lower character first.`,
          );
        }
        ranges.push([item.point, upper.point]);
        continue;
      }
      items.push(item);
    }
    if (first && !negated) {
      throw this.invalid(`'[]' is an empty class and can never match.`);
    }
    const raw = (cp: number): boolean =>
      ranges.some(([low, high]) => cp >= low && cp <= high) ||
      items.some((item) => ("point" in item ? item.point === cp : item.set(cp)));
    const member = (cp: number): boolean => caseVariants(cp).some(raw);
    return { kind: "char", test: negated ? (cp) => !member(cp) : member };
  }

  private classItem(): ClassItem {
    if (this.peek() === "\\") {
      const item = this.escapeItem(true);
      // escapeItem(true) refuses a boundary inside a class.
      return item as ClassItem;
    }
    return { point: this.chars[this.at++]!.codePointAt(0)! };
  }
}

function literal(point: number): Node {
  const folded = foldCase(point);
  const variants = caseVariants(point);
  return {
    kind: "char",
    test: (cp) => cp === point || foldCase(cp) === folded || variants.includes(cp),
  };
}

/** Character positions once counted repetitions are written out. */
function sizeOf(node: Node): number {
  switch (node.kind) {
    case "char":
      return 1;
    case "boundary":
      return 0;
    case "seq":
      return node.items.reduce((sum, item) => sum + sizeOf(item), 0);
    case "alt":
      return node.options.reduce((sum, option) => sum + sizeOf(option), 0);
    case "repeat":
      return sizeOf(node.node) * Math.max(1, node.max ?? node.min);
  }
}

/** Whether a node can match without reading a character. */
function nullable(node: Node): boolean {
  switch (node.kind) {
    case "char":
      return false;
    case "boundary":
      return true;
    case "seq":
      return node.items.every(nullable);
    case "alt":
      return node.options.some(nullable);
    case "repeat":
      return node.min === 0 || nullable(node.node);
  }
}

// ---------------------------------------------------------------------------
// Automaton
// ---------------------------------------------------------------------------

type Instruction =
  | { op: "char"; test: CodePointTest; next: number }
  | { op: "split"; a: number; b: number }
  | { op: "boundary"; word: boolean; next: number }
  | { op: "match" };

/** Thompson construction, built back to front so each piece knows where it goes next. */
function assemble(root: Node): { program: Instruction[]; start: number; boundaries: boolean } {
  const program: Instruction[] = [{ op: "match" }];
  let boundaries = false;
  const emit = (instruction: Instruction): number => program.push(instruction) - 1;

  const build = (node: Node, next: number): number => {
    switch (node.kind) {
      case "char":
        return emit({ op: "char", test: node.test, next });
      case "boundary":
        boundaries = true;
        return emit({ op: "boundary", word: node.word, next });
      case "seq":
        return node.items.reduceRight((to, item) => build(item, to), next);
      case "alt": {
        const starts = node.options.map((option) => build(option, next));
        return starts.reduceRight((rest, start) => emit({ op: "split", a: start, b: rest }));
      }
      case "repeat": {
        let to = next;
        if (node.max === null) {
          // The last required copy loops back on itself; with none required,
          // the loop may also be skipped.
          const loop = emit({ op: "split", a: -1, b: next });
          const body = build(node.node, loop);
          (program[loop] as { a: number }).a = body;
          to = node.min === 0 ? loop : body;
          for (let i = 1; i < node.min; i += 1) to = build(node.node, to);
          return to;
        }
        for (let i = node.min; i < node.max; i += 1) {
          to = emit({ op: "split", a: build(node.node, to), b: to });
        }
        for (let i = 0; i < node.min; i += 1) to = build(node.node, to);
        return to;
      }
    }
  };

  const start = build(root, 0);
  return { program, start, boundaries };
}

/** The automaton's states are memoised; past this many transitions the memo starts over. */
const MAX_MEMO_TRANSITIONS = 20_000;
const MATCHED = -1;

/** A compiled watch pattern. Searching never backtracks. */
export class WatchPattern {
  private readonly program: Instruction[];
  private readonly start: number;
  private readonly boundaries: boolean;
  /** State id by its sorted instruction list. */
  private stateIds = new Map<string, number>();
  private states: number[][] = [];
  private transitions: Array<Map<number, number>> = [];
  private memoized = 0;

  constructor(
    readonly source: string,
    root: Node,
  ) {
    const assembled = assemble(root);
    this.program = assembled.program;
    this.start = assembled.start;
    this.boundaries = assembled.boundaries;
  }

  /**
   * Where the first match in a text ends, or null when there is none.
   *
   * The text is composed (NFC) first, as literal terms compose theirs, and the
   * offset is into the composed text. Only the first {@link MAX_PATTERN_TEXT}
   * characters are read.
   */
  find(text: string): number | null {
    const composed = text.slice(0, MAX_PATTERN_TEXT).normalize("NFC");
    let state = this.stateFor([]);
    let previousWord = false;
    for (let i = 0; i < composed.length;) {
      const cp = composed.codePointAt(i)!;
      const next = this.step(state, previousWord, cp);
      if (next === MATCHED) return i;
      state = next;
      if (this.boundaries) previousWord = isWordCodePoint(cp);
      i += cp > 0xffff ? 2 : 1;
    }
    return this.step(state, previousWord, -1) === MATCHED ? composed.length : null;
  }

  private stateFor(instructions: number[]): number {
    const key = instructions.join(",");
    const known = this.stateIds.get(key);
    if (known !== undefined) return known;
    const id = this.states.length;
    this.states.push(instructions);
    this.transitions.push(new Map());
    this.stateIds.set(key, id);
    return id;
  }

  /**
   * One character's step: the state after reading `cp`, or MATCHED when a
   * match ends before it. `cp` is -1 at the end of the text.
   */
  private step(state: number, previousWord: boolean, cp: number): number {
    const key = this.boundaries ? cp * 2 + (previousWord ? 1 : 0) : cp;
    const memo = this.transitions[state]!.get(key);
    if (memo !== undefined) return memo;

    const nextWord = this.boundaries && isWordCodePoint(cp);
    // Every position is a place a match may start: the search is unanchored.
    const pending = [...this.states[state]!, this.start];
    const seen = new Set<number>();
    const reached: number[] = [];
    let matched = false;
    while (pending.length > 0) {
      const at = pending.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const instruction = this.program[at]!;
      switch (instruction.op) {
        case "match":
          matched = true;
          break;
        case "split":
          pending.push(instruction.a, instruction.b);
          break;
        case "boundary":
          if ((previousWord !== nextWord) === instruction.word) pending.push(instruction.next);
          break;
        case "char":
          if (cp >= 0 && instruction.test(cp)) reached.push(instruction.next);
          break;
      }
    }
    if (matched) {
      this.remember(state, key, MATCHED);
      return MATCHED;
    }
    const unique = [...new Set(reached)].sort((a, b) => a - b);
    if (this.memoized >= MAX_MEMO_TRANSITIONS) {
      // Adversarial text can visit many distinct states. Starting the memo
      // over bounds its memory; the state just reached is registered afresh
      // and the search carries on from it, so only speed is lost.
      this.forget();
      return this.stateFor(unique);
    }
    const next = this.stateFor(unique);
    this.remember(state, key, next);
    return next;
  }

  private remember(state: number, key: number, result: number): void {
    this.transitions[state]!.set(key, result);
    this.memoized += 1;
  }

  private forget(): void {
    this.stateIds = new Map();
    this.states = [];
    this.transitions = [];
    this.memoized = 0;
  }
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

const compiled = new Map<string, PatternCompilation>();
const MAX_CACHED_PATTERNS = 256;

/**
 * Parse and check a pattern, or say why it cannot be used.
 *
 * Cached by source, so the validator, the runtime and the body reader share one
 * compiled automaton — and its memo — per pattern.
 */
export function compileWatchPattern(source: string): PatternCompilation {
  const cached = compiled.get(source);
  if (cached) return cached;
  const result = compileUncached(source);
  if (compiled.size >= MAX_CACHED_PATTERNS) compiled.clear();
  compiled.set(source, result);
  return result;
}

function compileUncached(source: string): PatternCompilation {
  const composed = source.normalize("NFC");
  if (Array.from(composed).length > MAX_PATTERN_LENGTH) {
    return refuse(
      "REGEX_TOO_COMPLEX",
      `The pattern is longer than ${MAX_PATTERN_LENGTH} characters. Split it into several shorter patterns in the same arm.`,
    );
  }
  let root: Node;
  try {
    root = new Parser(composed).parse();
  } catch (error) {
    if (error instanceof PatternError) return refuse(error.code, error.message);
    throw error;
  }
  const size = sizeOf(root);
  if (size > MAX_PATTERN_SIZE) {
    return refuse(
      "REGEX_TOO_COMPLEX",
      `'${source}' is too large to match safely: written out it holds ${size} character positions and the limit is ${MAX_PATTERN_SIZE}. Use + or * instead of large {n,m} counts, or split it into several patterns.`,
    );
  }
  if (nullable(root)) {
    return refuse(
      "REGEX_MATCHES_EMPTY",
      `'${source}' can match without reading any text, so it would match every document. Require at least one character, for example + instead of *.`,
    );
  }
  return { ok: true, pattern: new WatchPattern(source, root) };
}

function refuse(code: PatternProblemCode, message: string): PatternCompilation {
  return { ok: false, problem: { code, message } };
}
