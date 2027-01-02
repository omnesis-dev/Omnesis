// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which changes to what a watch reads are changes to what it does.
 *
 * Two ways to be wrong. Calling an irrelevant change relevant stops a watch and
 * asks its owner a question with no content; calling a relevant one irrelevant
 * lets the watch go on doing something nobody approved. The second is the one
 * these cases lean against, so every doubtful reading is expected to count.
 */

import { describe, expect, it } from "vitest";

import { readsWholeRows } from "../validator/sql.js";
import { RecordingOntology, diffSurfaceEntries } from "./recording.js";
import { Ontology } from "./snapshot.js";
import { WatchUse } from "./use.js";
import type { RecordedSurfaceEntry, SurfaceChange } from "./recording.js";

const MAYA = "0a000000-0000-4000-8000-000000000002";

const PROFILE = {
  documentTypes: ["event"],
  personRoles: ["sender", "recipient"],
  metadataFields: [{ path: "extra.room", type: "string", description: "room" }],
  items: { noun: "message", authored: true, threaded: true, flags: ["edited"] },
};
const COLUMNS = [
  { name: "id", type: "VARCHAR" },
  { name: "amount", type: "DOUBLE" },
  { name: "paid_at", type: "TIMESTAMP" },
];

interface World {
  profile?: Record<string, unknown>;
  columns?: { name: string; type: string; description?: string }[];
  isSelf?: boolean;
}

function world({ profile = {}, columns = COLUMNS, isSelf = false }: World): Ontology {
  return new Ontology({
    fingerprint: "f",
    sources: ["fictional-calendar", "fictional-rota"].map((sourceId) => ({
      sourceId,
      providerId: "example",
      profile: { ...PROFILE, ...profile },
    })),
    analyticsTables: [
      {
        tableName: "ledger",
        sourceType: "fictional-ledger",
        columns,
        primaryKey: ["id"],
        semanticTimeColumn: "paid_at",
      },
    ],
    people: [{ id: MAYA, name: "Maya", isSelf, mergedInto: null }],
  } as never);
}

/** What the reads a validation makes record, as they come back from storage. */
function read(dsl: unknown, ontology: Ontology, sources: string[]): RecordedSurfaceEntry[] {
  const use = WatchUse.of(dsl);
  expect(use, "the fixture is not a watch").not.toBeNull();
  const recording = new RecordingOntology(ontology, use);
  for (const source of sources) recording.source(source);
  recording.metadataField("fictional-calendar", "extra.room");
  recording.table("ledger");
  recording.person(MAYA);
  return JSON.parse(JSON.stringify(recording.surfaceEntries())) as RecordedSurfaceEntry[];
}

function changes(
  dsl: unknown,
  after: World,
  sources: string[] = ["fictional-calendar"],
): SurfaceChange[] {
  return diffSurfaceEntries(read(dsl, world({}), sources), read(dsl, world(after), sources));
}

function watch(node: Record<string, unknown>, sink: Record<string, unknown> = {}): unknown {
  return {
    watch: {
      name: "example",
      firing_policy: "stays_active",
      nodes: [{ id: "n", ...node }],
      sink: { input: "n", ...sink },
    },
  };
}

