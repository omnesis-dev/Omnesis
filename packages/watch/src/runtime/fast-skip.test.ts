// SPDX-License-Identifier: AGPL-3.0-or-later

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { watchDslSchema } from "../dsl/schema.js";
import { Ontology } from "../ontology/snapshot.js";
import { WatchEngine, watchWaitsForTheIndex } from "./engine.js";
import { WatchStateStore } from "./state.js";
import type { JournalEvent } from "../journal/event.js";

const BASE_MS = Date.parse("2026-11-30T12:00:00.000Z");

function iso(offsetMs: number): string {
  return new Date(BASE_MS + offsetMs).toISOString();
}

function docUuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const ontology = Ontology.parse({
  fingerprint: "fast-skip",
  sources: [],
  analyticsTables: [],
  people: [],
});

describe("WatchEngine fast-skip and batched cursor commits", () => {
  it("batches irrelevant doc.event and doc.indexed events while preserving exact match and timer behavior", async () => {
    const watch = watchDslSchema.parse({
      watch: {
        name: "dm-fast-skip",
        firing_policy: "stays_active",
        nodes: [
          {
            id: "inbound_quo",
            type: "source.document_event",
            filter: {
              source: "quo-messages",
              event: ["created"],
              documentType: "conversation",
              metadata: [{ path: "extra.fromSelf", op: "eq", value: false }],
            },
          },
          {
            id: "wait_batch",
            type: "stateful.wait",
            inputs: { inbound_quo: { role: "arm", key: { batch: "'all'" } } },
            duration: "30 seconds",
            on_collision: "ignore",
          },
        ],
        sink: { input: "wait_batch", output_map: {} },
      },
    }).watch;

    const journal: JournalEvent[] = [];
    let seq = 1;
    for (let i = 0; i < 500; i += 1) {
      const docId = docUuid(i + 1);
      journal.push({
        seq: seq++,
        kind: "doc.event",
        occurredAt: iso(i * 10),
        observedAt: iso(i * 10),
        payload: {
          docId,
          sourceId: "google-calendar:alice@example.com",
          providerId: "google-calendar",
          op: "updated",
          documentType: "event",
          title: "Sync",
          semanticTime: iso(i * 10),
          people: [],
          metadata: { extra: {} },
          contentChanged: false,
          changedFields: ["metadata"],
        },
      });
      journal.push({
        seq: seq++,
        kind: "doc.indexed",
        occurredAt: iso(i * 10 + 5),
        observedAt: iso(i * 10 + 5),
        payload: { docId, eventIndexedAt: iso(i * 10 + 5) },
      });
    }

    const matchSeq = seq++;
    const matchAtMs = 60_000;
    journal.push({
      seq: matchSeq,
      kind: "doc.event",
      occurredAt: iso(matchAtMs),
      observedAt: iso(matchAtMs),
      payload: {
        docId: docUuid(9999),
        sourceId: "quo-messages:acct-1",
        providerId: "quo",
        op: "created",
        documentType: "conversation",
        title: "Inbound message",
        semanticTime: iso(matchAtMs),
        people: [],
        metadata: { extra: { fromSelf: false } },
        contentChanged: true,
        changedFields: ["content"],
      },
    });

    for (let i = 0; i < 500; i += 1) {
      const offset = matchAtMs + 1_000 + i * 100;
      journal.push({
        seq: seq++,
        kind: "doc.indexed",
        occurredAt: iso(offset),
        observedAt: iso(offset),
        payload: { docId: docUuid(10000 + i), eventIndexedAt: iso(offset) },
      });
    }

    const store = new WatchStateStore();
    let transactions = 0;
    const trace = await new WatchEngine({
      watch,
      watchId: "w-fast-skip",
      ontology,
      journal,
      timeReachedMs: BASE_MS + matchAtMs + 60_000,
      analytics: { query: () => Promise.resolve({ columns: [], rows: [], truncated: false }) },
      judge: { judge: () => Promise.reject(new Error("judge should not run")) },
      recall: { score: () => Promise.reject(new Error("recall should not run")) },
      lookupDocument: () => null,
      store,
      serializeWrites: async (work) => {
        transactions += 1;
        return work();
      },
    }).run();

    expect(trace.firings).toHaveLength(1);
    expect(store.cursor("w-fast-skip")).toBe(seq - 1);
    expect(transactions).toBeLessThan(15);
    store.close();
  });
});

/** A conversation-created event from a source a watch is written for. */
function inbound(seq: number, atMs: number, docId: string): JournalEvent {
  return {
    seq,
    kind: "doc.event",
    occurredAt: iso(atMs),
    observedAt: iso(atMs),
    payload: {
      docId,
      sourceId: "notes-app:acct-1",
      providerId: "notes-app",
      op: "created",
      documentType: "note",
      title: "Matching note",
      semanticTime: iso(atMs),
      people: [],
      metadata: {},
      contentChanged: true,
      changedFields: ["content"],
    },
  };
}

