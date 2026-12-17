// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { MAX_COLLECTION_MEMBERS, watchDslSchema } from "../dsl/schema.js";
import { loadOntology } from "../universe/paths.js";
import { validateWatch } from "../validator/validate.js";
import { MAX_COLLECTION_GROUPS } from "./collection.js";
import { WatchEngine } from "./engine.js";
import { holdingSpecs } from "./holding.js";
import { readWatchState } from "./state-view.js";
import { WatchStateStore } from "./state.js";
import type { JournalEvent } from "../journal/event.js";

const ontology = loadOntology();
const watchId = "pledges";
const t = (n: number) => new Date(Date.UTC(2027, 4, 1, 9, n)).toISOString();
const doc = (seq: number) => `d0c00000-0000-4000-8000-${String(seq).padStart(12, "0")}`;

function plan(fields: Record<string, unknown> = {}) {
  return {
    watch: {
      name: watchId,
      firing_policy: "stays_active",
      ontology_fingerprint: ontology.fingerprint,
      nodes: [
        {
          id: "notice",
          type: "source.document_event",
          filter: { source: "gmail", event: ["created"], documentType: "email" },
          output_map: { doc: "$e.docId" },
        },
        {
          id: "end",
          type: "source.document_event",
          filter: { source: "gmail", event: ["updated"], documentType: "email" },
          output_map: { drive: "$e.metadata.extra.threadId" },
        },
        {
          id: "pledge",
          type: "llm",
          inputs: { notice: { role: "arm" } },
          mode: "judge",
          proposition: "An explicit book donation pledge or withdrawal. Extract its latest terms.",
          output_schema: {
            drive: "string",
            donor: "string",
            books: "number",
            active: "bool",
            revision: "timestamp",
          },
          deadline: "1 day",
          on_collision: "reset",
        },
        {
          id: "donors",
          type: "stateful.collection",
          inputs: {
            pledge: { role: "arm", key: { drive: ".drive" } },
            end: { role: "cancel", key: { drive: ".drive" } },
          },
          member: ".donor",
          active: ".active",
          updated_at: ".revision",
          fire_when: "count >= 2",
          ...fields,
        },
      ],
      sink: { input: "donors" },
    },
  };
}

function pledge(seq: number, donor: string, books = 1, drive = "north", revision = t(seq)) {
  const event: JournalEvent = {
    seq,
    kind: "doc.event",
    occurredAt: t(seq),
    observedAt: t(seq),
    payload: {
      op: donor === "close" ? "updated" : "created",
      docId: doc(seq),
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title: "Book drive",
      semanticTime: t(seq),
      changedFields: [],
      contentChanged: true,
      metadata: { extra: { threadId: drive } },
      people: [],
    },
  };
  return { event, output: { donor, books, drive, active: books !== 0, revision } };
}

const opened = new Set<WatchStateStore>();
const scratch: string[] = [];
afterEach(() => {
  for (const store of opened) store.close();
  opened.clear();
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});
function open(path?: string) {
  const store = new WatchStateStore(path);
  opened.add(store);
  return store;
}

async function run(store: WatchStateStore, updates: ReturnType<typeof pledge>[], fields = {}) {
  const raw = plan(fields);
  const checked = validateWatch(raw, ontology);
  expect(checked.diagnostics).toEqual([]);
  const answers = new Map(updates.map(({ event, output }) => [doc(event.seq), output]));
  const watch = watchDslSchema.parse(raw).watch;
  const trace = await new WatchEngine({
    watch,
    watchId,
    ontology,
    store,
    journal: updates.map(({ event }) => event),
    analytics: { query: () => Promise.resolve({ rows: [], columns: [] }) },
    judge: { judge: ({ documentIds }) => ({ fired: true, output: answers.get(documentIds[0]!)! }) },
    recall: { score: () => 0 },
  }).run();
  return trace;
}

