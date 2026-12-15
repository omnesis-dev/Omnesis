// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A write that changes what a document declares about its items, and nothing
 * else about it, is announced on the bus as `document.items_declared`: the
 * signal the watch journal reads items on. It is not a `document.upserted`,
 * which every document subscriber would have to treat as a change.
 *
 * Both ingest paths are covered, because each carries the writer's report of
 * the changed declarations to the bus on its own.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SCOPE_WRITE_ALL, type DocumentInput } from "@omnesis/types";
import { beginSyncAttempt } from "../../data/repositories/SyncStateRepository.js";
import { EventBus } from "../../events.js";
import { chatDay, type ChatDayMessage } from "../../testing/chat-day.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { DocumentService, type DocumentServiceDeps } from "./DocumentService.js";
import { EventService } from "./EventService.js";
import type { Db } from "../../data/types.js";

const SOURCE = "synth-chat:team";
const DAY = "team/2026-03-02";

const MORNING: ChatDayMessage = {
  id: "m-1",
  at: "2026-03-02T08:10:00.000Z",
  name: "Jamie Lopez",
  words: "Morning all",
};
const INVOICE: ChatDayMessage = {
  id: "m-2",
  at: "2026-03-02T08:16:00.000Z",
  name: "Maya Reeves",
  words: "The invoice is attached.",
};

let db: Db;
let dbPath: string;
let bus: EventBus;
/** What the bus carried, as `upserted:<externalId>` or `declared:<externalId>`. */
let heard: string[];
/** When the gateway had last stored each upserted document before its write. */
let storedBefore: (string | undefined)[];

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  bus = new EventBus();
  heard = [];
  storedBefore = [];
  bus.on("document.upserted", (event) => {
    heard.push(`upserted:${event.after.externalId}`);
    storedBefore.push(event.before?.storedAt);
  });
  bus.on("document.items_declared", (event) => {
    heard.push(`declared:${event.document.externalId}`);
  });
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
});

function service(): DocumentService {
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const deps = {
    configStore: {
      get: () => ({}),
      captureRevisionFence: () => ({ buffer: revision.buffer, revision: 0 }),
    },
    db,
    writeGate: directWriteGate(db),
    events: new EventService(db, bus, false),
  };
  return new DocumentService(deps as unknown as DocumentServiceDeps);
}

function day(messages: readonly ChatDayMessage[], declared: boolean): DocumentInput {
  const { items, ...body } = chatDay({ sourceId: SOURCE, externalId: DAY, messages });
  return declared ? { ...body, items } : body;
}

function storedAt(): string {
  return db
    .prepare<[string], string>("SELECT updated_at FROM documents WHERE external_id = ?")
    .pluck()
    .get(DAY)!;
}

describe("a re-send that only adds an item declaration", () => {
  test("is announced as a declaration by a plain ingest, and leaves the document untouched", async () => {
    const svc = service();
    await svc.ingest([day([MORNING, INVOICE], false)]);
    const held = storedAt();
    heard.length = 0;

    await svc.ingest([day([MORNING, INVOICE], true)]);

    expect(heard).toEqual([`declared:${DAY}`]);
    expect(storedAt(), "a declaration moved the document's stored time").toBe(held);

    // The very same declaration again is nothing at all.
    heard.length = 0;
    await svc.ingest([day([MORNING, INVOICE], true)]);
    expect(heard).toEqual([]);
  });

  test("is announced as a declaration by a sync page", async () => {
    const svc = service();
    const epoch = beginSyncAttempt(db, SOURCE);
    const page = (documents: DocumentInput[], position: number) =>
      svc.upsertWithCursor({
        callerScopes: [SCOPE_WRITE_ALL],
        body: {
          providerId: "synth-chat",
          sourceId: SOURCE,
          documents,
          hasMore: false,
          cursor: { position },
          wipeEpoch: epoch,
        },
      });
    await page([day([MORNING, INVOICE], false)], 1);
    heard.length = 0;

    await page([day([MORNING, INVOICE], true)], 2);
    expect(heard).toEqual([`declared:${DAY}`]);
  });
});

describe("a write that changes the document as well as its declaration", () => {
  test("is an upsert that says when the gateway last stored the document, and no declaration", async () => {
    const svc = service();
    await svc.ingest([day([MORNING], false)]);
    const held = storedAt();
    heard.length = 0;
    storedBefore.length = 0;

    await svc.ingest([day([MORNING, INVOICE], true)]);

    expect(heard).toEqual([`upserted:${DAY}`]);
    expect(storedBefore).toEqual([held]);
  });

  test("says nothing of a stored time for a document it inserts", async () => {
    await service().ingest([day([MORNING], true)]);
    expect(heard).toEqual([`upserted:${DAY}`]);
    expect(storedBefore).toEqual([undefined]);
  });
});
