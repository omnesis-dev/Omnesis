// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { choices } from "../../../brain-life/sections/margins.mts";
import {
  enrich,
  projection,
  quantize,
  robustChoice,
  wording,
} from "../../../brain-life/sections/residual.mts";
import { leaveOneOut } from "../../../brain-life/sections/surface.mts";

it("projects onto a nonnegative span with a stable fallback for collinear records", () => {
  expect(projection(0.6, 0.8, 0)).toBeCloseTo(1, 9);
  expect(projection(0.8, 0.6, 0)).toBe(projection(0.6, 0.8, 0));
  expect(projection(0.2, 0.2, 0.5)).toBeCloseTo(Math.sqrt(0.08 / 1.5), 9);
  expect(projection(-0.3, -0.2, 0.5)).toBe(0);
  expect(projection(0.4, -0.1, 0.4)).toBe(0.4);
  expect(projection(0.5, 0.1, 0.5)).toBe(0.5);
  expect(projection(0.4, 0.4, 1 - 1e-11)).toBe(0.4);
  expect(projection(0.4, -0.4, -1)).toBe(0.4);
  expect(() => projection(NaN, 0, 0)).toThrow();
});

const bodies = ["linen ties", "glass brackets", "glass supports"];
const sample = {
  title: "Archive box",
  question: "Archive box    which ties and brackets?",
  candidates: bodies.map((body, i) => ({
    body,
    claim: body,
    doc: String(i),
    section: "Components",
    units: 400,
    bytes: 500,
  })),
  gate: "eligible",
  headerBytes: 300,
  budgetUnits: 1500,
};
const query = new Map([["which ties and brackets?", new Float32Array([0.6, 0.8])]]);
const doc = quantize(
  new Map([
    ["0", new Float32Array([1, 0])],
    ["1", new Float32Array([0, 1])],
    ["2", new Float32Array([0, 1])],
  ]),
);

it("adds information for complementary texts and none for two paraphrases with the same vector", () => {
  expect(wording(sample)).toBe("which ties and brackets?");
  expect(doc.get("0")).toEqual(new Int8Array([127, 0]));
  const base = choices(sample);
  const augmented = enrich(sample, doc, query, true);
  expect(augmented).toHaveLength(7);
  const permuted = enrich(
    { ...sample, candidates: [...sample.candidates].reverse() },
    doc,
    query,
    true,
  );
  for (const [i, o] of augmented.entries()) {
    const b = base[i];
    expect({ ...o, features: o.features.slice(0, b.features.length) }).toEqual(b);
    const other = permuted.find((v) => v.ids.join() === [...o.ids].reverse().join());
    expect(other.features).toEqual(o.features);
  }
  const parts = (ids) => augmented.find((r) => r.ids.join() === ids).features.slice(-3);
  expect(parts("0,1")[0]).toBeCloseTo(1);
  expect(parts("0,1")[1]).toBeCloseTo(0.2);
  expect(parts("1,2")).toEqual([expect.closeTo(0.8), 0, 1]);
});

it("cannot open an ineligible or oversized record, even if the raw texts are a perfect match", () => {
  for (const change of [
    { gate: "denied" },
    { budgetUnits: 401 },
    { candidates: Array(17).fill(sample.candidates[0]) },
  ]) {
    const options = enrich({ ...sample, ...change }, new Map(), new Map(), true);
    expect(options).toEqual([{ ids: [], bytes: 0, features: [] }]);
  }
  expect(() => enrich(sample, new Map(), query, true)).toThrow();
  expect(() => quantize(new Map([["x", new Float32Array(2)]]))).toThrow();
});

it("leaves out every version of a book once, including its perturbed neighbors", () => {
  const books = Array.from({ length: 7 }, (_, i) => ["text" + i, "variant" + i]);
  const folds = leaveOneOut(books);
  expect(folds).toHaveLength(7);
  for (const [i, fold] of folds.entries())
    expect(fold).toEqual(books.filter((_, j) => i !== j).flat());
  expect(() => leaveOneOut(books.slice(1))).toThrow();
});

it("needs agreement about the same set and tolerates a single dissent", () => {
  const options = [
    { ids: [], features: [], bytes: 0 },
    { ids: ["a"], features: [1], bytes: 10 },
    { ids: ["b"], features: [-1], bytes: 10 },
  ];
  const panel = (n) => Array.from({ length: 7 }, (_, i) => [i < n ? -10 : 10]);
  expect(robustChoice(options, panel(1), 0.05)).toMatchObject({
    score: expect.closeTo(1),
    pick: { ids: ["a"] },
  });
  expect(robustChoice(options, panel(2), 0.05).pick.ids).toEqual([]);
  expect(robustChoice(options, panel(6), 0.05).pick.ids).toEqual(["b"]);
  expect(() => robustChoice(options, [[10]], 0.05)).toThrow();
});
