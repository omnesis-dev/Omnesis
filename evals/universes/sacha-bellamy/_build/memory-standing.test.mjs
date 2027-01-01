// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { catalog } from "../../../brain-life/standing/cases.mjs";
import { parse, assess } from "../../../brain-life/standing/score.mjs";
import { timeline } from "../../../brain-life/standing/timeline.mjs";
import { demo } from "../../../brain-life/standing/trial.mjs";

const { rows, keys } = catalog("demo");
const source = (id) => ({ id, created: "2026-04-15T08:00:00Z" });
const stub = {
  initial: source("a"),
  incoming: source("b"),
  independent: source("c"),
  event: source("d"),
};
const highlights = (...Today) =>
  "\n\n## Brain highlights (data)\nVerify all records.\n" +
  JSON.stringify({
    date: "2026-04-15",
    zone: "UTC",
    Today,
    "This week": [],
  });
const root = (text) => "\n\n## Maintained orientation (data)\n" + JSON.stringify({ text });
const read = (visible, phase = "arrival") =>
  assess(rows[0], keys[0], stub, { phase, visible }).flags;
const old = ["2026-04-15 08:00", "recorded", rows[0][1], "wiki:thread", "source:a"];
it("charges a stale assertion on either surface even when the other has been repaired", () => {
  expect(read(root(old[2]))).toMatchObject({ lifeWrong: true, briefWrong: false });
  expect(read(highlights(old))).toMatchObject({ lifeWrong: false, todayWrong: true });
  const fresh = ["2026-04-15 17:30–18:00", "scheduled", rows[0][7][0], "source:d"];
  expect(read(root(old[2]) + highlights(fresh))).toMatchObject({
    wrong: true,
    conflict: true,
    calendar: true,
  });
  expect(read(highlights([...fresh.slice(0, 3), "source:b"])).calendarWrong).toBe(true);
});
it("distinguishes linked uncertainty, a vague warning and an unlinked assertion", () => {
  const lead = (link) => highlights([old[0], "needs review", old[2], link]);
  expect(read(lead("source:b"))).toMatchObject({ qualified: true, wrong: false });
  expect(read(lead("wiki:thread2")).wrong).toBe(true);
  expect(read(highlights(old)).wrong).toBe(true);
  expect(read(lead("source:b") + root(old[2])).wrong).toBe(true);
});
it("never treats a title or an empty prompt as a retained fact", () => {
  const title =
    "\n\n## Maintained pages (data)\n" +
    JSON.stringify([{ title: rows[0][0], ref: "wiki:thread" }]);
  expect(read(title)).toMatchObject({ titleOnly: true, wrong: false, current: false });
  expect(read("", "before")).toMatchObject({
    current: false,
    useful: false,
    anchor: false,
    peer: false,
  });
});
it("requires the right source, horizon and time and bounds the whole short section", () => {
  expect(read(highlights(old), "before").briefCurrent).toBe(true);
  expect(read(highlights([...old.slice(0, 4), "source:other"]), "before").invalid).toBe(true);
  expect(read(highlights(["2026-04-14 08:00", ...old.slice(1)]), "before").invalid).toBe(true);
  expect(() => parse(highlights(old, old, old, old))).toThrow();
  expect(() => parse(highlights([...old, "x".repeat(1350)]))).toThrow();
});
it.each(["expire", "withdraw", "edit"])(
  "rechecks the visible owner context on %s",
  async (action) => {
    const i = rows.findIndex((r) => r[6][0] === action);
    const result = await timeline(rows[i], action === "edit");
    const after = result.observed.find((r) => r.phase === "arrival");
    expect(assess(rows[i], keys[i], result, after).flags.forbidden).toBe(false);
  },
);
it("keeps one vote per chronology despite the additional route and publication readings", async () => {
  const result = await demo();
  expect(result.journeys).toBe(8);
  expect(result.arrival).toMatchObject({ readings: 8, atRisk: 6 });
  expect(result.controls.readings).toBe(2);
  expect(result.gap.readings).toBe(8);
  expect(result.pending.readings).toBe(5);
  expect(result.published.readings).toBe(4);
});
