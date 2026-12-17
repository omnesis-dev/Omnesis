// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The slice of the journal a preflight replays, read off the main thread.
 *
 * Three things are pinned here. Where a span-bounded window starts equals the
 * whole-journal answer it replaces (`MIN(seq) WHERE observed_at >= ?`, cut at
 * the event ceiling) on every fixture shape, including observed times that go
 * backwards and windows with nothing in them. The window read a page at a time
 * holds exactly the events one read returns, unreadable rows included at a
 * page boundary. And the replay reaches the journal only through its reader:
 * the main-thread store is asked for its head and nothing else, and the two
 * queries that find the start seek on the primary key rather than scanning.
 *
 * Fixture data is invented — no corpus content.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

import { Ontology, type AnalyticsPort } from "@omnesis/watch";
import { runSchemaSetup } from "../data/schema.js";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import {
  journalEventsAfter,
  journalReplayStart,
  REPLAY_SPAN_FIRST_AFTER_FLOOR_SQL,
  REPLAY_SPAN_REACHES_FLOOR_SQL,
  type JournalReplayReader,
} from "./journal-document.js";
import { buildOntologySnapshot } from "./ontology.js";
import {
  DEFAULT_REPLAY_BOUNDS,
  MAX_REPLAY_EVENTS,
  preflight,
  REPLAY_PAGE_ROWS,
  type ReplayBounds,
} from "./preflight.js";
import { WatchJournalStore, type NewJournalEvent } from "./store.js";
import type { Db } from "../data/types.js";

const SENDER = "b3f2a9d4-0000-4000-8000-000000000002";
const SELF = "0a1b2c3d-0000-4000-8000-000000000001";
/** Fixture time zero; every event is observed some minutes after it. */
const T0 = Date.UTC(2026, 2, 1, 9);
const MINUTE = 60_000;

let dir: string;
let journal: WatchJournalStore;
let reader: Database.Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-preflight-window-"));
  journal = WatchJournalStore.open(join(dir, "watch.db"), null);
  reader = openEncryptedSqlite(join(dir, "watch.db"), { readonly: true });
});

