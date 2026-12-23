// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The journal file's own guarantees, independent of anything that writes to it.
 *
 * Two of them carry real weight. A drain's events, its cursors and its row
 * hashes have to land together or not at all — each pair has a crash between
 * them that loses or repeats work. And one unreadable row must not stop a
 * consumer reaching every row after it, because the consumer's only alternative
 * is to stop consuming.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

import {
  JOURNAL_SPAN_SQL,
  LEDGER_ITEMS_SQL,
  ledgerKey,
  seenKey,
  WatchJournalStore,
} from "./store.js";
import type { LedgerItem, NewJournalEvent } from "./store.js";

let dir: string;
let path: string;
let store: WatchJournalStore;

function docEvent(docId: string): NewJournalEvent {
  return {
    kind: "doc.event",
    occurredAt: "2026-03-01T09:00:00.000Z",
    observedAt: "2026-03-01T09:00:05.000Z",
    payload: {
      op: "created",
      docId,
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title: "Spring works",
      semanticTime: "2026-03-01T09:00:00.000Z",
      changedFields: [],
      contentChanged: true,
      metadata: {},
      people: [],
    },
  };
}

const A = "11111111-2222-4333-8444-555555555551";
const B = "11111111-2222-4333-8444-555555555552";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-watch2-store-"));
  path = join(dir, "watch.db");
  store = WatchJournalStore.open(path, null);
});

