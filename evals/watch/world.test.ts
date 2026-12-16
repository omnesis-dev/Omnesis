// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { documentItemsProblem, type DocumentItems } from "@omnesis/types";
import { world } from "./world.js";
import type { Arrival } from "./types.js";

function visibleBy(events: Arrival[], instant: string) {
  return events.filter((event) => event.at <= instant);
}

describe("WatchBench theatre universe", () => {
  it("keeps the suite compact with explicit failure targets and a silent case", () => {
    const ids = world.cases.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(20);
    expect(ids.length).toBeLessThanOrEqual(25);
    expect(world.cases.some((entry) => !entry.expected.length)).toBe(true);
    expect(world.cases.filter((entry) => entry.frontier).length).toBeGreaterThanOrEqual(2);
  });

  it("uses ordered UTC arrivals and independently observable answers on every timeline", () => {
    for (const [name, events] of Object.entries({ base: world.events, ...world.variants })) {
      const dates = events.map((event) => event.at);
      expect(dates).toEqual([...dates].sort());
      expect(dates[0] < world.start).toBe(true);
      expect(dates.at(-1)! <= world.end).toBe(true);
      for (const event of events) {
        expect(new Date(event.at).toISOString()).toBe(event.at);
        if ("doc" in event) {
          expect(event.doc.sourceCreatedAt! <= event.doc.sourceUpdatedAt!).toBe(true);
          expect(event.doc.sourceUpdatedAt! <= event.at).toBe(true);
        } else {
          for (const key of event.primaryKey) expect(event.row[key]).toBeDefined();
        }
      }
      for (const entry of world.cases) {
        for (const want of entry.variants?.[name] ?? entry.expected) {
          expect(want.at > world.start && want.at <= world.end, entry.id).toBe(true);
          const visible = visibleBy(events, want.at);
          for (const id of want.evidence ?? []) {
            expect(
              visible.some((e) => "doc" in e && e.doc.externalId === id),
              entry.id,
            ).toBe(true);
          }
          if (want.subject) {
            expect(
              visible.some((e) => JSON.stringify(e).includes(JSON.stringify(want.subject))),
              entry.id,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("introduces one WhatsApp message per revision with no future text or stale offsets", () => {
    const days = new Map<string, string[]>();
    for (const event of world.events) {
      if (!("doc" in event) || event.doc.documentType !== "conversation") continue;
      const { content, externalId, items } = event.doc as typeof event.doc & {
        items: DocumentItems;
      };
      expect(documentItemsProblem(content!, items)).toBeNull();
      const ids = items.items.map((item) => item.id);
      expect(ids.slice(0, -1)).toEqual(days.get(externalId) ?? []);
      expect(items.items.at(-1)?.at).toBe(event.at);
      days.set(externalId, ids);
    }
    expect(days.size).toBe(2);
    expect(
      visibleBy(world.events, world.start).some(
        (e) => "doc" in e && e.doc.documentType === "conversation",
      ),
    ).toBe(true);
  });

  it("changes only the relevant reply, moving it across a quiet deadline", () => {
    const other = world.variants!.earlyReply;
    const watch = world.cases.find((entry) => entry.id === "quote-silence")!;
    const deadline = watch.expected[0].at;
    const reply = (event: Arrival) => "doc" in event && event.doc.externalId === "m-27";
    expect(world.events.filter((e) => !reply(e))).toEqual(other.filter((e) => !reply(e)));
    expect(world.events.some((e) => e.at === deadline)).toBe(false);
    expect(world.events.find(reply)!.at > deadline).toBe(true);
    expect(Date.parse(deadline) - Date.parse(other.find(reply)!.at)).toBe(60_000);
    expect(watch.variants!.earlyReply).toEqual([]);
  });
});
