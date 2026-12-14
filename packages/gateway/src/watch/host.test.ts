// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the gateway pays for hosting this, and what it pays when it isn't.
 *
 * Both properties here are about cost rather than correctness. The bus runs its
 * handlers synchronously on the main thread after every writer commit, so a
 * handler that did real work would put the materializer's whole cost on the
 * ingest path — and during a bootstrap that path runs thousands of times a
 * minute. And a subsystem nobody enabled should cost nothing at all, not run
 * quietly with its output discarded.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";

import { EventBus } from "../events.js";
import { runSchemaSetup } from "../data/schema.js";
import { startWatchV2, type WatchV2HostOptions } from "./host.js";
import { capture, captureDeclaration, MaterializerQueue } from "./queue.js";
import type { Db } from "../data/types.js";
import type { DocumentProjection, DocumentUpsertedEvent } from "../events.js";

let dir: string;
let db: Db;
let bus: EventBus;

const SIGNALS = {
  importing: () => false,
  reportedPhase: () => "incremental",
};

function projection(overrides: Partial<DocumentProjection> = {}): DocumentProjection {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    providerId: "google",
    sourceId: "gmail",
    externalId: "msg-1",
    documentType: "email",
    title: "Quote",
    contentHash: "h",
    metadata: {},
    sourceCreatedAt: "2026-03-01T09:00:00.000Z",
    sourceUpdatedAt: "2026-03-01T09:00:00.000Z",
    people: [],
    ...overrides,
  };
}

function upserted(overrides: Partial<DocumentUpsertedEvent> = {}): DocumentUpsertedEvent {
  return {
    before: null,
    after: projection(),
    afterContent: "",
    changedFields: [],
    contentChanged: true,
    ...overrides,
  };
}

