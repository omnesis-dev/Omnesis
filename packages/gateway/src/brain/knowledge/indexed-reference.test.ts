// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, onTestFinished, vi } from "vitest";
import { createIndexDatabase, upsertChunks } from "../../indexer/db.js";
import { referencePairCheck } from "./indexed-reference.js";

function two() {
  const index = createIndexDatabase(":memory:");
  onTestFinished(() => {
    if (index.open) index.close();
  });
  const put = (documentId: string, content: string, chunkIndex = 0) =>
    upsertChunks(index, [
      {
        id: documentId + "-" + chunkIndex,
        documentId,
        content,
        chunkIndex,
        embedding: null,
        sourceId: "synthetic:pairs",
        title: "",
        sourceCreatedAt: "2026-04-03T13:00:00Z",
      },
    ]);
  put("record", "Friday packing list HS-08124.");
  put("detail", "HS08124 blue string.");
  put("peer", "Booking HS/09311.");
  put("partner", "Locker HS09311.");
  const both = referencePairCheck(index);
  const check = (key: string, from: string, to: string) =>
    both([key, from, to], ["hs09311", "peer", "partner"]);
  return { index, check, put, test: () => check("hs08124", "record", "detail") };
}

it("visits at most three indexed chunks and resolves their rowids without ranking", () => {
  const { index, test, put, check } = two();
  const sql = vi.spyOn(index, "prepare");
  expect(test()).toBe(true);
  const statement = sql.mock.calls.find(([s]) => s.includes("MATCH"))![0];
  sql.mockRestore();
  expect(statement).toMatch(/LIMIT 3\b/i);
  const plan = index
    .prepare<[string], { detail: string }>("EXPLAIN QUERY PLAN " + statement)
    .all('"hs08124" OR "08124"');
  expect(plan.map((r) => r.detail)).toEqual([
    expect.stringMatching(/VIRTUAL TABLE INDEX/),
    expect.stringMatching(/INTEGER PRIMARY KEY/),
  ]);
  expect(check("hs08124", "record", "record")).toBe(false);
  expect(check("hs08124", "different", "detail")).toBe(false);
  put("extra", "New collection for HS/08124.");
  expect(test()).toBe(false);
  put("extra", "A different 91374.");
  expect(test()).toBe(true);
  put("record", "Second valid spelling HS-08124.", 1);
  expect(test()).toBe(false);
});

it("declines absent, mixed, truncated and unavailable references", () => {
  const { index, test, put, check } = two();
  for (const key of [
    "hs8124",
    "hs0812",
    "8124",
    "hs082",
    "hs-08124",
    "hs08124x",
    'hs08124" OR "other',
    "hs08124_3",
    "a08124",
    "hs" + "0".repeat(17),
  ])
    expect(check(key, "record", "detail")).toBe(false);
  put("detail", "A short detail without a code.");
  expect(test()).toBe(false);
  index.close();
  expect(test()).toBe(false);
});

it("requires a known lexical version and a second unique pair in one transaction", () => {
  const { index, put, test } = two();
  expect(index.inTransaction).toBe(false);
  const active: number[] = [];
  const transaction = vi.spyOn(index, "prepare");
  transaction.mockImplementation((sql: string) => {
    if (sql.includes("MATCH")) active.push(Number(index.inTransaction));
    return Object.getPrototypeOf(index).prepare.call(index, sql);
  });
  expect(test()).toBe(true);
  transaction.mockRestore();
  expect(active).toEqual([1]);
  expect(index.inTransaction).toBe(false);
  put("third", "HS09311 checked here.");
  expect(test()).toBe(false);
  put("third", "Resolved.");
  expect(test()).toBe(true);
  index.exec("UPDATE lexical_index_state SET active_version=88888 WHERE id=1");
  expect(test()).toBe(false);
});