afterEach(() => {
  try {
    store.close();
  } catch {
    /* already closed by the case under test */
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("what a commit writes", () => {
  it("assigns increasing sequence numbers in write order", () => {
    store.commit({ events: [docEvent(A), docEvent(B)] });
    const events = store.read(0, 10);
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(events.map((e) => (e.kind === "doc.event" ? e.payload.docId : ""))).toEqual([A, B]);
  });

  it("reads back only what follows the caller's position", () => {
    store.commit({ events: [docEvent(A), docEvent(B)] });
    expect(store.read(1, 10).map((e) => e.seq)).toEqual([2]);
    expect(store.read(2, 10)).toEqual([]);
    expect(store.read(0, 1).map((e) => e.seq)).toEqual([1]);
  });

  it("lands events, cursors and row hashes together or not at all", () => {
    // Each pair has a crash between them that loses or repeats work: a cursor
    // ahead of its events skips them forever, a row hash ahead of its event
    // turns a real change into a redelivery.
    expect(() =>
      store.commit({
        events: [docEvent(A), docEvent(B)],
        state: { cursor: "moved" },
        // A value SQLite cannot bind, so the write fails partway through the
        // batch — after the events and the cursor have already been inserted.
        seenRows: [{ table: "t", pkHash: "p", rowHash: { nope: true } as unknown as string }],
      }),
    ).toThrow();

    // The failure happened inside the transaction, so nothing in the batch
    // survives it.
    expect(store.count(), "a partial batch landed").toBe(0);
    expect(store.getState("cursor"), "a cursor moved without its events").toBeNull();
    expect(store.seenRows([{ table: "t", pkHash: "p" }]).size).toBe(0);
  });

  it("keeps the latest value for a key written twice in one batch", () => {
    store.commit({
      seenRows: [
        { table: "t", pkHash: "p", rowHash: "first" },
        { table: "t", pkHash: "p", rowHash: "second" },
      ],
      events: [],
    });
    expect(store.seenRows([{ table: "t", pkHash: "p" }]).get(seenKey("t", "p"))).toBe("second");
  });

  it("keeps rows of the same key in different tables apart", () => {
    store.commit({
      events: [],
      seenRows: [
        { table: "one", pkHash: "p", rowHash: "a" },
        { table: "two", pkHash: "p", rowHash: "b" },
      ],
    });
    const found = store.seenRows([
      { table: "one", pkHash: "p" },
      { table: "two", pkHash: "p" },
    ]);
    expect(found.get(seenKey("one", "p"))).toBe("a");
    expect(found.get(seenKey("two", "p"))).toBe("b");
  });
});

describe("an event the current build cannot read", () => {
  it("is skipped so the consumer still reaches everything after it", () => {
    // A payload shape can move between builds. Throwing here would stop a
    // consumer at the first row it cannot parse and leave every later event
    // permanently unreachable — the journal's whole purpose lost to one row.
    store.commit({ events: [docEvent(A)] });

    const raw = new Database(path);
    raw
      .prepare(
        `INSERT INTO watch_events (kind, occurred_at, observed_at, payload)
         VALUES ('doc.event', '2026-03-01T09:00:01.000Z', '2026-03-01T09:00:06.000Z', '{"nope":true}')`,
      )
      .run();
    // …and one whose payload is not even JSON.
    raw
      .prepare(
        `INSERT INTO watch_events (kind, occurred_at, observed_at, payload)
         VALUES ('doc.event', '2026-03-01T09:00:02.000Z', '2026-03-01T09:00:07.000Z', 'not json')`,
      )
      .run();
    raw.close();
    store.commit({ events: [docEvent(B)] });

    const events = store.read(0, 10);
    expect(
      events.map((e) => (e.kind === "doc.event" ? e.payload.docId : "")),
      "an unreadable row hid the events after it",
    ).toEqual([A, B]);
    expect(store.count(), "count reports rows, not readable rows").toBe(4);
  });

  it("can still be written to after one", () => {
    // The document index evaluates `json_extract` on insert, so a payload that
    // is not JSON has to be excluded from the index rather than rejected by it
    // — otherwise one corrupt event stops the journal accepting any more, and a
    // row the read path calls skippable becomes a write path that has stopped.
    const raw = new Database(path);
    raw
      .prepare(
        `INSERT INTO watch_events (kind, occurred_at, observed_at, payload)
         VALUES ('doc.event', '2026-03-01T09:00:00.000Z', '2026-03-01T09:00:00.000Z', 'not json')`,
      )
      .run();
    raw.close();

    expect(() => store.commit({ events: [docEvent(A)] })).not.toThrow();
    expect(store.read(0, 10).map((e) => e.seq)).toEqual([2]);
  });
});

describe("an event of a kind the current build has never heard of", () => {
  it("is skipped, so a build older than the kind keeps reading past it", () => {
    // What a gateway rolled back behind a build that journals a new kind
    // meets: rows whose kind is not in its union at all.
    store.commit({ events: [docEvent(A)] });
    const raw = new Database(path);
    raw
      .prepare(
        `INSERT INTO watch_events (kind, occurred_at, observed_at, payload)
         VALUES ('doc.from-a-later-build', '2026-03-01T09:00:01.000Z', '2026-03-01T09:00:06.000Z', ?)`,
      )
      .run(JSON.stringify({ docId: A, sourceId: "gmail", something: { new: true } }));
    raw.close();
    store.commit({ events: [docEvent(B)] });

    expect(store.read(0, 10).map((event) => event.seq)).toEqual([1, 3]);
    expect(store.documentAt(A, 2)?.seq, "the unknown row was taken for a document event").toBe(1);
  });
});

describe("the item ledger", () => {
  const item = (
    itemId: string,
    docId: string,
    overrides: Partial<LedgerItem> = {},
  ): LedgerItem => ({
    sourceId: "synth-chat:team",
    streamId: "",
    itemId,
    docId,
    fingerprint: `f-${itemId}`,
    atMs: 1_000,
    ...overrides,
  });

  it("lands with the events of the drain that wrote it, or not at all", () => {
    expect(() =>
      store.commit({
        events: [docEvent(A), { ...docEvent(B), payload: undefined } as unknown as NewJournalEvent],
        ledgerItems: [item("m-1", A)],
        ledgerDocuments: new Map([[A, "h1"]]),
      }),
    ).toThrow();
    expect(store.ledgerItemsOfDocument(A)).toEqual([]);
    expect(store.ledgerDocument(A)).toBeUndefined();

    store.commit({
      events: [docEvent(A)],
      ledgerItems: [item("m-1", A)],
      ledgerDocuments: new Map([[A, "h1"]]),
    });
    expect(store.ledgerItemsOfDocument(A)).toEqual([item("m-1", A)]);
    expect(store.ledgerDocument(A)).toBe("h1");
  });

  it("keeps one row per source, stream and item id, the latest write winning", () => {
    store.commit({ events: [], ledgerItems: [item("m-1", A)] });
    store.commit({ events: [], ledgerItems: [item("m-1", B, { fingerprint: "f2", atMs: 2_000 })] });

    expect(
      store.ledgerItemsOfDocument(A),
      "the item is still placed in the document it left",
    ).toEqual([]);
    expect(store.ledgerItemsOfDocument(B)).toEqual([
      item("m-1", B, { fingerprint: "f2", atMs: 2_000 }),
    ]);
  });

  it("keeps the same item id apart across streams and sources", () => {
    store.commit({
      events: [],
      ledgerItems: [
        item("m-1", A, { streamId: "phone-a" }),
        item("m-1", B, { streamId: "phone-b" }),
        item("m-1", B, { sourceId: "synth-chat:family" }),
      ],
    });

    expect([...store.ledgerItems("synth-chat:team", "phone-a", ["m-1", "m-2"]).values()]).toEqual([
      item("m-1", A, { streamId: "phone-a" }),
    ]);
    expect(
      store
        .ledgerItems("synth-chat:team", "phone-b", ["m-1"])
        .get(ledgerKey({ sourceId: "synth-chat:team", streamId: "phone-b", itemId: "m-1" }))?.docId,
    ).toBe(B);
    expect(store.ledgerItems("synth-chat:team", "", ["m-1"]).size).toBe(0);
    expect(store.ledgerItemsOfDocument(B)).toHaveLength(2);
  });

  it("finds every wanted id past the ids one statement asks for", () => {
    const ids = Array.from({ length: 5_003 }, (_, n) => `m-${String(n).padStart(5, "0")}`);
    store.commit({ events: [], ledgerItems: ids.map((id) => item(id, A)) });

    const found = store.ledgerItems("synth-chat:team", "", [...ids, "m-missing"]);
    expect(found.size).toBe(ids.length);
    expect(
      found.get(ledgerKey({ sourceId: "synth-chat:team", streamId: "", itemId: "m-05002" })),
    ).toEqual(item("m-05002", A));
  });

  it("looks each wanted id up by key, never walking the stream's whole ledger", () => {
    // A long conversation asks for thousands of ids against a stream whose
    // ledger holds its whole history. Walking the stream and scanning the id
    // list for each row costs the product of the two, on the main thread.
    store.commit({ events: [], ledgerItems: [item("m-1", A), item("m-2", B)] });
    const raw = new Database(path, { readonly: true });
    try {
      const details = (
        raw
          .prepare(`EXPLAIN QUERY PLAN ${LEDGER_ITEMS_SQL}`)
          .all('["m-1"]', "synth-chat:team", "") as {
          detail: string;
        }[]
      ).map((step) => step.detail);
      expect(details, `the ledger read walks the stream: ${details.join(" | ")}`).toHaveLength(2);
      expect(details[0]).toMatch(/^SCAN wanted VIRTUAL TABLE/);
      expect(details[1]).toBe(
        "SEARCH l USING PRIMARY KEY (source_id=? AND stream_id=? AND item_id=?)",
      );
    } finally {
      raw.close();
    }
  });

  it("does not confuse keys whose parts run together", () => {
    expect(ledgerKey({ sourceId: "a", streamId: "b", itemId: "c" })).not.toBe(
      ledgerKey({ sourceId: "a", streamId: "", itemId: "bc" }),
    );
    expect(ledgerKey({ sourceId: "ab", streamId: "", itemId: "c" })).not.toBe(
      ledgerKey({ sourceId: "a", streamId: "b", itemId: "c" }),
    );
  });

  it("forgets an item and a document, and a key both written and forgotten is forgotten", () => {
    store.commit({
      events: [],
      ledgerItems: [item("m-1", A), item("m-2", A)],
      ledgerDocuments: new Map([[A, "h1"]]),
    });
    store.commit({
      events: [],
      ledgerItems: [item("m-2", A, { fingerprint: "f9" })],
      forgottenLedgerItems: [
        { sourceId: "synth-chat:team", streamId: "", itemId: "m-1" },
        { sourceId: "synth-chat:team", streamId: "", itemId: "m-2" },
      ],
      ledgerDocuments: new Map([[A, null]]),
    });

    expect(store.ledgerItemsOfDocument(A)).toEqual([]);
    expect(store.ledgerDocument(A)).toBeUndefined();
  });

  it("tells a document read and found empty from one never read", () => {
    store.commit({ events: [], ledgerDocuments: new Map([[A, ""]]) });

    expect(store.ledgerDocument(A)).toBe("");
    expect(store.ledgerDocument(B)).toBeUndefined();
  });

  it("reads a bounded number of a document's items, and many ids at once", () => {
    const many = Array.from({ length: 6_000 }, (_, index) => item(`m-${index}`, A));
    store.commit({ events: [], ledgerItems: many });

    expect(store.ledgerItemsOfDocument(A, 3)).toHaveLength(3);
    expect(store.ledgerItemsOfDocument(A)).toHaveLength(6_000);
    const found = store.ledgerItems(
      "synth-chat:team",
      "",
      many.map((entry) => entry.itemId),
    );
    expect(found.size, "ids past the first page of a large lookup were dropped").toBe(6_000);
  });

  it("survives a close and reopen", () => {
    store.commit({
      events: [],
      ledgerItems: [item("m-1", A)],
      ledgerDocuments: new Map([[A, "h1"]]),
    });
    store.close();
    store = WatchJournalStore.open(path, null);

    expect(store.ledgerItemsOfDocument(A)).toEqual([item("m-1", A)]);
    expect(store.ledgerDocument(A)).toBe("h1");
  });
});

describe("finding a document the journal carried", () => {
  it("returns the most recent event at or before the sequence asked for", () => {
    // A consumer catching up is walking a backlog, so "most recent" has to mean
    // "most recent so far" — otherwise it evaluates an index event against a
    // revision that had not happened yet.
    store.commit({ events: [docEvent(A), docEvent(B), docEvent(A)] });

    expect(store.documentAt(A, 3)?.seq, "the newest event for A was not found").toBe(3);
    expect(store.documentAt(A, 2)?.seq, "the lookup read past the sequence asked for").toBe(1);
    expect(store.documentAt(A, 0), "a lookup before the document existed found one").toBeNull();
    expect(store.documentAt("11111111-2222-4333-8444-55555555ffff", 9)).toBeNull();
  });
});

describe("how many events the journal holds", () => {
  it("matches the rows on disk across batches, including one that rolled back", () => {
    store.commit({ events: [docEvent(A), docEvent(B)] });
    expect(() =>
      store.commit({
        events: [docEvent(A), docEvent(B), docEvent(A)],
        seenRows: [{ table: "t", pkHash: "p", rowHash: { nope: true } as unknown as string }],
      }),
    ).toThrow();
    store.commit({ events: [docEvent(B)] });
    store.commit({ events: [docEvent(A), docEvent(A), docEvent(B)] });

    const raw = new Database(path, { readonly: true });
    try {
      const rows = raw.prepare("SELECT seq FROM watch_events ORDER BY seq").all() as {
        seq: number;
      }[];
      expect(
        rows.map((r) => r.seq),
        "a rolled-back batch left a gap",
      ).toEqual([1, 2, 3, 4, 5, 6]);
      expect(store.count()).toBe(rows.length);
    } finally {
      raw.close();
    }
  });

  it("is read from the ends of the sequence, never by scanning the table", () => {
    // The journal grows with everything the install observes, and the report
    // that shows this number runs on the gateway's main thread. A plan that
    // visits every row costs time in proportion to the journal's whole history.
    store.commit({ events: [docEvent(A), docEvent(B)] });
    const raw = new Database(path, { readonly: true });
    try {
      const plan = raw.prepare(`EXPLAIN QUERY PLAN ${JOURNAL_SPAN_SQL}`).all() as {
        detail: string;
      }[];
      const details = plan.map((step) => step.detail);
      const journalSteps = details.filter((detail) => detail.includes("watch_events"));
      expect(journalSteps, `the span query scans: ${details.join(" | ")}`).toEqual([
        "SEARCH watch_events",
        "SEARCH watch_events",
      ]);
    } finally {
      raw.close();
    }
  });
});

describe("the file itself", () => {
  it("survives being closed and reopened with everything still in it", () => {
    store.commit({ events: [docEvent(A)], state: { cursor: "here" } });
    store.close();

    store = WatchJournalStore.open(path, null);
    expect(store.count()).toBe(1);
    expect(store.getState("cursor")).toBe("here");
  });

  it("opens a store that does not exist yet", () => {
    const fresh = WatchJournalStore.open(join(dir, "brand-new.db"), null);
    try {
      expect(fresh.count()).toBe(0);
      expect(fresh.getState("cursor")).toBeNull();
      expect(fresh.read(0, 10)).toEqual([]);
    } finally {
      fresh.close();
    }
  });
});

describe("an event written before instants were canonical", () => {
  /**
   * Write a row straight into the table, bypassing `commit`, so the stored
   * bytes are what an older build actually left behind: a source's own
   * timestamp verbatim, with a space separator and a two-digit offset.
   */
  function writeRawDocEvent(store: WatchJournalStore, at: string): void {
    const db = (store as unknown as { db: EncryptedSqliteDatabase }).db;
    db.prepare<[string, string, string, string]>(
      `INSERT INTO watch_events (kind, occurred_at, observed_at, payload) VALUES (?, ?, ?, ?)`,
    ).run(
      "doc.event",
      at,
      "2026-08-05T15:06:19.033Z",
      JSON.stringify({
        op: "updated",
        docId: "aaaaaaaa-0000-4000-8000-000000000001",
        sourceId: "strava-activities:12345678",
        providerId: "strava:12345678",
        documentType: "activity",
        title: "an activity",
        semanticTime: at,
        changedFields: ["distance"],
        contentChanged: false,
        metadata: {},
        people: [],
      }),
    );
  }

  it("is readable now, rather than skipped forever", () => {
    // Six real events on a live install were invisible to every watch because
    // of exactly this. Normalizing on the way out is what recovers them without
    // rewriting a durable journal.
    const store = WatchJournalStore.open(join(dir, "recover.db"), null);
    writeRawDocEvent(store, "2026-07-31 15:09:00+01");

    const events = store.read(0, 10);
    expect(events, "an event with a non-canonical instant was still skipped").toHaveLength(1);
    expect(events[0]?.occurredAt).toBe("2026-07-31T15:09:00+01:00");
    expect((events[0] as { payload: { semanticTime: string } }).payload.semanticTime).toBe(
      "2026-07-31T15:09:00+01:00",
    );
    store.close();
  });

  it("is reachable by document lookup too, not only by read", () => {
    // `documentAt` decodes independently of `read`, so a fix in one and not the
    // other would leave a semantic match unable to find the document it is
    // being asked about.
    const store = WatchJournalStore.open(join(dir, "recover-lookup.db"), null);
    writeRawDocEvent(store, "2026-07-31 15:09:00+01");

    const found = store.documentAt("aaaaaaaa-0000-4000-8000-000000000001", 99);
    expect(found, "the document was unreachable through the lookup path").not.toBeNull();
    expect(found?.event.semanticTime).toBe("2026-07-31T15:09:00+01:00");
    store.close();
  });
});

describe("an event nothing can read", () => {
  function writeUnreadable(store: WatchJournalStore): void {
    const db = (store as unknown as { db: EncryptedSqliteDatabase }).db;
    db.prepare<[string, string, string, string]>(
      `INSERT INTO watch_events (kind, occurred_at, observed_at, payload) VALUES (?, ?, ?, ?)`,
    ).run(
      "doc.event",
      "2026-08-05T10:00:00Z",
      "2026-08-05T10:00:00Z",
      JSON.stringify({ op: "created" }),
    );
  }

  it("is reported once per process, however many times it is read", () => {
    // An unreadable row at the head of the journal is re-read on every
    // evaluation tick, because nothing advances past it until a readable event
    // lands behind it. Warning per read turned one bad row into hundreds of
    // identical lines a night.
    const warnings: string[] = [];
    const store = WatchJournalStore.open(join(dir, "noisy.db"), null);
    writeUnreadable(store);

    const log = (store as unknown as { warnedUnreadable: Set<number> }).warnedUnreadable;
    expect(log.size).toBe(0);
    for (let i = 0; i < 5; i += 1) store.read(0, 10);
    expect(log.size, "the skip was not remembered, so it warns on every read").toBe(1);
    void warnings;
    store.close();
  });

  it("is skipped without taking the readable events with it", () => {
    const store = WatchJournalStore.open(join(dir, "mixed.db"), null);
    writeUnreadable(store);
    store.commit({
      events: [
        {
          kind: "doc.indexed",
          occurredAt: "2026-08-05T11:00:00Z",
          observedAt: "2026-08-05T11:00:00Z",
          payload: {
            docId: "bbbbbbbb-0000-4000-8000-000000000002",
            eventIndexedAt: "2026-08-05T11:00:00Z",
          },
        },
      ],
    });

    const events = store.read(0, 10);
    expect(events, "one bad row stopped the reader reaching the good one").toHaveLength(1);
    expect(events[0]?.kind).toBe("doc.indexed");
    store.close();
  });
});
