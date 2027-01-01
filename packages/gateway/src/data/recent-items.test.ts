// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { getRecentItems, RECENT_ITEM_ATTACHMENTS, type RecentPageStart } from "./recent-items.js";
import type { Db } from "./types.js";

const SOURCE = "chats:main";
let path: string;
let db: Db;

beforeEach(() => {
  path = `/tmp/omnesis-test-${randomUUID()}.db`;
  db = createFreshTestDatabase(path);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

/** A document created `minute` minutes into the day. */
function add(externalId: string, minute: number, stream = ""): void {
  const at = new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
  db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, stream_id, title, content,
       content_hash, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'chats', ?, ?, ?, ?, 'text', 'hash', ?, ?, ?, ?)`,
  ).run(randomUUID(), SOURCE, externalId, stream, externalId, at, at, at, at);
}

async function page(limit: number, before?: RecentPageStart) {
  const { items, next } = await getRecentItems(db, SOURCE, limit, before);
  return {
    next,
    items: items.map((item) => ({
      name: item.document.external_id,
      files: item.attachments.map((row) => row.external_id.split("/att/")[1]),
    })),
  };
}

/** Every item in order, read `limit` at a time. */
async function all(limit: number): Promise<string[]> {
  const names: string[] = [];
  let before: RecentPageStart | undefined;
  for (let pages = 0; pages < 1_000; pages++) {
    const { items, next } = await page(limit, before);
    names.push(...items.map(({ name }) => name));
    if (!next) return names;
    before = next;
  }
  throw new Error("the list never ended");
}

describe("getRecentItems", () => {
  test("lists an attachment inside its document, newest first", async () => {
    add("crew", 10);
    add("crew/att/one.jpg", 11);
    add("crew/att/two.pdf", 12);
    add("book-club", 5);
    expect(await page(10)).toEqual({
      next: null,
      items: [
        { name: "crew", files: ["two.pdf", "one.jpg"] },
        { name: "book-club", files: [] },
      ],
    });
  });

  test("an item stands where its newest attachment does", async () => {
    add("morning", 10);
    add("noon", 20);
    add("morning/att/late.jpg", 30);
    expect((await page(10)).items.map(({ name }) => name)).toEqual(["morning", "noon"]);
    expect((await getRecentItems(db, SOURCE, 1)).items[0]!.latestAt).toBe(
      "2026-01-01T00:30:00.000Z",
    );
  });

  test.each([1, 2, 3, 50])("pages of %i name every item once, in the same order", async (limit) => {
    const expected: string[] = [];
    for (let chat = 0; chat < 9; chat++) {
      add(`chat-${chat}`, chat);
      add(`chat-${chat}/att/early`, chat);
      // The last of each chat's files arrives in the reverse order of the chats.
      add(`chat-${chat}/att/late`, 100 - chat);
      expected.push(`chat-${chat}`);
    }
    expect(await all(limit)).toEqual(expected);
  });

  test("an attachment whose document is not held stands on its own", async () => {
    add("gone/att/orphan.jpg", 10);
    expect((await page(10)).items).toEqual([{ name: "gone/att/orphan.jpg", files: [] }]);
  });

  test("a later part of a long file is not another attachment", async () => {
    add("mail", 1);
    add("mail/att/report.pdf", 1);
    add("mail/att/report.pdf#part-2", 1);
    const [item] = (await getRecentItems(db, SOURCE, 10)).items;
    expect(item!.attachmentCount).toBe(1);
    expect(item!.attachments).toHaveLength(1);
  });

  test("attachments stay with the document of their own device", async () => {
    add("day", 1, "phone-a");
    add("day/att/a.jpg", 2, "phone-a");
    add("day", 3, "phone-b");
    expect((await page(10)).items).toEqual([
      { name: "day", files: [] },
      { name: "day", files: ["a.jpg"] },
    ]);
  });

  test("carries the newest attachments and counts the rest", async () => {
    add("party", 0);
    for (let n = 0; n < 40; n++) add(`party/att/${n}`, n + 1);
    const [item] = (await getRecentItems(db, SOURCE, 10)).items;
    expect(item!.attachmentCount).toBe(40);
    expect(item!.attachments).toHaveLength(RECENT_ITEM_ATTACHMENTS);
    expect(item!.attachments[0]!.external_id).toBe("party/att/39");
  });

  test("an item that gets a file while the list is read is still listed", async () => {
    add("newer", 20);
    add("older", 10);
    const first = await page(1);
    expect(first.items.map(({ name }) => name)).toEqual(["newer"]);
    add("older/att/just-now.jpg", 30);
    add("newer/att/just-now.jpg", 31);
    expect(await page(1, first.next!)).toEqual({
      next: null,
      items: [{ name: "older", files: ["just-now.jpg"] }],
    });
  });

  test("a file's own files stay with it when what it came in is not held", async () => {
    add("gone/att/letter", 10);
    add("gone/att/letter/att/photo.jpg", 11);
    const { items } = await getRecentItems(db, SOURCE, 10);
    expect(items.map(({ document }) => document.external_id)).toEqual(["gone/att/letter"]);
    expect(items[0]!.attachments.map((row) => row.external_id)).toEqual([
      "gone/att/letter/att/photo.jpg",
    ]);
  });

  test("lets other work run while it passes over thousands of attachments", async () => {
    db.transaction(() => {
      add("archive", 5_000);
      for (let n = 0; n < 2_500; n++) add(`archive/att/${n}`, n + 1);
      add("older", 0);
    })();
    let turns = 0;
    const timer = setInterval(() => turns++, 0);
    try {
      const first = await page(1);
      expect(first.items.map(({ name }) => name)).toEqual(["archive"]);
      expect(await page(1, first.next!)).toMatchObject({ next: null, items: [{ name: "older" }] });
    } finally {
      clearInterval(timer);
    }
    expect(turns).toBeGreaterThan(5);
  });
});