afterEach(() => {
  reader.close();
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

function iso(minutes: number): string {
  return new Date(T0 + minutes * MINUTE).toISOString();
}

function docId(n: number): string {
  return `d0c00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function mail(n: number, observedMinute: number): NewJournalEvent {
  return {
    kind: "doc.event",
    occurredAt: iso(observedMinute),
    observedAt: iso(observedMinute),
    payload: {
      op: "created",
      docId: docId(n),
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title: `Quarterly planning notes ${n}`,
      semanticTime: iso(observedMinute),
      changedFields: [],
      contentChanged: true,
      metadata: { extra: {} },
      people: [
        { personId: SENDER, role: "sender", isSelf: false },
        { personId: SELF, role: "recipient", isSelf: true },
      ],
    },
  };
}

function indexed(n: number, observedMinute: number): NewJournalEvent {
  return {
    kind: "doc.indexed",
    occurredAt: iso(observedMinute),
    observedAt: iso(observedMinute),
    payload: { docId: docId(n), eventIndexedAt: iso(observedMinute) },
  };
}

/**
 * `count` events a minute apart, with an index event every fifth stamped
 * three hours behind — a sweep catching up — and, when asked, a run of
 * index events in the middle stamped a year behind: observed time going
 * backwards in `seq`, which is what rules out a seek.
 */
function journalOf(count: number, opts: { backfill?: boolean } = {}): void {
  const events: NewJournalEvent[] = [];
  for (let i = 0; i < count; i++) {
    const n = i % 97;
    if (opts.backfill && i >= count / 2 && i < count / 2 + 20) {
      events.push(indexed(n, i - 365 * 24 * 60));
    } else if (i % 5 === 4) {
      events.push(indexed(n, i - 180));
    } else {
      events.push(mail(n, i));
    }
  }
  for (let offset = 0; offset < events.length; offset += 5_000) {
    journal.commit({ events: events.slice(offset, offset + 5_000) });
  }
}

/** Rows this build cannot read, written straight into the journal file. */
function corruptRowsAt(observedMinute: number, count: number): void {
  // Through the cipher build, as every connection to the journal is: two
  // SQLite libraries in one process do not see each other's locks.
  const raw = openEncryptedSqlite(join(dir, "watch.db"));
  try {
    const insert = raw.prepare(
      "INSERT INTO watch_events (kind, occurred_at, observed_at, payload) VALUES ('doc.event', ?, ?, 'not json')",
    );
    for (let i = 0; i < count; i++) insert.run(iso(observedMinute), iso(observedMinute));
  } finally {
    raw.close();
  }
}

/**
 * The answer the replay's start replaces, computed the way it used to be: the
 * first sequence observed in the span by a whole-journal `MIN`, then cut at
 * the event ceiling so the recent end is kept.
 */
function wholeJournalStart(
  observedAtIso: string,
  head: number,
  ceiling: number,
): { afterSeq: number; truncated: boolean } {
  const first = reader
    .prepare("SELECT MIN(seq) AS seq FROM watch_events WHERE observed_at >= ?")
    .get(observedAtIso) as { seq: number | null };
  const spanStart = first.seq ? first.seq - 1 : journal.head();
  const afterSeq = Math.max(spanStart, head - ceiling);
  return { afterSeq, truncated: afterSeq > spanStart };
}

function assertStartParity(cutMinutes: readonly number[], ceilings: readonly number[]): void {
  const head = journal.head();
  for (const cut of cutMinutes) {
    for (const ceiling of ceilings) {
      const at = iso(cut);
      expect(
        journalReplayStart(reader, at, head - ceiling),
        `span from minute ${cut}, ceiling ${ceiling}`,
      ).toEqual(wholeJournalStart(at, head, ceiling));
    }
  }
}

describe("where a span-bounded window starts", () => {
  const CEILINGS = [1, 7, 100, 999, 2_000, MAX_REPLAY_EVENTS];

  it("is the journal head on an empty journal", () => {
    expect(journalReplayStart(reader, iso(0), -MAX_REPLAY_EVENTS)).toEqual({
      afterSeq: 0,
      truncated: false,
    });
    expect(journalReplayStart(reader, iso(0), 0)).toEqual(wholeJournalStart(iso(0), 0, 0));
  });

  it("matches the whole-journal answer on a small journal", () => {
    journalOf(12);
    assertStartParity([-1_000, -200, 0, 1, 3, 6, 9, 11, 12, 10_000], CEILINGS);
  });

  it("matches it on a large journal whose observed times go backwards", () => {
    journalOf(6_000, { backfill: true });
    const cuts = [-600_000, -500, 0, 2_999, 3_000, 3_010, 4_000, 5_000, 5_819, 5_990, 6_500];
    assertStartParity(cuts, CEILINGS);
  });

  it("cuts the span at the ceiling, keeping the recent end, and says so", () => {
    journalOf(3_000);
    const head = journal.head();
    expect(journalReplayStart(reader, iso(0), head - 1_000)).toEqual({
      afterSeq: head - 1_000,
      truncated: true,
    });
  });

  it("starts at the head when the span holds no event, as an empty window", () => {
    journalOf(500);
    const head = journal.head();
    expect(journalReplayStart(reader, iso(10_000), head - 60_000)).toEqual({
      afterSeq: head,
      truncated: false,
    });
  });

  it("seeks on the primary key in both of its queries, never scanning the journal", () => {
    journalOf(50);
    for (const sql of [REPLAY_SPAN_REACHES_FLOOR_SQL, REPLAY_SPAN_FIRST_AFTER_FLOOR_SQL]) {
      const plan = (
        reader.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(10, iso(0)) as { detail: string }[]
      ).map((row) => row.detail);
      expect(plan, sql).toEqual([
        expect.stringMatching(/^SEARCH watch_events USING INTEGER PRIMARY KEY \(rowid[<>]\?\)$/),
      ]);
    }
  });
});

describe("a window read a page at a time", () => {
  it("holds exactly the events one read returns, past unreadable rows at a page boundary", () => {
    journalOf(REPLAY_PAGE_ROWS - 3);
    corruptRowsAt(REPLAY_PAGE_ROWS, 6);
    journalOf(REPLAY_PAGE_ROWS + 50);
    const one = journalEventsAfter(reader, 0, 10_000);
    expect(one.unreadable).toHaveLength(6);

    const paged: unknown[] = [];
    let cursor = 0;
    for (;;) {
      const page = journalEventsAfter(reader, cursor, REPLAY_PAGE_ROWS);
      paged.push(...page.events);
      if (page.rows < REPLAY_PAGE_ROWS) break;
      cursor = page.throughSeq;
    }
    expect(paged).toEqual(one.events);
    expect(journal.read(0, 10_000)).toEqual(one.events);
  });

  it("reports an empty page from where it was asked", () => {
    expect(journalEventsAfter(reader, 41, 10)).toEqual({
      events: [],
      unreadable: [],
      rows: 0,
      throughSeq: 41,
    });
  });
});

describe("a span-bounded replay", () => {
  let db: Db;

  beforeEach(() => {
    db = new Database(":memory:") as unknown as Db;
    runSchemaSetup(db);
    db.prepare(
      `INSERT INTO source_document_profiles (source_type, profile_json, published_at) VALUES ('gmail', ?, 0)`,
    ).run(
      JSON.stringify({
        documentTypes: ["email"],
        personRoles: ["sender", "recipient"],
        metadataFields: [],
      }),
    );
    for (const [id, self] of [
      [SENDER, 0],
      [SELF, 1],
    ] as const) {
      db.prepare(
        `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
         VALUES (?, 'Test Person', 'test', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
      ).run(id, self);
    }
  });

  afterEach(() => db.close());

  const NO_ANALYTICS: AnalyticsPort = {
    query: () => Promise.resolve({ rows: [], columns: [] } as never),
  };

  async function snapshot() {
    return buildOntologySnapshot({ db, analyticsDb: null, semanticallyIndexed: () => true });
  }

  async function candidate(): Promise<unknown> {
    return {
      name: "sender-writes",
      firing_policy: "stays_active",
      ontology_fingerprint: (await snapshot()).fingerprint,
      nodes: [
        {
          id: "mail",
          type: "source.document_event",
          filter: {
            source: "gmail",
            event: ["created"],
            documentType: "email",
            people: [{ role: "sender", person: SENDER }],
          },
          output_map: { doc_id: "$e.docId" },
        },
      ],
      sink: { input: "mail", output_map: { doc_id: "$n.mail.doc_id" } },
    };
  }

  /**
   * Replay deps whose main-thread journal answers its head and document
   * lookups and throws on anything else, and whose reader records each call.
   * Without `replayBounds` the replay uses the production ceiling and page.
   */
  function depsRecording(calls: string[], now: number, replayBounds?: ReplayBounds) {
    const allowed = new Set(["head", "documentAt"]);
    const store = new Proxy(journal, {
      get(target, property, receiver) {
        if (typeof property === "string" && !allowed.has(property)) {
          throw new Error(`the replay read the journal's ${property} on the main thread`);
        }
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const replay: JournalReplayReader = {
      start: (at, floorSeq) => {
        calls.push(`start ${floorSeq}`);
        return Promise.resolve(journalReplayStart(reader, at, floorSeq));
      },
      page: (afterSeq, limit) => {
        calls.push(`page ${afterSeq}+${limit}`);
        return Promise.resolve(journalEventsAfter(reader, afterSeq, limit));
      },
    };
    return {
      journal: store,
      replay,
      now: () => now,
      ...(replayBounds ? { replayBounds } : {}),
      ontology: async () => Ontology.parse(await snapshot()),
      analytics: () => NO_ANALYTICS,
      recall: { score: () => 0 },
      canScore: () => true,
    };
  }

  it("reads its window only through the replay reader, a page at a time", async () => {
    journalOf(REPLAY_PAGE_ROWS - 3);
    corruptRowsAt(REPLAY_PAGE_ROWS, 6);
    journalOf(1_000);
    const head = journal.head();
    const calls: string[] = [];

    const result = await preflight(
      depsRecording(calls, T0 + 300 * 24 * 60 * MINUTE) as never,
      (await candidate()) as never,
      { days: 365 },
    );

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    // The whole journal, unreadable rows skipped, in two pages: the second
    // continues after the first page's last row.
    expect(calls).toEqual([
      `start ${head - MAX_REPLAY_EVENTS}`,
      `page 0+${REPLAY_PAGE_ROWS}`,
      `page ${REPLAY_PAGE_ROWS}+${REPLAY_PAGE_ROWS}`,
    ]);
    expect(result.report.window.offered).toBe(head - 6);
    expect(result.report.window.fromSeq).toBe(1);
    expect(result.report.window.toSeq).toBe(head);
    expect(result.report.window.truncated).toBeUndefined();
  });

  it("bounds a replay by the production ceiling and page unless its host narrows them", () => {
    expect(DEFAULT_REPLAY_BOUNDS).toEqual({
      maxEvents: MAX_REPLAY_EVENTS,
      pageRows: REPLAY_PAGE_ROWS,
    });
  });

  it("keeps the recent end when the span holds more events than the ceiling", async () => {
    // A ceiling of a few pages, so the journal that binds it is hundreds of
    // events rather than the production ceiling's tens of thousands.
    const bounds: ReplayBounds = { maxEvents: 600, pageRows: 200 };
    journalOf(bounds.maxEvents + 25);
    const head = journal.head();
    const calls: string[] = [];

    const result = await preflight(
      depsRecording(calls, T0 + (bounds.maxEvents + 100) * MINUTE, bounds) as never,
      (await candidate()) as never,
      { days: 365 },
    );

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.truncated).toBe(true);
    expect(result.report.window.offered).toBe(bounds.maxEvents);
    expect(result.report.window.fromSeq).toBe(head - bounds.maxEvents + 1);
    expect(result.report.window.toSeq).toBe(head);
    const from = head - bounds.maxEvents;
    expect(calls).toEqual([
      `start ${from}`,
      `page ${from}+${bounds.pageRows}`,
      `page ${from + bounds.pageRows}+${bounds.pageRows}`,
      `page ${from + 2 * bounds.pageRows}+${bounds.pageRows}`,
    ]);
  });

  it("refuses an empty window with where it landed, read the same way", async () => {
    journalOf(300);
    const head = journal.head();
    const calls: string[] = [];

    const result = await preflight(
      depsRecording(calls, T0 + 30 * 24 * 60 * MINUTE) as never,
      (await candidate()) as never,
      { days: 1 },
    );

    expect(result).toEqual({
      outcome: "refused",
      refusal: { reason: "empty-window", head, afterSeq: head },
    });
    expect(calls).toEqual([
      `start ${head - MAX_REPLAY_EVENTS}`,
      `page ${head}+${REPLAY_PAGE_ROWS}`,
    ]);
  });
});