const onEvents = (filter: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  watch({
    type: "source.document_event",
    filter: { source: "fictional-calendar", event: ["created"], ...filter },
    ...extra,
  });

const onRows = (extra: Record<string, unknown>) =>
  watch({ type: "source.analytics_row", table: "ledger", op: ["inserted"], ...extra });

const sqlWatch = (query: string) =>
  ({
    watch: {
      name: "example",
      firing_policy: "stays_active",
      nodes: [
        { id: "t", type: "source.time", recurring: "0 9 * * *" },
        { id: "q", type: "sql", inputs: { t: { role: "arm" } }, query },
      ],
      sink: { input: "q" },
    },
  }) as unknown;

const ATTACHMENTS = { profile: { documentTypes: ["event", "attachment"] } };
const NOTE_COLUMN = { columns: [...COLUMNS, { name: "note", type: "VARCHAR" }] };

describe("a source that starts writing another document type", () => {
  it("is no change to a watch that names the types it wants", () => {
    expect(changes(onEvents({ documentType: "event" }), ATTACHMENTS)).toEqual([]);
    expect(changes(onEvents({ documentType: ["event"] }), ATTACHMENTS)).toEqual([]);
  });

  it("is one more thing for a watch that takes whatever the source writes", () => {
    expect(changes(onEvents(), ATTACHMENTS)).toEqual([
      { kind: "source", target: "fictional-calendar", change: "changed", added: ["attachment"] },
    ]);
  });

  it("is judged source by source when a node reads several", () => {
    const both = ["fictional-calendar", "fictional-rota"];
    expect(changes(onEvents({ source: both, documentType: "event" }), ATTACHMENTS, both)).toEqual(
      [],
    );
    expect(
      changes(onEvents({ source: both }), ATTACHMENTS, both).map((change) => change.target),
    ).toEqual(both);
  });

  it("says what a source no longer writes", () => {
    expect(changes(onEvents(), { profile: { documentTypes: ["booking"] } })).toEqual([
      {
        kind: "source",
        target: "fictional-calendar",
        change: "changed",
        added: ["booking"],
        removed: ["event"],
      },
    ]);
  });
});

describe("the rest of a source's declaration", () => {
  const moreRoles = { profile: { personRoles: ["sender", "recipient", "cc"] } };

  it("matters only for the roles the watch picks", () => {
    const sender = onEvents({
      documentType: "event",
      people: [{ role: "sender", person: MAYA }],
    });
    expect(changes(sender, moreRoles)).toEqual([]);
    expect(changes(sender, { profile: { personRoles: ["recipient"] } })).toHaveLength(1);
  });

  it("matters in every role to a watch that reads everyone on a document", () => {
    const people = (path: string) =>
      onEvents({ documentType: "event" }, { output_map: { who: path } });
    expect(changes(people("$e.people"), moreRoles)).toHaveLength(1);
    expect(changes(people("$e.people[role=sender]"), moreRoles)).toEqual([]);
  });

  it("counts what an item is only for a watch on items", () => {
    const items = (next: Record<string, unknown>) => ({
      profile: { items: { ...PROFILE.items, ...next } },
    });
    const onItems = watch({
      type: "source.document_item",
      filter: { source: "fictional-calendar" },
    });
    expect(changes(onItems, items({ threaded: false }))).toHaveLength(1);
    expect(changes(onItems, items({ flags: ["edited", "pinned"] }))).toEqual([]);
    expect(changes(onEvents({ documentType: "event" }), items({ threaded: false }))).toEqual([]);
  });

  it("counts a metadata field's values and not its description", () => {
    const field = (next: Record<string, unknown>) => ({
      profile: { metadataFields: [{ ...PROFILE.metadataFields[0], ...next }] },
    });
    const dsl = onEvents({ documentType: "event" });
    expect(changes(dsl, field({ description: "where it is held" }))).toEqual([]);
    expect(changes(dsl, field({ allowedValues: ["north"] }))).toMatchObject([
      { kind: "metadata-field", field: "extra.room", change: "changed" },
    ]);
  });
});

describe("a table that gains a column", () => {
  it.each([
    ["names its columns", "SELECT amount FROM ledger"],
    ["counts rows", "SELECT count(*) AS n FROM ledger"],
    ["multiplies", "SELECT amount * 2 AS twice FROM ledger"],
    ["reads columns through an alias", "SELECT l.amount FROM ledger AS l WHERE l.amount > 1"],
  ])("is no change to a query that %s", (_label, query) => {
    expect(changes(sqlWatch(query), NOTE_COLUMN)).toEqual([]);
  });

  it.each([
    ["selects everything", "SELECT * FROM ledger"],
    ["selects everything from an alias", "SELECT l.* FROM ledger l"],
    ["selects everything inside a subquery", "SELECT amount FROM (SELECT * FROM ledger) AS x"],
    ["leaves some columns out", "SELECT * EXCLUDE (id) FROM ledger"],
    ["matches columns by pattern", "SELECT COLUMNS('a.*') FROM ledger"],
    ["uses the row as a value", "SELECT to_json(l) AS row FROM ledger AS l"],
    ["counts distinct rows", "SELECT count(DISTINCT ledger) AS n FROM ledger"],
    ["joins on shared names", "SELECT a.amount FROM ledger a NATURAL JOIN ledger b"],
  ])("is a change to a query that %s", (_label, query) => {
    expect(changes(sqlWatch(query), NOTE_COLUMN)).toEqual([
      { kind: "table", target: "ledger", change: "changed", added: ["note"] },
    ]);
  });

  it("is a change to a query that names it, whatever surrounds the name", () => {
    expect(changes(sqlWatch("SELECT\nnote\nFROM ledger"), NOTE_COLUMN)).toHaveLength(1);
    expect(changes(sqlWatch('SELECT "NOTE" FROM ledger'), NOTE_COLUMN)).toHaveLength(1);
    expect(changes(sqlWatch("SELECT footnote FROM ledger"), NOTE_COLUMN)).toEqual([]);
  });

  it("is a change to a watch on rows only when the column can reach it", () => {
    expect(changes(onRows({ predicate: "amount > 500" }), NOTE_COLUMN)).toEqual([]);
    // Filling a new column in rewrites rows that already exist.
    expect(changes(onRows({ op: ["inserted", "updated"] }), NOTE_COLUMN)).toHaveLength(1);
    expect(changes(onRows({ output_map: { row: "$e.row" } }), NOTE_COLUMN)).toHaveLength(1);
    expect(changes(onRows({ output_map: { paid: "$e.row.amount" } }), NOTE_COLUMN)).toEqual([]);
  });

  it("is a change when a column the watch reads becomes another type", () => {
    const retyped = {
      columns: COLUMNS.map((c) => (c.name === "amount" ? { ...c, type: "VARCHAR" } : c)),
    };
    expect(changes(sqlWatch("SELECT amount FROM ledger"), retyped)).toEqual([
      { kind: "table", target: "ledger", change: "changed" },
    ]);
    expect(changes(sqlWatch("SELECT id FROM ledger"), retyped)).toEqual([]);
  });
});

describe("the edges", () => {
  it("counts a person becoming the owner", () => {
    expect(changes(onEvents({ documentType: "event" }), { isSelf: true })).toMatchObject([
      { kind: "person", target: MAYA },
    ]);
  });

  it("counts any change to an entry recorded without a use, on either side", () => {
    const dsl = onEvents({ documentType: "event" });
    const sources = ["fictional-calendar"];
    const before = read(dsl, world({}), sources);
    const after = read(dsl, world(ATTACHMENTS), sources);
    const bare = (entries: RecordedSurfaceEntry[]) =>
      entries.map(({ use: _use, ...entry }) => entry);
    const moved = [{ kind: "source", target: "fictional-calendar", change: "changed" }];

    expect(diffSurfaceEntries(before, after)).toEqual([]);
    expect(diffSurfaceEntries(bare(before), after)).toEqual(moved);
    expect(diffSurfaceEntries(before, bare(after))).toEqual(moved);
  });

  it("has no use for a document that is not a watch", () => {
    expect(WatchUse.of({ watch: { nonsense: true } })).toBeNull();
  });

  it("takes a query it cannot read to read everything", () => {
    expect(readsWholeRows("SELECT 'unterminated FROM ledger")).toBe(true);
  });
});
