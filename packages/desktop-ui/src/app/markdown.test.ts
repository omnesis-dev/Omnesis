// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { inlineSpans, markdownBlocks } from "./markdown.js";

describe("markdown", () => {
  it("reads every block kind", () => {
    const blocks = markdownBlocks(
      [
        "# Trail plan",
        "",
        "Meet at **nine**.",
        "Bring water.",
        "",
        "- Boots",
        "  - Laces",
        "- [x] Map",
        "2. Second",
        "> Quoted",
        "> twice",
        "```sh",
        "echo *hi*",
        "```",
        "---",
        "| Who | When |",
        "|---|:-:|",
        "| Maya | 9 |",
      ].join("\n"),
    );
    expect(blocks.map(({ kind, level }) => [kind, level])).toEqual([
      ["heading", 1],
      ["paragraph", undefined],
      ["bullet", 1],
      ["bullet", 2],
      ["task", 1],
      ["numbered", 1],
      ["quote", undefined],
      ["code", undefined],
      ["rule", undefined],
      ["table", undefined],
    ]);
    expect(blocks[1]!.spans).toEqual([
      { text: "Meet at " },
      { text: "nine", bold: true },
      { text: ".\nBring water." },
    ]);
    expect(blocks[7]).toEqual({ kind: "code", language: "sh", spans: [{ text: "echo *hi*" }] });
    expect(blocks[9]!.rows).toEqual([
      { cells: [[{ text: "Who" }], [{ text: "When" }]] },
      { cells: [[{ text: "Maya" }], [{ text: "9" }]] },
    ]);
  });

  it("reads links, code and emphasis inside a line", () => {
    expect(
      inlineSpans("See [the *plan*](https://example.com/a_(b)) or https://example.org/x."),
    ).toEqual([
      { text: "See " },
      { text: "the ", link: "https://example.com/a_(b)" },
      { text: "plan", italic: true, link: "https://example.com/a_(b)" },
      { text: " or " },
      { text: "https://example.org/x", link: "https://example.org/x" },
      { text: "." },
    ]);
    expect(inlineSpans("a `b*c*` ~~d~~ \\*e\\* snake_case_name")).toEqual([
      { text: "a " },
      { text: "b*c*", code: true },
      { text: " " },
      { text: "d", strike: true },
      { text: " *e* snake_case_name" },
    ]);
  });

  it.each(["*", "_", "[", "`", "**a ", "[a](", "~~"])("reads a run of %s", (mark) => {
    const text = mark.repeat(4000);
    const spans = markdownBlocks(text).flatMap((block) => block.spans ?? []);
    expect(spans.map((span) => span.text).join("").length).toBeLessThanOrEqual(text.length);
  });

  it("keeps raw HTML as text and closes an unfinished code fence at the end", () => {
    expect(markdownBlocks("<b>hi</b>\n\n```\nleft open")).toEqual([
      { kind: "paragraph", spans: [{ text: "<b>hi</b>" }] },
      { kind: "code", spans: [{ text: "left open" }] },
    ]);
  });
});
