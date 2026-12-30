// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { bankRows, filings, fresh } from "../../../brain-life/stages/boundaries.mts";
import { reframe } from "../../../brain-life/stages/source-order.mts";

it("compares the same sixty pairs and all 96 earlier pairs without sharing the expected label", () => {
  const rows = bankRows("new");
  const prior = bankRows("familiar");
  expect(prior).toHaveLength(96);
  expect(rows).toHaveLength(60);
  expect(new Set([...rows, ...prior].map((p) => p.claim)).size).toBe(156);
  expect(rows.filter((p) => p.yes.length === 2)).toHaveLength(30);
  expect(rows.filter((p) => p.yes.every((a, i) => a.quote === p.no[i].quote))).toHaveLength(27);
  expect(new Set(rows.map((p) => p.language)).size).toBe(7);
  const byKey = new Map([...rows, ...prior].map((p) => [p.key, p]));
  for (const [bank, n] of [
    ["familiar", 192],
    ["new", 240],
  ]) {
    const samples = filings(bank);
    expect(samples).toHaveLength(n);
    expect(new Set(samples.map(({ unit, arm }) => [unit.key, unit.side, arm].join("-"))).size).toBe(
      n,
    );
    for (const { arm, unit } of samples) {
      const { key, input, request } = unit;
      expect(input).not.toContain(byKey.get(key).why);
      if (arm === "current") {
        expect(bank).toBe("new");
        expect(input).toBe(request.prompt);
      } else {
        expect(arm).toBe("scope");
        const ordinary = reframe(request.prompt, "both");
        const lines = input.split("\n");
        const focus = lines.splice(-4, 2);
        expect(focus[0]).toContain("independent assertions");
        expect(focus[1]).toContain("heading or path");
        expect(lines.join("\n")).toBe(ordinary);
      }
    }
  }
});

it("refuses indistinguishable alternatives and ambiguous quote locations", () => {
  const rows = bankRows("new");
  const first = rows[0];
  expect(() => fresh([{ ...first, yes: first.no }, ...rows.slice(1)])).toThrow("contrast");
  const v = first.yes[0];
  v.before += v.quote;
  expect(() => fresh(rows)).toThrow("Ambiguous");
});
