// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { BRIEF_CHARACTERS, renderOrientationBriefs } from "./orientation-briefs.js";
import { orientationWindow } from "./orientation-clock.js";
import type { OrientationCandidate } from "./orientation-types.js";

const now = Date.parse("2026-11-01T05:35:00Z");
const view = (query = "", timeZone = "America/New_York", at = now) =>
  orientationWindow({
    timeZone,
    now: at,
    query,
    rootMaxChars: 8000,
    tasks: true,
    excludedSources: [],
  });
function event(o: Partial<OrientationCandidate> = {}): OrientationCandidate {
  return {
    kind: "scheduled",
    text: "Studio listening slot",
    at: now + 900000,
    until: now + 2400000,
    priority: 60,
    refs: ["source:room"],
    ...o,
  };
}
describe("owner highlights", () => {
  it("uses both offsets for a repeated hour and the local week rather than seven elapsed days", () => {
    const w = view();
    expect((w.weekEnd - w.weekStart) / 3600000).toBe(169);
    const { text, briefs } = renderOrientationBriefs([event()], w);
    expect(text).toContain("2026-11-01 01:50 GMT-4–01:15 GMT-5");
    expect(briefs.today).toHaveLength(1);
    const short = view("", "America/New_York", Date.parse("2026-03-08T14:00:00Z"));
    expect((short.weekEnd - short.weekStart) / 3600000).toBe(167);
  });
  it("does not conflate two commitments with the same original and never repeats one in both sections", () => {
    const pair = ["Book the room", "Collect the projector"].map((text, i) =>
      event({ text, kind: "task", refs: ["loop:l" + i, "source:room"], subject: "loop:l" + i }),
    );
    const { briefs } = renderOrientationBriefs([...pair, pair[0]!], view());
    expect(briefs.today.map((x) => x.text).sort()).toEqual(pair.map((x) => x.text));
    expect(briefs.week).toEqual([]);
  });
  it("keeps whole statements, valid handles and both horizons within a single prompt bound", () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      event({
        text: "Tentative " + i + " " + '"'.repeat(65) + " only with a permit",
        refs: ["source:room" + i],
        at: now - i * 8640000,
        until: now - i * 8640000 + 3600000,
      }),
    );
    const { text, briefs } = renderOrientationBriefs(rows, view());
    expect(text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    expect(briefs.today.length).toBeGreaterThan(0);
    expect(briefs.week.length).toBeGreaterThan(0);
    expect(briefs.today.length).toBeLessThanOrEqual(3);
    expect(briefs.week.length).toBeLessThanOrEqual(3);
    const rendered = JSON.parse(text.slice(text.indexOf("{")));
    for (const item of [...briefs.today, ...briefs.week]) {
      const line = [...rendered.Today, ...rendered["This week"]].find((v) => v[2] === item.text);
      expect(line.slice(3)).toEqual(item.refs);
      expect(line[2]).toMatch(/only with a permit$/);
    }
  });
  it("never shortens a condition, revives a boundary or reverses the order of displayed digits", () => {
    const w = view();
    const { text } = renderOrientationBriefs(
      [
        event({ text: "x".repeat(180) + " if permitted" }),
        event({ text: "Door \u202E218" }),
        event({ refs: ["source:invalid key"] }),
        event({ refs: [] }),
        event({ at: w.weekEnd, until: w.weekEnd + 1000 }),
        event({ at: w.weekStart - 1000, until: w.weekStart }),
        event({ at: NaN }),
      ],
      w,
    );
    expect(text).toBe("");
  });
});

it("keeps both parts of a lopsided question and lets unrelated time slots stay empty", () => {
  const at = (n: number) => now + (n + 1) * 3600000;
  const noise = Array.from({ length: 9 }, (_, i) =>
    event({
      text: "Reserve workshop " + i,
      at: at(i),
      until: at(i) + 600000,
      refs: ["source:n" + i],
    }),
  );
  const a = event({
    text: "Return porcelain shutters to the greenhouse loading platform",
    at: at(8),
    until: at(8) + 900000,
  });
  const b = event({
    text: "Dry fabric samples",
    at: at(7),
    until: at(7) + 900000,
    refs: ["source:sample"],
  });
  const input = [...noise.slice(0, 7), a, b];
  const passive = renderOrientationBriefs(input, view());
  const focused = renderOrientationBriefs(
    input,
    view("When do I return the greenhouse loading platform porcelain shutters and dry the fabric?"),
  );
  expect(focused.briefs.today.map((x) => x.text)).toEqual([a.text, b.text]);
  expect(focused.text.length).toBeLessThan(passive.text.length);
});

