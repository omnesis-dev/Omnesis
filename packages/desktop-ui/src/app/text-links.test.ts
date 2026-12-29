// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { linkedSpans } from "./text-links.js";

describe("linkedSpans", () => {
  it.each<[string, [string, string][]]>([
    ["https://example.com/a?s=12", [["https://example.com/a?s=12", "https://example.com/a?s=12"]]],
    [
      "See https://example.com/a. Then (www.example.org/b_(c)).",
      [
        ["https://example.com/a", "https://example.com/a"],
        ["www.example.org/b_(c)", "https://www.example.org/b_(c)"],
      ],
    ],
    [
      "HTTP://example.com/x, http://example.org/y",
      [
        ["HTTP://example.com/x", "HTTP://example.com/x"],
        ["http://example.org/y", "http://example.org/y"],
      ],
    ],
    ["notes.md, maya@example.com, javascript:alert(1), www., https://", []],
    ["https://example.com@example.org/login", []],
    ["", []],
  ])("finds the web addresses in %j", (text, links) => {
    const spans = linkedSpans(text);
    expect(spans.filter((span) => span.link).map((span) => [span.text, span.link])).toEqual(links);
    expect(spans.map((span) => span.text).join("")).toBe(text);
  });
});
