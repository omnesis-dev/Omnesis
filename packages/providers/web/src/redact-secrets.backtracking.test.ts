// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Catastrophic backtracking in the redaction patterns, checked from their
 * structure rather than timed.
 *
 * A backtracking engine, which V8's is, takes exponential time on a failing
 * input when a pattern can match one string along exponentially many paths:
 * `(a+)+$`, `(a|a)*b`, `(\w+\s?)+$`. That happens exactly when the pattern's
 * automaton is exponentially ambiguous: some state lies on two different
 * cycles that read the same characters (Weber and Seidl's EDA condition). The
 * analysis below builds each pattern's automaton, pairs it with itself, and
 * looks for a strongly connected component of the pair graph that holds both
 * a pair of equal states and a pair of different ones — two paths that split
 * and meet again, as often as the input repeats.
 *
 * It is deliberately conservative: lookarounds, anchors and backreferences
 * are read as matching anywhere, and a repeat count above {@link UNROLL} as
 * unbounded. Two refinements keep it precise enough for real patterns:
 * smaller counts are unrolled, so `x{1,15}` and `x{16,}` are told apart, and
 * a cycle the engine can leave straight into a successful match is ignored,
 * because a match that cannot fail is never backtracked out of.
 *
 * Polynomial backtracking (`\d+\d+$`) is not flagged: redaction runs every
 * pattern that could show it over one bounded window of a line at a time, so
 * it costs a constant per window. The exponential kind is not bounded by any
 * window, and is what this guards against.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { COMPOSED_PATTERNS_FOR_TESTS } from "./redact-secrets.js";

type Range = [number, number];
/** A set of UTF-16 code units as sorted, disjoint, non-adjacent ranges. */
type CharSet = Range[];

const MAX_CODE = 0xffff;

function normalize(ranges: Range[]): CharSet {
  const out: Range[] = [];
  for (const [lo, hi] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

function negate(set: CharSet): CharSet {
  const out: Range[] = [];
  let next = 0;
  for (const [lo, hi] of set) {
    if (lo > next) out.push([next, lo - 1]);
    next = hi + 1;
  }
  if (next <= MAX_CODE) out.push([next, MAX_CODE]);
  return out;
}

function intersects(a: CharSet, b: CharSet): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i]![1] < b[j]![0]) i++;
    else if (b[j]![1] < a[i]![0]) j++;
    else return true;
  }
  return false;
}

/** `set` with the other case of every ASCII letter in it, for the `i` flag. */
function foldCase(set: CharSet): CharSet {
  const out: Range[] = [...set];
  for (const [lo, hi] of set) {
    for (const [from, to, shift] of [
      [0x41, 0x5a, 0x20],
      [0x61, 0x7a, -0x20],
    ] as const) {
      const a = Math.max(lo, from);
      const b = Math.min(hi, to);
      if (a <= b) out.push([a + shift, b + shift]);
    }
  }
  return normalize(out);
}

const one = (code: number): CharSet => [[code, code]];
const DIGIT: CharSet = [[0x30, 0x39]];
const WORD = normalize([
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
]);
const SPACE = normalize([
  [0x09, 0x0d],
  [0x20, 0x20],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
]);
const LINE_TERMINATORS = normalize([
  [0x0a, 0x0a],
  [0x0d, 0x0d],
  [0x2028, 0x2029],
]);

/** A pattern's syntax tree, reduced to what decides how it backtracks. */
type Node =
  | { type: "chars"; set: CharSet }
  | { type: "seq"; items: Node[] }
  | { type: "alt"; options: Node[] }
  | { type: "repeat"; body: Node; min: number; max: number }
  /** Matches no character: an anchor, a word boundary, a backreference or a lookaround (with its body). */
  | { type: "assert"; body?: Node };

/** A parser for the ECMAScript pattern syntax the redaction patterns use; anything else throws. */
class PatternParser {
  private pos = 0;

  constructor(
    private readonly source: string,
    private readonly dotAll: boolean,
  ) {}

  parse(): Node {
    const node = this.disjunction();
    if (this.pos !== this.source.length) this.fail("unbalanced )");
    return node;
  }

  private fail(why: string): never {
    throw new Error(`cannot analyse /${this.source}/ at ${this.pos}: ${why}`);
  }

  private peek(offset = 0): string | undefined {
    return this.source[this.pos + offset];
  }

  private disjunction(): Node {
    const options = [this.alternative()];
    while (this.peek() === "|") {
      this.pos++;
      options.push(this.alternative());
    }
    return options.length === 1 ? options[0]! : { type: "alt", options };
  }

