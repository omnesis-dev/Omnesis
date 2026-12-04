// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MembershipInventoryContext, SyncCursor, SyncResult } from "@omnesis/source-sdk";
import { createDriveSource, createMockDrive, makeDriveFile } from "./testing/mock-google.js";

const OLD_ID = "retained-old-drive-file";
const CUTOFF = "2025-01-01T00:00:00.000Z";

/** Persist the real source's output, without inventing deletion from omitted content. */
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
    hasOld() {
      return db.prepare("SELECT 1 FROM documents WHERE external_id=?").get(OLD_ID) !== undefined;
    },
    close: () => db.close(),
  };
}

async function seedRetainedFile(drive: ReturnType<typeof createMockDrive>) {
  drive.files.list.mockResolvedValueOnce({
    data: {
      files: [
        makeDriveFile({
          id: OLD_ID,
          name: "Archived project outline",
          createdTime: "2020-01-01T00:00:00Z",
          modifiedTime: "2020-01-02T00:00:00Z",
          owners: [{ displayName: "maya@example.com", emailAddress: "maya@example.com" }],
        }),
      ],
    },
  });
  drive.files.export.mockResolvedValue({ data: "An invented archived project outline." });
  const result = await createDriveSource(drive).sync(null);
  expect(result.documents.map((document) => document.externalId)).toEqual([OLD_ID]);
  return result;
}

describe("Drive retained-document deletion after history loss", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  test("a healthy changes token deletes an old retained document despite the import cutoff", async () => {
    const drive = createMockDrive();
    const store = persistedSourceOutput();
    try {
      const seeded = await seedRetainedFile(drive);
      store.apply(seeded);
      drive.changes.list.mockResolvedValueOnce({
        data: { changes: [{ fileId: OLD_ID, removed: true }], newStartPageToken: "after-delete" },
      });
      const result = await createDriveSource(drive, { dataCutoff: CUTOFF }).sync(seeded.cursor);
      store.apply(result);
      expect(result.deletedExternalIds).toContain(OLD_ID);
      expect(store.hasOld()).toBe(false);
      expect(drive.files.export).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });

  test.each(["refused-token", "legacy-cursor", "already-recovered"] as const)(
    "%s eventually supplies fresh complete membership without downloading old content",
    async (mode) => {
      const drive = createMockDrive();
      const store = persistedSourceOutput();
      try {
        const seeded = await seedRetainedFile(drive);
        store.apply(seeded);
        expect(store.hasOld()).toBe(true);
        // The file was deleted while changes were unavailable. Future deltas
        // are healthy and quiet; they cannot repeat that lost deletion.
        drive.files.list.mockResolvedValue({ data: { files: [] } });
        if (mode === "refused-token") {
          drive.changes.list.mockRejectedValueOnce(
            Object.assign(new Error("invalid value"), {
              code: 400,
              errors: [{ reason: "invalid", location: "pageToken" }],
            }),
          );
        }
        let cursor: SyncCursor | null =
          mode === "refused-token"
            ? seeded.cursor
            : {
                phase: "incremental",
                ...(mode === "already-recovered" ? { startPageToken: "after-recovery" } : {}),
              };
        let membershipInventory: MembershipInventoryContext = {
          supported: true,
          generation: "initial-scope",
        };
        const observations: SyncResult[] = [];
        for (let tick = 0; tick < 30; tick++) {
          // Recreate the source each tick, as collector restarts can do.
          const result = await createDriveSource(drive, { dataCutoff: CUTOFF }).sync(cursor, {
            membershipInventory,
          });
          if (result.inventoryPage) {
            const page = result.inventoryPage;
            expect(page.generation).toBe(membershipInventory.generation);
            membershipInventory = {
              supported: true,
              generation: page.sequence === 0 ? `scope-${page.id}` : membershipInventory.generation,
              current: {
                id: page.id,
                nextSequence: page.sequence + 1,
                sealed: page.seal === true,
              },
            };
          }
          store.apply(result);
          observations.push(result);
          cursor = JSON.parse(JSON.stringify(result.cursor)) as SyncCursor;
          vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
        }
        expect(drive.files.export).toHaveBeenCalledTimes(1);
        const rawCalls = drive.files.list.mock.calls.filter(
          ([request]: [{ fields?: string }]) =>
            request.fields === "nextPageToken,incompleteSearch,files(id)",
        );
        expect(rawCalls.length).toBeGreaterThanOrEqual(3);
        for (const [request, requestOptions] of rawCalls) {
          expect(request.q).toBe("trashed=false");
          expect(request.corpora).toBe("user");
          expect(requestOptions).toMatchObject({ timeout: 30_000, retry: false });
        }
        expect(observations.every((result) => !result.deletedExternalIds.includes(OLD_ID))).toBe(
          true,
        );
        // Missing content alone must leave the retained SQLite row intact.
        expect(store.hasOld()).toBe(true);
        // Ordinary absence policy needs repeated fresh inventories, not an
        // invented explicit tombstone or one recovery-only observation.
        const certified = observations.filter((result) => result.inventoryPage?.seal);
        expect(certified.length).toBeGreaterThanOrEqual(3);
        expect(new Set(certified.map((result) => result.inventoryPage!.id)).size).toBe(
          certified.length,
        );
        expect(
          certified.every(
            (result) =>
              result.inventoryPage!.additions.length === 0 &&
              result.inventoryPage!.removals.length === 0,
          ),
        ).toBe(true);
      } finally {
        store.close();
      }
    },
  );

  test("raw membership names a still-live old file without fetching its content", async () => {
    const drive = createMockDrive();
    const store = persistedSourceOutput();
    try {
      const seeded = await seedRetainedFile(drive);
      store.apply(seeded);
      drive.files.list.mockResolvedValue({ data: { files: [{ id: OLD_ID }] } });
      const page = await createDriveSource(drive, { dataCutoff: CUTOFF }).sync(seeded.cursor, {
        membershipInventory: { supported: true, generation: "initial-scope" },
      });
      expect(page.inventoryPage?.additions).toEqual([OLD_ID]);
      expect(page.inventoryPage?.seal).toBeUndefined();
      expect(page.documents).toEqual([]);
      expect(drive.files.export).toHaveBeenCalledTimes(1);
      expect(store.hasOld()).toBe(true);
    } finally {
      store.close();
    }
  });
});
