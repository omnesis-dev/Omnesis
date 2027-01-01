// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { BRIEF_HEADER } from "@omnesis/gateway/src/brain/knowledge/orientation-briefs.js";
import { credit, choices, Utility } from "../../../brain-life/awareness/omission-choice.mts";
import { omissions, online } from "../../../brain-life/awareness/omissions.mts";

it("allocates joint credit without counting a necessary companion twice", () => {
  expect(credit([0, 0, 0, 1])).toEqual([0.5, 0.5]);
  expect(credit([0, 1, 1, 1])).toEqual([0.5, 0.5]);
  expect(credit([0, 0, 0, 0, 0, 0, 0, 1])).toEqual([1 / 3, 1 / 3, 1 / 3]);
  expect(credit([0, 0, 0, 1, 0, 0, 0, 1])).toEqual([0.5, 0.5, 0]);
  expect(credit([0])).toEqual([]);
  expect(() => credit([0, 0, 1])).toThrow();
  expect(() => credit([0, Infinity])).toThrow();
});

it("checks the original endpoints after every subset of two horizons", () => {
  const rows = ["dawn", "noon", "dusk", "ash", "birch", "elm"].map((name, i) => [
    "2026-10-" + (20 + i),
    "scheduled",
    name,
    "source:" + i,
  ]);
  const block = {
    zone: "UTC",
    date: "2026-10-20",
    Today: rows.slice(0, 3),
    "This week": rows.slice(3),
    Timing: ["Today rows 2 & 3 overlap by 30 min", "This week row 3 starts 60 min before row 2"],
  };
  const raw = BRIEF_HEADER + JSON.stringify(block);
  const variants = choices(raw, "");
  for (let mask = 0; mask < 64; mask++) {
    const out = variants.render(mask);
    if (!mask) {
      expect(out.text).toBe("");
      continue;
    }
    const {
      Today: day,
      "This week": week,
      Timing = [],
    } = JSON.parse(out.text.slice(BRIEF_HEADER.length));
    const expected = rows.filter((_, i) => mask & (1 << i));
    expect([...day, ...week]).toEqual(expected);
    const position = (kept, name) => kept.findIndex((line) => line[2] === name) + 1;
    const a = position(day, "noon"),
      b = position(day, "dusk");
    const x = position(week, "birch"),
      y = position(week, "elm");
    expect(Timing).toEqual([
      ...(a && b ? ["Today rows " + a + " & " + b + " overlap by 30 min"] : []),
      ...(x && y ? ["This week row " + y + " starts 60 min before row " + x] : []),
    ]);
  }
  expect(() => variants.render(64)).toThrow();
  expect(() => choices(raw.replace("row 3 starts", "row 2 starts"), "")).toThrow();
  expect(() => choices(raw.replace("overlap by", "overlap around"), "")).toThrow();
});

it("decides every simultaneous request before fitting and freezes the rule across transfer", () => {
  // A synthetic constant feature. The row is neither top-ranked nor protected.
  const scene = (now, utility) => {
    const empty = { bytes: 0, mask: 0, hits: 0, hints: 0, rows: 0 };
    const original = { bytes: 100, mask: 1, hits: utility, hints: 0, rows: 1 };
    return {
      now,
      shares: [utility],
      costs: [empty, original],
      original,
      features: [{ bits: 1, locked: false, rank: 1, x: [1] }],
    };
  };
  const model = new Utility();
  const first = online(
    [...Array.from({ length: 30 }, () => scene(1, 0)), scene(2, 0)],
    model,
    true,
  );
  expect(first.slice(0, 30).every((o) => o.learned.mask === 1)).toBe(true);
  expect(first[30].learned.mask).toBe(0);
  const held = online(
    [scene(3, 0), scene(3, 1), ...Array.from({ length: 70 }, () => scene(4, 1))],
    model,
    false,
  );
  expect(held.every((o) => o.learned.mask === 0)).toBe(true);
  expect(held[1].oracle.mask).toBe(1);
  expect(held[0].oracle.mask).toBe(0);
  expect(() => online([scene(3, 0), scene(2, 1)], model, true)).toThrow();
});

it("charges the full regenerated directory and checks every bounded choice", () => {
  const results = omissions();
  for (const [name, rows] of Object.entries(results)) {
    const original = rows[0];
    expect(original.subsets).toBeGreaterThanOrEqual(original.n);
    expect(original.subsets).toBeLessThanOrEqual(original.n * 64);
    for (const row of rows) {
      expect(row.hits + row.lostParts).toBe(original.hits);
      expect(row.rows).toBeLessThanOrEqual(original.rows);
      expect(row.bytes).toBe(
        row.highlight + original.bytes - original.highlight + row.restoredBytes,
      );
      if (row.name.toLowerCase().endsWith("oracle")) {
        expect(row.hints).toBe(original.hints);
        expect(row.hits).toBe(original.hits);
      }
      if (name.startsWith("direct") || name.startsWith("blank")) expect(row.restoredBytes).toBe(0);
    }
  }
  expect(results.late.some((row) => row.directoryGrowth > 0 && row.restoredBytes > 0)).toBe(true);
}, 30000);
