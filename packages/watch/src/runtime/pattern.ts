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
 * (The platform's `RegExp` is used only to answer whether one character belongs
 * to one character class, which has nothing to backtrack over.)
 *
 * Four bounds make that cost a constant an operator can reason about:
 *
 * - a pattern is at most {@link MAX_PATTERN_LENGTH} characters;
 * - its compiled size is at most {@link MAX_PATTERN_SIZE} character positions,
 *   with a counted repetition `{n,m}` counting `m` times, and at most
 *   {@link MAX_PATTERN_INSTRUCTIONS} automaton instructions, which also counts
 *   alternatives, optional copies and word boundaries. Nothing may repeat a
 *   part that reads no text, so building the automaton is bounded too;
 * - at most {@link MAX_PATTERN_TEXT} characters of any one text are read;
 * - one search spends at most {@link MAX_PATTERN_STEPS} steps. Ordinary text
 *   uses about one step per character; a text built to defeat the automaton's
 *   memo runs out instead of holding the thread, and is reported as not
 *   matching.
 *
 * The dialect is JavaScript's `iu` dialect for everything it accepts, with two
 * deliberate differences: matching always ignores case, as literal terms do,
 * and `\w` and `\b` treat a letter or digit of any script as a word character,
 * so `\bcafé\b` means what it says. What it refuses is what a linear automaton
 * cannot do or a document makes meaningless: backreferences, lookaround, and
 * the `^`/`$` anchors (a document is not a line).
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
 * The most character positions a compiled pattern holds once counted
 * repetitions are written out.
 */
export const MAX_PATTERN_SIZE = 100;

/**
 * The most instructions a compiled pattern holds: one per character position
 * and word boundary, plus one per alternative and optional copy. Each character
 * of text the memo has not seen costs at most this many steps.
 */
export const MAX_PATTERN_INSTRUCTIONS = 300;

/** How many characters of one text a pattern reads. The rest is not searched. */
export const MAX_PATTERN_TEXT = 1_000_000;

/**
 * The most steps one search of one text may take. A character the memo has
 * seen in the same state costs one step; any other costs up to
 * {@link MAX_PATTERN_INSTRUCTIONS}. A search that runs out reports no match.
 */
export const MAX_PATTERN_STEPS = 3_000_000;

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

/** One search's outcome. `exhausted` means it ran out of steps before deciding. */
export interface PatternSearch {
  /** Where the first match ends in the searched text, or null. */
  readonly end: number | null;
  readonly exhausted: boolean;
}

// ---------------------------------------------------------------------------
// Characters
// ---------------------------------------------------------------------------

/** Whether one character belongs to a set; `char` is `cp` as a string. */
type CharTest = (cp: number, char: string) => boolean;

const WORD = /^[\p{L}\p{N}\p{M}_]$/u;
const SPACE = /^\s$/u;
const LINE_TERMINATORS = new Set([0x0a, 0x0d, 0x2028, 0x2029]);
/** `\w` written as a class body the platform understands. */
const WORD_CLASS_SOURCE = "\\p{L}\\p{N}\\p{M}_";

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

const isDigit: CharTest = (cp) => cp >= 0x30 && cp <= 0x39;
const isSpace: CharTest = (_cp, char) => SPACE.test(char);
const isWord: CharTest = (cp) => isWordCodePoint(cp);

function codePointSource(point: number): string {
  return `\\u{${point.toString(16)}}`;
}

/**
 * A one-character test answered by the platform under the `iu` flags, so case
 * folding (`s` and `ſ`, `k` and the Kelvin sign) and property classes behave
 * exactly as JavaScript's do, inside a class or out.
 */
function caseless(body: string): CharTest {
  const expression = new RegExp(`^${body}$`, "iu");
  return (_cp, char) => expression.test(char);
}

function isAsciiLetter(point: number): boolean {
  return (point >= 0x41 && point <= 0x5a) || (point >= 0x61 && point <= 0x7a);
}

// ---------------------------------------------------------------------------
// Syntax
// ---------------------------------------------------------------------------

type Node =
  | { readonly kind: "char"; readonly test: CharTest }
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

/**
 * One class item: a single code point, or a set such as `\d` with the class
 * body that writes it for the platform. `\W` has no such body (a class cannot
 * hold a negated property union), so it carries none and is tested directly.
 */
