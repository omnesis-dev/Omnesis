// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { textChanges, type TextChanges } from "./policy-diff.js";
import type { DiffLine } from "../../protocol/shapes.js";

const rows = ({ pages }: TextChanges): DiffLine[] => pages.flat();
const text = ({ spans }: DiffLine): string => spans.map((span) => span.text).join("");
const marked = ({ spans }: DiffLine): string[] =>
  spans.filter(({ highlight }) => highlight).map((span) => span.text);
const numbered = (word: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${word} ${index}`);

describe("the comparison of two policy texts", () => {
  it("shows a replaced line as its old text and then its new text, each with its own changes", () => {
    const [first, removed, added, last] = rows(
      textChanges("first\nshare 3 days\nlast", "first\nshare 7 days\nlast"),
    );
    expect([first, removed, added, last].map((row) => row?.kind)).toEqual([
      "same",
      "removed",
      "added",
      "same",
    ]);
    expect([text(removed!), text(added!)]).toEqual(["share 3 days", "share 7 days"]);
    expect([marked(removed!), marked(added!)]).toEqual([["3"], ["7"]]);
  });

  it("marks whole words, even where two different ones share a letter", () => {
    const [removed, added] = rows(
      textChanges("| Health | Approval required |", "| Health | Deny |"),
    );
    expect(text(removed!)).toBe("| Health | Approval required |");
    expect(marked(removed!)).toEqual(["Approval required"]);
    expect(marked(added!)).toEqual(["Deny"]);
  });

  it("numbers each line by its place in the texts that hold it", () => {
    const shown = rows(textChanges("a\nb\nc\nd\ne\nf\nold", "a\nb\nc\nd\ne\nf\nnew\nmore"));
    expect(shown.map(({ kind, before, after }) => [kind, before, after])).toEqual([
      ["same", 1, 1],
      ["same", 2, 2],
      ["gap", undefined, undefined],
      ["same", 5, 5],
      ["same", 6, 6],
      ["removed", 7, undefined],
      ["added", undefined, 7],
      ["added", undefined, 8],
    ]);
  });

  it("never cuts an accent or an emoji in two", () => {
    const [removed, added] = rows(textChanges("cafe 👩\u200d💻", "cafe\u0301 👩\u200d🔬"));
    expect(marked(removed!)).toEqual(["cafe", "👩\u200d💻"]);
    expect(marked(added!)).toEqual(["cafe\u0301", "👩\u200d🔬"]);
  });

  it("leaves out long unchanged stretches, but not the lines around a change", () => {
    const common = numbered("line", 20);
    const shown = rows(
      textChanges(
        [...common, "old", ...common].join("\n"),
        [...common, "new", ...common].join("\n"),
      ),
    );
    expect(shown.map(text)).toEqual([
      "line 0",
      "line 1",
      "16 unchanged lines",
      "line 18",
      "line 19",
      "old",
      "new",
      "line 0",
      "line 1",
      "16 unchanged lines",
      "line 18",
      "line 19",
    ]);
    expect(rows(textChanges("a\nb\nc\nd\ne\nold", "a\nb\nc\nd\ne\nnew"))).toHaveLength(7);
  });

  it("pages through a text that changed everywhere without hiding a line", () => {
    const changes = textChanges(
      numbered("before", 3_000).join("\n"),
      numbered("after", 3_000).join("\n"),
    );
    expect(changes).toMatchObject({ added: 3_000, removed: 3_000 });
    expect(changes.pages.map(({ length }) => length)).toEqual(Array(6).fill(1_000));
  });

  it("finds no changes between equal texts", () => {
    const changes = textChanges("one\ntwo", "one\ntwo");
    expect(changes).toMatchObject({ added: 0, removed: 0 });
    expect(changes.pages).toHaveLength(1);
  });
});
