// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  compileWatchPattern,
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

  it("keeps finding matches after its memo starts over", () => {
    // Every distinct character is a new transition, so this text overflows the
    // memo before it reaches the match.
    let text = "";
    for (let cp = 0x4e00; cp < 0x4e00 + 60_000 && cp <= 0x9fff; cp += 1) {
      text += String.fromCodePoint(cp);
    }
    text += " ref QX-9921";
    expect(pattern("QX-\\d{4}").find(text)).not.toBeNull();
    expect(pattern("QX-\\d{5}").find(text)).toBeNull();
  });

  it("reads only a bounded prefix of a long text", () => {
    const filler = "x".repeat(MAX_PATTERN_TEXT);
    expect(pattern("ZQ-\\d{3}").find(`${filler} ZQ-123`)).toBeNull();
    expect(pattern("ZQ-\\d{3}").find(`ZQ-123 ${filler}`)).not.toBeNull();
  });

  it("reports where its first match ends", () => {
    expect(pattern("\\d{3}").find("ab 12345")).toBe(6);
  });
});
