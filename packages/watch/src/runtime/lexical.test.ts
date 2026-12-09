// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { lexicalHitOffset, lexicalHits, scanLexical } from "./lexical.js";
import { MAX_PATTERN_TEXT } from "./pattern.js";

describe("reading a text against a lexical arm", () => {
  it("finds every pattern of an arm in one read, with the first match's offset", () => {
    const text = "Ticket QX-1182 closes invoice INV-20481.";
    const scan = scanLexical(
      { terms: ["INV-\\d{5}", "PO-\\d+", "QX-\\d{4}"], match: "regex" },
      text,
    );
    expect(scan.terms).toEqual(["INV-\\d{5}", "QX-\\d{4}"]);
    // The arm's first matching pattern decides the offset: where it ends.
    expect(scan.offset).toBe(text.indexOf("INV-20481") + "INV-20481".length);
    expect(scan.exhausted).toEqual([]);
  });

  it("gives a pattern's offset in the composed text, which is what a reader slices", () => {
    const decomposed = "e\u0301".repeat(500);
    const text = `${decomposed} INV-20481`;
    const offset = lexicalHitOffset({ terms: ["INV-\\d{5}"], match: "regex" }, text);
    const composed = text.normalize("NFC");
    expect(composed.slice(0, offset!)).toMatch(/INV-20481$/);
    expect(offset).toBeLessThan(text.length);
  });

  it("names a pattern that ran out of steps and counts it as not matching", () => {
    let state = 3;
    let text = "";
    for (let i = 0; i < MAX_PATTERN_TEXT; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      text += state & 1 ? "a" : "b";
    }
    const hostile = "(?:[ab]?){45}[ab]*a[ab]{40}#";
    const scan = scanLexical({ terms: [hostile, "b{3}a"], match: "regex" }, text);
    expect(scan.exhausted).toEqual([hostile]);
    // The other pattern of the arm still reads the text.
    expect(scan.terms).toEqual(["b{3}a"]);
  });

  it("keeps literal terms whole-word and their offsets in the text as written", () => {
    const text = "Order XR-4471 shipped; XR 44710 did not.";
    expect(lexicalHits({ terms: ["XR-4471", "ZZ-1"], match: "token" }, text)).toEqual(["XR-4471"]);
    expect(scanLexical({ terms: ["xr-4471"], match: "token" }, text)).toEqual({
      terms: ["xr-4471"],
      offset: 6,
      exhausted: [],
    });
  });
});
