// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  books,
  load,
  scenarios,
  forecast,
  predictions,
} from "../../../brain-life/noticing/predict.mts";
import { anticipate, readings } from "../../../brain-life/noticing/impact.mts";
import { cautionRequest, checkTip } from "../../../brain-life/noticing/caution.mts";
import { majority, reviewView, tally } from "../../../brain-life/noticing/advice.mts";
import { resolveDecision } from "../../../brain-life/noticing/decide.mts";

const sample = load("a")[0];
function dummy(scene) {
  const split = new Intl.Segmenter("und", { granularity: "sentence" });
  const items = scene.records.flatMap((r) => [
    r.title + "\n" + r.body,
    ...Array.from(split.segment(r.body), (s) => s.segment.trim()),
  ]);
  return new Map(items.map((label) => [label, [0, 1]]));
}
it("separates knowledge of later developments from preparation and grading", () => {
  for (const group of ["a", "b", "c", "d"]) {
    const samples = load(group);
    expect(samples).toHaveLength(16);
    expect(new Set(samples.map((n) => n.key)).size).toBe(10);
    for (const n of samples) {
      if (group === "c" || group === "d") {
        const lengths = n.earlier.map((r) => [...r.body].length);
        const target = lengths[n.key - 1];
        expect(lengths.filter((l) => l > target).length).toBeGreaterThanOrEqual(2);
        expect(lengths.filter((l) => l < target).length).toBeGreaterThanOrEqual(2);
      }
      const question = forecast(n.earlier);
      for (const t of [n.why, n.arrival.action, n.arrival.routine])
        expect(question).not.toContain(t);
      const [a, b] = scenarios(n);
      expect(a.records.slice(0, -1)).toEqual(b.records.slice(0, -1));
      expect(a.records.at(-1).title).toBe(b.records.at(-1).title);
      expect(a.records.at(-1).body).not.toBe(b.records.at(-1).body);
      expect(a.pairs).toEqual([["latest", a.records[n.key - 1].id]]);
      expect(b.pairs).toEqual([]);
      const variants = readings(a, new Map(), dummy(a));
      expect(variants.map((v) => v.arms)).toEqual([["all"], ["four", "anticipated"]]);
      for (const { unit } of variants) {
        expect(unit.input).toContain(JSON.stringify(n.arrival.action));
        for (const t of [n.arrival.routine, n.why]) expect(unit.input).not.toContain(t);
        expect(unit.input).not.toContain('"via"');
      }
    }
  }
  expect(() => books([sample, sample])).toThrow();
  expect(() => books([{ ...sample, earlier: sample.earlier.toReversed() }])).toThrow();
  expect(() =>
    books([{ ...sample, arrival: { ...sample.arrival, routine: sample.arrival.action } }]),
  ).toThrow();
});
it("rejects fabricated, duplicate or unbounded predictions", () => {
  const row = { entry: "e4", change: "Our glaze comes in smaller bottles this season." };
  const decode = (...leads) => predictions(sample.earlier, { leads });
  expect(decode(row)).toEqual(new Map([["e4", row.change]]));
  expect(decode(row, row)).toBeUndefined();
  expect(decode({ ...row, entry: "e11" })).toBeUndefined();
  expect(decode({ ...row, change: "" })).toBeUndefined();
  expect(decode({ ...row, change: "x".repeat(201) })).toBeUndefined();
  expect(
    decode(...Array.from({ length: 5 }, (_, i) => ({ ...row, entry: "e" + (i + 1) }))),
  ).toBeUndefined();
});
it("a distinctive future match can advance the earlier source but is absent from the reading", () => {
  const [s] = scenarios(sample);
  const vectors = dummy(s);
  const arrival = s.records.at(-1);
  vectors.set(arrival.title + "\n" + arrival.body, [1, 0]);
  const key = "Fictional incoming status: new date";
  const rank = readings(s, new Map(), vectors);
  const missed = s.records.find((r) => r !== arrival && !rank[1].unit.rows.includes(r));
  const keys = new Map([[missed.id, key]]);
  vectors.set(key, [1, 0]);
  const boosted = readings(s, keys, vectors);
  expect(boosted).toHaveLength(3);
  const updated = boosted.find((r) => r.arms.includes("anticipated")).unit;
  expect(updated.rows).toHaveLength(4);
  expect(updated.input).toContain(JSON.stringify(missed.body));
  expect(updated.input).not.toContain(key);
  vectors.set(key, [0, 1]);
  const past = s.records.slice(0, -1);
  expect(anticipate(past, arrival, keys, vectors)).toEqual(past);
  expect(readings(s, keys, vectors)).toHaveLength(2);
  vectors.delete(key);
  expect(() => readings(s, keys, vectors)).toThrow("Incomplete vector cache");
});
it("rechecks the actual two records against the whole chronology, including omitted alternatives", () => {
  const [scene] = scenarios(sample);
  const unit = readings(scene, new Map(), dummy(scene))[1].unit;
  const verdict = resolveDecision(unit, {
    decision: "different_action",
    advice: { earlier: "e1", consequence: "Reconsider the appointment." },
  });
  const req = cautionRequest(scene, verdict);
  for (const r of scene.records) expect(req.input).toContain(JSON.stringify(r.body));
  expect(req.input).not.toContain(scene.reason);
  const check = {
    existingPlan: unit.rows[0].body,
    failureIfUnchanged: unit.latest.body,
    objection: "Checked the remaining details.",
    assessment: "necessary",
  };
  expect(checkTip(req, check)).toBe("admitted");
  expect(checkTip(req, { ...check, existingPlan: unit.rows[1].body })).toBe("unbound");
  expect(checkTip(req, { ...check, failureIfUnchanged: "" })).toBe("unbound");
  expect(checkTip(req, { ...check, objection: "" })).toBe("invalid");
  expect(checkTip(req, { ...check, assessment: "unnecessary" })).toBe("rejected");
  expect(checkTip(req, { ...check, extra: true })).toBe("invalid");
  expect(() => cautionRequest(scene, { ...verdict, keys: [verdict.keys[0], "e2"] })).toThrow();
});

