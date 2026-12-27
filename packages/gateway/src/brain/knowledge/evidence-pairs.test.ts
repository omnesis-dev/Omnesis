// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { evidencePairs } from "./evidence-pairs.js";

function item(id: string, title: string, content = "") {
  return { id, title, content };
}
it("compares distinctive cross-source pairs without treating a shared umbrella as an identity", () => {
  const rows = [
    item("q", "kiln ticket MK-018", "The mercury kiln arrived with a split wall"),
    item("a", "Revised quote", "MK018 quoted again"),
    item("b", "kiln ticket MK-019", "The mercury kiln arrived with a split wall"),
    item("p", "satellite relay", "the support mast buckled"),
    item("c", "Inspection", "satellite relay replaced"),
    item("d", "satellite transit", "transit approved"),
  ];
  expect(evidencePairs(rows)).toEqual([
    ["q", "a"],
    ["p", "c"],
  ]);
  expect(evidencePairs(rows, new Set(["a"]))).toEqual([["q", "a"]]);
});
it("stops duplicate text, tiny clues and high frequency terms from flooding the window", () => {
  const rows = Array.from({ length: 48 }, (_, i) =>
    item(String(i), "Monthly changes", "Read the latest report here."),
  );
  expect(evidencePairs(rows)).toEqual([]);
  const crowded = rows.map((r) => ({ ...r, title: "Confirmation MN-160" }));
  const hits = evidencePairs(crowded);
  expect(hits.length).toBe(8);
  for (const id of hits.flat()) {
    expect(Number(id)).toBeLessThan(16);
    expect(hits.flat().filter((x) => x === id).length).toBeLessThanOrEqual(3);
  }
  expect(
    evidencePairs([item("q", "one", "x".repeat(804) + " ID-205"), item("a", "ID-205")]),
  ).toEqual([]);
});
