// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { episodes } from "../../../brain-life/awareness/links-story.mts";
import {
  probeLinks,
  variants,
  sameDay,
  proposedPair,
} from "../../../brain-life/awareness/links.mts";

it.each([
  [12, episodes],
  [18, sameDay()],
  [14, sameDay("companions")],
])("balances the seven variants of %i situations and audits both ID orders", (n, stories) => {
  const { rows, totals, checks, controls } = probeLinks(stories);
  expect(new Set(stories.map((e) => e.id)).size).toBe(n);
  expect(new Set(stories.map((e) => e.question)).size).toBe(n);
  for (const e of stories) {
    expect(new Set([e.question, e.side, e.compare]).size).toBe(3);
    expect(checks.filter((row) => row.id === e.id).map((row) => row.kind)).toEqual([
      "side",
      "compare",
    ]);
    expect(new Set([e.current, e.background, e.previous, e.undated, e.nearby]).size).toBe(5);
    const probes = rows.filter((row) => row.id === e.id);
    expect(probes.map((row) => row.variant)).toEqual(variants);
    expect(probes.filter((row) => row.expected).map((row) => row.variant)).toEqual([
      "standing",
      "both",
      "mixed",
    ]);
    for (const r of probes) {
      expect(r.extra).toBe(r.selected !== null && !r.supported);
      expect(r.supported).toBe(r.selected === "source:c" && r.expected);
      expect(r.previous).toBe(["source:d", "source:g"].includes(r.selected));
      expect(r.proposals).toBeLessThanOrEqual(3);
      if (r.pair) expect(r.current && r.supported).toBe(true);
    }
  }
  expect(totals).toMatchObject({ cases: 7 * n, expected: 3 * n });
  expect(controls).toMatchObject({ cases: 2 * n, required: 3 * n });
  expect(controls.facts).toBe(
    checks.filter((c) => c.target).length +
      checks.filter((c) => c.kind === "compare" && c.current).length,
  );
  for (const k of ["pair", "previous", "current", "extra", "nearby", "supported"])
    expect(totals[k]).toBe(rows.filter((r) => r[k]).length);
  for (const k of ["characters", "proposals"])
    expect(totals[k]).toBe(rows.reduce((n, r) => n + r[k], 0));
});

it("only credits a history proposal after the specific original it explains", () => {
  const current = { ref: "source:a" };
  const distractor = { ref: "source:b" };
  const prior = { ref: "source:c", companion: "source:a" };
  expect(proposedPair([distractor, current, prior])).toBe(true);
  expect(proposedPair([current, distractor, { ...prior, companion: "source:b" }])).toBe(false);
  expect(proposedPair([prior, current])).toBe(false);
  expect(proposedPair([distractor, prior])).toBe(false);
});