  private alternative(): Node {
    const items: Node[] = [];
    while (this.pos < this.source.length && this.peek() !== "|" && this.peek() !== ")") {
      items.push(this.term());
    }
    return { type: "seq", items };
  }

  private term(): Node {
    const c = this.peek()!;
    if (c === "^" || c === "$") {
      this.pos++;
      return { type: "assert" };
    }
    let atom: Node;
    if (c === "(") atom = this.group();
    else if (c === "[") atom = { type: "chars", set: this.charClass() };
    else if (c === ".") {
      this.pos++;
      atom = { type: "chars", set: this.dotAll ? [[0, MAX_CODE]] : negate(LINE_TERMINATORS) };
    } else if (c === "\\") atom = this.atomEscape();
    else if (c === "*" || c === "+" || c === "?") this.fail("nothing to repeat");
    else {
      this.pos++;
      atom = { type: "chars", set: one(c.charCodeAt(0)) };
    }
    const quantifier = this.quantifier();
    if (!quantifier) return atom;
    if (atom.type === "assert") this.fail("a repeated assertion");
    return { type: "repeat", body: atom, ...quantifier };
  }

  private group(): Node {
    const rest = this.source.slice(this.pos);
    const look = /^\(\?<?[=!]/.exec(rest);
    if (look) {
      this.pos += look[0].length;
      const body = this.disjunction();
      this.close();
      return { type: "assert", body };
    }
    const opening = /^\((?:\?:|\?<[A-Za-z_$][\w$]*>)?/.exec(rest)!;
    if (rest.startsWith("(?") && opening[0] === "(") this.fail("an unsupported group");
    this.pos += opening[0].length;
    const body = this.disjunction();
    this.close();
    return body;
  }

  private close(): void {
    if (this.peek() !== ")") this.fail("missing )");
    this.pos++;
  }

  private quantifier(): { min: number; max: number } | null {
    const c = this.peek();
    let bounds: { min: number; max: number } | null = null;
    if (c === "*") bounds = { min: 0, max: Infinity };
    else if (c === "+") bounds = { min: 1, max: Infinity };
    else if (c === "?") bounds = { min: 0, max: 1 };
    if (bounds) this.pos++;
    else if (c === "{") {
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(this.source.slice(this.pos));
      if (!braces) return null;
      this.pos += braces[0].length;
      const min = Number(braces[1]);
      const max = braces[2] === undefined ? min : braces[3] ? Number(braces[3]) : Infinity;
      bounds = { min, max };
    } else return null;
    if (this.peek() === "?") this.pos++;
    return bounds;
  }

  /** An escape outside a class: a character, a class escape, a boundary or a backreference. */
  private atomEscape(): Node {
    const e = this.peek(1);
    if (e === "b" || e === "B") {
      this.pos += 2;
      return { type: "assert" };
    }
    const backreference = /^\\(?:[1-9]\d*|k<[A-Za-z_$][\w$]*>)/.exec(this.source.slice(this.pos));
    if (backreference) {
      this.pos += backreference[0].length;
      return { type: "assert" };
    }
    return { type: "chars", set: this.escape(false) };
  }

  /** The characters one escape stands for, `\` included in the input. */
  private escape(inClass: boolean): CharSet {
    const e = this.peek(1);
    if (e === undefined) this.fail("a trailing backslash");
    this.pos += 2;
    switch (e) {
      case "d":
        return DIGIT;
      case "D":
        return negate(DIGIT);
      case "w":
        return WORD;
      case "W":
        return negate(WORD);
      case "s":
        return SPACE;
      case "S":
        return negate(SPACE);
      case "n":
        return one(0x0a);
      case "r":
        return one(0x0d);
      case "t":
        return one(0x09);
      case "v":
        return one(0x0b);
      case "f":
        return one(0x0c);
      case "0":
        return one(0);
      case "b":
        if (inClass) return one(0x08);
        break;
      case "c": {
        const letter = this.peek();
        if (!letter || !/[A-Za-z]/.test(letter)) this.fail("a bad control escape");
        this.pos++;
        return one(letter.charCodeAt(0) % 32);
      }
      case "x":
      case "u": {
        const digits = e === "x" ? 2 : 4;
        const hex = this.source.slice(this.pos, this.pos + digits);
        if (!new RegExp(`^[0-9A-Fa-f]{${digits}}$`).test(hex)) this.fail(`a bad \\${e} escape`);
        this.pos += digits;
        return one(parseInt(hex, 16));
      }
    }
    if (/[1-9kpP]/.test(e)) this.fail(`an unsupported escape \\${e}`);
    return one(e.charCodeAt(0));
  }

  private charClass(): CharSet {
    this.pos++;
    const negated = this.peek() === "^";
    if (negated) this.pos++;
    const ranges: Range[] = [];
    while (this.peek() !== "]") {
      if (this.pos >= this.source.length) this.fail("missing ]");
      const low = this.classAtom();
      if (this.peek() === "-" && this.peek(1) !== "]" && this.peek(1) !== undefined) {
        this.pos++;
        const high = this.classAtom();
        if (low.length === 1 && low[0]![0] === low[0]![1] && high.length === 1) {
          if (high[0]![0] !== high[0]![1]) this.fail("a range to a class escape");
          ranges.push([low[0]![0], high[0]![0]]);
          continue;
        }
        ranges.push(...low, ...high, [0x2d, 0x2d]);
        continue;
      }
      ranges.push(...low);
    }
    this.pos++;
    const set = normalize(ranges);
    return negated ? negate(set) : set;
  }

  private classAtom(): CharSet {
    if (this.peek() === "\\") return this.escape(true);
    const code = this.source.charCodeAt(this.pos);
    this.pos++;
    return one(code);
  }
}

/** Repeat counts up to this are unrolled exactly; past it, a count is read as unbounded. */
const UNROLL = 16;

type State =
  | { kind: "char"; set: CharSet; next: number }
  /** Moves on without reading: a choice between `out`, or one assertion that may fail. */
  | { kind: "split"; out: number[]; assertion: boolean }
  | { kind: "accept" };

/** A Thompson automaton: one state per character read, with the pattern's choices kept apart. */
class Automaton {
  readonly states: State[] = [{ kind: "accept" }];
  readonly lookarounds = new Set<Node>();

  constructor(
    root: Node,
    private readonly caseInsensitive: boolean,
  ) {
    this.build(root, 0);
  }

  private add(state: State): number {
    this.states.push(state);
    return this.states.length - 1;
  }

  private split(assertion = false): { id: number; state: { out: number[] } } {
    const state = { kind: "split" as const, out: [] as number[], assertion };
    return { id: this.add(state), state };
  }

  /** The entry state of `node` followed by `next`. */
  private build(node: Node, next: number): number {
    switch (node.type) {
      case "chars":
        return this.add({
          kind: "char",
          set: this.caseInsensitive ? foldCase(node.set) : node.set,
          next,
        });
      case "seq": {
        let entry = next;
        for (let i = node.items.length - 1; i >= 0; i--) entry = this.build(node.items[i]!, entry);
        return entry;
      }
      case "alt": {
        const { id, state } = this.split();
        state.out = node.options.map((option) => this.build(option, next));
        return id;
      }
      case "assert": {
        if (node.body) this.lookarounds.add(node.body);
        const { id, state } = this.split(true);
        state.out = [next];
        return id;
      }
      case "repeat": {
        let min = node.min;
        let tail = next;
        if (node.min > UNROLL || node.max > UNROLL) {
          min = Math.min(min, UNROLL);
          const loop = this.split();
          loop.state.out = [this.build(node.body, loop.id), next];
          tail = loop.id;
        } else {
          // x{0,k} as x(x(x)?)?: each optional copy can only be skipped to the end.
          for (let i = node.min; i < node.max; i++) {
            const optional = this.split();
            optional.state.out = [this.build(node.body, tail), next];
            tail = optional.id;
          }
        }
        for (let i = 0; i < min; i++) tail = this.build(node.body, tail);
        return tail;
      }
    }
  }
}

/**
 * Whether the automaton is exponentially ambiguous on paths that can still
 * fail, which is when a backtracking engine can take exponential time.
 */
function exponentiallyAmbiguous(automaton: Automaton): boolean {
  const { states } = automaton;
  const split = (s: number): Extract<State, { kind: "split" }> | null => {
    const state = states[s]!;
    return state.kind === "split" ? state : null;
  };

  // For each split state, the states that read a character (or accept)
  // reachable without reading one, with the number of distinct paths there,
  // capped at two. A cycle among split states (a repeat whose body can match
  // nothing) gives everything it reaches infinitely many paths.
  const reach = new Map<number, Map<number, number>>();
  const order = new Map<number, number>();
  const low = new Map<number, number>();
  const stack: number[] = [];
  const settle = (v: number): void => {
    order.set(v, order.size);
    low.set(v, order.get(v)!);
    stack.push(v);
    for (const w of split(v)!.out) {
      if (!split(w)) continue;
      if (!order.has(w)) {
        settle(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (!reach.has(w) && stack.includes(w)) {
        low.set(v, Math.min(low.get(v)!, order.get(w)!));
      }
    }
    if (low.get(v) !== order.get(v)) return;
    const members: number[] = [];
    let w: number;
    do {
      w = stack.pop()!;
      members.push(w);
    } while (w !== v);
    const targets = new Map<number, number>();
    const count = (target: number, paths: number): void => {
      targets.set(target, Math.min(2, (targets.get(target) ?? 0) + paths));
    };
    for (const member of members) {
      for (const out of split(member)!.out) {
        if (members.includes(out)) continue;
        if (split(out)) for (const [t, paths] of reach.get(out)!) count(t, paths);
        else count(out, 1);
      }
    }
    const cyclic = members.length > 1 || split(v)!.out.includes(v);
    if (cyclic) for (const t of targets.keys()) targets.set(t, 2);
    for (const member of members) reach.set(member, targets);
  };
  for (let s = 0; s < states.length; s++) if (split(s) && !order.has(s)) settle(s);
  const targetsOf = (s: number): Map<number, number> =>
    split(s) ? reach.get(s)! : new Map([[s, 1]]);

  // States from which the match can succeed without reading another
  // character or passing an assertion. A path that reaches one is never
  // backtracked out of, so a cycle through it cannot blow up.
  const succeeds = new Set<number>([0]);
  for (let grew = true; grew;) {
    grew = false;
    for (let s = 0; s < states.length; s++) {
      const state = split(s);
      if (state && !state.assertion && !succeeds.has(s) && state.out.some((o) => succeeds.has(o))) {
        succeeds.add(s);
        grew = true;
      }
    }
  }

  // Character states that can still fail after reading, and what each reads next.
  const live = new Map<number, Map<number, number>>();
  for (let s = 0; s < states.length; s++) {
    const state = states[s]!;
    if (state.kind !== "char" || succeeds.has(state.next)) continue;
    live.set(s, targetsOf(state.next));
  }
  const reads = (s: number): CharSet => (states[s] as Extract<State, { kind: "char" }>).set;
  const nextOf = (s: number): Array<[number, number]> =>
    [...live.get(s)!].filter(([t]) => live.has(t));

  // The pair graph: two paths reading the same characters, one state each.
  const size = states.length;
  const pairEdges = new Map<number, number[]>();
  /** Diagonal pairs reached from a diagonal pair along two different paths. */
  const doubleEdges: Array<[number, number]> = [];
  const edgesOf = (pair: number): number[] => {
    const cached = pairEdges.get(pair);
    if (cached) return cached;
    const p = Math.floor(pair / size);
    const q = pair % size;
    const out: number[] = [];
    for (const [p2, pathsP] of nextOf(p)) {
      for (const [q2] of nextOf(q)) {
        if (!intersects(reads(p2), reads(q2))) continue;
        out.push(p2 * size + q2);
        if (p === q && p2 === q2 && pathsP > 1) doubleEdges.push([pair, p2 * size + q2]);
      }
    }
    pairEdges.set(pair, out);
    return out;
  };

  // Strongly connected components of the pair graph, from every diagonal pair.
  const index = new Map<number, number>();
  const lowLink = new Map<number, number>();
  const component = new Map<number, number>();
  const open: number[] = [];
  let components = 0;
  for (const s of live.keys()) {
    const root = s * size + s;
    if (index.has(root)) continue;
    const visit = (v: number): void => {
      index.set(v, index.size);
      lowLink.set(v, index.get(v)!);
      open.push(v);
    };
    visit(root);
    const work: Array<[number, number]> = [[root, 0]];
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const [v, i] = frame;
      const out = edgesOf(v);
      if (i < out.length) {
        frame[1]++;
        const w = out[i]!;
        if (!index.has(w)) {
          visit(w);
          work.push([w, 0]);
        } else if (!component.has(w)) {
          lowLink.set(v, Math.min(lowLink.get(v)!, index.get(w)!));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) lowLink.set(parent[0], Math.min(lowLink.get(parent[0])!, lowLink.get(v)!));
      if (lowLink.get(v) === index.get(v)) {
        let w: number;
        do {
          w = open.pop()!;
          component.set(w, components);
        } while (w !== v);
        components++;
      }
    }
  }

  const diagonal = new Set<number>();
  const offDiagonal = new Set<number>();
  for (const [pair, c] of component) {
    (Math.floor(pair / size) === pair % size ? diagonal : offDiagonal).add(c);
  }
  if ([...diagonal].some((c) => offDiagonal.has(c))) return true;
  return doubleEdges.some(([from, to]) => component.get(from) === component.get(to));
}

/**
 * Every part of `re` a backtracking engine can take exponential time on:
 * the pattern itself and each lookaround body, which the engine runs as a
 * pattern of its own. Empty when there is none.
 */
function catastrophicParts(re: RegExp): string[] {
  if (/[uv]/.test(re.flags))
    throw new Error(`cannot analyse /${re.source}/${re.flags}: u or v flag`);
  const root = new PatternParser(re.source, re.flags.includes("s")).parse();
  const found: string[] = [];
  const pending: Array<[string, Node]> = [["the pattern", root]];
  const seen = new Set<Node>();
  while (pending.length > 0) {
    const [label, node] = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const automaton = new Automaton(node, re.flags.includes("i"));
    if (exponentiallyAmbiguous(automaton)) found.push(label);
    for (const body of automaton.lookarounds) pending.push(["a lookaround", body]);
  }
  return found;
}

describe("the backtracking analysis", () => {
  it.each([
    /(a+)+$/,
    /(a+)+b/,
    /(a|a)*c/,
    /(a*)*b/,
    /(\w+\s?)+$/,
    /^(\d+)*$/,
    /(?:[a-z]+[0-9]*)+#/,
    /(?:x+x+)+y/,
    /(.*a){2,}x/,
    /(?:a|A)+b/i,
    // A pattern's own escaping backslash that its class also accepts.
    /(?:\\?[\\a-z])+!/,
    // A lookahead the engine runs as a pattern of its own.
    /a(?=(?:b+)+c)/,
  ])("flags %s", (re) => {
    expect(catastrophicParts(re)).not.toEqual([]);
  });

  it.each([
    /[a-z]+$/,
    /(?:\\?[a-z])+!/,
    /(?:ab)+c/,
    /(?:a|A)+b/,
    /a{3}b{2,5}c/,
    /(?<![a-z])[a-z]+:/,
    /(?:x[0-9]{1,15}|x[0-9]{16,})+;/,
    // Polynomial, not exponential: bounded by the windows redaction runs in.
    /\d+\d+$/,
    // Nothing after the loop can fail, so the engine never backtracks into it.
    /(a+)+/,
  ])("passes %s", (re) => {
    expect(catastrophicParts(re)).toEqual([]);
  });

  it("refuses syntax it cannot read rather than passing it", () => {
    expect(() => catastrophicParts(/\p{L}+/u)).toThrow(/cannot analyse/);
    expect(() => catastrophicParts(new RegExp(String.raw`[\p{L}]+`))).toThrow(/cannot analyse/);
  });
});

/** Every regex literal in a source file, and the names of the constants it builds with `new RegExp`. */
function patternsIn(file: string): { literals: RegExp[]; composed: string[] } {
  const path = fileURLToPath(new URL(file, import.meta.url));
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const literals: RegExp[] = [];
  const composed: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf("/");
      literals.push(new RegExp(node.text.slice(1, end), node.text.slice(end + 1)));
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "RegExp"
    ) {
      const owner = node.parent;
      composed.push(
        ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name)
          ? owner.name.text
          : `a new RegExp at ${source.getLineAndCharacterOfPosition(node.pos).line + 1}`,
      );
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return { literals, composed };
}

describe("the capture redaction patterns", () => {
  const redaction = patternsIn("./redact-secrets.ts");
  const policy = patternsIn("./capture-policy.ts");

  it("exposes every pattern it builds at run time to this check", () => {
    expect(redaction.composed.sort()).toEqual(Object.keys(COMPOSED_PATTERNS_FOR_TESTS).sort());
    expect(policy.composed).toEqual([]);
  });

  it.each(Object.entries(COMPOSED_PATTERNS_FOR_TESTS))(
    "%s cannot backtrack exponentially",
    (_name, re) => {
      expect(catastrophicParts(re)).toEqual([]);
    },
  );

  it.each([...redaction.literals, ...policy.literals].map((re) => [String(re), re] as const))(
    "%s cannot backtrack exponentially",
    (_label, re) => {
      expect(catastrophicParts(re)).toEqual([]);
    },
  );
});
