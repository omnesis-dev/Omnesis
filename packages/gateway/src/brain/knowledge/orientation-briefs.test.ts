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
