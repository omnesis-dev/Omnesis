// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a source type's documents can be read by their items, from what its
 * producers stored: the real main schema and the real journal store, with the
 * rows each case needs written directly.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

import { Ontology } from "@omnesis/watch";
import { runSchemaSetup } from "../data/schema.js";
import {
  coveredOntology,
  firstPlainWrite,
  ITEM_COVERAGE_QUIET_MS,
  itemCoverageReader,
} from "./item-coverage.js";
import { buildOntologySnapshot } from "./ontology.js";
import { WatchJournalStore } from "./store.js";
import type { JournalEvent, WatchDefinition } from "@omnesis/watch";
import type { Db } from "../data/types.js";

const NOW = Date.UTC(2026, 2, 10, 12);
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const ITEMS = { noun: "message", authored: true, threaded: false, flags: [] };

let dir: string;
let db: Db;
let journal: WatchJournalStore;
let documents = 0;

function account(
  sourceId: string,
  mode: "exclusive" | "replicated" | "partitioned" = "exclusive",
  members: string[] = [],
): void {
  const [type, accountId] = sourceId.split(":") as [string, string];
  db.prepare(
    `INSERT INTO sources (id, type, account_id, device_id, multi_device_mode, created_at, updated_at)
     VALUES (?, ?, ?, 'device-1', ?, 0, 0)`,
  ).run(sourceId, type, accountId, mode);
  for (const member of members) {
    db.prepare("INSERT INTO source_devices (source_id, device_id, added_at) VALUES (?, ?, 0)").run(
      sourceId,
      member,
    );
  }
}

