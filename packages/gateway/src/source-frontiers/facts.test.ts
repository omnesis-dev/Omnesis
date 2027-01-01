// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test } from "vitest";
import { AccountId, SourceType, type DeviceKind } from "@omnesis/types";
import { createGatewaySearchPort } from "../agent/ports.js";
import { createDatabase } from "../db.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { commitSourceFrontier } from "../data/repositories/SourceFrontierRepository.js";
import { createSource } from "../data/repositories/SourceRepository.js";
import { renderSourcesBehindLines } from "../brain/runtime/digest-inputs.js";
import { awaitingScheduledReads, readSourceFacts, sourceFactsForSearch } from "./facts.js";

const NOW = Date.parse("2026-04-02T12:00:00.000Z");
const MINUTE = 60_000;
const iso = (at: number) => new Date(at).toISOString();

let db: ReturnType<typeof createDatabase>;
beforeEach(() => {
  db = createDatabase(":memory:");
});
afterEach(() => db.close());

function source(
  type: string,
  options: {
    vouches?: boolean;
    kind?: DeviceKind;
    /** Minutes ago the last finished read began. */
    read?: number;
    gaps?: string[];
    enabled?: boolean;
  } = {},
): string {
  const { vouches = true, kind = "collector", read, gaps } = options;
  const device = createDevice(db, {
    name: `${type} device`,
    kind,
    capabilities: (vouches === undefined
      ? {}
      : { sourceFrontiers: { [type]: { vouches } } }) as never,
  });
  const created = createSource(db, {
    type: SourceType(type),
    accountId: AccountId("local"),
    deviceId: device.id,
    enabled: options.enabled,
  });
  if (read !== undefined) {
    const at = iso(NOW - read * MINUTE);
    commitSourceFrontier(
      db,
      {
        sourceId: created.id,
        deviceId: device.id,
        hasMore: false,
        report: {
          readStartedAt: at,
          sentAt: iso(NOW),
          normalDelayMs: 15 * MINUTE,
          ...(vouches && !gaps ? { vouchedThrough: at } : {}),
          ...(gaps ? { gaps } : {}),
        },
      },
      NOW,
    );
  }
  return created.id;
}

const everything = () => true;

test("says which date is strong and which is only a look", () => {
  const mail = source("mail", { read: 10 });
  const notes = source("notes", { vouches: false, read: 10 });
  const facts = new Map(readSourceFacts(db, NOW).map((fact) => [fact.sourceId, fact]));
  expect(facts.get(mail)).toMatchObject({ everythingThrough: iso(NOW - 10 * MINUTE) });
  expect(facts.get(notes)).toMatchObject({ lastReadStarted: iso(NOW - 10 * MINUTE) });
  expect(facts.get(notes)).not.toHaveProperty("everythingThrough");
  expect([...facts.values()].some((fact) => fact.behind)).toBe(false);
});

test("a search names only the sources that are behind, or those it asked for", () => {
  const current = source("mail", { read: 10 });
  const late = source("chat", { read: 300 });
  const partial = source("files", { read: 10, gaps: ["Shared folder"] });
  const never = source("calendar");
  const search = (named: string[] = [], permitted: (id: string) => boolean = everything) =>
    sourceFactsForSearch(db, { permitted, named, now: NOW });
  expect(
    search()
      .map((fact) => fact.sourceId)
      .sort(),
  ).toEqual([late, partial, never].sort());
  expect(search(["mail"])).toEqual([
    {
      sourceId: current,
      everythingThrough: iso(NOW - 10 * MINUTE),
      lastReadStarted: iso(NOW - 10 * MINUTE),
    },
  ]);
  // A connection that may not read a source does not learn that it exists.
  expect(search([], (id) => id === current)).toEqual([]);
  expect(search(["chat"], (id) => id === current)).toEqual([]);
});

test("a source nobody reports on is not called behind", () => {
  const device = createDevice(db, { name: "Older laptop", kind: "collector", capabilities: {} });
  const id = createSource(db, {
    type: SourceType("mail"),
    accountId: AccountId("local"),
    deviceId: device.id,
  }).id;
  expect(readSourceFacts(db, NOW)).toEqual([{ sourceId: id, scheduled: false, through: null }]);
});

test("the brief waits only for a read that is due any moment", () => {
  source("photos", { read: 10, kind: "ios", vouches: false });
  source("chat", { read: 600 });
  expect(awaitingScheduledReads(db, NOW, everything, NOW)).toBe(false);
  const mail = source("mail", { read: 10 });
  expect(awaitingScheduledReads(db, NOW, everything, NOW)).toBe(true);
  expect(awaitingScheduledReads(db, NOW - 10 * MINUTE, everything, NOW)).toBe(false);
  expect(awaitingScheduledReads(db, NOW, (id) => id !== mail, NOW)).toBe(false);
});

test("a newer sync cannot make an earlier search appear complete", async () => {
  const pipeline = {
    search: async () => {
      source("studio", { read: 300 });
      return { timing: { totalMs: 1 }, results: [] };
    },
  } as unknown as Parameters<typeof createGatewaySearchPort>[0];
  const port = createGatewaySearchPort(pipeline, undefined, db);
  const hit = await port.search({ query: "fabric" });
  expect(readSourceFacts(db, NOW)).toMatchObject([{ behind: true }]);
  expect(hit.sources).toBeUndefined();
});

test("the brief names what it could not see, leaving out excluded sources", () => {
  source("mail", { read: 10 });
  const chat = source("chat", { read: 300 });
  const files = source("files", { read: 10, gaps: ["Shared folder\nA label"] });
  const log = source("journal", { read: 300, vouches: false });
  source("diary", { read: 300 });
  expect(renderSourcesBehindLines(db, NOW, ["diary"]).sort()).toEqual([
    `- ${chat} — current through ${iso(NOW - 300 * MINUTE)}`,
    `- ${files} — last read started ${iso(NOW - 10 * MINUTE)} — partial read`,
    `- ${log} — last read started ${iso(NOW - 300 * MINUTE)}`,
  ]);
});

test("a caller who may read part of a source learns that it is behind, not what is missing", () => {
  const id = source("mail", { read: 5, gaps: ["Private folder"] });
  const read = (partial: boolean) =>
    sourceFactsForSearch(db, {
      permitted: () => true,
      named: [],
      now: NOW,
      partial: () => partial,
    });
  expect(read(false)).toMatchObject([{ sourceId: id, behind: true, notRead: ["Private folder"] }]);
  expect(read(true)).toMatchObject([{ sourceId: id, behind: true }]);
  expect(JSON.stringify(read(true))).not.toContain("Private folder");
});