type ClassItem =
  { readonly point: number } | { readonly set: CharTest; readonly classSource: string | null };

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
    if (!consumes(atom)) {
      // Repeating something that reads no text changes nothing a match can
      // do, and written out it would cost work without bound.
      throw this.invalid(
        `'${this.source}' repeats a part that reads no text, such as an empty group or a word boundary. Repeat something that matches a character, or drop the repetition.`,
      );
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
        return { set: isDigit, classSource: "\\d" };
      case "D":
        return { set: (cp, text) => !isDigit(cp, text), classSource: "\\D" };
      case "w":
        return { set: isWord, classSource: WORD_CLASS_SOURCE };
      case "W":
        return { set: (cp) => !isWordCodePoint(cp), classSource: null };
      case "s":
        return { set: isSpace, classSource: "\\s" };
      case "S":
        return { set: (cp, text) => !isSpace(cp, text), classSource: "\\S" };
      case "b":
      case "B":
        if (inClass) {
          throw this.unsupported(`\\${char} inside a class [...] is not supported.`);
        }
        return { boundary: char === "b" };
      case "p":
      case "P":
        return this.property(char === "P");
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
    if (this.peek() !== "{") {
      const unit = this.hex(4);
      // `😀` is one character, as it is to the platform's `u` flag:
      // a high surrogate escape followed by a low one names their pair.
      if (unit >= 0xd800 && unit <= 0xdbff && this.peek() === "\\" && this.peek(1) === "u") {
        const digits = this.chars.slice(this.at + 2, this.at + 6).join("");
        const low = /^[0-9A-Fa-f]{4}$/.test(digits) ? Number.parseInt(digits, 16) : NaN;
        if (low >= 0xdc00 && low <= 0xdfff) {
          this.at += 6;
          return 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
        }
      }
      return unit;
    }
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
   * A Unicode property class, `\p{L}` or `\p{Script=Greek}`, answered by the
   * platform so property names and their case behaviour are exactly its own.
   */
  private property(negated: boolean): ClassItem {
    if (this.peek() !== "{") {
      throw this.invalid(`\\p needs a property in braces, as in \\p{L}.`);
    }
    const close = this.chars.indexOf("}", this.at);
    const name = close < 0 ? "" : this.chars.slice(this.at + 1, close).join("");
    if (!/^[A-Za-z_]+(?:=[A-Za-z_]+)?$/.test(name)) {
      throw this.invalid(`'${this.source}' has a malformed \\p{...} property.`);
    }
    const classSource = `\\${negated ? "P" : "p"}{${name}}`;
    let set: CharTest;
    try {
      set = caseless(classSource);
    } catch {
      throw this.invalid(`'\\p{${name}}' is not a Unicode property. Try \\p{L} for letters.`);
    }
    this.at = close + 1;
    return { set, classSource };
  }

  private characterClass(): Node {
    this.at += 1; // [
    let negated = false;
    if (this.peek() === "^") {
      negated = true;
      this.at += 1;
    }
    const parts: string[] = [];
    let nonWord = false;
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
        parts.push(`${codePointSource(item.point)}-${codePointSource(upper.point)}`);
        continue;
      }
      if ("point" in item) parts.push(codePointSource(item.point));
      else if (item.classSource === null) nonWord = true;
      else parts.push(item.classSource);
    }
    if (first && !negated) {
      throw this.invalid(`'[]' is an empty class and can never match.`);
    }
    // The platform answers membership with the same case folding a literal
    // gets; `\W`, which a class body cannot express, is tested beside it.
    const listed = parts.length > 0 ? caseless(`[${parts.join("")}]`) : null;
    const member: CharTest = (cp, char) =>
      (listed !== null && listed(cp, char)) || (nonWord && !isWordCodePoint(cp));
    return { kind: "char", test: negated ? (cp, char) => !member(cp, char) : member };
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
  // Punctuation, digits and controls have no case variants; anything else is
  // folded by the platform, which knows that `s` and `ſ` are one letter.
  if (point < 0x80 && !isAsciiLetter(point)) {
    return { kind: "char", test: (cp) => cp === point };
  }
  return { kind: "char", test: caseless(codePointSource(point)) };
}

/** Whether a node reads at least one character whenever it matches anything. */
function consumes(node: Node): boolean {
  switch (node.kind) {
    case "char":
      return true;
    case "boundary":
      return false;
    case "seq":
      return node.items.some(consumes);
    case "alt":
      return node.options.some(consumes);
    case "repeat":
      return node.max !== 0 && consumes(node.node);
  }
}