describe("collection semantics", () => {
  it.each([
    [{ fire_when: `count > ${MAX_COLLECTION_MEMBERS}` }, "COLLECTION_INPUT_INVALID"],
    [{ member: ".unknown" }, "REF_FIELD_UNKNOWN"],
    [{ member: ".active" }, "TYPE_MISMATCH"],
    [{ active: ".donor" }, "TYPE_MISMATCH"],
    [{ value: ".revision" }, "TYPE_MISMATCH"],
    [{ updated_at: ".books" }, "TYPE_MISMATCH"],
    [{ fire_when: "total > 0" }, "REF_FIELD_UNKNOWN"],
    [{ output_map: { seen: "donor" } }, "REF_FIELD_UNKNOWN"],
    [{ on_collision: "spawn" }, "DSL_SCHEMA_INVALID"],
    [{ inputs: { pledge: { role: "arm" }, end: { role: "arm" } } }, "COLLECTION_INPUT_INVALID"],
  ] as const)("rejects %j", (override, expected) => {
    expect(validateWatch(plan(override), ontology).diagnostics.map((d) => d.code)).toContain(
      expected,
    );
  });

  it("requires the group to be deliberate after an upstream partition", () => {
    const verify = (key?: Record<string, string>) => {
      const definition = plan({ inputs: { pledge: { role: "arm", ...(key ? { key } : {}) } } });
      const upstream = definition.watch.nodes[2]!;
      definition.watch.nodes.splice(1, 1); // No cancellation arm in this plan.
      Object.assign(upstream, { inputs: { notice: { role: "arm", key: { document: ".doc" } } } });
      return validateWatch(definition, ontology)
        .diagnostics.filter((d) => d.severity === "error")
        .map((d) => d.code);
    };
    expect(verify()).toContain("COLLECTION_INPUT_INVALID");
    expect(verify({ member: ".donor" })).toContain("COLLECTION_INPUT_INVALID");
    expect(verify({})).toEqual([]);
    expect(verify({ drive: ".drive" })).toEqual([]);
  });

  it("persists replacements and withdrawals, drops stale arrivals and rearms after a fall", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-collection-"));
    scratch.push(dir);
    const path = join(dir, "test.db");
    const first = open(path);
    const history = [pledge(1, "a"), pledge(2, "a"), pledge(3, "a", 0)];
    expect((await run(first, history)).firings).toEqual([]);
    const specs = holdingSpecs(watchId, plan());
    expect(first.liveState(specs, Date.parse(t(3))).get(watchId)?.holdingCells).toBe(0);
    first.close();
    opened.delete(first);
    const store = open(path);
    const journal = [
      ...history,
      pledge(4, "b"),
      pledge(5, "a", 1, "north", t(2)),
      pledge(6, "c"),
      pledge(7, "d"),
      pledge(8, "c", 0),
      pledge(9, "d", 0),
      pledge(10, "a"),
    ];
    const trace = await run(store, journal);
    expect(trace.records).toContainEqual(
      expect.objectContaining({ nodeId: "donors", transition: "ignored", seq: 5 }),
    );
    expect(trace.firings.map((f) => f.seq)).toEqual([6, 10]);
    expect(trace.firings[0]?.payload).toEqual({ count: 2 });
    expect(trace.firings[0]?.documentIds).toEqual([doc(4), doc(6)]);
    expect(trace.firings[1]?.documentIds).toEqual([doc(4), doc(10)]);
    expect(store.liveState(specs, Date.parse(t(10))).get(watchId)?.holdingCells).toBe(1);
    expect((await run(store, journal)).firings).toEqual([]);
    expect(store.firings(watchId)).toHaveLength(2);
  });

  it("sums only current pledges, keeps groups apart and cancels only the named drive", async () => {
    const store = open();
    const fields = {
      value: ".books",
      fire_when: "count >= 2 AND total >= 10",
      output_map: { donated: "total", drive: "$key.drive", last: "$n.pledge.donor" },
    };
    const trace = await run(
      store,
      [
        pledge(1, "a", 7),
        pledge(2, "a", 6),
        pledge(3, "b", 3),
        pledge(4, "a", 7, "south"),
        pledge(5, "b", 4),
        pledge(6, "close"),
        pledge(7, "c", 4),
        pledge(8, "b", 6, "south"),
      ],
      fields,
    );
    expect(trace.firings.map((f) => f.payload)).toEqual([
      { donated: 10, drive: "north", last: "b" },
      { donated: 13, drive: "south", last: "b" },
    ]);
    expect(trace.firings[0]?.documentIds).toEqual([doc(2), doc(5)]);
    const snapshot = readWatchState({
      watch: watchDslSchema.parse(plan(fields)).watch,
      watchId,
      store,
      parkedLimit: 5,
    });
    const cells = snapshot.nodes.find((n) => n.nodeId === "donors")!.cells;
    expect(cells).toHaveLength(2);
    expect(cells.find((c) => c.key.drive === "north")?.detail).toEqual({
      kind: "collection",
      count: 1,
      total: 4,
      level: false,
    });
    expect(cells.find((c) => c.key.drive === "south")?.detail).toEqual({
      kind: "collection",
      count: 2,
      total: 13,
      level: true,
    });
  });

  it("quarantines a replacement if its intermediate sum loses precision", async () => {
    const trace = await run(
      open(),
      [
        pledge(1, "a", Number.MAX_SAFE_INTEGER),
        pledge(2, "b", -2),
        pledge(3, "c", 2),
        pledge(4, "b", -2),
      ],
      { value: ".books", fire_when: "total >= 1" },
    );
    expect(trace.records).toContainEqual(
      expect.objectContaining({ nodeId: "donors", transition: "quarantined", seq: 4 }),
    );
  });

  it("handles decimal row values, replacements, and late revisions with the default event clock", async () => {
    const store = open();
    const raw = {
      watch: {
        name: watchId,
        firing_policy: "stays_active",
        ontology_fingerprint: ontology.fingerprint,
        nodes: [
          {
            id: "payment",
            type: "source.analytics_row",
            table: "plaid_transactions",
            op: ["inserted", "updated"],
            output_map: { reference: "$e.row.id", amount: "$e.row.amount" },
          },
          {
            id: "credits",
            type: "stateful.collection",
            inputs: { payment: { role: "arm" } },
            member: ".reference",
            value: ".amount",
            fire_when: "total >= 10",
          },
        ],
        sink: { input: "credits" },
      },
    };
    expect(validateWatch(raw, ontology).diagnostics).toEqual([]);
    function row(seq: number, id: string, amount: string, at = seq): JournalEvent {
      return {
        seq,
        kind: "analytics.row",
        occurredAt: t(at),
        observedAt: t(seq),
        payload: {
          op: "updated",
          table: "plaid_transactions",
          sourceId: "plaid",
          pk: { id },
          row: { id, amount },
        },
      };
    }
    const trace = await new WatchEngine({
      watch: watchDslSchema.parse(raw).watch,
      watchId,
      store,
      ontology,
      journal: [
        row(1, "a", "8.25"),
        row(2, "a", "5.25"),
        row(3, "a", "12.00", 1),
        row(4, "b", "4.75"),
        row(5, "c", "-1"),
        row(6, "d", "2"),
      ],
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] }) },
      judge: { judge: () => ({ fired: false, output: {} }) },
      recall: { score: () => 0 },
    }).run();
    expect(trace.firings.map((f) => [f.seq, f.payload])).toEqual([
      [4, { count: 2, total: 10 }],
      [6, { count: 4, total: 11 }],
    ]);
  });

  it("rejects missing inputs without a shared accidental member or a corrupted aggregate", async () => {
    const store = open();
    const trace = await run(
      store,
      [
        pledge(1, ""),
        pledge(2, "a", Number.NaN),
        pledge(3, "a", 1, "north", "2027-02-30T12:00Z"),
        pledge(4, "__proto__"),
        pledge(5, "constructor"),
      ],
      { value: ".books" },
    );
    expect(trace.records.filter((r) => r.transition === "quarantined").map((r) => r.seq)).toEqual([
      1, 2, 3,
    ]);
    expect(trace.firings.map((f) => f.seq)).toEqual([5]);
  });

  it.each([
    [MAX_COLLECTION_MEMBERS, false],
    [MAX_COLLECTION_GROUPS, true],
  ] as const)(
    "stops at %i entries without committing an incomplete update",
    async (limit, groups) => {
      const store = open();
      await run(
        store,
        Array.from({ length: limit + 1 }, (_, index) =>
          pledge(index + 1, String(index), 1, groups ? String(index) : "north"),
        ),
      );
      expect(store.failure(watchId)).toEqual({
        nodeId: "donors",
        seq: limit + 1,
        failure: "budget",
      });
      expect(store.cursor(watchId)).toBe(limit);
      expect(store.cellsFor(watchId, "donors")).toHaveLength(groups ? limit : 1);
    },
  );
});
