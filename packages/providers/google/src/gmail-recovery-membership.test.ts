// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SyncCursor, SyncResult, MembershipInventoryContext } from "@omnesis/source-sdk";
import { createGmailSource, createMockGmail, makeGmailMessage } from "./testing/mock-google.js";

const OLD_ID = "retained-archived-message";
const START = Date.UTC(2026, 5, 10);
const DAY = 86_400_000;
const CUTOFF = "2025-01-01T00:00:00.000Z";

/** Apply only source writes: omitted content is never an explicit deletion. */
function persistedSourceOutput() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE documents (external_id TEXT PRIMARY KEY, content TEXT NOT NULL)");
  const upsert = db.prepare(
    "INSERT INTO documents VALUES (?, ?) ON CONFLICT(external_id) DO UPDATE SET content=excluded.content",
  );
  const remove = db.prepare("DELETE FROM documents WHERE external_id=?");
  return {
    apply(result: SyncResult) {
      db.transaction(() => {
        for (const document of result.documents) upsert.run(document.externalId, document.content);
        for (const externalId of result.deletedExternalIds) remove.run(externalId);
      })();
    },
    hasOld: () =>
      db.prepare("SELECT 1 FROM documents WHERE external_id=?").get(OLD_ID) !== undefined,
    close: () => db.close(),
  };
}

async function seedRetainedMessage(gmail: ReturnType<typeof createMockGmail>) {
  gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 1, historyId: "100" } });
  gmail.users.messages.list.mockResolvedValueOnce({ data: { messages: [{ id: OLD_ID }] } });
  gmail.users.messages.get.mockResolvedValue({
    data: makeGmailMessage(OLD_ID, { internalDate: String(Date.UTC(2020, 0, 1)) }),
  });
  const seeded = await createGmailSource(gmail).sync(null);
  expect(seeded.documents.map((document) => document.externalId)).toEqual([OLD_ID]);
  return seeded;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

describe("Gmail retained-document deletion after history loss", () => {
  test("healthy history deletes old retained mail despite the import cutoff", async () => {
    const gmail = createMockGmail();
    const store = persistedSourceOutput();
    try {
      const seeded = await seedRetainedMessage(gmail);
      store.apply(seeded);
      gmail.users.history.list.mockResolvedValueOnce({
        data: { history: [{ messagesDeleted: [{ message: { id: OLD_ID } }] }], historyId: "101" },
      });
      const result = await createGmailSource(gmail, { dataCutoff: CUTOFF }).sync(seeded.cursor);
      store.apply(result);
      expect(result.deletedExternalIds).toContain(OLD_ID);
      expect(store.hasOld()).toBe(false);
      expect(gmail.users.messages.get).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });

  test.each(["watermarked", "legacy-without-watermark", "already-recovered"] as const)(
    "%s recovery supplies fresh complete membership without downloading old mail",
    async (mode) => {
      const gmail = createMockGmail();
      const store = persistedSourceOutput();
      try {
        const seeded = await seedRetainedMessage(gmail);
        store.apply(seeded);
        gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 0, historyId: "200" } });
        gmail.users.messages.list.mockResolvedValue({ data: { messages: [] } });
        gmail.users.history.list.mockImplementation(
          async ({ startHistoryId }: { startHistoryId: string }) => {
            if (startHistoryId === "100")
              throw Object.assign(new Error("History unavailable"), { code: 404 });
            return { data: { history: [], historyId: "200" } };
          },
        );
        let cursor: SyncCursor =
          mode === "watermarked"
            ? {
                ...seeded.cursor,
                phase: "incremental",
                historyId: "100",
                lastSyncAt: new Date(START - DAY).toISOString(),
              }
            : { phase: "incremental", historyId: mode === "already-recovered" ? "200" : "100" };
        let membershipInventory: MembershipInventoryContext = {
          supported: true,
          generation: "initial-scope",
        };
        const observations: SyncResult[] = [];
        for (let tick = 0; tick < 30; tick++) {
          vi.setSystemTime(START + tick * DAY);
          const result = await createGmailSource(gmail, { dataCutoff: CUTOFF }).sync(cursor, {
            membershipInventory,
          });
          if (result.inventoryPage) {
            const page = result.inventoryPage;
            expect(page.generation).toBe(membershipInventory.generation);
            membershipInventory = {
              supported: true,
              generation: page.sequence === 0 ? `scope-${page.id}` : membershipInventory.generation,
              current: { id: page.id, nextSequence: page.sequence + 1, sealed: page.seal === true },
            };
          }
          store.apply(result);
          observations.push(result);
          cursor = JSON.parse(JSON.stringify(result.cursor)) as SyncCursor;
        }
        expect(gmail.users.messages.get).toHaveBeenCalledTimes(1);
        expect(observations.every((result) => !result.deletedExternalIds.includes(OLD_ID))).toBe(
          true,
        );
        expect(store.hasOld()).toBe(true);
        const certified = observations.filter((result) => result.inventoryPage?.seal === true);
        expect(certified.length).toBeGreaterThanOrEqual(3);
        expect(
          observations.every(
            (result) =>
              result.inventoryPage === undefined || result.inventoryPage.additions.length === 0,
          ),
        ).toBe(true);
      } finally {
        store.close();
      }
    },
  );
});
