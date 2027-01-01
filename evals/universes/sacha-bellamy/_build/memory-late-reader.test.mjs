// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  groups,
  request,
  readAnswer,
  score,
  together,
} from "../../../brain-life/late-edits/read.mts";

const rows = Array.from({ length: 8 }, (_, i) => ({
  id: "example-" + i,
  title: "Sand casting mould " + i,
  claim: "Mould " + i + " is made of cedar.",
  later: "Material selection " + i,
  change: "Switched to pine for this mould.",
  quiet: "Kept cedar and switched the handle.",
}));
const cases = groups(rows);

describe("matched review benchmark", () => {
  it("never shows both alternatives, ids or answer keys to the same reader", () => {
    expect(groups(rows)).toEqual(cases);
    expect(() => groups(rows.slice(1))).toThrow("Incomplete");
    expect(cases).toHaveLength(4);
    expect(new Set(cases.flat().map(({ row, variant }) => row.id + variant)).size).toBe(16);
    for (const group of cases) {
      const letters = JSON.parse(request("direct", group).split("\n").at(-1));
      expect(letters).toEqual(JSON.parse(request("spans", group).split("\n").at(-1)));
      expect(new Set(group.map(({ row }) => row.id)).size).toBe(4);
      for (const [i, { row, variant }] of group.entries()) {
        expect(Object.values(letters)[i]).toEqual({
          title: row.title,
          subject: row.later,
          statement: row.claim,
          message: row[variant],
        });
      }
    }
  });
  it("checks both quotes in the correct pair and keeps invalid or missing votes", () => {
    const g = rows.slice(0, 4).map((row) => ({ row, variant: "change" }));
    const vote = { earlier: "made of cedar", later: "pine", verdict: "review" };
    expect(
      readAnswer("spans", g, {
        A: vote,
        B: { ...vote, earlier: "Mould 3" },
        C: { ...vote, later: "handle" },
        D: { ...vote, later: "." },
      }),
    ).toEqual(["review", "invalid", "invalid", "invalid"]);
    expect(
      readAnswer("direct", g, {
        A: "review",
        B: "holds",
        C: "unclear",
        D: "no",
      }),
    ).toEqual(["review", "holds", "unclear", "invalid"]);
    expect(readAnswer("direct", g, undefined)).toEqual(Array(4).fill("missing"));
    expect(readAnswer("spans", g, { A: vote, B: vote, C: vote, E: vote })).toEqual(
      Array(4).fill("invalid"),
    );
  });
  it("requires an explicit correct disposition in both worlds and counts all assignments", () => {
    const one = new Map([
      ["example-0/change", "review"],
      ["example-0/quiet", "holds"],
      ["example-1/change", "review"],
      ["example-1/quiet", "review"],
      ["example-2/change", "review"],
      ["example-2/quiet", "unclear"],
    ]);
    expect(score(rows, one)).toMatchObject({
      episodes: 8,
      caught: 3,
      missed: 5,
      held: 1,
      unnecessary: 1,
      precision: 0.75,
      pairs: 1,
      unclear: 1,
      missing: 10,
      invalid: 0,
    });
    const two = new Map(one);
    two.set("example-1/quiet", "holds");
    two.set("example-2/change", "invalid");
    two.delete("example-0/quiet");
    expect(score(rows, together(one, two))).toMatchObject({
      pairs: 0,
      caught: 2,
      unnecessary: 0,
      precision: 1,
      missing: 11,
      unclear: 2,
      invalid: 1,
    });
  });
});