/** An event from a source no watch below names. */
function unrelated(seq: number, atMs: number, docId: string): JournalEvent {
  return {
    seq,
    kind: "doc.event",
    occurredAt: iso(atMs),
    observedAt: iso(atMs),
    payload: {
      docId,
      sourceId: "calendar-app:acct-1",
      providerId: "calendar-app",
      op: "updated",
      documentType: "event",
      title: "Unrelated event",
      semanticTime: iso(atMs),
      people: [],
      metadata: {},
      contentChanged: false,
      changedFields: ["metadata"],
    },
  };
}

function indexed(seq: number, atMs: number, docId: string): JournalEvent {
  return {
    seq,
    kind: "doc.indexed",
    occurredAt: iso(atMs),
    observedAt: iso(atMs),
    payload: { docId, eventIndexedAt: iso(atMs) },
  };
}

const directWatch = watchDslSchema.parse({
  watch: {
    name: "direct-note",
    firing_policy: "stays_active",
    nodes: [
      {
        id: "note",
        type: "source.document_event",
        filter: { source: "notes-app", event: ["created"] },
      },
    ],
    sink: { input: "note", output_map: {} },
  },
}).watch;

const semanticWatch = watchDslSchema.parse({
  watch: {
    name: "semantic-note",
    firing_policy: "stays_active",
    nodes: [
      {
        id: "note",
        type: "source.document_event",
        filter: { source: "notes-app", event: ["created"] },
        recall: { semantic: { query: "a matching note", threshold: 0.5 } },
        judge: { proposition: "This is a matching note.", output_schema: { decision: "bool" } },
      },
    ],
    sink: { input: "note", output_map: {} },
  },
}).watch;

interface RunSetup {
  readonly watch: typeof directWatch;
  readonly journal: readonly JournalEvent[];
  readonly store: WatchStateStore;
  /**
   * Throws instead of writing at this transaction (1-based), as a crash would.
   * A run's first transaction is its own opening write, before any event.
   */
  readonly crashAt?: number;
  readonly lookups?: string[];
  /** Run as a replay, with no real time but the journal's own. */
  readonly replay?: boolean;
}

async function runOnce(setup: RunSetup) {
  let transactions = 0;
  return {
    trace: await new WatchEngine({
      watch: setup.watch,
      watchId: "w",
      ontology,
      journal: setup.journal,
      ...(setup.replay === true ? {} : { timeReachedMs: BASE_MS + 600_000 }),
      analytics: { query: () => Promise.resolve({ columns: [], rows: [], truncated: false }) },
      judge: { judge: () => Promise.reject(new Error("judge should not run")) },
      recall: { score: () => Promise.resolve(new Map()) },
      lookupDocument: (docId) => {
        setup.lookups?.push(docId);
        return null;
      },
      store: setup.store,
      serializeWrites: async (work) => {
        transactions += 1;
        if (transactions === setup.crashAt) throw new Error("process died");
        return work();
      },
    }).run(),
    transactions: () => transactions,
  };
}