function insertDocument(): void {
  const doc = projection();
  db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
          metadata, source_created_at, source_updated_at, ingested_at, updated_at, people_resolved_at)
         VALUES (?, ?, ?, ?, ?, '', ?, '{}', ?, ?, ?, ?, ?)`,
  ).run(
    doc.id,
    doc.providerId,
    doc.sourceId,
    doc.externalId,
    doc.title,
    doc.contentHash,
    doc.sourceCreatedAt,
    doc.sourceCreatedAt,
    doc.sourceCreatedAt,
    doc.sourceCreatedAt,
    doc.sourceCreatedAt,
  );
}

function options(overrides: Partial<WatchV2HostOptions> = {}): WatchV2HostOptions {
  return {
    journalPath: join(dir, "watch.db"),
    db,
    indexDb: null,
    analyticsDb: null,
    bus,
    signals: SIGNALS,
    storageKey: null,
    enabled: () => true,
    ...overrides,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-watch2-host-"));
  db = new Database(":memory:");
  runSchemaSetup(db);
  bus = new EventBus();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("with the gate off", () => {
  it("creates nothing — no file, no subscription, no task", () => {
    const host = startWatchV2(options({ enabled: () => false }));

    expect(host).toBeNull();
    expect(existsSync(join(dir, "watch.db")), "a disabled subsystem created its store").toBe(false);

    // And the bus still runs with nothing attached.
    bus.emit("document.upserted", upserted());
  });
});

describe("with the gate on", () => {
  it("captures bus events without touching the database on the ingest path", () => {
    const host = startWatchV2(options());
    expect(host).not.toBeNull();

    try {
      // A read here would be a query per event on the ingest path. The handler
      // is allowed to do exactly one thing: reduce and append.
      const before = host!.store.count();
      bus.emit("document.upserted", upserted());
      bus.emit("analytics_row.inserted", {
        table: "example_rows",
        sourceId: "plaid:acct",
        row: { id: "r-1" },
      });

      expect(host!.queue.depth, "the document handler did not capture the event").toBe(1);
      expect(host!.store.count(), "the handler wrote to the journal synchronously").toBe(before);
    } finally {
      host!.stop();
    }
  });

  it("stops listening once it is stopped", () => {
    const host = startWatchV2(options())!;
    host.stop();

    bus.emit("document.upserted", upserted());
    bus.emit("document.items_declared", { document: projection() });
    expect(host.queue.depth, "a stopped host was still queueing events").toBe(0);
  });

  it("queues a change to a document's item declaration for the drain, and wakes it", () => {
    const wakeDrain = vi.fn();
    const host = startWatchV2(options({ wakeDrain }))!;
    try {
      bus.emit("document.items_declared", { document: projection() });

      expect(wakeDrain).toHaveBeenCalledTimes(1);
      const [queued] = host.queue.take().documents;
      expect(queued?.itemsOnly).toBe(true);
      expect(queued?.document.id).toBe(projection().id);
    } finally {
      host.stop();
    }
  });

  it("does not queue a declaration while the layer is off", () => {
    const host = startWatchV2(options({ active: () => false }))!;
    try {
      bus.emit("document.items_declared", { document: projection() });
      expect(host.queue.depth).toBe(0);
    } finally {
      host.stop();
    }
  });

  it("wakes once per burst and only wakes evaluation after journal commit", async () => {
    const wakeDrain = vi.fn();
    const wakeEvaluation = vi.fn((): number => host.store.count());
    let active = false;
    const host = startWatchV2(options({ active: () => active, wakeDrain, wakeEvaluation }))!;
    const drain = () => host.task.run({} as never, undefined);
    const send = () => bus.emit("document.upserted", upserted());
    try {
      send();
      expect(wakeDrain).not.toHaveBeenCalled();
      active = true;
      await drain();
      insertDocument();
      send();
      send();
      expect(wakeDrain).toHaveBeenCalledTimes(1);
      expect(wakeEvaluation).not.toHaveBeenCalled();
      await drain();
      expect(wakeEvaluation).toHaveReturnedWith(1);
      send();
      expect(await drain()).toMatchObject({ value: { idle: false, droppedRedeliveries: 1 } });
      send();
      expect(wakeDrain).toHaveBeenCalledTimes(1);
      await drain();
      await drain();
      expect(wakeEvaluation).toHaveBeenCalledTimes(1);
      send();
      expect(wakeDrain).toHaveBeenCalledTimes(2);
    } finally {
      host.stop();
    }
  });

  it("takes its cost controls from configuration", () => {
    const host = startWatchV2(
      options({
        tunables: {
          drainIntervalMs: 500,
          idleIntervalMs: 9_000,
          batchSize: 7,
          queueCapacity: 3,
        },
      }),
    )!;
    try {
      expect(host.task.periodMs).toBe(500);
      expect(host.task.idlePeriodMs).toBe(9_000);
      // The queue capacity is not readable, so it is checked by behaviour:
      // a fourth event past a capacity of three is dropped.
      for (let i = 0; i < 4; i += 1) bus.emit("document.upserted", upserted());
      expect(host.queue.depth, "queueCapacity did not reach the queue").toBe(3);
      expect(host.queue.dropped.documents).toBe(1);
    } finally {
      host.stop();
    }
  });

  it("backs off instead of spinning when a drain keeps failing", async () => {
    // The drain runs on the main thread every couple of seconds. A persistent
    // fault — a closed handle at shutdown, a full disk — must not turn into a
    // tight loop against it.
    const host = startWatchV2(options())!;
    // A closed store handle is a synthetic provocation rather than a race the
    // gateway can reach — shutdown disposes the scheduler before it stops the
    // host. What it exercises is the runner's catch: the realistic transient
    // (a rejected catalog read) is covered where the drain itself is tested.
    host.store.close();
    bus.emit("analytics_row.inserted", {
      table: "example_rows",
      sourceId: "plaid:acct",
      row: { id: "r-1" },
    });

    const outcome = await host.task.run({} as never, undefined);
    expect(outcome.kind).toBe("done");
    if (outcome.kind !== "done") throw new Error("expected a completed tick");
    expect(outcome.value.idle, "a failing drain stayed on the active cadence").toBe(true);
    expect(host.task.isIdle?.(outcome.value)).toBe(true);
  });
});

describe("the queue between the handler and the drain", () => {
  it("keeps only the fields the drain reads, not the document body", () => {
    // A `DocumentUpsertedEvent` carries the whole body and the drain never
    // reads it. Holding the event whole pins every queued document's text in
    // memory for a drain interval — hundreds of megabytes at a bootstrap's
    // queue depth, for strings nothing will look at.
    const body = "x".repeat(1024);
    const captured = capture(upserted({ afterContent: body, beforeContent: body }), 0);

    expect(captured, "the event's body came along for the ride").not.toHaveProperty("afterContent");
    expect(captured).not.toHaveProperty("beforeContent");
    expect(
      JSON.stringify(captured).includes(body),
      "the body survived somewhere inside the captured record",
    ).toBe(false);
    // And what the drain does read is still there.
    expect(captured.document.title).toBe("Quote");
    expect(captured.document.metadata).toBeDefined();
  });

  it("reads an insert as a creation and an update as an update", () => {
    expect(capture(upserted(), 0).op).toBe("created");
    expect(capture(upserted({ before: projection() }), 0).op).toBe("updated");
  });

  it("keeps when the gateway last stored a body that this write replaced", () => {
    const storedAt = "2026-03-02T08:18:00.000Z";
    const held = { ...projection(), storedAt };
    const replaced = capture(upserted({ before: held, contentChanged: true }), 0);
    expect(replaced.bodyHeldAtMs).toBe(Date.parse(storedAt));

    // A write that left the body alone has no body it replaced, an insert had
    // none before it, and a stored time that is not a time is not kept.
    expect(capture(upserted({ before: held, contentChanged: false }), 0)).not.toHaveProperty(
      "bodyHeldAtMs",
    );
    expect(capture(upserted({ contentChanged: true }), 0)).not.toHaveProperty("bodyHeldAtMs");
    expect(capture(upserted({ before: projection(), contentChanged: true }), 0)).not.toHaveProperty(
      "bodyHeldAtMs",
    );
    expect(
      capture(upserted({ before: { ...held, storedAt: "not a time" }, contentChanged: true }), 0),
    ).not.toHaveProperty("bodyHeldAtMs");
  });

  it("captures a declaration as a reading of items that says nothing of the document", () => {
    const captured = captureDeclaration({ document: projection() }, 7, true);
    expect(captured).toMatchObject({
      at: 7,
      replaying: true,
      itemsOnly: true,
      op: "updated",
      changedFields: [],
      contentChanged: false,
    });
    expect(captured).not.toHaveProperty("bodyHeldAtMs");
    expect(capture(upserted(), 0)).not.toHaveProperty("itemsOnly");
  });

  it("throws away the overflow rather than the process", () => {
    // Unbounded, a source pushing faster than the drain empties grows the array
    // until the gateway dies — a far worse failure than a missed shadow event.
    // What is dropped is counted, because a silent loss reads as a quiet corpus.
    const queue = new MaterializerQueue(2);
    for (let i = 0; i < 5; i += 1) {
      queue.pushRow({ at: 0, table: "t", sourceId: "s", row: { id: i }, backfill: false });
    }
    expect(queue.depth).toBe(2);
    expect(queue.dropped.rows).toBe(3);

    for (let i = 0; i < 4; i += 1) queue.pushDocument(capture(upserted(), i));
    expect(queue.dropped.documents, "dropped documents went uncounted").toBe(2);
  });

  it("hands the drain a snapshot and keeps arrivals for the next one", () => {
    const queue = new MaterializerQueue();
    queue.pushRow({ at: 0, table: "t", sourceId: "s", row: { id: 1 }, backfill: false });
    const taken = queue.take();
    queue.pushRow({ at: 0, table: "t", sourceId: "s", row: { id: 2 }, backfill: false });

    expect(taken.rows, "the snapshot grew under the drain").toHaveLength(1);
    expect(queue.depth).toBe(1);
  });

  it("puts returned work at the front, where the oldest deadline is", () => {
    const queue = new MaterializerQueue();
    queue.pushDocument(capture(upserted(), 2));
    queue.returnDocuments([capture(upserted(), 1)]);
    queue.pushRow({ at: 2, table: "t", sourceId: "s", row: { id: 2 }, backfill: false });
    queue.returnRows([{ at: 1, table: "t", sourceId: "s", row: { id: 1 }, backfill: false }]);

    const taken = queue.take();
    expect(taken.documents.map((d) => d.at)).toEqual([1, 2]);
    expect(taken.rows.map((r) => r.at)).toEqual([1, 2]);
  });

  it("accepts returned work even at capacity, because it was already accepted", () => {
    // Dropping here would lose exactly the work a transient failure was about
    // to retry.
    const queue = new MaterializerQueue(1);
    queue.pushDocument(capture(upserted(), 2));
    queue.returnDocuments([capture(upserted(), 1)]);
    expect(queue.depth).toBe(2);
    expect(queue.dropped.documents).toBe(0);
  });
});

describe("live Lab admission", () => {
  it("captures only while active, discards pending documents on opt-out, and resumes without restart", async () => {
    let active = false;
    const host = startWatchV2(options({ active: () => active }))!;
    const tick = () => host.task.run({} as never, undefined);
    try {
      for (let i = 0; i < 100; i++) bus.emit("document.upserted", upserted());
      expect(host.queue.depth).toBe(0);
      expect(await tick()).toMatchObject({ kind: "done", value: { idle: true, documents: 0 } });
      expect(host.store.count()).toBe(0);
      active = true;
      insertDocument();
      bus.emit("document.upserted", upserted());
      expect(host.queue.depth).toBe(1);
      expect(await tick()).toMatchObject({ kind: "done", value: { documents: 1 } });
      expect(host.store.count()).toBe(1);
      bus.emit("document.upserted", upserted());
      active = false;
      expect(await tick()).toMatchObject({ kind: "done", value: { idle: true, documents: 0 } });
      expect(host.queue.depth).toBe(0);
      expect(host.store.count()).toBe(1);
    } finally {
      host.stop();
    }
  });

  it("skips analytics reads while off, retains periodic cleanup, and rechecks after an async read", async () => {
    let active = false;
    let captureActive: (() => boolean) | undefined;
    const read = vi.fn(async () => {
      active = false;
      return { rows: [], next: { pageSeq: 0, rowOffset: 0 }, pending: false };
    });
    const prune = vi.fn(async () => undefined);
    const analytics = {
      enableWatchOutbox: (_backfill: unknown, admission: () => boolean) => {
        captureActive = admission;
      },
      disableWatchOutbox: vi.fn(),
      readWatchOutbox: read,
      pruneWatchOutbox: prune,
    } as unknown as import("../analytics-db.js").AnalyticsDb;
    const host = startWatchV2(options({ active: () => active, analyticsDb: analytics }))!;
    try {
      expect(captureActive?.()).toBe(false);
      await host.task.run({} as never, undefined);
      expect(read).not.toHaveBeenCalled();
      expect(prune).toHaveBeenCalledTimes(1);
      active = true;
      expect(captureActive?.()).toBe(true);
      bus.emit("document.upserted", upserted());
      await host.task.run({} as never, undefined);
      expect(read).toHaveBeenCalledTimes(1);
      expect(host.queue.depth).toBe(0);
      expect(host.store.count()).toBe(0);
    } finally {
      host.stop();
    }
  });
});
