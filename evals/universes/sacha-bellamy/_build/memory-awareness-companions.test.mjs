// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { companions } from "../../../brain-life/awareness/companions.mts";
import { exchanges } from "../../../brain-life/awareness/companion-choice.mts";

const scene = {
  rows: new Map([
    ["task", "today"],
    ["appointment", "today"],
    ["report", "today"],
    ["place", "today"],
    ["crew", "today"],
    ["ticket", "week"],
  ]),
  visible: new Set(["task", "appointment", "report", "ticket"]),
  protected: ["task", "appointment"],
  requests: [
    { id: "first", parts: [["place"], ["place", "ticket"]] },
    { id: "second", parts: [["ticket", "crew"], []] },
    { id: "third", parts: [[]] },
  ],
};

it("shares one opening across calls and credits only complete sets of evidence", () => {
  const constrained = exchanges(scene);
  expect(constrained.original).toEqual({ complete: [], parts: 0 });
  expect(constrained.best).toEqual({ complete: ["first"], parts: 2 });
  expect(exchanges({ ...scene, protected: [] }).best).toEqual({
    complete: ["first", "second"],
    parts: 3,
  });
  expect(exchanges(scene, 4).best.complete).toEqual(["first", "second"]);
});

it("does not pay for a new answer by losing a part of a different answer", () => {
  const requests = [...scene.requests, { id: "partial", parts: [["report"], ["crew"]] }];
  const fixed = exchanges({ ...scene, requests });
  expect(fixed.original).toEqual({ complete: [], parts: 1 });
  expect(fixed.best).toEqual(fixed.original);
  expect(fixed.blocked).toEqual([
    { id: "first", today: 1, week: 0 },
    { id: "second", today: 1, week: 0 },
    { id: "partial", today: 1, week: 0 },
  ]);
  expect(exchanges({ ...scene, protected: ["task", "appointment", "crew"] }).best.parts).toBe(2);
});

it("tries other exchanges after the most valuable addition fails the delivery check", () => {
  const partial = exchanges(scene, 3, (keys) => !keys.has("place"));
  expect(partial.best).toEqual({ complete: ["second"], parts: 1 });
  const denied = exchanges(scene, 3, () => false);
  expect(denied.best).toEqual(denied.original);
  expect(denied.inspected).toBeGreaterThan(0);
});

it("includes a spare row when it lets the regenerated directory fit", () => {
  const sparse = { ...scene, protected: [], requests: scene.requests.slice(0, 1) };
  const choice = exchanges(sparse, 3, (keys) => keys.has("appointment") && keys.has("report"));
  expect(choice.best.complete).toEqual(["first"]);
  expect(() => exchanges({ ...scene, visible: new Set(["missing"]) })).toThrow();
  expect(() =>
    exchanges({ ...scene, rows: new Map([...scene.rows, ["ticket", "today"]]) }),
  ).toThrow();
});

it("retains calibration and budget controls on the actual blank openings", async () => {
  const { all, results } = await companions();
  expect(all).toMatchObject({ probes: 40, instants: 25, openings: 28, answerable: 33, wanted: 61 });
  expect(new Set(results.flatMap((r) => r.probes)).size).toBe(40);
  const atStart = results.find((row) => row.probes.includes("p21"));
  expect(atStart.probes).toContain("p24");
  expect(atStart.probes).not.toContain("p26"); // Same clock, different exclusion.
  for (const r of results) {
    for (const after of [r.after, r.afterFour, r.afterCautious]) {
      for (const k of Object.keys(r.before)) expect(after[k]).toBeLessThanOrEqual(r.before[k]);
    }
    for (const k of ["packed", "expanded", "cautious", "ceiling", "urgent", "four", "relaxed"]) {
      expect(r[k].complete).toEqual(expect.arrayContaining(r.original.complete));
      expect(r[k].parts).toBeGreaterThanOrEqual(r.original.parts);
      expect(r[k].complete.length).toBeLessThanOrEqual(r.answerable);
    }
    expect(r.packed.complete.length).toBeLessThanOrEqual(r.ceiling.complete.length);
    expect(r.ceiling.complete.length).toBeLessThanOrEqual(r.relaxed.complete.length);
    expect(r.cautious.complete.length).toBeLessThanOrEqual(r.expanded.complete.length);
    expect(r.expanded.complete.length).toBeLessThanOrEqual(r.four.complete.length);
    expect(r.blocked.some((v) => r.ceiling.complete.includes(v.id))).toBe(false);
  }
}, 30000);