/** Character positions once counted repetitions are written out. */
function positionsOf(node: Node): number {
  switch (node.kind) {
    case "char":
      return 1;
    case "boundary":
      return 0;
    case "seq":
      return node.items.reduce((sum, item) => sum + positionsOf(item), 0);
    case "alt":
      return node.options.reduce((sum, option) => sum + positionsOf(option), 0);
    case "repeat":
      return positionsOf(node.node) * Math.max(1, node.max ?? node.min);
  }
}

/**
 * Instructions {@link assemble} writes for a node, counting an empty sequence
 * as one so the figure also bounds the work of writing it.
 */
function instructionsOf(node: Node): number {
  switch (node.kind) {
    case "char":
    case "boundary":
      return 1;
    case "seq":
      return Math.max(
        1,
        node.items.reduce((sum, item) => sum + instructionsOf(item), 0),
      );
    case "alt":
      return (
        node.options.reduce((sum, option) => sum + instructionsOf(option), 0) +
        node.options.length -
        1
      );
    case "repeat": {
      const body = instructionsOf(node.node);
      if (node.max === null) return Math.max(1, node.min) * body + 1;
      return node.max * body + (node.max - node.min);
    }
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

const OP_MATCH = 0;
const OP_CHAR = 1;
const OP_SPLIT = 2;
const OP_BOUNDARY = 3;

/**
 * A Thompson automaton in flat arrays. `next` is where an instruction goes;
 * a split also goes to `alt`; `arg` is a char's test index or a boundary's
 * kind (1 for `\b`, 0 for `\B`).
 */
interface Program {
  readonly op: Uint8Array;
  readonly next: Int32Array;
  readonly alt: Int32Array;
  readonly arg: Int32Array;
  /** Each distinct character test once; copies of a repeated part share theirs. */
  readonly tests: readonly CharTest[];
  readonly start: number;
  readonly boundaries: boolean;
}

/** Thompson construction, built back to front so each piece knows where it goes next. */
function assemble(root: Node): Program {
  const op: number[] = [OP_MATCH];
  const next: number[] = [-1];
  const alt: number[] = [-1];
  const arg: number[] = [0];
  const tests: CharTest[] = [];
  const testIndex = new Map<CharTest, number>();
  let boundaries = false;
  const emit = (code: number, to: number, other = -1, value = 0): number => {
    if (op.length > MAX_PATTERN_INSTRUCTIONS * 2) {
      // instructionsOf() is checked before assembly, so this is unreachable
      // for an accepted pattern; it keeps a mistake there from running away.
      throw new PatternError("REGEX_TOO_COMPLEX", "The pattern compiles to too many instructions.");
    }
    op.push(code);
    next.push(to);
    alt.push(other);
    arg.push(value);
    return op.length - 1;
  };

  const build = (node: Node, to: number): number => {
    switch (node.kind) {
      case "char": {
        let index = testIndex.get(node.test);
        if (index === undefined) {
          index = tests.push(node.test) - 1;
          testIndex.set(node.test, index);
        }
        return emit(OP_CHAR, to, -1, index);
      }
      case "boundary":
        boundaries = true;
        return emit(OP_BOUNDARY, to, -1, node.word ? 1 : 0);
      case "seq":
        return node.items.reduceRight((after, item) => build(item, after), to);
      case "alt": {
        const starts = node.options.map((option) => build(option, to));
        return starts.reduceRight((rest, start) => emit(OP_SPLIT, start, rest));
      }
      case "repeat": {
        let after = to;
        if (node.max === null) {
          // The last required copy loops back on itself; with none required,
          // the loop may also be skipped.
          const loop = emit(OP_SPLIT, -1, to);
          const body = build(node.node, loop);
          next[loop] = body;
          after = node.min === 0 ? loop : body;
          for (let i = 1; i < node.min; i += 1) after = build(node.node, after);
          return after;
        }
        for (let i = node.min; i < node.max; i += 1) {
          after = emit(OP_SPLIT, build(node.node, after), after);
        }
        for (let i = 0; i < node.min; i += 1) after = build(node.node, after);
        return after;
      }
    }
  };

  const start = build(root, 0);
  return {
    op: Uint8Array.from(op),
    next: Int32Array.from(next),
    alt: Int32Array.from(alt),
    arg: Int32Array.from(arg),
    tests,
    start,
    boundaries,
  };
}

/** The automaton's states are memoised; past this many transitions the memo starts over. */
const MAX_MEMO_TRANSITIONS = 20_000;
/** Code points a pattern remembers between searches; past this the map starts over. */
const MAX_REMEMBERED_CODE_POINTS = 8_192;
/** Steps charged for a transition the memo did not hold, besides its visits. */
const MEMO_MISS_STEPS = 24;
/** After the memo starts over this many times in one search, the search runs unmemoised. */
const MEMO_RESTARTS_BEFORE_SIMULATING = 2;
/** New code points one search classifies before it gives itself a flat table. */
const TABLE_AFTER = 1_024;
/** The flat table covers the planes that hold every common script (BMP, SMP, SIP). */
const TABLE_LIMIT = 0x30000;
/** Steps charged for classifying a new code point, besides one per test. */
const CLASSIFY_STEPS = 16;
/** Distinct character classes; past this every memo starts over. */
const MAX_CHARACTER_CLASSES = 4_096;
const MATCHED = -1;
/** The class of "end of text", which no character test accepts. */
const END_CLASS = 0;

/**
 * A compiled watch pattern. Searching never backtracks.
 *
 * Characters are first sorted into classes — the set of the pattern's tests
 * each one passes — so a text in a script the pattern never names (every CJK
 * ideograph against `INV-\d+`) is one class, and the memo of transitions,
 * keyed by state and class, keeps hitting however many distinct characters
 * the text holds.
 */
export class WatchPattern {
  private readonly program: Program;
  private stateIds = new Map<string, number>();
  private states: Int32Array[] = [];
  private transitions: Array<Map<number, number>> = [];
  private memoized = 0;
  private classOf = new Map<number, number>();
  /**
   * Class + 1 by code point (0 when unknown) for the search under way, once its
   * text has shown many distinct characters. Dropped when the search ends.
   */
  private table: Uint16Array | null = null;
  private classifiedThisSearch = 0;
  private classIds = new Map<string, number>();
  private classAccepts: Uint8Array[] = [];
  private classIsWord: boolean[] = [];
  // Scratch space for one step, reused so a step allocates only its result.
  private readonly visited: Uint32Array;
  private readonly reachedAt: Uint32Array;
  private readonly stack: Int32Array;
  private readonly reached: Int32Array;
  private stamp = 0;
  /** Steps taken by every search so far; a search's budget is measured against it. */
  private work = 0;
  /** Incremented whenever the memo starts over, invalidating state ids. */
  private generation = 0;

  constructor(
    readonly source: string,
    root: Node,
  ) {
    this.program = assemble(root);
    const size = this.program.op.length;
    this.visited = new Uint32Array(size);
    this.reachedAt = new Uint32Array(size);
    // Every instruction is expanded once per step and pushes at most two more.
    this.stack = new Int32Array(size * 3 + 1);
    this.reached = new Int32Array(size);
    this.resetClasses();
  }

  /** How many instructions the compiled automaton holds. */
  get size(): number {
    return this.program.op.length;
  }

  /**
   * Where the first match in a text ends, or null when there is none or the
   * search ran out of steps.
   *
   * The text is composed (NFC) first, as literal terms compose theirs, and the
   * offset is into {@link composeForPattern}'s result. Only the first
   * {@link MAX_PATTERN_TEXT} characters are read.
   */
  find(text: string): number | null {
    return this.search(composeForPattern(text)).end;
  }

  /**
   * Search a text already passed through {@link composeForPattern}, so several
   * patterns can share one composition of a document.
   */
  search(composed: string): PatternSearch {
    try {
      return this.run(composed);
    } finally {
      this.table = null;
      this.classifiedThisSearch = 0;
    }
  }

  private run(composed: string): PatternSearch {
    const limit = this.work + MAX_PATTERN_STEPS;
    const boundaries = this.program.boundaries;
    let generation = this.generation;
    let restarts = 0;
    // The current set of instructions, as a memoised state while the memo
    // earns its keep, and as a plain list once it keeps starting over.
    let instructions: Int32Array = new Int32Array(0);
    let count = 0;
    let state = this.stateFor(instructions);
    let simulating = false;
    let spare: Int32Array = new Int32Array(this.reached.length);
    let previousWord = false;
    const length = Math.min(composed.length, MAX_PATTERN_TEXT);
    for (let i = 0; i <= length;) {
      const cp = i < length ? composed.codePointAt(i)! : -1;
      const cls = cp < 0 ? END_CLASS : this.classify(cp);
      this.work += 1;
      if (simulating) {
        // Text that defeats the memo is cheaper to run directly: one pass
        // over the live instructions per character, with nothing interned.
        const reached = this.advance(instructions, count, previousWord, cls);
        if (reached < 0) return { end: i, exhausted: false };
        spare.set(this.reached.subarray(0, reached));
        [instructions, spare] = [spare, instructions];
        count = reached;
      } else {
        if (this.generation !== generation) {
          // The memo started over while classifying; carry the current state
          // into the new one.
          generation = this.generation;
          restarts += 1;
          state = this.stateFor(instructions);
        }
        const key = boundaries ? cls * 2 + (previousWord ? 1 : 0) : cls;
        let next = this.transitions[state]!.get(key);
        if (next === undefined) next = this.step(state, previousWord, cls, key);
        if (next === MATCHED) return { end: i, exhausted: false };
        state = next;
        instructions = this.states[state]!;
        count = instructions.length;
        if (this.generation !== generation) {
          generation = this.generation;
          restarts += 1;
        }
        if (restarts >= MEMO_RESTARTS_BEFORE_SIMULATING) {
          simulating = true;
          // Two full-size buffers from here on, swapped after each character.
          const current = new Int32Array(spare.length);
          current.set(instructions);
          instructions = current;
        }
      }
      if (cp < 0) return { end: null, exhausted: false };
      if (this.work > limit) return { end: null, exhausted: true };
      if (boundaries) previousWord = this.classIsWord[cls]!;
      i += cp > 0xffff ? 2 : 1;
    }
    return { end: null, exhausted: false };
  }

  /** The class of one code point: which of the pattern's tests it passes. */
  private classify(cp: number): number {
    const table = this.table;
    const tabled = table !== null && cp < TABLE_LIMIT;
    if (tabled) {
      const stored = table[cp]!;
      if (stored !== 0) return stored - 1;
    }
    let cls = this.classOf.get(cp);
    if (cls === undefined) {
      cls = this.classifyNew(cp);
      this.classifiedThisSearch += 1;
      if (this.classOf.size >= MAX_REMEMBERED_CODE_POINTS) this.classOf.clear();
      this.classOf.set(cp, cls);
      if (table === null && this.classifiedThisSearch >= TABLE_AFTER) {
        // A text of many distinct characters: a flat table is cheaper than a
        // map that keeps filling and starting over.
        this.table = new Uint16Array(TABLE_LIMIT);
        for (const [point, known] of this.classOf) {
          if (point < TABLE_LIMIT) this.table[point] = known + 1;
        }
      }
    }
    if (tabled) table[cp] = cls + 1;
    return cls;
  }

  private classifyNew(cp: number): number {
    const char = String.fromCodePoint(cp);
    const tests = this.program.tests;
    this.work += CLASSIFY_STEPS + tests.length;
    const accepts = new Uint8Array(tests.length);
    let signature = "";
    for (let i = 0; i < tests.length; i += 1) {
      const passes = tests[i]!(cp, char);
      accepts[i] = passes ? 1 : 0;
      signature += passes ? "1" : "0";
    }
    const word = this.program.boundaries && isWordCodePoint(cp);
    if (this.program.boundaries) signature += word ? "w" : "-";
    let cls = this.classIds.get(signature);
    if (cls === undefined) {
      if (this.classAccepts.length >= MAX_CHARACTER_CLASSES) this.resetClasses();
      cls = this.classAccepts.length;
      this.classAccepts.push(accepts);
      this.classIsWord.push(word);
      this.classIds.set(signature, cls);
    }
    return cls;
  }

  private resetClasses(): void {
    this.classOf = new Map();
    this.table?.fill(0);
    this.classIds = new Map();
    this.classAccepts = [new Uint8Array(this.program.tests.length)];
    this.classIsWord = [false];
    // Transitions are keyed by class, so they go with it.
    this.forget();
  }

  private stateFor(instructions: Int32Array): number {
    // Instruction indices are far below 0xffff, so each is one string unit.
    const key = String.fromCharCode(...instructions);
    const known = this.stateIds.get(key);
    if (known !== undefined) return known;
    const id = this.states.length;
    this.states.push(instructions);
    this.transitions.push(new Map());
    this.stateIds.set(key, id);
    return id;
  }

  /**
   * One character's step from a memoised state: the state after reading a
   * character of class `cls`, or MATCHED when a match ends before it.
   */
  private step(state: number, previousWord: boolean, cls: number, key: number): number {
    const from = this.states[state]!;
    const reachedCount = this.advance(from, from.length, previousWord, cls);
    this.work += MEMO_MISS_STEPS;
    if (reachedCount < 0) {
      this.remember(state, key, MATCHED);
      return MATCHED;
    }
    const reached = this.reached.slice(0, reachedCount).sort();
    if (this.memoized >= MAX_MEMO_TRANSITIONS) {
      // Adversarial text can visit many distinct states. Starting the memo
      // over bounds its memory; the state just reached is registered afresh
      // and the search carries on from it, so only speed is lost.
      this.forget();
      return this.stateFor(reached);
    }
    const result = this.stateFor(reached);
    this.remember(state, key, result);
    return result;
  }

  /**
   * Run the automaton over one character from the first `count` instructions
   * of `from`: the instructions reached, written to `this.reached`, and their
   * number — or -1 when a match ends before the character. Each instruction
   * visited is a step of work.
   */
  private advance(from: Int32Array, count: number, previousWord: boolean, cls: number): number {
    const { op, next, alt, arg, start } = this.program;
    const accepts = this.classAccepts[cls]!;
    const nextWord = this.classIsWord[cls]!;
    this.stamp += 1;
    if (this.stamp === 0xffffffff) {
      this.visited.fill(0);
      this.reachedAt.fill(0);
      this.stamp = 1;
    }
    const stamp = this.stamp;
    const stack = this.stack;
    let depth = 0;
    // Every position is a place a match may start: the search is unanchored.
    stack[depth++] = start;
    for (let i = 0; i < count; i += 1) stack[depth++] = from[i]!;
    let reachedCount = 0;
    let visits = 0;
    let matched = false;
    while (depth > 0) {
      const at = stack[--depth]!;
      if (this.visited[at] === stamp) continue;
      this.visited[at] = stamp;
      visits += 1;
      switch (op[at]) {
        case OP_MATCH:
          matched = true;
          break;
        case OP_SPLIT:
          stack[depth++] = next[at]!;
          stack[depth++] = alt[at]!;
          break;
        case OP_BOUNDARY:
          if ((previousWord !== nextWord) === (arg[at] === 1)) stack[depth++] = next[at]!;
          break;
        case OP_CHAR: {
          const to = next[at]!;
          if (cls !== END_CLASS && accepts[arg[at]!] === 1 && this.reachedAt[to] !== stamp) {
            this.reachedAt[to] = stamp;
            this.reached[reachedCount++] = to;
          }
          break;
        }
      }
    }
    this.work += visits;
    return matched ? -1 : reachedCount;
  }

  private remember(state: number, key: number, result: number): void {
    this.transitions[state]!.set(key, result);
    this.memoized += 1;
  }

  private forget(): void {
    this.generation += 1;
    this.stateIds = new Map();
    this.states = [];
    this.transitions = [];
    this.memoized = 0;
  }
}

/**
 * A text as patterns read it: its first {@link MAX_PATTERN_TEXT} characters,
 * composed (NFC). Composition can lengthen a text, so the bound is applied
 * again afterwards. A caller searching one text with several patterns composes
 * it once and passes the result to {@link WatchPattern.search}.
 */
export function composeForPattern(text: string): string {
  const composed = text.slice(0, MAX_PATTERN_TEXT).normalize("NFC");
  return composed.length > MAX_PATTERN_TEXT ? composed.slice(0, MAX_PATTERN_TEXT) : composed;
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
  const positions = positionsOf(root);
  if (positions > MAX_PATTERN_SIZE) {
    return refuse(
      "REGEX_TOO_COMPLEX",
      `'${source}' is too large to match safely: written out it holds ${positions} character positions and the limit is ${MAX_PATTERN_SIZE}. Use + or * instead of large {n,m} counts, or split it into several patterns.`,
    );
  }
  const instructions = instructionsOf(root);
  if (instructions > MAX_PATTERN_INSTRUCTIONS) {
    return refuse(
      "REGEX_TOO_COMPLEX",
      `'${source}' is too large to match safely: written out it needs ${instructions} steps per character and the limit is ${MAX_PATTERN_INSTRUCTIONS}. Use a class such as [abc] instead of a|b|c, fewer optional copies, or several patterns.`,
    );
  }
  if (nullable(root)) {
    return refuse(
      "REGEX_MATCHES_EMPTY",
      `'${source}' can match without reading any text, so it would match every document. Require at least one character, for example + instead of *.`,
    );
  }
  try {
    return { ok: true, pattern: new WatchPattern(source, root) };
  } catch (error) {
    if (error instanceof PatternError) return refuse(error.code, error.message);
    throw error;
  }
}

function refuse(code: PatternProblemCode, message: string): PatternCompilation {
  return { ok: false, problem: { code, message } };
}
