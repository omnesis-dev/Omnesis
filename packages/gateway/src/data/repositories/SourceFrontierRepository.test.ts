// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test } from "vitest";
import { createDatabase } from "../../db.js";
import {
  commitSourceFrontier,
  deleteSourceFrontiers,
  listSourceFrontiers,
  markSourceFrontier,
  resetSourceFrontiers,
  type SourceFrontierPage,
} from "./SourceFrontierRepository.js";

const NOW = Date.parse("2026-04-02T12:00:00.000Z");
const MINUTE = 60_000;
const at = (minutes: number) => NOW + minutes * MINUTE;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();

let db: ReturnType<typeof createDatabase>;
beforeEach(() => {
  db = createDatabase(":memory:");
});
afterEach(() => db.close());

function commit(
  report: Partial<NonNullable<SourceFrontierPage["report"]>> | undefined,
  page: Partial<SourceFrontierPage> = {},
  now = NOW,
) {
  commitSourceFrontier(
    db,
    {
      sourceId: "example-mail:local",
      deviceId: "laptop",
      hasMore: false,
      ...page,
      report: report && { readStartedAt: iso(-10), sentAt: new Date(now).toISOString(), ...report },
    },
    now,
  );
}
const row = () => listSourceFrontiers(db, "example-mail:local")[0]!;

test("a finished read is dated from its start", () => {
  commit({ vouchedThrough: iso(-10) });
  expect(row()).toMatchObject({
    checkedThrough: at(-10),
    vouchedThrough: at(-10),
    walking: false,
    reportedAt: NOW,
  });
});

test("a walk over several runs is only as fresh as its first page", () => {
  commit({ readStartedAt: iso(-60) }, { hasMore: true });
  expect(row()).toMatchObject({ checkedThrough: null, vouchedThrough: null, walking: true });
  commit({ readStartedAt: iso(-5), vouchedThrough: iso(-5) });
  expect(row()).toMatchObject({
    checkedThrough: at(-60),
    vouchedThrough: at(-60),
    walking: false,
  });
  // The next walk starts afresh.
  commit({ readStartedAt: iso(-1), vouchedThrough: iso(-1) });
  expect(row().vouchedThrough).toBe(at(-1));
});

test("a part missed anywhere in the walk stops the claim, and only the claim", () => {
  commit({ readStartedAt: iso(-60), vouchedThrough: iso(-60) });
  commit({ readStartedAt: iso(-20), gaps: ["Archive"] }, { hasMore: true });
  commit({ readStartedAt: iso(-10), vouchedThrough: iso(-10) });
  expect(row()).toMatchObject({
    checkedThrough: at(-20),
    vouchedThrough: at(-60),
    gaps: ["Archive"],
  });
  commit({ readStartedAt: iso(-1), vouchedThrough: iso(-1) });
  expect(row()).toMatchObject({ vouchedThrough: at(-1), gaps: [] });
});

test("neither date moves back when an older report arrives late", () => {
  commit({ readStartedAt: iso(-5), vouchedThrough: iso(-5) });
  commit({ readStartedAt: iso(-50), vouchedThrough: iso(-50) });
  expect(row()).toMatchObject({ checkedThrough: at(-5), vouchedThrough: at(-5) });
});

test("a backlog is recorded without moving a date", () => {
  commit({ readStartedAt: iso(-30) });
  commit(
    { readStartedAt: iso(-1), queued: { count: 3, oldestAt: iso(-20) } },
    { delivered: false },
  );
  expect(row()).toMatchObject({
    checkedThrough: at(-30),
    queuedCount: 3,
    queuedOldestAt: at(-20),
  });
  commit({ readStartedAt: iso(-1) });
  expect(row()).toMatchObject({ checkedThrough: at(-1), queuedCount: 0, queuedOldestAt: null });
});

test("a page that says nothing moves nothing, and spoils the walk it is part of", () => {
  commit(undefined);
  expect(listSourceFrontiers(db)).toEqual([]);
  commit({ readStartedAt: iso(-60) });
  commit(undefined, { hasMore: true });
  commit({ readStartedAt: iso(-1), vouchedThrough: iso(-1) });
  expect(row()).toMatchObject({ checkedThrough: at(-60), vouchedThrough: null, walking: false });
  commit({ readStartedAt: iso(-1), vouchedThrough: iso(-1) });
  expect(row().vouchedThrough).toBe(at(-1));
});

test("a device whose clock runs ahead cannot claim the future", () => {
  commit({ readStartedAt: iso(50), sentAt: iso(60), vouchedThrough: iso(50) });
  expect(row()).toMatchObject({ checkedThrough: at(-10), vouchedThrough: at(-10) });
});

test("a claim never reaches past the read it was made in", () => {
  commit({ readStartedAt: iso(-30), vouchedThrough: iso(-1) });
  expect(row().vouchedThrough).toBe(at(-30));
});

test("hearing from a device again takes back what the owner was asked about it", () => {
  commit({});
  for (const mark of ["stopped-told", "quiet-asked", "quiet-kept", "set-aside"] as const) {
    markSourceFrontier(db, "example-mail:local", "laptop", mark, NOW);
  }
  expect(row()).toMatchObject({ setAsideAt: NOW, quietAskedAt: NOW, quietKeptAt: NOW });
  commit({ readStartedAt: iso(-1) });
  expect(row()).toMatchObject({
    setAsideAt: null,
    quietAskedAt: null,
    quietKeptAt: null,
    // Compared with the date reached, so it needs no clearing.
    stoppedToldAt: NOW,
  });
});

test("a mark on a device that never reported claims nothing about it", () => {
  markSourceFrontier(db, "example-mail:local", "phone", "stopped-told", null, NOW);
  expect(row()).toMatchObject({ deviceId: "phone", checkedThrough: null, stoppedToldAt: null });
});

test("one device's rows go without the others'", () => {
  commit({});
  commit({}, { deviceId: "desktop" });
  deleteSourceFrontiers(db, "example-mail:local", "laptop");
  expect(listSourceFrontiers(db).map((r) => r.deviceId)).toEqual(["desktop"]);
  deleteSourceFrontiers(db, "example-mail:local");
  expect(listSourceFrontiers(db)).toEqual([]);
});

test("a wipe forgets what was read but not who reports, and a read begun before it dates nothing", () => {
  commit({ readStartedAt: iso(-60), vouchedThrough: iso(-60), gaps: undefined });
  commit({ readStartedAt: iso(-60) }, { deviceId: "desktop" });
  resetSourceFrontiers(db, "example-mail:local", "laptop", at(-20));
  const laptop = () => listSourceFrontiers(db).find((r) => r.deviceId === "laptop")!;
  expect(laptop()).toMatchObject({ checkedThrough: null, vouchedThrough: null, walking: false });
  expect(listSourceFrontiers(db).find((r) => r.deviceId === "desktop")).toMatchObject({
    checkedThrough: at(-60),
  });
  commit({ readStartedAt: iso(-30), vouchedThrough: iso(-30) });
  expect(laptop()).toMatchObject({ checkedThrough: null, vouchedThrough: null });
  commit({ readStartedAt: iso(-10), vouchedThrough: iso(-10) });
  expect(laptop()).toMatchObject({ checkedThrough: at(-10), vouchedThrough: at(-10) });
});
