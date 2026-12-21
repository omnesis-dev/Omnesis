// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The stored names of a record's mentions: that they stay what the record
 * says whatever writes it, and that a search of the people picker finds with
 * them exactly what it finds by reading the records. All data is invented.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { deleteDocuments, upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { KEYED_MIGRATIONS } from "../data/keyed-migrations.js";
import { readFilterOptions } from "./filter-editor-reads.js";
import {
  LEDGER_PROFILE,
  insertDocument,
  openFilterFixture,
  publishProfile,
  type FilterFixture,
} from "./filter-test-utils.js";
import {
  FILTER_NAME_PASS_SCAN,
  applyFilterNameWork,
  createDocumentFilterNamesTable,
  mentionNames,
  readFilterNameWork,
} from "./filter-names.js";
import { filterValueDeclaration, filterValuesReady, settleFilterValues } from "./filter-values.js";
import { filterFieldsFor } from "./filter-fields.js";
import type { Db } from "../data/types.js";

const LEDGER = "ledger:northstar";

let fixture: FilterFixture;
let db: Db;

beforeEach(() => {
  fixture = openFilterFixture();
  db = fixture.db;
  publishProfile(db, "ledger", 3, LEDGER_PROFILE);
  db.exec(`INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-1', 'Studio Mac', 'collector', 1);
    INSERT INTO sources (id, type, account_id, device_id, created_at, updated_at)
    VALUES ('${LEDGER}', 'ledger', 'northstar', 'dev-1', 1, 1)`);
});

afterEach(() => fixture.close());

function mail(externalId: string, names: string[]): DocumentInput {
  return {
    providerId: ProviderId(LEDGER),
    sourceId: SourceId(LEDGER),
    externalId,
    title: `Entry ${externalId}`,
    content: "Quarterly budget review",
    contentHash: `hash:${externalId}:${names.join()}`,
    metadata: {
      documentType: "entry",
      extra: {},
      people: names.map((name, index) => ({
        role: "recipient",
        name,
        emails: [`guest${index}@example.org`],
      })),
    } as DocumentInput["metadata"],
    sourceCreatedAt: "2027-02-01T08:00:00.000Z",
    sourceUpdatedAt: "2027-02-01T08:00:00.000Z",
  };
}

const write = (...documents: DocumentInput[]) =>
  upsertDocuments(db, documents, { sourceVersions: { [LEDGER]: 3 } });

/** The stored names by external id; `undefined` for a record that has none stored. */
function names(externalId: string): string | undefined {
  return db
    .prepare<[string], { names: string }>(
      `SELECT n.names FROM document_filter_names n JOIN documents d ON d.rowid = n.seq
        WHERE d.external_id = ?`,
    )
    .get(externalId)?.names;
}

const forgetNames = () => db.exec("DELETE FROM document_filter_names");
const count = () =>
  db.prepare<[], { n: number }>("SELECT count(*) AS n FROM document_filter_names").get()!.n;

function runNamesPass(batch = 500): number {
  let steps = 0;
  for (let after: number | null = 0; after !== null; steps++) {
    const read = readFilterNameWork(db, after, batch);
    applyFilterNameWork(db, read.work);
    after = read.next;
  }
  return steps;
}

describe("the names of a record", () => {
  it("are lowercased and trimmed, once each, without bare addresses and numbers", () => {
    const people = [
      { name: "  Maya Reeves " },
      { name: "MAYA REEVES" },
      { name: "ΟΔΥΣΣΕΥΣ Studio" },
      { name: "jamie@example.org" },
      { name: "+1 (555) 010-0123" },
      { name: "" },
      { name: 7 },
      null,
      "Sarah",
    ];
    expect(mentionNames({ people })).toBe("maya reeves\nοδυσσευς studio");
  });

  it("are empty for metadata that names nobody or is not what it should be", () => {
    for (const parsed of [undefined, null, 3, "x", [], {}, { people: "Maya" }, { people: {} }])
      expect(mentionNames(parsed)).toBe("");
  });
});

describe("the stored names", () => {
  it("are written with the record and replaced when its people change", () => {
    write(mail("a", ["Maya Reeves"]), mail("b", []));
    expect([names("a"), names("b")]).toEqual(["maya reeves", ""]);
    write(mail("a", ["Jamie Lopez"]));
    expect(names("a")).toBe("jamie lopez");
  });

  it("are dropped by any other change of the metadata, then written again by the drain", () => {
    write(mail("a", ["Maya Reeves"]));
    db.prepare("UPDATE documents SET metadata = json_set(metadata, '$.people[0].name', ?)").run(
      "Sarah Mendez",
    );
    expect(names("a")).toBeUndefined();
    settleFilterValues(db);
    expect(names("a")).toBe("sarah mendez");
  });

  it("stay when a write leaves the metadata as it was", () => {
    write(mail("a", ["Maya Reeves"]));
    db.exec("UPDATE documents SET title = 'Renamed', metadata = metadata");
    expect(names("a")).toBe("maya reeves");
  });

  it("go with a deleted record, so a reused rowid starts without any", () => {
    write(mail("a", ["Maya Reeves"]));
    deleteDocuments(db, ProviderId(LEDGER), SourceId(LEDGER), ["a"]);
    expect(count()).toBe(0);
    db.exec("UPDATE source_filter_indexing SET active = 0");
    insertDocument(db, { id: "next", sourceId: LEDGER, metadata: { people: [] } });
    expect(names("next")).toBeUndefined();
  });

  it("are empty for a record whose metadata is not an object", () => {
    write(mail("a", ["Maya Reeves"]));
    db.exec("UPDATE documents SET metadata = '7'");
    settleFilterValues(db);
    expect(names("a")).toBe("");
  });
});

describe("the names pass", () => {
  it("fills records stored before the names were kept, without making their other rows unusable", () => {
    write(...Array.from({ length: 12 }, (_, index) => mail(`r${index}`, [`Guest ${index}`])));
    settleFilterValues(db);
    const declaration = filterValueDeclaration(filterFieldsFor(db, "ledger"));
    // As an upgrade leaves it: the table is new, every record already has its other rows.
    db.exec("DROP TABLE document_filter_names");
    KEYED_MIGRATIONS.find((m) => m.key === "2026-12-21-document-filter-names")!.up(db);
    expect(count()).toBe(0);
    expect(filterValuesReady(db, LEDGER, declaration)).toBe(true);
    expect(runNamesPass(5)).toBe(3);
    expect(count()).toBe(12);
    expect(names("r7")).toBe("guest 7");
    expect(filterValuesReady(db, LEDGER, declaration)).toBe(true);
  });

  it("reads no record once every record has its names", () => {
    write(mail("a", ["Maya Reeves"]), mail("b", []));
    expect(readFilterNameWork(db, 0, 500)).toEqual({ work: [], next: null });
  });

  it("looks at a bounded number of records a step", () => {
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${FILTER_NAME_PASS_SCAN + 1})
      INSERT INTO document_filter_records SELECT i, '${LEDGER}', 'U', 0, 0, '[]' FROM n`);
    db.exec("INSERT INTO document_filter_names SELECT seq, '' FROM document_filter_records");
    expect(readFilterNameWork(db, 0, 500)).toEqual({ work: [], next: FILTER_NAME_PASS_SCAN });
    expect(readFilterNameWork(db, FILTER_NAME_PASS_SCAN, 500)).toEqual({ work: [], next: null });
  });

  it("commits what it did before it yields, and goes on from there", () => {
    write(...Array.from({ length: 6 }, (_, index) => mail(`r${index}`, [`Guest ${index}`])));
    forgetNames();
    const { work } = readFilterNameWork(db, 0, 500);
    let asked = 0;
    const first = applyFilterNameWork(db, work, () => ++asked > 2);
    expect(first.applied).toBe(3);
    expect(first.remaining).toHaveLength(3);
    expect(count()).toBe(3);
    expect(applyFilterNameWork(db, first.remaining)).toEqual({ applied: 3, remaining: [] });
    expect(count()).toBe(6);
  });

  it("never stores names read before the record changed or went", () => {
    write(mail("waiting", ["Old"]), mail("rewritten", ["Old"]), mail("gone", ["Old"]));
    forgetNames();
    const { work } = readFilterNameWork(db, 0, 500);
    db.exec(
      `UPDATE documents SET metadata = json_set(metadata, '$.people[0].name', 'New')
        WHERE external_id = 'waiting'`,
    );
    write(mail("rewritten", ["New"]));
    deleteDocuments(db, ProviderId(LEDGER), SourceId(LEDGER), ["gone"]);
    expect(applyFilterNameWork(db, work).applied).toBe(0);
    expect([names("waiting"), names("rewritten"), names("gone")]).toEqual([
      undefined,
      "new",
      undefined,
    ]);
  });
});

describe("the migration", () => {
  it("creates what a fresh database has, twice without losing a row, and reads no record", () => {
    const shape = () =>
      db
        .prepare<[], { name: string; sql: string }>(
          "SELECT name, sql FROM sqlite_master WHERE name LIKE 'document_filter_names%' ORDER BY name",
        )
        .all();
    const fresh = shape();
    expect(fresh.map((row) => row.name)).toEqual([
      "document_filter_names",
      "document_filter_names_document_delete",
      "document_filter_names_document_update",
    ]);
    write(mail("a", ["Maya Reeves"]));
    db.exec(`DROP TRIGGER document_filter_names_document_update;
             DROP TRIGGER document_filter_names_document_delete; DROP TABLE document_filter_names`);
    const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-21-document-filter-names")!;
    expect(migration.invalidatesSourceCursors).toBe(false);
    migration.up(db);
    expect(shape()).toEqual(fresh);
    expect(count()).toBe(0);
    runNamesPass();
    createDocumentFilterNamesTable(db);
    expect(names("a")).toBe("maya reeves");
  });
});

// ── Searching with the names ────────────────────────────────────────────────

function person(id: string, name: string, addresses: string[], mergedInto?: string): void {
  db.prepare(
    `INSERT INTO people (id, canonical_name, merged_into, source, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, ?, 'fixture', 'now', 'now', 'now', 'now')`,
  ).run(id, name, mergedInto ?? null);
  addresses.forEach((address, index) =>
    db
      .prepare(
        "INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at) VALUES (?, ?, ?, ?, 'now')",
      )
      .run(`${id}-${index}`, id, address, address.startsWith("+") ? "phone" : "email"),
  );
}

function record(id: string, personId: string, metadata: unknown): void {
  insertDocument(db, { id, sourceId: LEDGER, metadata: metadata as Record<string, unknown> });
  db.prepare(
    "INSERT INTO document_people (document_id, person_id, role, source_id) VALUES (?, ?, 'recipient', ?)",
  ).run(id, personId, LEDGER);
}

/** Every page of a search, ids and labels and identifiers. */
function search(q: string): unknown[] {
  const items: unknown[] = [];
  let cursor: string | undefined;
  do {
    const page = readFilterOptions(
      db,
      { sourceId: LEDGER, field: "$people", q, ...(cursor ? { cursor } : {}) },
      { withCounts: false },
    );
    if (!page.ok) throw new Error(page.error);
    items.push(...page.value.items, "page");
    cursor = page.value.nextCursor;
  } while (cursor);
  return items;
}

/** Address-only people whose records name them in every way the picker reads or refuses. */
function directory(): void {
  const mention = (name: unknown, address: string) => ({
    role: "recipient",
    name,
    emails: [address],
  });
  const words = ["Harbour", "İzmir", "ΟΔΥΣΣΕΥΣ", "straße", "Ａtlas", "100%_done", "line\nbreak"];
  for (let index = 0; index < 150; index++) {
    const id = `guest-${String(index).padStart(3, "0")}`;
    const address = `Guest${index}@mail${index % 5}.example.org`;
    const word = words[index % words.length]!;
    if (index % 11 === 0) {
      const phone = `+1555010${String(index).padStart(4, "0")}`;
      person(id, phone, [phone]);
      record(`${id}-r`, id, {
        people: [{ role: "recipient", name: `${word} caller`, phones: [phone] }],
      });
      continue;
    }
    person(id, address, [address]);
    if (index % 6 === 0) person(`${id}-old`, `Former ${index}`, [`old.${address}`], id);
    const records = index % 4 === 0 ? 11 : index % 4;
    for (let n = 0; n < records; n++) {
      const people: unknown[] = [mention("Somebody Else", "else@example.org")];
      // Named only by a late record, by one past the eighth, by a merged address, or never.
      if (index % 3 === 0 && n === records - 1) people.push(mention(` ${word} ${index} `, address));
      if (index % 6 === 0 && n === 1) people.push(mention(`Merged ${word}`, `old.${address}`));
      if (index % 5 === 0) people.push(mention(address, address), mention(42, address));
      record(`${id}-r${n}`, index % 12 === 0 && n === 1 ? `${id}-old` : id, { extra: {}, people });
    }
  }
  person("guest-broken", "broken@example.org", ["broken@example.org"]);
  record("broken-1", "guest-broken", {});
  record("broken-2", "guest-broken", { people: [mention("Harbour Broken", "broken@example.org")] });
  db.exec("UPDATE documents SET metadata = '7' WHERE id = 'broken-1'");
}

const QUERIES = [
  "",
  "a",
  "harbour",
  "HARBOUR",
  "izmir",
  "İZMİR",
  "ς",
  "ΟΔΥΣΣΕΥΣ",
  "STRASSE",
  "straße",
  "ａtlas",
  "100%_",
  "%",
  "_",
  "line\nbreak",
  "break\nline",
  "merged",
  "somebody else",
  "former",
  "old.",
  "guest1",
  "mail3.example.org",
  "@",
  "+1555",
  "555010",
  "42",
  "caller",
  "nobody by this name",
];

describe("a search of the people picker", () => {
  it("finds the same people with every name stored, none, or some", () => {
    directory();
    forgetNames();
    const expected = QUERIES.map(search);
    // The fixture must exercise names that are found and names that are not.
    expect(expected.filter((items) => items.length > 1).length).toBeGreaterThan(15);
    expect(expected.at(-1)).toEqual(["page"]);

    settleFilterValues(db);
    expect(count()).toBeGreaterThan(300);
    expect(QUERIES.map(search)).toEqual(expected);

    db.exec("DELETE FROM document_filter_names WHERE seq % 3 = 0");
    expect(QUERIES.map(search)).toEqual(expected);
  });

  it("stops looking names up when they rule hardly anybody out", () => {
    directory();
    settleFilterValues(db);
    const lookups = () => {
      let looked = 0;
      const prepare = db.prepare.bind(db);
      const spy = vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
        const statement = prepare(sql);
        if (!sql.includes("AS id, n.names")) return statement;
        const all = statement.all.bind(statement);
        statement.all = ((...values: unknown[]) => {
          looked++;
          return all(...values);
        }) as typeof statement.all;
        return statement;
      }) as never);
      try {
        expect(search("nobody by this name")).toEqual(["page"]);
      } finally {
        spy.mockRestore();
      }
      return looked;
    };
    expect(lookups()).toBeGreaterThan(130);
    forgetNames();
    expect(lookups()).toBe(8);
  });

  it("finds a name given after the names were stored, before the record is cut again", () => {
    directory();
    settleFilterValues(db);
    expect(search("newly named")).toEqual(["page"]);
    db.prepare("UPDATE documents SET metadata = ? WHERE id = 'guest-001-r0'").run(
      JSON.stringify({
        people: [{ role: "recipient", name: "Newly Named", emails: ["guest1@mail1.example.org"] }],
      }),
    );
    expect(search("newly named")).toMatchObject([{ personId: "guest-001" }, "page"]);
  });

  it("opens no record to rule people out once their names are stored", () => {
    directory();
    settleFilterValues(db);
    const read = vi.fn((metadata: string) => metadata);
    db.function("watched", { deterministic: false }, read as never);
    const prepare = db.prepare.bind(db);
    const spy = vi
      .spyOn(db, "prepare")
      .mockImplementation(((sql: string) =>
        prepare(
          sql
            .replace(
              "SELECT metadata FROM documents",
              "SELECT watched(metadata) AS metadata FROM documents",
            )
            .replace("SELECT d.metadata FROM", "SELECT watched(d.metadata) AS metadata FROM"),
        )) as never);
    try {
      expect(search("nobody by this name")).toEqual(["page"]);
      expect(read).not.toHaveBeenCalled();
      expect(search("harbour").length).toBeGreaterThan(1);
      expect(read).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("looks up no names of people it could not list, however many records they are on", () => {
    const records = Array.from({ length: 12 }, (_, index) => `shared-${index}`);
    write(...records.map((id) => mail(id, ["Maya Reeves"])));
    // One has no address a filter could name them by; the other's label only looks like one.
    db.exec(`INSERT INTO people (id, canonical_name, source, first_seen, last_seen, created_at, updated_at)
      VALUES ('list', 'aa-list@example.org', 'extracted', 'now', 'now', 'now', 'now'),
             ('desk', 'Desk @ Harbour', 'extracted', 'now', 'now', 'now', 'now');
      INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at)
      VALUES ('desk-address', 'desk', 'desk@example.org', 'email', 'now');
      INSERT INTO document_people (document_id, person_id, role, source_id)
      SELECT d.id, p.id, 'recipient', d.source_id FROM documents d JOIN people p ON p.id IN ('list', 'desk')`);
    const prepare = vi.spyOn(db, "prepare");
    try {
      expect(search("quarterly")).toEqual(["page"]);
      expect(prepare.mock.calls.some(([sql]) => sql.includes("document_filter_names"))).toBe(false);
    } finally {
      prepare.mockRestore();
    }
  });
});