/** Store a document of `sourceId` at `atMs`, with or without an item layout. */
function stored(sourceId: string, atMs: number, withItems: boolean, stream = ""): string {
  documents += 1;
  const id = `00000000-0000-4000-8000-${String(documents).padStart(12, "0")}`;
  const when = new Date(atMs).toISOString();
  db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, stream_id, title, content,
                            content_hash, metadata, source_created_at, source_updated_at,
                            ingested_at, updated_at)
     VALUES (?, 'example', ?, ?, ?, 'A day', '', 'h', '{}', ?, ?, ?, ?)`,
  ).run(id, sourceId, id, stream, when, when, when, when);
  if (withItems) {
    db.prepare(
      `INSERT INTO document_item_layouts
         (document_id, content_hash, items_hash, item_count, layout, changed_at)
       VALUES (?, 'h', 'i', 0, '[]', ?)`,
    ).run(id, atMs);
  }
  return id;
}

function declared(sourceId: string, stream = ""): void {
  journal.commit({ events: [], ledgerStreams: [{ sourceId, streamId: stream, liveSinceMs: 0 }] });
}

function plain(sourceId: string, atMs: number, stream = ""): void {
  journal.commit({
    events: [],
    streamWrites: [{ sourceId, streamId: stream, lastDeclaredMs: null, lastPlainMs: atMs }],
  });
}

function declaredWrite(sourceId: string, atMs: number, stream = ""): void {
  journal.commit({
    events: [],
    streamWrites: [{ sourceId, streamId: stream, lastDeclaredMs: atMs, lastPlainMs: null }],
  });
}

const coverage = () => itemCoverageReader({ db, journal, now: () => NOW });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-item-coverage-"));
  db = new Database(":memory:");
  runSchemaSetup(db);
  for (const [id, name] of [
    ["device-1", "Desk"],
    ["device-2", "Studio"],
  ]) {
    db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'collector', 0)").run(
      id,
      name,
    );
  }
  journal = WatchJournalStore.open(join(dir, "watch.db"), null);
});

afterEach(() => {
  journal.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a source type's item coverage", () => {
  it("is held by a type whose every producer writes items", () => {
    account("fictional-chat:a");
    declared("fictional-chat:a");
    stored("fictional-chat:a", NOW - DAY, true);
    expect(coverage()("fictional-chat")).toEqual({ covered: true, lastPlainMs: 0 });
  });

  it("is not held by a type the install has no account of", () => {
    expect(coverage()("fictional-chat").covered).toBe(false);
  });

  it("counts an account the gateway has no row for once the journal has seen it write", () => {
    declared("fictional-chat:pushed");
    stored("fictional-chat:pushed", NOW - DAY, true);
    expect(coverage()("fictional-chat").covered).toBe(true);

    account("fictional-chat:a");
    declared("fictional-chat:a");
    stored("fictional-chat:a", NOW - DAY, true);
    plain("fictional-chat:pushed", NOW - HOUR);
    expect(coverage()("fictional-chat")).toEqual({ covered: false, lastPlainMs: NOW - HOUR });
    // A type whose name another type's starts with is not mistaken for it.
    expect(coverage()("fictional").covered).toBe(false);
  });

  it("is not held by an account whose producers have never declared items", () => {
    account("fictional-chat:a");
    stored("fictional-chat:a", NOW - DAY, true);
    expect(coverage()("fictional-chat").covered).toBe(false);
  });

  it("is not held by an account whose newest document is plain", () => {
    account("fictional-chat:a");
    declared("fictional-chat:a");
    stored("fictional-chat:a", NOW - 2 * DAY, true);
    stored("fictional-chat:a", NOW - DAY, false);
    expect(coverage()("fictional-chat").covered).toBe(false);
  });

  it("is held again once the one device writing an account stores items after its plain bodies", () => {
    account("fictional-chat:a");
    declared("fictional-chat:a");
    stored("fictional-chat:a", NOW - 2 * DAY, false);
    plain("fictional-chat:a", NOW - 2 * DAY);
    expect(coverage()("fictional-chat")).toEqual({ covered: false, lastPlainMs: NOW - 2 * DAY });

    // The collector upgraded and wrote a day with items.
    stored("fictional-chat:a", NOW - DAY, true);
    declaredWrite("fictional-chat:a", NOW - DAY);
    expect(coverage()("fictional-chat")).toEqual({ covered: true, lastPlainMs: NOW - 2 * DAY });

    // And went back to a build that writes none.
    stored("fictional-chat:a", NOW - 1000, false);
    plain("fictional-chat:a", NOW - 1000);
    expect(coverage()("fictional-chat").covered).toBe(false);
  });

  it("is not held for a week after a member of a shared stream stored a plain body", () => {
    account("fictional-chat:a", "replicated", ["device-1", "device-2"]);
    declared("fictional-chat:a");
    plain("fictional-chat:a", NOW - 3 * DAY);
    // The newest body is the other member's, with items: it says nothing about
    // the member that wrote the plain one.
    stored("fictional-chat:a", NOW - DAY, true);
    declaredWrite("fictional-chat:a", NOW - DAY);
    expect(coverage()("fictional-chat")).toEqual({ covered: false, lastPlainMs: NOW - 3 * DAY });

    const later = itemCoverageReader({
      db,
      journal,
      now: () => NOW - 3 * DAY + ITEM_COVERAGE_QUIET_MS + 1,
    });
    expect(later("fictional-chat")).toEqual({ covered: true, lastPlainMs: NOW - 3 * DAY });

    // A revoked member no longer writes, and the one left writes the stream alone.
    db.prepare("UPDATE devices SET revoked_at = 1 WHERE id = 'device-2'").run();
    expect(coverage()("fictional-chat").covered).toBe(true);
  });

  it("is not held when one of two accounts of the type is produced on an older build", () => {
    account("fictional-chat:a");
    account("fictional-chat:b");
    declared("fictional-chat:a");
    stored("fictional-chat:a", NOW - DAY, true);
    stored("fictional-chat:b", NOW - DAY, false);
    plain("fictional-chat:b", NOW - DAY);
    expect(coverage()("fictional-chat").covered).toBe(false);
  });

  it("is not held when one stream of a partitioned account writes plain bodies", () => {
    account("fictional-chat:a", "partitioned", ["device-1", "device-2"]);
    declared("fictional-chat:a", "phone-a");
    stored("fictional-chat:a", NOW - 2 * DAY, false, "phone-b");
    stored("fictional-chat:a", NOW - DAY, true, "phone-a");
    plain("fictional-chat:a", NOW - 2 * DAY, "phone-b");
    expect(coverage()("fictional-chat").covered).toBe(false);
  });
});

describe("the ontology an existing watch is judged against", () => {
  it("keeps an item declaration only where the source is covered, and the fingerprint as it was", async () => {
    for (const type of ["fictional-chat", "fictional-notes"]) {
      db.prepare(
        "INSERT INTO source_document_profiles (source_type, profile_json, published_at) VALUES (?, ?, 0)",
      ).run(type, JSON.stringify({ documentTypes: ["day"], items: ITEMS }));
    }
    const ontology = Ontology.parse(
      await buildOntologySnapshot({ db, analyticsDb: null, semanticallyIndexed: () => true }),
    );
    const view = coveredOntology(ontology, (type) => ({
      covered: type === "fictional-notes",
      lastPlainMs: 0,
    }));
    expect(view.fingerprint).toBe(ontology.fingerprint);
    expect(view.source("fictional-chat")?.profile.items).toBeUndefined();
    expect(view.source("fictional-chat")?.profile.documentTypes).toEqual(["day"]);
    expect(view.source("fictional-notes")?.profile.items).toEqual(ITEMS);
  });
});

describe("the first document an item plan cannot hear", () => {
  const watch = {
    name: "w",
    firing_policy: "stays_active",
    nodes: [
      {
        id: "msg",
        type: "source.document_item",
        filter: { source: "fictional-chat", changes: ["added"] },
      },
    ],
    sink: { input: "msg" },
  } as unknown as WatchDefinition;

  function docEvent(
    seq: number,
    docId: string,
    sourceId: string,
    op: "created" | "updated" | "deleted" = "updated",
  ): JournalEvent {
    return {
      seq,
      kind: "doc.event",
      occurredAt: new Date(NOW).toISOString(),
      observedAt: new Date(NOW).toISOString(),
      payload: {
        op,
        docId,
        sourceId,
        providerId: "example",
        documentType: "day",
        title: "A day",
        semanticTime: new Date(NOW).toISOString(),
        changedFields: [],
        contentChanged: true,
        metadata: {},
        people: [],
      },
    } as JournalEvent;
  }

  it("is a document stored without items on a source an item node reads", () => {
    const withItems = stored("fictional-chat:a", NOW, true);
    const elsewhere = stored("fictional-mail:a", NOW, false);
    const plainDay = stored("fictional-chat:a", NOW, false);
    const gone = "00000000-0000-4000-8000-999999999999";
    const events = [
      docEvent(1, withItems, "fictional-chat:a"),
      docEvent(2, elsewhere, "fictional-mail:a"),
      docEvent(3, plainDay, "fictional-chat:a", "deleted"),
      docEvent(4, gone, "fictional-chat:a"),
      docEvent(5, plainDay, "fictional-chat:a"),
    ];
    expect(firstPlainWrite(db, watch, events)).toBe(4);
    expect(firstPlainWrite(db, watch, events.slice(0, 4))).toBe(-1);
  });

  it("is nothing for a watch with no item node", () => {
    const plainDay = stored("fictional-chat:a", NOW, false);
    const documentsOnly = {
      ...watch,
      nodes: [
        {
          id: "day",
          type: "source.document_event",
          filter: { source: "fictional-chat", event: ["updated"] },
        },
      ],
      sink: { input: "day" },
    } as unknown as WatchDefinition;
    expect(firstPlainWrite(db, documentsOnly, [docEvent(1, plainDay, "fictional-chat:a")])).toBe(
      -1,
    );
  });
});
