// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { desk, mispaired } from "../../../brain-life/interpretations/retrieval.mts";
import { episodes } from "../../../brain-life/interpretations/world.mts";

it("checks who each detail belongs to even when the final set looks right", () => {
  const pairs = [
    ["a", "x"],
    ["b", "y"],
  ];
  expect(mispaired(pairs, ["a", "x", "b", "y"])).toBe(false);
  expect(mispaired(pairs, ["b", "y", "a", "x"])).toBe(false);
  for (const ids of [
    ["a", "y", "b", "x"],
    ["a", "x", "a", "x"],
    ["a", "x", "b", "x"],
    ["x", "a", "b", "y"],
    ["a", "x", "b"],
    ["a", "x", "b", "z"],
  ]) {
    expect(mispaired(pairs, ids)).toBe(true);
  }
});

it("keeps the unrelated uses outside the required evidence and the answer key out of the library", () => {
  for (const bank of ["study", "transfer", "confirm", "contrast", "independent"]) {
    const url = new URL("../../../brain-life/interpretations/" + bank + ".json", import.meta.url);
    const data = episodes(JSON.parse(readFileSync(url, "utf8")));
    const { rows, requests } = desk(data, "collision");
    expect(rows.size).toBe(7 * data.length);
    expect(
      requests.every(
        (q) =>
          q.required.length === 4 &&
          !mispaired(q.pairs, q.required) &&
          q.collisions.length === 2 &&
          q.collisions.every((id) => rows.has(id) && !q.required.includes(id)),
      ),
    ).toBe(true);
    expect(
      [...rows.values()].every(
        (r) => Object.keys(r).sort().join(" ") === "at body channel id title",
      ),
    ).toBe(true);
    const { requests: missing } = desk(data, "absent");
    const { requests: solo } = desk(data, "single");
    const { requests: named } = desk(data, "specific");
    const { requests: clarified } = desk(data, "followup");
    expect(missing.every((q) => q.required.length === 1 && q.opposite.length === 2)).toBe(true);
    expect(solo.every((q) => q.required.length === 2 && !q.opposite.length)).toBe(true);
    expect(
      named.every(
        (q, i) =>
          q.required.length === 2 &&
          q.required.join("|") === clarified[i].opposite.join("|") &&
          q.opposite.join("|") === clarified[i].required.join("|"),
      ),
    ).toBe(true);
  }
});
