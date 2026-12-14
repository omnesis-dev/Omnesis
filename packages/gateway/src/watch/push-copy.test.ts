// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The words a watch firing goes out with when nobody wrote any by hand.
 *
 * Times are the host's local time, so every instant here is built from local
 * calendar fields and the assertions hold in whichever zone the suite runs.
 */

import { describe, expect, it } from "vitest";
import { MAX_PUSH_BODY_CHARS } from "../agent/watch-firing-thread.js";
import { watchItemFiringBody, watchNotificationCopy } from "./push-copy.js";
import type { WatchDefinition } from "@omnesis/watch";

import type { FiringItemSummary } from "./firing-items.js";

const local = (day: number, hour: number, minute: number): Date =>
  new Date(2026, 2, day, hour, minute, 0);
const NOW = local(2, 9, 30).getTime();

function item(overrides: Partial<FiringItemSummary> = {}): FiringItemSummary {
  return {
    id: "m-1",
    docId: "d-1",
    at: local(2, 8, 16).toISOString(),
    author: "Maya Reeves",
    excerpt: "On my way",
    ...overrides,
  };
}

describe("the body of a firing reached through items", () => {
  it("names the author, the local time and the opening of the words", () => {
    expect(watchItemFiringBody([item()], NOW)).toBe("Maya Reeves, 08:16: On my way");
  });

  it("carries the date when the item was not written today", () => {
    expect(watchItemFiringBody([item({ at: local(1, 23, 5).toISOString() })], NOW)).toBe(
      "Maya Reeves, 2026-03-01 23:05: On my way",
    );
  });

  it("leaves out an author nobody named, and a time it cannot read", () => {
    expect(watchItemFiringBody([item({ author: null })], NOW)).toBe("08:16: On my way");
    expect(watchItemFiringBody([item({ author: "  " })], NOW)).toBe("08:16: On my way");
    expect(watchItemFiringBody([item({ at: "not a time" })], NOW)).toBe("Maya Reeves: On my way");
    expect(watchItemFiringBody([item({ author: null, at: "" })], NOW)).toBe("On my way");
  });

  it("is null when there is no item, or none with words left", () => {
    expect(watchItemFiringBody([], NOW)).toBeNull();
    expect(watchItemFiringBody([item({ excerpt: "" })], NOW)).toBeNull();
  });

  it("tells several items as the most recent one with words, and counts the rest", () => {
    const body = watchItemFiringBody(
      [
        item({ id: "m-0", at: local(2, 8, 1).toISOString(), author: "Jamie Lopez", excerpt: "Hi" }),
        item(),
        item({ id: "m-2", at: local(2, 8, 20).toISOString(), excerpt: "" }),
      ],
      NOW,
    );
    expect(body).toBe("Maya Reeves, 08:16: On my way (+2 more)");
  });

  it("clips to the banner and keeps the count visible", () => {
    const body = watchItemFiringBody(
      [item({ excerpt: "invoice ".repeat(80).trim() }), item({ id: "m-2", excerpt: "" })],
      NOW,
    )!;
    expect(body.length).toBeLessThanOrEqual(MAX_PUSH_BODY_CHARS);
    expect(body.startsWith("Maya Reeves, 08:16: invoice invoice")).toBe(true);
    expect(body.endsWith("… (+1 more)")).toBe(true);
  });

  it("keeps a name on one line and never ends inside a character", () => {
    const body = watchItemFiringBody(
      [item({ author: "真由\nReeves 🎧", excerpt: "請款單 👩‍👩‍👧 שלום עולם" })],
      NOW,
    );
    expect(body).toBe("真由 Reeves 🎧, 08:16: 請款單 👩‍👩‍👧 שלום עולם");

    const crowded = watchItemFiringBody(
      [item({ author: "🧾".repeat(120), excerpt: "On my way" })],
      NOW,
    )!;
    expect(crowded.length).toBeLessThanOrEqual(MAX_PUSH_BODY_CHARS);
    expect(crowded.isWellFormed()).toBe(true);
    expect(crowded.endsWith("…")).toBe(true);
  });
});

describe("the default copy of a watch", () => {
  const watch = (delivery?: WatchDefinition["delivery"]): WatchDefinition =>
    ({
      name: "invoices",
      nl_query: "tell me when   Maya mentions\nthe invoice",
      ...(delivery ? { delivery } : {}),
    }) as WatchDefinition;

  it("is what the operator asked for, with nothing the watch found", () => {
    expect(watchNotificationCopy(watch())).toEqual({
      title: "Omnesis",
      body: "tell me when Maya mentions the invoice",
      authored: {},
    });
  });

  it("reports copy the author wrote as theirs", () => {
    const copy = watchNotificationCopy(
      watch({ kind: "omnesis-notify", title: "Invoices", body: "An invoice arrived." }),
    );
    expect(copy).toEqual({
      title: "Invoices",
      body: "An invoice arrived.",
      authored: { title: "Invoices", body: "An invoice arrived." },
    });
  });
});
