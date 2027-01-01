// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { it, expect } from "vitest";
import { bank, histories, credit } from "../../../brain-life/companions/histories.mts";
import { difference } from "../../../brain-life/companions/trial.mts";

it("requires distinct originals and an available follow-up clue", () => {
  const cases = bank();
  expect(cases.length).toBeGreaterThan(2);
  expect(new Set(cases.map((s) => s.language)).size).toBeGreaterThan(1);
  for (const error of [
    { witnesses: [1, 1] },
    { witnesses: [0, 99] },
    { followUp: "unseen archway" },
    {
      records: cases[0].records.map((record, i) =>
        i === cases[0].witnesses[1] ? ["Garden log", "Count the daffodils."] : record,
      ),
    },
  ]) {
    expect(() => histories([{ ...cases[0], ...error }, cases[1]])).toThrow();
  }
  expect(() => histories([cases[0], cases[0]])).toThrow();
});

it("requires both readings and separates an added companion from a reorder", () => {
  const wanted = ["a", "b"];
  expect(credit(wanted, ["a", "a"], ["a"])).toEqual({ first: 0, both: 0 });
  expect(credit(wanted, ["b"], ["a"])).toEqual({ first: 0, both: 1 });
  expect(credit(wanted, ["b", "a"], [])).toEqual({ first: 1, both: 1 });
  expect(difference(["a", "b"], ["b", "a"], "b")).toEqual({ changed: 1, newlySelected: 0 });
  expect(difference(["a", "c"], ["a", "b"], "b")).toEqual({ changed: 1, newlySelected: 1 });
});
