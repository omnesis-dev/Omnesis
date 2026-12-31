// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { CycleFrontier } from "./cycle-frontier.js";

const START = Date.parse("2026-04-02T08:00:00.000Z");
const iso = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

function cycle(options: { vouches?: boolean; normalDelayMs?: number; interval?: number } = {}) {
  let now = START;
  const frontier = new CycleFrontier(
    {
      id: "example-mail:local" as never,
      frontier:
        options.vouches === undefined
          ? undefined
          : { vouches: options.vouches, normalDelayMs: options.normalDelayMs },
    },
    options.interval ?? 900_000,
    () => now,
  );
  return { frontier, after: (minutes: number) => (now = START + minutes * 60_000) };
}

test("dates a page from when the run began, not from when it is sent", () => {
  const { frontier, after } = cycle({ vouches: true });
  after(12);
  expect(frontier.report({ hasMore: false, frontier: { vouchedThrough: "read-start" } })).toEqual({
    readStartedAt: iso(0),
    sentAt: iso(12),
    vouchedThrough: iso(0),
    normalDelayMs: 900_000,
  });
});

test("only the page that ends the walk can vouch", () => {
  const { frontier } = cycle({ vouches: true });
  const claim = { vouchedThrough: "read-start" as const };
  expect(frontier.report({ hasMore: true, frontier: claim })).not.toHaveProperty("vouchedThrough");
  expect(frontier.report({ hasMore: false, frontier: claim })).toHaveProperty("vouchedThrough");
});

test("a source that did not declare that it vouches is not believed", () => {
  for (const vouches of [false, undefined]) {
    const { frontier } = cycle({ vouches });
    expect(
      frontier.report({ hasMore: false, frontier: { vouchedThrough: "read-start" } }),
    ).not.toHaveProperty("vouchedThrough");
  }
});

test("a part missed on an early page is still missing on the last one", () => {
  const { frontier } = cycle({ vouches: true });
  frontier.report({ hasMore: true, frontier: { gaps: ["Shared calendar"] } });
  const last = frontier.report({
    hasMore: false,
    frontier: { vouchedThrough: "read-start" },
    issues: [
      {
        id: "folder",
        scope: "partition",
        kind: "skipped",
        severity: "warning",
        subject: "Archive folder",
        message: "Could not be read",
      } as never,
    ],
  });
  expect(last?.gaps).toEqual(["Shared calendar", "Archive folder"]);
  expect(last).not.toHaveProperty("vouchedThrough");
});

test("one unreadable item or a harmless note hides nothing", () => {
  const { frontier } = cycle({ vouches: true });
  const report = frontier.report({
    hasMore: false,
    frontier: { vouchedThrough: "read-start" },
    issues: [
      { scope: "item", severity: "warning", message: "One file is damaged" },
      { scope: "partition", severity: "info", message: "Archived chats are left out" },
    ] as never,
  });
  expect(report?.gaps).toBeUndefined();
  expect(report?.vouchedThrough).toBe(iso(0));
});

test("a run that never asked the service reports nothing", () => {
  const { frontier } = cycle({ vouches: true });
  expect(frontier.report({ hasMore: false, frontier: { upstreamRead: false } })).toBeUndefined();
});

test("a service's own statement counts, but never beyond the read that carried it", () => {
  const { frontier } = cycle({ vouches: true });
  expect(
    frontier.report({ hasMore: false, frontier: { vouchedThrough: iso(-30) } })?.vouchedThrough,
  ).toBe(iso(-30));
  expect(
    frontier.report({ hasMore: false, frontier: { vouchedThrough: iso(5) } })?.vouchedThrough,
  ).toBe(iso(0));
  expect(
    frontier.report({ hasMore: false, frontier: { vouchedThrough: "yesterday" as never } }),
  ).not.toHaveProperty("vouchedThrough");
});

test("a service slower than the schedule declares its own ordinary delay", () => {
  const day = 86_400_000;
  expect(
    cycle({ vouches: false, normalDelayMs: day }).frontier.report({ hasMore: false })
      ?.normalDelayMs,
  ).toBe(day);
  expect(
    cycle({ vouches: false, normalDelayMs: day, interval: 2 * day }).frontier.report({
      hasMore: false,
    })?.normalDelayMs,
  ).toBe(2 * day);
});

test("a walk another run or device began is dated from its beginning", () => {
  const { frontier } = cycle({ vouches: true });
  const report = (cycleStartedAt: string) =>
    frontier.report({
      hasMore: false,
      frontier: { cycleStartedAt, vouchedThrough: "read-start" },
    });
  expect(report(iso(-90))).toMatchObject({ readStartedAt: iso(-90), vouchedThrough: iso(-90) });
  // Another device's clock can run ahead; the read cannot be newer than this run.
  expect(report(iso(5))).toMatchObject({ readStartedAt: iso(0), vouchedThrough: iso(0) });
  expect(report("last week")).toBeUndefined();
});
