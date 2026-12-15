// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A page committed in slices: the leading slices arrive without a cursor and
 * write only their documents; the last slice commits the cursor with
 * everything else about the page.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { upsertWithCursor, upsertWithCursorYieldable } from "./DocumentRepository.js";
import { getSyncState, setSyncState } from "./SyncStateRepository.js";
import type { DocumentInput } from "@omnesis/types";

type Db = ReturnType<typeof createFreshTestDatabase>;

const SOURCE = "synth-mail:inbox";
const T = "2026-04-02T09:00:00Z";
let db: Db;
let path: string;

beforeEach(() => {
  path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
});

function doc(externalId: string, content = `body ${externalId}`): DocumentInput {
  return {
    providerId: "synth-mail" as DocumentInput["providerId"],
    sourceId: SOURCE as DocumentInput["sourceId"],
    externalId,
    title: `Message ${externalId}`,
    content,
    contentHash: `hash-${externalId}-${content.length}`,
    metadata: { documentType: "email" },
    sourceCreatedAt: T,
    sourceUpdatedAt: T,
  };
}

function storedIds(): string[] {
  return db
    .prepare<[string], { external_id: string }>(
      "SELECT external_id FROM documents WHERE source_id = ? ORDER BY external_id",
    )
    .all(SOURCE)
    .map((row) => row.external_id);
}

function storedCursor(): unknown {
  const cursor = getSyncState(db, SOURCE)?.cursor;
  return typeof cursor === "string" ? JSON.parse(cursor) : cursor;
}

function syncStateRow(): unknown {
  return db.prepare("SELECT * FROM sync_state WHERE source_id = ?").get(SOURCE);
}

describe("a page committed in slices", () => {
  test("a slice without a cursor writes its documents and leaves the sync state as it was", () => {
    setSyncState(db, SOURCE, { position: 1 }, { label: "Inbox" });
    const before = syncStateRow();

    const result = upsertWithCursor(db, {
      providerId: "synth-mail",
      sourceId: SOURCE,
      documents: [doc("m1"), doc("m2")],
      hasMore: true,
      sourceVersion: 4,
    });

    expect(result.rejected).toBeUndefined();
    expect(storedIds()).toEqual(["m1", "m2"]);
    expect(syncStateRow()).toEqual(before);
  });

  test("on a source's first page, a slice leaves it with no cursor until the last slice", () => {
    upsertWithCursor(db, {
      providerId: "synth-mail",
      sourceId: SOURCE,
      documents: [doc("m1")],
      hasMore: true,
    });
    expect(getSyncState(db, SOURCE)).toBeNull();

    upsertWithCursor(db, {
      providerId: "synth-mail",
      sourceId: SOURCE,
      documents: [doc("m2")],
      hasMore: true,
      cursor: { position: 1 },
    });
    expect(storedCursor()).toEqual({ position: 1 });
    expect(storedIds()).toEqual(["m1", "m2"]);
  });

  test("writing a slice again after an interrupted page changes nothing", () => {
    const slice = {
      providerId: "synth-mail",
      sourceId: SOURCE,
      documents: [doc("m1"), doc("m2")],
      hasMore: true,
    };
    upsertWithCursor(db, slice);
    const rows = db.prepare("SELECT id, updated_at FROM documents ORDER BY id").all();
    upsertWithCursor(db, slice);
    expect(db.prepare("SELECT id, updated_at FROM documents ORDER BY id").all()).toEqual(rows);
  });

  test("a slice under a stale write epoch writes nothing", () => {
    const epoch = db
      .prepare<[string], { epoch: number }>(
        "INSERT INTO source_wipe_epoch (source_id, device_id, epoch) VALUES (?, '', 2) RETURNING epoch",
      )
      .get(SOURCE)!.epoch;
    const result = upsertWithCursor(db, {
      providerId: "synth-mail",
      sourceId: SOURCE,
      documents: [doc("m1")],
      hasMore: true,
      wipeEpoch: epoch - 1,
    });
    expect(result.rejected).toBe(true);
    expect(storedIds()).toEqual([]);
  });

  test("the yieldable writer leaves the cursor alone for a slice it writes in steps", () => {
    setSyncState(db, SOURCE, { position: 1 });
    let outcome = upsertWithCursorYieldable(
      db,
      {
        providerId: "synth-mail",
        sourceId: SOURCE,
        documents: [doc("m1"), doc("m2"), doc("m3")],
        hasMore: true,
      },
      { token: { requested: () => true }, chunkSize: 1 },
    );
    while (outcome.kind === "yield") {
      outcome = upsertWithCursorYieldable(db, outcome.resume, {
        token: { requested: () => true },
        chunkSize: 1,
      });
    }
    expect(storedIds()).toEqual(["m1", "m2", "m3"]);
    expect(storedCursor()).toEqual({ position: 1 });
  });
});
