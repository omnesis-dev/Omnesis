// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — browser modules are plain JavaScript.
import { describe, expect, it } from "vitest";
import { splitTextLinks } from "./text-links.js";

describe("splitTextLinks", () => {
  it.each([
    ["https://example.com/a?s=12", [["https://example.com/a?s=12", "https://example.com/a?s=12"]]],
    ["See https://example.com/a. Then (www.example.org/b_(c)).", [["https://example.com/a", "https://example.com/a"], ["www.example.org/b_(c)", "https://www.example.org/b_(c)"]]],
    ["HTTP://example.com/x, http://example.org/y", [["HTTP://example.com/x", "http://example.com/x"], ["http://example.org/y", "http://example.org/y"]]],
    ["notes.md, maya@example.com, javascript:alert(1), www., https://", []],
    ["https://example.com@example.org/login", []],
    ["", []],
  ])("finds the web addresses in %j", (text, links) => {
    const segments = splitTextLinks(text);
    expect(segments.filter((s) => s.href).map((s) => [s.text, s.href])).toEqual(links);
    expect(segments.map((s) => s.text).join("")).toBe(text);
  });
});
