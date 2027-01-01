// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { boundaries } from "../../../brain-life/awareness/boundaries.mts";
import { occurrences } from "../../../brain-life/awareness/occurrences.mts";
import { focusProbe } from "../../../brain-life/awareness/links-focus.mts";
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

it("keeps the two missing notes out of the 64 answerable requests and counts unnecessary reads", () => {
  const { rows, totals, single, joint, missing } = focusProbe();
  expect(rows).toHaveLength(96);
  expect(new Set(rows.map((r) => r.id)).size).toBe(16);
  expect(totals).toMatchObject({ cases: 96, required: 128 });
  expect([single.cases, joint.cases, missing.cases]).toEqual([32, 32, 32]);
  expect(missing.complete).toBe(0);
  for (const r of rows) {
    expect(r.hits + r.extra).toBe(r.selected.length);
    if (r.kind === "missingFirst") expect(r.selected).not.toContain("first");
    if (r.kind === "missingSecond") expect(r.selected).not.toContain("second");
    if (r.paired) expect(r).toMatchObject({ hits: 2, required: 2, primary: true, complete: true });
  }
});

it("opens only the named local occurrence across calendar changes, keeping missing days empty", async () => {
  const result = await occurrences();
  expect(result).toMatchObject({
    planned: 60,
    missing: 12,
    hit: 60,
    only: 60,
    otherDates: 0,
    wrongWhenMissing: 0,
  });
  expect(result.max).toBeLessThanOrEqual(1350);
  expect(await occurrences(true)).toEqual(result);
}, 30000);

it("reserves out-of-week results for the requested civil date and confirms every original", async () => {
  for (const reverse of [false, true]) {
    const result = await boundaries(reverse);
    expect(result).toMatchObject({
      planned: 56,
      missing: 56,
      found: 56,
      only: 56,
      openedElsewhere: 0,
      wrongWhenMissing: 0,
    });
    expect(result.max).toBeLessThanOrEqual(1350);
  }
}, 30000);
