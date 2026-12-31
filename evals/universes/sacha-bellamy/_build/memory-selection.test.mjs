// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { choices } from "../../../brain-life/sections/margins.mts";
import { fit, probabilities, recommend } from "../../../brain-life/sections/fit.mts";
import { unpack as read, summarize, frontier } from "../../../brain-life/sections/selection.mts";

const empty = { ids: [], features: [], bytes: 0 };
const row = (ids, ...features) => ({ ids, features, bytes: 27 });
const candidates = ["Bronze tabs", "Waxed linen", "Canvas"].map((body, i) => ({
  doc: "d" + i,
  claimId: "c" + i,
  heading: null,
  body,
  claim: body,
  section: "Materials",
  units: 748,
  bytes: 800,
}));
const data = {
  gate: "eligible",
  question: "What were the tabs made of and which linen did we use?",
  title: "Foil chest",
  pageId: "p",
  candidates,
  headerBytes: 300,
  budgetUnits: 1500,
};

it("counts distinct originals and actual JSON delimiters in units and bytes", () => {
  const all = choices({
    ...data,
    candidates: candidates.concat({
      ...candidates[0],
      claimId: "c7",
      claim: "Tabs for the hinges",
    }),
  });
  expect(all).toHaveLength(7);
  expect(all.filter((r) => r.ids.length === 2)).toHaveLength(3);
  expect(all.find((r) => r.ids.length === 2).bytes).toBe(1903);
  expect(choices({ ...data, budgetUnits: 1498 })).toHaveLength(4);
  expect(choices({ ...data, budgetUnits: 749 })).toEqual([empty]);
  for (const update of [
    { gate: "denied" },
    { question: "?" },
    { question: "a".repeat(481) },
    { title: null },
    { candidates: Array(17).fill(candidates[0]) },
  ]) {
    expect(choices({ ...data, ...update })).toEqual([empty]);
  }
});

it("is invariant to labels and reordered candidates, and keeps ambiguous ties closed", () => {
  const a = choices(data);
  const b = choices({
    ...data,
    candidates: candidates
      .slice()
      .reverse()
      .map((r) => ({ ...r, doc: "renamed-" + r.doc })),
  });
  const canonical = (choices) =>
    choices
      .map((r) => ({
        key: r.ids
          .map((id) => id.replace(/^renamed-/u, ""))
          .sort()
          .join("/"),
        features: r.features,
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
  expect(canonical(a)).toEqual(canonical(b));
  const tied = [empty, row(["a"], 2), row(["b"], 2)];
  expect(recommend(tied, [1], 0).pick).toBe(empty);
  expect(recommend(tied.slice(0, 1), [1], 0).score).toBe(0);
});

it("learns the smallest sufficient set relative to the option to skip", () => {
  const options = [empty, row(["a"], 1, -1), row(["b"], -1, 1), row(["a", "b"], 2, 2)];
  const samples = options
    .slice(1)
    .map((_, i) => ({ options: [empty, row(["a"], 1), row(["b"], -1)], target: i !== 2 ? 1 : 0 }));
  const weights = fit(samples, 0.25);
  expect(weights[0]).toBeGreaterThan(0);
  expect(fit(samples, 0.25)).toEqual(weights);
  expect(probabilities(options, [0, 0])).toEqual([0.25, 0.25, 0.25, 0.25]);
  expect(probabilities(options, [1000, 1000])[3]).toBe(1);
  expect(recommend(options, [0, 0], 0.05).score).toBeCloseTo(0.7);
  expect(recommend(options, [1, 1], 0.1).pick.ids).toEqual(["a", "b"]);
  expect(() => probabilities(options, [])).toThrow();
  expect(() => probabilities([options[1]], [])).toThrow();
  expect(() => probabilities(options, [Infinity, 0])).toThrow();
  expect(() => fit([], 2)).toThrow();
  expect(() => fit([{ options, target: 4 }], 2)).toThrow();
});

it("uses the answer key only for grading and detects broken joins", () => {
  const root = mkdtempSync(join(tmpdir(), "selection-fixture-"));
  const put = (name, value) =>
    writeFileSync(join(root, name + ".jsonl"), JSON.stringify({ id: "j", ...value }) + "\n");
  const gold = { page: "p", kind: "compound", need: ["d0", "d1"], quotes: ["Bronze", "linen"] };
  try {
    put("assignment", { book: "example", mode: "ordinary", opened: ["d0"], bytes: 1102 });
    put("candidates", data);
    put("gold", gold);
    const [complete] = read(root, ["example"]);
    const pick = complete.options[complete.target];
    expect(pick.ids).toEqual(["d0", "d1"]);
    put("gold", { ...gold, need: [], quotes: [] });
    const [absent] = read(root, ["example"]);
    expect(absent.options).toEqual(complete.options);
    expect(absent.target).toBe(0);
    const rated = [complete, absent].map((r) => ({ ...r, pick, score: 0.8 }));
    expect(summarize(rated, 0.7)).toMatchObject({
      answerable: 1,
      complete: 1,
      opened: 2,
      missing: 1,
      bytes: 3806,
    });
    expect(summarize(rated, 0.9)).toMatchObject({ complete: 0, opened: 0, bytes: 0 });
    expect(summarize(rated, "original")).toMatchObject({
      opened: 2,
      partial: 1,
      complete: 0,
      missing: 1,
    });
    expect(frontier(rated, 3805)).toMatchObject({ total: 2, opened: 0, bytes: 0 });
    expect(frontier(rated, 3806)).toMatchObject({ total: 2, opened: 2, bytes: 3806 });
    expect(read(root, ["another"])).toEqual([]);
    for (const part of [
      { id: "z" },
      { page: "other" },
      { quotes: ["tin", "linen"] },
      { quotes: ["linen"] },
    ]) {
      put("gold", { ...gold, ...part });
      expect(() => read(root, ["example"])).toThrow();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
