// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { extractFileEmbeds } from "./embeds.js";

describe("extractFileEmbeds", () => {
  test.each([
    ["a file", "![[photo.png]]", ["photo.png"]],
    ["a page of a PDF", "![[doc.pdf#page=3]]", ["doc.pdf"]],
    ["an alias", "![[sub/rec.m4a|interview]]", ["sub/rec.m4a"]],
    ["a size inside a table", "| ![[photo.png\\|100]] |", ["photo.png"]],
    ["an encoded Markdown path", "![alt](relative%20path.png)", ["relative path.png"]],
    ["a bracketed Markdown path", '![alt](<my photo.png> "Title")', ["my photo.png"]],
    ["a Markdown title", '![alt](../photo.png "Title")', ["../photo.png"]],
    ["parentheses in a name", "![alt](scan(1).png)", ["scan(1).png"]],
    ["an encoded hash in a name", "![alt](scan%231.png#page=2)", ["scan#1.png"]],
    ["a stray percent sign", "![alt](100%.png)", ["100%.png"]],
    ["an upper-case extension", "![[IMG_1.JPG]]", ["IMG_1.JPG"]],
    ["both forms in order, once each", "![a](b.png) ![[a.png]] ![[b.png|9]]", ["b.png", "a.png"]],
    ["an embedded note", "![[other note]] ![[other.md]] ![[v1.2 plan]]", []],
    ["a plain link to a file", "[[photo.png]] [a](photo.png)", []],
    ["a picture on the web", "![a](https://example.com/a.png) ![b](//example.com/b.png)", []],
    ["data and file addresses", "![a](data:image/png;base64,AAAA) ![b](file:///etc/a.png)", []],
    ["a type Omnesis cannot read", "![[board.canvas]] ![[archive.zip]]", []],
    ["inline code", "Write `![[photo.png]]` to embed", []],
    ["a fenced block", "```md\n![[photo.png]]\n```\n![[real.png]]", ["real.png"]],
    ["a fence inside a quote", "> ~~~\n> ![[photo.png]]\n> ~~~\n![[real.png]]", ["real.png"]],
    ["a longer fence holding a shorter one", "````\n```\n![[photo.png]]\n````", []],
  ])("%s", (_name, content, links) => {
    expect(extractFileEmbeds(content)).toEqual(links);
  });

  test("a hostile line costs time in proportion to its length", () => {
    const started = performance.now();
    for (const part of ["![[", "![", "![a](", "![a]((", "`", "![[a|"]) {
      expect(extractFileEmbeds(`![${part.repeat(100_000)}`)).toEqual([]);
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