it("derives only exact scheduled overlap from the displayed endpoints", () => {
  const lower = event({ text: "Set up signs", at: now, until: now + 55 * 60000 });
  const inside = event({
    text: "Drop off keys",
    at: now + 15 * 60000,
    until: now + 40 * 60000,
    refs: ["source:drop"],
  });
  const read = (a: OrientationCandidate, b: OrientationCandidate) =>
    renderOrientationBriefs([a, b], view()).text;
  expect(read(lower, inside)).toContain("rows 1 & 2 overlap by 25 min");
  for (const partial of [
    { status: "invitation" },
    { status: "tentative" },
    { until: inside.until! + 1 },
    { allDay: true },
    { refs: [] },
    { until: undefined },
    { at: lower.until!, until: now + 60 * 60000 },
  ]) {
    expect(read(lower, { ...inside, ...partial })).not.toContain("overlap by");
  }
});

it("identifies the earlier repeated hour even when question ranking flips the row order", () => {
  const a = event({ text: "Antenna", at: now, until: now + 300000 });
  const b = event({
    text: "Velvet receiver panel installation",
    at: now + 3600000,
    until: now + 3900000,
    priority: 120,
    refs: ["source:panel"],
  });
  const { text, briefs } = renderOrientationBriefs(
    [a, b],
    view("When is the receiver panel installation?"),
  );
  expect(briefs.today[0]!.text).toBe(b.text);
  expect(text).toContain("Today row 2 starts 60 min before row 1");
});

it.each(["ZX-421", "zx_421", "ZX/421", "ZX421"])(
  "prefers the exact reference %s even when another item shares the surrounding words",
  (query) => {
    const others = Array.from({ length: 7 }, (_, i) =>
      event({
        text:
          "Glaze workshop visitor " +
          ["ZX-421-S", "ZX-421-2", "ZX-422", "ZX-421-B", "YX-421", "ZX421S", "ZX-429"][i],
        refs: ["source:d" + i],
      }),
    );
    const exact = event({
      text: "Pickup ZX-421",
      at: now + 6 * 3600_000,
      until: undefined,
      refs: ["source:pickup"],
    });
    const { briefs } = renderOrientationBriefs(
      [...others, exact],
      view("When is the glaze workshop visitor " + query + "?"),
    );
    expect(briefs.today[0]?.text).toBe(exact.text);
  },
);

it("covers a second subject before another nearly identical appointment and its overlap", () => {
  const rows = [
    "Morning orchid trials with Rumi",
    "Morning orchid trials with Sal",
    "Studio inventory",
    "Deliver glassware to the van",
    "Morning orchid trials at the terrace",
    "Handle incoming post",
    "Illustration workshop",
    "Schedule conference calls",
  ].map((text, index) => {
    const at = now + (index === 2 ? 0 : index === 3 ? 5 : index === 4 ? 2 : index) * 3600000;
    return event({ text, at, until: at + 1800000, refs: ["source:x" + index] });
  });
  const { briefs, text } = renderOrientationBriefs(
    rows,
    view("Which morning orchid trials are before the glassware delivery?", "UTC"),
  );
  expect(briefs.today.map((row) => row.text)).toContain("Deliver glassware to the van");
  expect(briefs.today.length).toBeLessThanOrEqual(3);
  expect(text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
});

it("opens only originals whose specific reference agrees with the question", () => {
  const rows = ["XZ482", "XZ483"].map((code, i) =>
    event({ text: code + " clay samples", at: now + (1 + i) * 60_000, refs: ["source:" + code] }),
  );
  const opens = (query: string) =>
    renderOrientationBriefs(rows, { ...view(query), proposeExcerpts: true }).proposals.map(
      (p) => p.documentId,
    );
  expect(opens("XZ482 clay samples")).toEqual(["XZ482"]);
  expect(opens("XZ481 clay samples")).toEqual([]);
  expect(opens("XZ482 and XZ483 clay samples").sort()).toEqual(["XZ482", "XZ483"]);
});
