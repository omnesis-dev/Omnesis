// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { cutoff, describe, keep, learn } from "../../../brain-life/sections/risk.mts";
import { evidence, packet, price } from "../../../brain-life/sections/trim.mts";

it("protects the top two, keeps ties and includes gaps only for a prefix", () => {
  const scores = [0.01, 0.02, 0.2, 0.4, 0.1];
  expect(keep(scores, 0.4, "prefix")).toEqual([true, true, true, true, false]);
  expect(keep(scores, 0.4, "select")).toEqual([true, true, false, true, false]);
  expect(keep([0], 1, "select")).toEqual([true]);
  expect(keep([], 0, "full")).toEqual([]);
  expect(() => keep([NaN], 0.3, "select")).toThrow(/Invalid/);
});

const example = (group, x, required = true) => ({
  group,
  values: [[0], [0], [x]],
  needed: [true, false, required],
});
it("takes a single worst score across all questions about a subject", () => {
  const rows = Array.from({ length: 40 }, (_, i) => example(String(i), 0.11 + i / 100));
  const get = (rows) => cutoff(rows, (vs) => vs.map(([x]) => x));
  expect(get(rows)).toEqual({ groups: 40, order: 2, threshold: 0.12 });
  expect(get([...rows, example("0", 0.01), example("0", 0.01)])).toEqual(get(rows));
  expect(get([...rows, example("3", 0.02)])).toEqual({ ...get(rows), threshold: 0.11 });
  expect(get([...rows, example("3", 0.02, false)])).toEqual(get(rows));
  expect(get(rows.slice(0, 10)).threshold).toBe(0);
  expect(() => get([example("0", NaN)])).toThrow(/Invalid/);
});

it("uses only local rank and lexical relationships as predictors", () => {
  const request = "In which cupboard did we put the fabric?";
  const docs = [
    { title: "Storage", content: "The tools are in the shed." },
    { title: "Cabinet", content: "The fabric goes in the green cupboard." },
    { title: "Bottles", content: "Empty bottles can go on the shelves." },
  ];
  const values = describe(request, docs);
  expect(
    describe(
      request,
      docs.map((d, i) => ({ ...d, id: i, expected: true })),
    ),
  ).toEqual(values);
  const score = learn([{ group: "g", values, needed: [false, true, false] }]);
  expect(score(values)[1]).toBeGreaterThan(score(values)[2]);
  expect(() => learn([{ group: "g", values, needed: [true] }])).toThrow(/Misaligned/);
});

it("counts lost evidence even if the initial search already missed another document", () => {
  const use = [true, true, false];
  expect(evidence([false, true, true], 3, use)).toMatchObject({
    essential: 1,
    partial: 1,
    lost: 1,
    lostComplete: 0,
  });
  expect(evidence([false, true, true], 2, use)).toMatchObject({ complete: 0, lostComplete: 1 });
  expect(evidence([false, false, false], 0, use)).toMatchObject({
    complete: 0,
    clean: 0,
    absentReads: 2,
  });
  expect(evidence([true, true, false], 2, use)).toMatchObject({ complete: 1, clean: 1 });
});

it("prices a shorter packet including its notice and preserves the original delivery", () => {
  const docs = new Map([
    ["first", "水"],
    ["other", "Second".repeat(80)],
  ]);
  const text = JSON.stringify({
    kind: "document.batch",
    note: "keep",
    items: [...docs].map(([documentId, content]) => ({
      kind: "document",
      ref: { documentId },
      document: { content, channel: "retained" },
    })),
  });
  const full = packet(text, docs);
  expect(price(full, [true, true])).toBe(Buffer.byteLength(text));
  expect(price(full, [true, false])).toBeGreaterThan(
    Buffer.byteLength(JSON.stringify({ ...full, items: full.items.slice(0, 1) })),
  );
  expect(price(full, [true, false])).toBeLessThan(Buffer.byteLength(text));
  expect(() => packet(text, new Map([...docs].reverse()))).toThrow(/differs/);
  expect(() => packet(text.replace("水", "山"), docs)).toThrow(/differs/);
  expect(() => price(full, [true])).toThrow(/Misaligned/);
  expect(full.items).toHaveLength(2);
});