describe("passing over events a watch cannot react to", () => {
  it("fires a matching event at its own position among passed-over ones", async () => {
    const journal = [
      unrelated(1, 0, docUuid(1)),
      indexed(2, 5, docUuid(1)),
      unrelated(3, 10, docUuid(2)),
      inbound(4, 20, docUuid(3)),
      unrelated(5, 30, docUuid(4)),
      indexed(6, 35, docUuid(4)),
    ];
    const store = new WatchStateStore();
    const run = await runOnce({ watch: directWatch, journal, store });

    expect(run.trace.firings.map((firing) => firing.seq)).toEqual([4]);
    expect(store.cursor("w")).toBe(6);
    // Every run opens and closes with a write of its own. Between them: one
    // for the three events before the match, one for the match, and one for
    // the two after it.
    expect(run.transactions()).toBe(2 + 3);
    store.close();
  });

  it("loses and repeats nothing when the process dies between batched cursor writes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-fast-skip-"));
    const path = join(dir, "state.db");
    const journal = [
      unrelated(1, 0, docUuid(1)),
      unrelated(2, 10, docUuid(2)),
      inbound(3, 20, docUuid(3)),
      unrelated(4, 30, docUuid(4)),
      indexed(5, 35, docUuid(4)),
    ];
    try {
      // Dies writing the cursor past the events before the match: nothing of
      // this run is kept, and the next run starts from the beginning.
      let store = new WatchStateStore(path);
      await expect(runOnce({ watch: directWatch, journal, store, crashAt: 2 })).rejects.toThrow(
        "process died",
      );
      expect(store.cursor("w")).toBe(0);
      store.close();

      // Dies after the match committed, writing the cursor past the events
      // behind it: the match is kept and the cursor stands at it.
      store = new WatchStateStore(path);
      const second = runOnce({ watch: directWatch, journal, store, crashAt: 4 });
      await expect(second).rejects.toThrow("process died");
      expect(store.cursor("w")).toBe(3);
      expect(store.firingCount("w")).toBe(1);
      store.close();

      // The restart re-reads only what follows the match, passes over it, and
      // fires nothing a second time.
      store = new WatchStateStore(path);
      const third = await runOnce({ watch: directWatch, journal, store });
      expect(third.trace.firings).toEqual([]);
      expect(store.cursor("w")).toBe(5);
      expect(store.firingCount("w")).toBe(1);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops passing over at the event where a timer comes due", async () => {
    const watch = watchDslSchema.parse({
      watch: {
        name: "wait-after-note",
        firing_policy: "stays_active",
        nodes: [
          {
            id: "note",
            type: "source.document_event",
            filter: { source: "notes-app", event: ["created"] },
          },
          {
            id: "quiet",
            type: "stateful.wait",
            inputs: { note: { role: "arm", key: { batch: "'all'" } } },
            duration: "30 seconds",
            on_collision: "ignore",
          },
        ],
        sink: { input: "quiet", output_map: {} },
      },
    }).watch;
    const journal = [inbound(1, 0, docUuid(1))];
    for (let i = 0; i < 60; i += 1) journal.push(unrelated(i + 2, 1_000 * (i + 1), docUuid(i + 2)));

    const store = new WatchStateStore();
    const run = await runOnce({ watch, journal, store });

    expect(run.trace.firings).toHaveLength(1);
    expect(run.trace.firings[0]!.firedAt).toBe(iso(30_000));
    expect(store.cursor("w")).toBe(61);
    store.close();
  });

  it("keeps the clock behind a due timer, so what the timer arms is timed from its own instant", async () => {
    // A minutely tick arms a thirty-second wait. Passing over the unrelated
    // events between ticks must not carry the clock past a tick still to be
    // drained: the wait it arms would then start from the later instant and
    // come due at a different time, or not within this run at all.
    const watch = watchDslSchema.parse({
      watch: {
        name: "tick-then-wait",
        firing_policy: "stays_active",
        nodes: [
          { id: "tick", type: "source.time", recurring: "* * * * *" },
          {
            id: "after",
            type: "stateful.wait",
            inputs: { tick: { role: "arm", key: { batch: "'all'" } } },
            duration: "30 seconds",
            on_collision: "ignore",
          },
        ],
        sink: { input: "after", output_map: {} },
      },
    }).watch;
    const journal: JournalEvent[] = [];
    for (let i = 0; i <= 30; i += 1) journal.push(unrelated(i + 1, 10_000 * i, docUuid(i + 1)));

    const store = new WatchStateStore();
    const run = await runOnce({ watch, journal, store, replay: true });

    expect(run.trace.firings.map((firing) => firing.firedAt)).toEqual([
      iso(90_000),
      iso(150_000),
      iso(210_000),
      iso(270_000),
    ]);
    store.close();
  });

  it("passes over index events without looking their documents up when no node waits for the index", async () => {
    const lookups: string[] = [];
    const journal = [
      inbound(1, 0, docUuid(1)),
      indexed(2, 5, docUuid(1)),
      indexed(3, 6, docUuid(9)),
    ];
    const store = new WatchStateStore();
    await runOnce({ watch: directWatch, journal, store, lookups });
    expect(lookups).toEqual([]);
    store.close();
  });

  it("does not look a document up for an index event it has to dispatch for a due timer", async () => {
    const watch = watchDslSchema.parse({
      watch: {
        name: "minutely",
        firing_policy: "stays_active",
        nodes: [{ id: "tick", type: "source.time", recurring: "* * * * *" }],
        sink: { input: "tick", output_map: {} },
      },
    }).watch;
    const lookups: string[] = [];
    const journal: JournalEvent[] = [];
    for (let i = 0; i <= 12; i += 1) journal.push(indexed(i + 1, 10_000 * i, docUuid(i + 1)));

    const store = new WatchStateStore();
    const run = await runOnce({ watch, journal, store, lookups, replay: true });

    expect(run.trace.firings).toHaveLength(2);
    expect(lookups).toEqual([]);
    store.close();
  });

  it("dispatches every event of a watch that waits for the index", async () => {
    const lookups: string[] = [];
    const journal = [unrelated(1, 0, docUuid(1)), indexed(2, 5, docUuid(1))];
    const store = new WatchStateStore();
    const run = await runOnce({ watch: semanticWatch, journal, store, lookups });
    expect(lookups).toEqual([docUuid(1)]);
    // The run's own opening and closing writes, and one per event.
    expect(run.transactions()).toBe(2 + 2);
    store.close();
  });

  it("tells a host which watches need index histories read ahead", () => {
    expect(watchWaitsForTheIndex(directWatch)).toBe(false);
    expect(watchWaitsForTheIndex(semanticWatch)).toBe(true);
  });
});
