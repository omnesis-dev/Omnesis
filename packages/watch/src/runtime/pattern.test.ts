// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  compileWatchPattern,
  composeForPattern,
  MAX_PATTERN_INSTRUCTIONS,
  MAX_PATTERN_LENGTH,
  MAX_PATTERN_TEXT,
  type WatchPattern,
} from "./pattern.js";

function pattern(source: string): WatchPattern {
  const compiled = compileWatchPattern(source);
  if (!compiled.ok) throw new Error(`${source}: ${compiled.problem.message}`);
  return compiled.pattern;
}

function matches(source: string, text: string): boolean {
  return pattern(source).find(text) !== null;
}

function xorshift(seed: number): () => number {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function refusal(source: string): { code: string; message: string } {
  const compiled = compileWatchPattern(source);
  if (compiled.ok) throw new Error(`${source} compiled`);
  return compiled.problem;
}

describe("watch patterns", () => {
  it("match identifiers, words and alternatives anywhere, ignoring case", () => {
    expect(matches("INV-\\d{4,6}", "Please pay inv-20481 by Friday")).toBe(true);
    expect(matches("INV-\\d{4,6}", "Please pay INV-204 by Friday")).toBe(false);
    expect(matches("\\b[A-Z]{2}\\d{6}\\b", "Booking reference QX482913 confirmed")).toBe(true);
    expect(matches("\\b[A-Z]{2}\\d{6}\\b", "Reference QX4829135 confirmed")).toBe(false);
    expect(matches("order\\s*#?\\d+", "your order #5512 has shipped")).toBe(true);
    expect(matches("(?:refund|chargeback)ed", "The payment was refunded.")).toBe(true);
    expect(matches("(?<code>[a-f0-9]{8})", "build 9fa31c07 failed")).toBe(true);
    expect(matches("colou?r", "COLOR")).toBe(true);
    expect(matches("a.c", "a\nc")).toBe(false);
    expect(matches("[^\\d\\s]{3}", "12 34 5")).toBe(false);
    expect(matches("\\x41\\u0042\\u{43}", "abc")).toBe(true);
    expect(matches("\\.com\\b", "visit example.com today")).toBe(true);
  });

  it("treat letters of every script as word characters", () => {
    expect(matches("\\bcafé\\b", "Meet at the Café, at noon")).toBe(true);
    expect(matches("\\bcafé\\b", "cafés")).toBe(false);
    // Decomposed text is composed before matching, as literal terms are.
    expect(matches("café", "café")).toBe(true);
    expect(matches("\\p{Script=Greek}+", "alpha is α")).toBe(true);
    expect(matches("\\P{L}{3}", "abc")).toBe(false);
    expect(matches("[à-ÿ]", "À")).toBe(true);
  });

  it("fold case as the platform's iu flags do, inside a class or out", () => {
    // Long s and the Kelvin sign fold to s and k.
    expect(matches("s", "ſ")).toBe(true);
    expect(matches("ſ", "S")).toBe(true);
    expect(matches("k", "\u212a")).toBe(true);
    expect(matches("[s-t]", "ſ")).toBe(true);
    // A case property ignores case the same way alone and in a class.
    expect(matches("\\p{Lu}", "a")).toBe(new RegExp("\\p{Lu}", "iu").test("a"));
    expect(matches("[\\p{Lu}]", "a")).toBe(matches("\\p{Lu}", "a"));
    expect(matches("[^a]", "A")).toBe(false);
    expect(matches("[\\W]", "S")).toBe(false);
    expect(matches("[\\Wx]", "-")).toBe(true);
  });

  it("read a surrogate pair escape as the one character it names", () => {
    expect(matches("\\uD83D\\uDE00", "smile 😀")).toBe(true);
    expect(matches("\\u{1F600}", "smile 😀")).toBe(true);
    expect(matches("[\\uD83D\\uDE00-\\uD83D\\uDE4F]", "🙂")).toBe(true);
  });

  it("agree with the platform's RegExp on the dialect they share", () => {
    const sources = [
      "ab+c",
      "a(?:b|c)*d",
      "\\bab\\b",
      "\\Bb",
      "x{2,3}y",
      "(?:ab|a)c",
      "[a-c]+d?b",
      "a?b?c?d",
      "(?:a|b)(?:c|d){2}",
      "c[^a]b",
      "(?:a+b+)+c",
      "(?:.a){2,}",
      "d\\s+a",
      "\\d\\D\\w",
      "(?:a*b*)c",
    ];
    // A fixed generator, so a failure names a reproducible text.
    let seed = 42;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    const alphabet = "abcdABCD 1_.\n";
    for (const source of sources) {
      const native = new RegExp(source, "iu");
      for (let i = 0; i < 400; i += 1) {
        const length = next() % 12;
        let text = "";
        for (let j = 0; j < length; j += 1) text += alphabet[next() % alphabet.length];
        expect(matches(source, text), `${source} on ${JSON.stringify(text)}`).toBe(
          native.test(text),
        );
      }
    }
  });

  it("refuses what a linear matcher cannot do, saying what to write instead", () => {
    expect(refusal("(a)\\1")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("(?<x>a)\\k<x>")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("foo(?=bar)")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("foo(?!bar)")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("(?<=x)foo")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("(?<!x)foo")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("(?i)foo")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    const anchor = refusal("^Invoice");
    expect(anchor.code).toBe("REGEX_UNSUPPORTED");
    expect(anchor.message).toContain("\\b");
    expect(refusal("total$")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
    expect(refusal("\\012")).toMatchObject({ code: "REGEX_UNSUPPORTED" });
  });

  it("refuses malformed patterns", () => {
    for (const source of [
      "(abc",
      "abc)",
      "[abc",
      "[]",
      "[z-a]",
      "[\\d-z]",
      "a**",
      "a+*",
      "*a",
      "{3}",
      "a{",
      "a}",
      "\\q",
      "abc\\",
      "\\p{NotAProperty}",
      "\\p",
      "\\xZZ",
      "\\b+",
      "x{3,1}",
      "(?<1x>a)",
    ]) {
      expect(refusal(source).code, source).toBe("REGEX_INVALID");
    }
  });

  it("refuses patterns that would match every document", () => {
    for (const source of ["a*", "(?:xyz)?", "\\b", "a|", "()", "(?:a*b*)*", "x{0,3}"]) {
      expect(refusal(source).code, source).toBe("REGEX_MATCHES_EMPTY");
    }
  });

  it("refuses repeating a part that reads no text, before writing anything out", () => {
    // Nested counts of empty groups and boundaries: written out they once ran
    // to hundreds of thousands of instructions, or exhausted the heap.
    for (const source of [
      "(?:(?:|){1000}){100}x",
      "(?:(?:(?:){1000}){1000}){100}x",
      "(?:(?:(?:|){1000}){1000}){1000}x",
      "(?:\\b\\B)+x",
      "(?:\\b)*x",
      "(?:a{0}){1000}x",
      "(?:){5}x",
    ]) {
      const started = performance.now();
      expect(refusal(source).code, source).toBe("REGEX_INVALID");
      expect(performance.now() - started, source).toBeLessThan(50);
    }
  });

  it("bounds the instructions alternatives and optional copies add", () => {
    const alternatives = `(?:a${"|".repeat(90)}){100}x`;
    expect(refusal(alternatives).code).toBe("REGEX_TOO_COMPLEX");
    expect(refusal("(?:\\b(?:a|)\\B){1000}").code).toBe("REGEX_TOO_COMPLEX");
    expect(pattern("(?:\\w?){99}#").size).toBeLessThanOrEqual(MAX_PATTERN_INSTRUCTIONS + 1);
    expect(pattern("\\b(?:a|b|c|d|e|f|g){4}\\b#").size).toBeLessThanOrEqual(
      MAX_PATTERN_INSTRUCTIONS + 1,
    );
  });

  it("bounds a pattern's length and compiled size", () => {
    expect(refusal("a".repeat(MAX_PATTERN_LENGTH + 1)).code).toBe("REGEX_TOO_COMPLEX");
    expect(refusal(".{0,200}x").code).toBe("REGEX_TOO_COMPLEX");
    expect(refusal("(?:[a-z]{10}){11}").code).toBe("REGEX_TOO_COMPLEX");
    expect(refusal("\\d{2000}").code).toBe("REGEX_TOO_COMPLEX");
    expect(compileWatchPattern("[A-Z]{2}\\d{2}[A-Z0-9]{11,30}").ok).toBe(true);
  });

  it("stays linear on the inputs that stall a backtracking engine", () => {
    // Each of these takes exponential or polynomial time in a backtracking
    // engine on a long run of the repeated character with no final match.
    const run = "a".repeat(200_000);
    expect(pattern("(?:a+)+b").find(run)).toBeNull();
    expect(pattern("(?:a|aa)+b").find(run)).toBeNull();
    expect(pattern("(?:.*a){20}b").find(run)).toBeNull();
    expect(pattern("\\w+\\w+\\w+b").find(run)).toBeNull();
    expect(pattern("(?:a+)+b").find(`${run}b`)).not.toBeNull();
  });

  it("reads a text of many distinct characters as few classes", () => {
    // Every ideograph is a character the pattern never names, so they share
    // one class and the memo keeps hitting.
    let text = "";
    for (let cp = 0x4e00; cp <= 0x9fff; cp += 1) text += String.fromCodePoint(cp);
    text += " ref QX-9921";
    expect(pattern("QX-\\d{4}").search(composeForPattern(text))).toEqual({
      end: text.length,
      exhausted: false,
    });
    expect(pattern("QX-\\d{5}").find(text)).toBeNull();
  });

  it("keeps the earliest match when the memo starts over and the search runs unmemoised", () => {
    // Every arrangement of the last 15 characters is its own state, so random
    // a/b text visits more states than the memo holds, and it starts over
    // until the search stops memoising.
    const random = xorshift(7);
    const chars: string[] = [];
    for (let i = 0; i < 60_000; i += 1) chars.push(random() & 1 ? "a" : "b");
    chars[59_000] = "c";
    chars[59_000 - 15] = "a";
    const search = pattern("[ab]*a[ab]{14}c").search(chars.join(""));
    expect(search).toEqual({ end: 59_001, exhausted: false });
  });

  it("gives up on a text built to defeat it within its step limit, and says so", () => {
    // Every position of a long a/b run is a fresh state for this pattern, and
    // each step from one visits every optional copy.
    const random = xorshift(11);
    let text = "";
    for (let i = 0; i < MAX_PATTERN_TEXT; i += 1) text += random() & 1 ? "a" : "b";
    const hostile = pattern("(?:[ab]?){45}[ab]*a[ab]{40}#");
    const started = performance.now();
    const search = hostile.search(text);
    expect(search).toEqual({ end: null, exhausted: true });
    expect(performance.now() - started).toBeLessThan(2_000);
    // An ordinary pattern reads the same million characters to the end.
    expect(pattern("INV-\\d{4}").search(text)).toEqual({ end: null, exhausted: false });
  });

  it("reads only a bounded prefix of a long text", () => {
    const filler = "x".repeat(MAX_PATTERN_TEXT);
    expect(pattern("ZQ-\\d{3}").find(`${filler} ZQ-123`)).toBeNull();
    expect(pattern("ZQ-\\d{3}").find(`ZQ-123 ${filler}`)).not.toBeNull();
  });

  it("bounds the composed text, which can be longer than the text it came from", () => {
    // U+0958 has no composed form: composing writes it as two characters.
    const expanding = "\u0958".repeat(MAX_PATTERN_TEXT);
    expect(expanding.normalize("NFC").length).toBe(MAX_PATTERN_TEXT * 2);
    expect(composeForPattern(expanding).length).toBe(MAX_PATTERN_TEXT);
  });

  it("reports where its first match ends", () => {
    expect(pattern("\\d{3}").find("ab 12345")).toBe(6);
  });
});