it("scores one blinded tip per distinct wording, charging the arms that showed it", () => {
  const [a, b] = scenarios(sample);
  function row(scene) {
    const unit = readings(scene, new Map(), dummy(scene))[0].unit;
    const verdict = resolveDecision(unit, {
      decision: "different_action",
      advice: { earlier: "e" + sample.key, consequence: "Use the smaller cylinder." },
    });
    return { id: scene.id, scene, verdict, request: scene.id, arms: ["four", "anticipated"] };
  }
  const pos = row(a),
    neg = row(b);
  const votes = {
    [reviewView(pos).key]: ["111101", "111100", "111101"],
    [reviewView(neg).key]: ["001110", "001110"],
  };
  const decisions = new Map([
    [pos.request, "admitted"],
    [neg.request, "rejected"],
  ]);
  const book = { results: [pos, neg], decisions };
  const ready = new Set([sample.id]);
  const run = (arm = "four", screen = true, set = ready) => tally(book, arm, screen, set, votes);
  expect(run("four", false)).toMatchObject({
    good: 1,
    harmful: 1,
    bad: 1,
    bodyOnly: 1,
    onQuiet: 1,
    complete: 0,
  });
  expect(run()).toMatchObject({ good: 1, harmful: 0, bad: 0, onQuiet: 0, complete: 1 });
  expect(run("anticipated")).toEqual(run());
  expect(run("anticipated", false, new Set())).toMatchObject({
    invalid: 2,
    good: 0,
    harmful: 1,
    complete: 0,
  });
  expect(run("all").offered).toBe(0);
  for (const label of ["invalid", "unbound", undefined]) {
    decisions.set(neg.request, label);
    expect(run()).toMatchObject({ good: 1, invalid: 1, complete: 0 });
  }
  neg.verdict = { kind: "invalid" };
  expect(run("four", false)).toMatchObject({ good: 1, invalid: 1, complete: 0 });
  neg.verdict = { kind: "quiet", decision: "insufficient" };
  expect(run()).toMatchObject({ complete: 1, invalid: 0 });
  expect(() => tally({ ...book, results: [pos, pos] }, "four", true, ready, votes)).toThrow(
    "Duplicate",
  );
  expect(() => tally(book, "four", false, ready, {})).toThrow();
});
it("requires two complete assessments and a third exactly on disagreements", () => {
  expect(majority(["111101", "001110", "111000"])).toBe("111100");
  for (const bad of [
    [],
    ["111101"],
    ["101000", "111101"],
    ["101001", "101001"],
    ["011000", "011000"],
    ["111101", "111101", "001110"],
  ])
    expect(() => majority(bad)).toThrow();
});
