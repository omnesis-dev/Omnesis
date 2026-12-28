// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { excerpt, highlighted, passage, searchTerms } from "./snippet.js";

describe("snippets", () => {
  it("keeps only the words an item can contain", () => {
    expect(searchTerms('budget from:maya "road trip" a (plan)')).toEqual([
      "budget",
      "road",
      "trip",
      "plan",
    ]);
  });

  it("leaves out a filter whose value is quoted words", () => {
    expect(searchTerms('trip from:"Maya Reeves" budget')).toEqual(["trip", "budget"]);
  });

  it("shows the match of a text without spaces between its words", () => {
    const text = `${"春の庭".repeat(60)}種まき${"夏の庭".repeat(100)} 終わり`;
    expect(excerpt(text, ["種まき"])).toContain("種まき");
  });

  it("marks matches whatever their case and accents", () => {
    expect(highlighted("Zürich and ZURICH", ["zurich"])).toEqual([
      { text: "Zürich", bold: true, highlight: true },
      { text: " and " },
      { text: "ZURICH", bold: true, highlight: true },
    ]);
  });

  it("puts the body before the fields that repeat the row, except a field that matched", () => {
    const chunk = "# Trip\n**From:** Maya Reeves\n**Label:** Travel\n---\nWe leave **early**.";
    expect(passage(chunk, ["leave"])).toBe("We leave early.");
    expect(passage(chunk, ["travel"])).toBe("Label: Travel · We leave early.");
    expect(passage("# Trip\n**From:** Maya Reeves", [])).toBe("From: Maya Reeves");
  });

  it("starts near the first match of a long text", () => {
    const text = `${"filler words ".repeat(30)}the answer ${"more text ".repeat(40)}`;
    const short = excerpt(text, ["answer"]);
    expect(short).toMatch(/^….{0,40}the answer /);
    expect(short.length).toBeLessThan(250);
    expect(short.endsWith("…")).toBe(true);
  });
});
