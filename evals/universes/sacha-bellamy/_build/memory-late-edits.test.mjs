// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { play, replay, stories } from "../../../brain-life/late-edits/trial.mts";

it("keeps the sets of paired episodes independent", () => {
  const sets = ["stories", "contrast", "changes", "prose"].map((name) =>
    stories(
      JSON.parse(
        readFileSync(
          new URL(`../../../brain-life/late-edits/${name}.json`, import.meta.url),
          "utf8",
        ),
      ),
    ),
  );
  expect(
    sets.map((set) => [set.length, new Set(set.map(({ language }) => language)).size]),
  ).toEqual([
    [36, 6],
    [40, 8],
    [48, 6],
    [64, 8],
  ]);
  expect(stories(sets.flat())).toHaveLength(188);
});

const visit = {
  id: "visit",
  language: "en",
  title: "Ceramics studio inspection JD-76125",
  claim: "Ceramics studio inspection JD-76125 starts at 10:20.",
  later: "Ceramics studio dispatch JD-76125",
  change: "09:45.",
  quiet: "10:20.",
};

it("requires distinct identities, exactly paired headings and two short alternatives", () => {
  const [row] = stories([visit]);
  expect(row).toEqual(visit);
  expect(() => stories([visit, visit])).toThrow();
  expect(() => stories([visit, { ...visit, id: "alternative" }])).toThrow();
  for (const override of [
    { change: visit.quiet },
    { later: "Ceramics studio dispatch JD-76126" },
    { change: "JD-76125 at 09:45." },
    { quiet: "字".repeat(44) },
    { change: "<note>" },
    { unexpected: "field" },
  ])
    expect(() => stories([{ ...visit, ...override }])).toThrow();
});

it("runs the same correction and echo on each side of the first publication", () => {
  const desk = stories([visit]);
  for (const arrival of ["before", "after"]) {
    const withEcho = replay(desk, arrival);
    expect(withEcho).toMatchObject({
      arrives: arrival,
      stories: 1,
      admitted: 1,
      unnecessary: arrival === "after" ? 1 : 0,
      withheld: 1,
      lost: 0,
      paired: 1,
    });
  }
  expect(play(visit, visit.change, "before", [{ ...visit, id: "other" }])).toMatchObject({
    admitted: false,
    withheld: false,
  });
  expect(() => replay(desk, "before", 1)).toThrow("Invalid comparison");
  expect(() => replay(desk, "after", 1)).toThrow("Invalid comparison");
});
