// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  continuationExternalId,
  DOCUMENT_ITEM_FLAGS,
  ItemizedText,
  type DocumentInput,
  type DocumentItemFacts,
} from "@omnesis/types";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { directWriteGate } from "../write-gate.js";
import {
  decodeItemFlags,
  deleteSourceItemsStep,
  encodeItemFlags,
  prepareDocumentItems,
  readDocumentItems,
  readDocumentParts,
  sourceHasContinuations,
  SOURCE_ITEMS_STEP_SQL,
  writeDocumentItems,
} from "./document-items.js";
import {
  deleteAllByProvider,
  deleteAllBySource,
  deleteAllByStream,
  deleteDocumentForRetention,
  deleteDocumentForUser,
  deleteDocuments,
  deleteDocumentsByIds,
  prepareDocumentsForWrite,
  upsertDocuments,
  upsertWithCursorYieldable,
} from "./repositories/DocumentRepository.js";
import type { Db } from "./types.js";

const PROVIDER = "synth-chat";
const SOURCE = "synth-chat:team";

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  // Every write to an item row, in order, so a test can say exactly which
  // rows a re-sent declaration touched.
  db.exec(`
    CREATE TEMP TABLE item_writes (op TEXT NOT NULL, item_id TEXT NOT NULL);
    CREATE TEMP TRIGGER item_insert AFTER INSERT ON main.document_items
      BEGIN INSERT INTO item_writes VALUES ('insert', NEW.item_id); END;
    CREATE TEMP TRIGGER item_update AFTER UPDATE ON main.document_items
      BEGIN INSERT INTO item_writes VALUES ('update', NEW.item_id); END;
    CREATE TEMP TRIGGER item_delete AFTER DELETE ON main.document_items
      BEGIN INSERT INTO item_writes VALUES ('delete', OLD.item_id); END;
    CREATE TEMP TABLE layout_writes (op TEXT NOT NULL);
    CREATE TEMP TRIGGER layout_insert AFTER INSERT ON main.document_item_layouts
      BEGIN INSERT INTO layout_writes VALUES ('insert'); END;
    CREATE TEMP TRIGGER layout_update AFTER UPDATE ON main.document_item_layouts
      BEGIN INSERT INTO layout_writes VALUES ('update'); END;
    CREATE TEMP TRIGGER layout_delete AFTER DELETE ON main.document_item_layouts
      BEGIN INSERT INTO layout_writes VALUES ('delete'); END;
  `);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
});

interface Message {
  id: string;
  time: string;
  name: string;
  words: string;
  transcribed?: true;
  facts?: Partial<DocumentItemFacts>;
}

const MAYA = "Maya Reeves";
const JAMIE = "Jamie Lopez";

function message(
  id: string,
  time: string,
  name: string,
  words: string,
  facts?: Partial<DocumentItemFacts>,
): Message {
  return { id, time, name, words, ...(facts ? { facts } : {}) };
}

/** A day of a chat, rendered the way a chat source renders one. */
function day(
  messages: readonly Message[],
  overrides: Partial<DocumentInput> & { withItems?: boolean } = {},
): DocumentInput {
  const out = new ItemizedText();
  out.append("# Team chat\n\n");
  messages.forEach((entry, index) => {
    if (index > 0) out.append("\n");
    out.item(
      {
        id: entry.id,
        at: `2026-03-02T${entry.time}:00.000Z`,
        author: { name: entry.name },
        ...entry.facts,
      },
      (w) => {
        w.append(`**${entry.time}** ${entry.name}: `);
        if (entry.transcribed) w.transcript(entry.words);
        else w.text(entry.words);
      },
    );
  });
  const { content, items } = out.finish();
  const { withItems = true, ...rest } = overrides;
  return {
    providerId: PROVIDER as DocumentInput["providerId"],
    sourceId: SOURCE as DocumentInput["sourceId"],
    externalId: "team/2026-03-02",
    title: "Team chat — 2 March",
    content,
    contentHash: `hash:${content}`,
    metadata: {},
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...(withItems ? { items } : {}),
    ...rest,
  };
}

function plain(externalId: string, content: string, extra: Partial<DocumentInput> = {}) {
  return {
    providerId: PROVIDER as DocumentInput["providerId"],
    sourceId: SOURCE as DocumentInput["sourceId"],
    externalId,
    title: externalId,
    content,
    contentHash: `hash:${content}`,
    metadata: {},
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...extra,
  } satisfies DocumentInput;
}

function documentRow(externalId = "team/2026-03-02", streamId = "") {
  return db
    .prepare<[string, string], { id: string; content: string; content_hash: string }>(
      "SELECT id, content, content_hash FROM documents WHERE external_id = ? AND stream_id = ?",
    )
    .get(externalId, streamId);
}

function storedItems(externalId = "team/2026-03-02") {
  const row = documentRow(externalId);
  if (!row) return null;
  return readDocumentItems(db, row.id, row.content_hash);
}

function itemWrites(): string[] {
  const rows = db
    .prepare<[], { op: string; item_id: string }>(
      "SELECT op, item_id FROM item_writes ORDER BY rowid",
    )
    .all();
  db.exec("DELETE FROM item_writes");
  return rows.map((row) => `${row.op}:${row.item_id}`);
}

function layoutWrites(): string[] {
  const rows = db.prepare<[], { op: string }>("SELECT op FROM layout_writes ORDER BY rowid").all();
  db.exec("DELETE FROM layout_writes");
  return rows.map((row) => row.op);
}

function count(table: string): number {
  return db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
}

function layoutRow(externalId = "team/2026-03-02") {
  return db
    .prepare<
      [string],
      { content_hash: string; items_hash: string; item_count: number; changed_at: number }
    >(
      `SELECT l.content_hash, l.items_hash, l.item_count, l.changed_at
         FROM document_item_layouts l JOIN documents d ON d.id = l.document_id
        WHERE d.external_id = ?`,
    )
    .get(externalId);
}

const THREE = [
  message("m1", "08:16", MAYA, "On my way"),
  message("m2", "08:17", JAMIE, "See you there"),
  message("m3", "08:30", MAYA, "Parked 🚗"),
];

describe("item flags", () => {
  it("round-trip through the stored mask in declaration order", () => {
    expect(decodeItemFlags(encodeItemFlags([...DOCUMENT_ITEM_FLAGS]))).toEqual([
      ...DOCUMENT_ITEM_FLAGS,
    ]);
    expect(decodeItemFlags(encodeItemFlags(["system", "fromSelf", "system"]))).toEqual([
      "fromSelf",
      "system",
    ]);
    expect(encodeItemFlags(undefined)).toBe(0);
    expect(decodeItemFlags(0)).toEqual([]);
    for (const flag of DOCUMENT_ITEM_FLAGS)
      expect(decodeItemFlags(encodeItemFlags([flag]))).toEqual([flag]);
  });
});

describe("storing a document's items", () => {
  it("stores the first declaration and reads it back in body order", () => {
    const doc = day([
      message("m1", "08:16", MAYA, "On my way", {
        author: {
          name: MAYA,
          identifiers: [{ kind: "email", value: "maya@example.com" }],
        },
        flags: ["edited", "mentionsSelf"],
      }),
      message("m2", "08:17", JAMIE, "See you there 👋", {
        author: { name: JAMIE, isSelf: true },
        flags: ["fromSelf"],
        parent: { id: "m1" },
      }),
      message("m3", "08:30", "Build bot", "Deploy finished", {
        author: { name: "Build bot", kind: "agent" },
        flags: ["automated"],
        parent: { id: "m0", externalId: "team/2026-03-01" },
      }),
    ]);
    upsertDocuments(db, [doc]);
    expect(itemWrites()).toEqual(["insert:m1", "insert:m2", "insert:m3"]);
    expect(layoutWrites()).toEqual(["insert"]);
    const row = documentRow()!;
    const items = storedItems()!;
    expect(items.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
    expect(items.map((item) => row.content.slice(item.textStart!, item.textEnd!))).toEqual([
      "On my way",
      "See you there 👋",
      "Deploy finished",
    ]);
    expect(items.map((item) => row.content.slice(item.start, item.end))).toEqual([
      `**08:16** ${MAYA}: On my way`,
      `**08:17** ${JAMIE}: See you there 👋`,
      "**08:30** Build bot: Deploy finished",
    ]);
    expect(items[0]).toMatchObject({
      atMs: Date.parse("2026-03-02T08:16:00.000Z"),
      author: { name: MAYA, identifiers: [{ kind: "email", value: "maya@example.com" }] },
      flags: ["mentionsSelf", "edited"],
      parent: null,
    });
    expect(items[1]).toMatchObject({
      author: { name: JAMIE, isSelf: true },
      flags: ["fromSelf"],
      parent: { id: "m1", externalId: null },
    });
    expect(items[2]).toMatchObject({
      author: { name: "Build bot", kind: "agent" },
      flags: ["automated"],
      parent: { id: "m0", externalId: "team/2026-03-01" },
    });
    expect(layoutRow()).toMatchObject({ content_hash: doc.contentHash, item_count: 3 });
  });

  it("shares one author object between items that store the same author", () => {
    upsertDocuments(db, [day(THREE)]);
    const items = storedItems()!;
    expect(items[0]!.author).toBe(items[2]!.author);
    expect(items[0]!.author).not.toBe(items[1]!.author);
  });

  it("stores an item with no author, no words and no flags", () => {
    const out = new ItemizedText();
    out.item({ id: "sys", at: "2026-03-02T08:00:00.000Z" }, (w) => w.append("_Jamie joined_"));
    const { content, items } = out.finish();
    upsertDocuments(db, [plain("team/2026-03-02", content, { items })]);
    expect(storedItems()).toEqual([
      {
        id: "sys",
        atMs: Date.parse("2026-03-02T08:00:00.000Z"),
        author: null,
        flags: [],
        parent: null,
        start: 0,
        end: content.length,
        textStart: null,
        textEnd: null,
        transcribed: false,
        fingerprint: items.items[0]!.fingerprint,
      },
    ]);
  });

  it("writes nothing when the same declaration arrives again", () => {
    upsertDocuments(db, [day(THREE)]);
    const before = layoutRow()!;
    itemWrites();
    layoutWrites();
    vi.spyOn(Date, "now").mockReturnValue(before.changed_at + 60_000);
    upsertDocuments(db, [day(THREE)]);
    expect(itemWrites()).toEqual([]);
    expect(layoutWrites()).toEqual([]);
    expect(layoutRow()).toEqual(before);
  });

  it("writes nothing when the same declaration arrives through the prepared path", () => {
    upsertDocuments(db, prepareDocumentsForWrite([day(THREE)]));
    itemWrites();
    layoutWrites();
    upsertDocuments(db, prepareDocumentsForWrite([day(THREE)]));
    expect(itemWrites()).toEqual([]);
    expect(layoutWrites()).toEqual([]);
    expect(storedItems()).toHaveLength(3);
  });

  it("inserts one row and rewrites the layout when a message lands in the middle", () => {
    upsertDocuments(db, [day(THREE)]);
    const hashes = () =>
      new Map(
        db
          .prepare<[], { item_id: string; row_hash: string }>(
            "SELECT item_id, row_hash FROM document_items",
          )
          .all()
          .map((row) => [row.item_id, row.row_hash]),
      );
    const before = hashes();
    const earlier = storedItems()!;
    itemWrites();
    layoutWrites();
    const late = message("m1b", "08:16", JAMIE, "Running five minutes late ⏱️");
    upsertDocuments(db, [day([THREE[0]!, late, THREE[1]!, THREE[2]!])]);
    expect(itemWrites()).toEqual(["insert:m1b"]);
    expect(layoutWrites()).toEqual(["update"]);
    const after = hashes();
    for (const [id, hash] of before) expect(after.get(id)).toBe(hash);
    const row = documentRow()!;
    const items = storedItems()!;
    expect(items.map((item) => item.id)).toEqual(["m1", "m1b", "m2", "m3"]);
    expect(items.map((item) => row.content.slice(item.textStart!, item.textEnd!))).toEqual([
      "On my way",
      "Running five minutes late ⏱️",
      "See you there",
      "Parked 🚗",
    ]);
    // Everything after the insertion moved, and nothing before it did.
    expect(items[0]!.start).toBe(earlier[0]!.start);
    expect(items[2]!.start).toBeGreaterThan(earlier[1]!.start);
    expect(layoutRow()!.item_count).toBe(4);
  });

  it("rewrites only the layout when a name change shifts every offset", () => {
    upsertDocuments(db, [day(THREE)]);
    itemWrites();
    layoutWrites();
    const relabelled = THREE.map((entry) =>
      entry.name === JAMIE ? { ...entry, facts: { author: { name: JAMIE } } } : entry,
    ).map((entry) => (entry.name === JAMIE ? { ...entry, name: "J. López-Ñ 🧑‍🚀" } : entry));
    upsertDocuments(db, [day(relabelled)]);
    expect(itemWrites()).toEqual([]);
    expect(layoutWrites()).toEqual(["update"]);
    const row = documentRow()!;
    expect(storedItems()!.map((item) => row.content.slice(item.textStart!, item.textEnd!))).toEqual(
      ["On my way", "See you there", "Parked 🚗"],
    );
  });

  it("changes only the edited item's row and fingerprint", () => {
    upsertDocuments(db, [day(THREE)]);
    const before = storedItems()!;
    itemWrites();
    upsertDocuments(db, [
      day([THREE[0]!, message("m2", "08:17", JAMIE, "See you at the gate"), THREE[2]!]),
    ]);
    expect(itemWrites()).toEqual(["update:m2"]);
    const after = storedItems()!;
    expect(after[1]!.fingerprint).not.toBe(before[1]!.fingerprint);
    expect(after[0]!.fingerprint).toBe(before[0]!.fingerprint);
    expect(after[2]!.fingerprint).toBe(before[2]!.fingerprint);
    expect(after[2]!.start).toBeGreaterThan(before[2]!.start);
  });

  it.each([
    ["time", { at: "2026-03-02T08:18:00.000Z" }],
    [
      "author",
      { author: { name: JAMIE, identifiers: [{ kind: "phone", value: "+15550100102" }] } },
    ],
    ["flags", { flags: ["edited"] }],
    ["parent", { parent: { id: "m1" } }],
    ["parent document", { parent: { id: "m0", externalId: "team/2026-03-01" } }],
  ] as const)("updates the one row whose %s changed, with the body untouched", (_, facts) => {
    upsertDocuments(db, [day(THREE)]);
    itemWrites();
    layoutWrites();
    const content = documentRow()!.content;
    upsertDocuments(db, [
      day([THREE[0]!, { ...THREE[1]!, facts: facts as Partial<DocumentItemFacts> }, THREE[2]!]),
    ]);
    expect(documentRow()!.content).toBe(content);
    expect(itemWrites()).toEqual(["update:m2"]);
    expect(layoutWrites()).toEqual(["update"]);
  });

  it("marks the one row whose words turn out to be a transcript, with the body untouched", () => {
    upsertDocuments(db, [day(THREE)]);
    const before = storedItems()!;
    expect(before.map((item) => item.transcribed)).toEqual([false, false, false]);
    itemWrites();
    layoutWrites();
    const marked = day([THREE[0]!, { ...THREE[1]!, transcribed: true }, THREE[2]!]);
    upsertDocuments(db, [marked]);
    expect(itemWrites()).toEqual(["update:m2"]);
    expect(layoutWrites()).toEqual(["update"]);
    const after = storedItems()!;
    expect(after.map((item) => item.transcribed)).toEqual([false, true, false]);
    expect(after[1]!.fingerprint).toBe(before[1]!.fingerprint);

    upsertDocuments(db, [marked]);
    expect(itemWrites()).toEqual([]);
    upsertDocuments(db, [day(THREE)]);
    expect(itemWrites()).toEqual(["update:m2"]);
    expect(storedItems()![1]!.transcribed).toBe(false);
  });

  it("removes the row of an item that is gone", () => {
    upsertDocuments(db, [day(THREE)]);
    itemWrites();
    upsertDocuments(db, [day([THREE[0]!, THREE[2]!])]);
    expect(itemWrites()).toEqual(["delete:m2"]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m3"]);
    expect(layoutRow()!.item_count).toBe(2);
  });

  it("keeps an empty declaration as a declaration of no items", () => {
    upsertDocuments(db, [day(THREE)]);
    itemWrites();
    upsertDocuments(db, [day([])]);
    expect(itemWrites().sort()).toEqual(["delete:m1", "delete:m2", "delete:m3"]);
    expect(storedItems()).toEqual([]);
    expect(layoutRow()!.item_count).toBe(0);
  });

  it("handles items arriving out of order and an item moving to another document", () => {
    upsertDocuments(db, [day([THREE[2]!]), day([THREE[0]!], { externalId: "team/2026-03-01" })]);
    upsertDocuments(db, [day([THREE[1]!, THREE[2]!])]);
    upsertDocuments(db, [day(THREE)]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
    // The earlier day still declares m1: the same id in two documents is two rows.
    expect(storedItems("team/2026-03-01")!.map((item) => item.id)).toEqual(["m1"]);
    upsertDocuments(db, [day([], { externalId: "team/2026-03-01" })]);
    expect(storedItems("team/2026-03-01")).toEqual([]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps the items of a document re-sent without them while its body is unchanged", () => {
    upsertDocuments(db, [day(THREE)]);
    itemWrites();
    layoutWrites();
    upsertDocuments(db, [day(THREE, { withItems: false })]);
    upsertDocuments(db, [day(THREE, { withItems: false, title: "Renamed" })]);
    expect(itemWrites()).toEqual([]);
    expect(layoutWrites()).toEqual([]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("clears the items of a document re-sent without them once its body changed", () => {
    upsertDocuments(db, [day(THREE)]);
    itemWrites();
    layoutWrites();
    upsertDocuments(db, [
      day([...THREE, message("m4", "09:00", MAYA, "Lunch?")], { withItems: false }),
    ]);
    expect(itemWrites().sort()).toEqual(["delete:m1", "delete:m2", "delete:m3"]);
    expect(layoutWrites()).toEqual(["delete"]);
    expect(storedItems()).toBeNull();
    expect(count("document_items")).toBe(0);
    expect(count("document_item_layouts")).toBe(0);
  });

  it("stores items that arrive for a document whose body is unchanged", () => {
    upsertDocuments(db, [day(THREE, { withItems: false })]);
    const row = documentRow()!;
    expect(storedItems()).toBeNull();
    upsertDocuments(db, [day(THREE)]);
    // The document row itself was left as it was.
    expect(documentRow()).toEqual(row);
    expect(itemWrites()).toEqual(["insert:m1", "insert:m2", "insert:m3"]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("stores the document and drops a declaration that does not describe its body", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = day(THREE);
    const broken = {
      ...doc,
      items: {
        version: 1 as const,
        items: doc.items!.items.map((item, index) =>
          index === 1 ? { ...item, end: doc.content.length + 50 } : item,
        ),
      },
    };
    const result = upsertDocuments(db, prepareDocumentsForWrite([broken]));
    expect(result.acceptedDocumentCount).toBe(1);
    expect(documentRow()!.content).toBe(doc.content);
    expect(storedItems()).toBeNull();
    expect(count("document_items")).toBe(0);
    const logged = warn.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(logged).toContain(`Stored 1 document of ${SOURCE} without what it declared`);
    expect(logged).toContain("an item has a range outside the body");
    expect(logged, "a log line named a document").not.toContain("team/2026-03-02");
  });

  it("keeps earlier items when an unsound declaration arrives with an unchanged body, and clears them with a changed one", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    upsertDocuments(db, [day(THREE)]);
    upsertDocuments(db, [{ ...day(THREE), items: { version: 7 } as never }]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
    const longer = day([...THREE, message("m4", "09:00", MAYA, "Lunch?")]);
    upsertDocuments(db, [{ ...longer, items: "nonsense" as never }]);
    expect(documentRow()!.content).toBe(longer.content);
    expect(storedItems()).toBeNull();
  });

  it("drops an unsound continuation and still stores the items", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    upsertDocuments(db, [
      { ...day(THREE), continuation: { of: "another-day", part: 1, parts: 2 } },
    ]);
    expect(storedItems()).toHaveLength(3);
    expect(count("document_continuations")).toBe(0);
  });

  it("returns null once the body changed behind the layout's back", () => {
    upsertDocuments(db, [day(THREE)]);
    const row = documentRow()!;
    expect(readDocumentItems(db, row.id, row.content_hash)).toHaveLength(3);
    expect(readDocumentItems(db, row.id, "another-hash")).toBeNull();
    db.prepare(
      "UPDATE documents SET content = 'rewritten', content_hash = 'rewritten' WHERE id = ?",
    ).run(row.id);
    expect(storedItems()).toBeNull();
    expect(readDocumentItems(db, "no-such-document", row.content_hash)).toBeNull();
  });

  it("returns null for an unreadable layout and skips a layout entry with no row", () => {
    upsertDocuments(db, [day(THREE)]);
    const row = documentRow()!;
    db.prepare("DELETE FROM document_items WHERE document_id = ? AND item_id = 'm2'").run(row.id);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m3"]);
    db.prepare("UPDATE document_items SET author = '{not json' WHERE document_id = ?").run(row.id);
    expect(storedItems()!.map((item) => item.author)).toEqual([null, null]);
    db.prepare("UPDATE document_item_layouts SET layout = '[[' WHERE document_id = ?").run(row.id);
    expect(storedItems()).toBeNull();
  });

  it("stores a day of two thousand messages and re-sends it with one more for one row", () => {
    const messages = Array.from({ length: 2000 }, (_, index) =>
      message(`m${index}`, "08:16", index % 2 ? MAYA : JAMIE, `Message number ${index} 🙂`),
    );
    upsertDocuments(db, [day(messages)]);
    expect(storedItems()).toHaveLength(2000);
    itemWrites();
    messages.splice(1000, 0, message("late", "08:16", MAYA, "Sorry, late to this"));
    upsertDocuments(db, [day(messages)]);
    expect(itemWrites()).toEqual(["insert:late"]);
    const row = documentRow()!;
    const items = storedItems()!;
    expect(items).toHaveLength(2001);
    expect(row.content.slice(items[1000]!.textStart!, items[1000]!.textEnd!)).toBe(
      "Sorry, late to this",
    );
    expect(row.content.slice(items[2000]!.textStart!, items[2000]!.textEnd!)).toBe(
      "Message number 1999 🙂",
    );
  });

  it("writes the layout again when only the body's hash moved", () => {
    const doc = day(THREE);
    upsertDocuments(db, [doc]);
    const row = documentRow()!;
    const prepared = prepareDocumentItems(doc.items!);
    expect(writeDocumentItems(db, row.id, doc.contentHash, prepared, 1)).toBe("unchanged");
    expect(writeDocumentItems(db, row.id, "moved", prepared, 2)).toBe("written");
    expect(itemWrites()).toEqual(["insert:m1", "insert:m2", "insert:m3"]);
    expect(writeDocumentItems(db, row.id, "moved", undefined, 3)).toBe("unchanged");
    expect(writeDocumentItems(db, row.id, "moved-again", undefined, 4)).toBe("cleared");
    expect(writeDocumentItems(db, row.id, "moved-again", undefined, 5)).toBe("unchanged");
  });
});

describe("reporting which documents' item declarations a write changed", () => {
  const FOUR = [...THREE, message("m4", "09:00", MAYA, "Lunch?")];

  it("reports a declaration that arrives for a body the gateway already holds", () => {
    upsertDocuments(db, [day(THREE, { withItems: false })]);
    const result = upsertDocuments(db, [day(THREE)]);
    expect(result.itemDeclarationChanges).toEqual([documentRow()!.id]);
  });

  it("reports nothing when the same declaration arrives again", () => {
    upsertDocuments(db, [day(THREE)]);
    expect(upsertDocuments(db, [day(THREE)]).itemDeclarationChanges).toBeUndefined();
    expect(
      upsertDocuments(db, [day(THREE, { title: "Renamed" })]).itemDeclarationChanges,
      "a change to the document alone was reported as a change to its items",
    ).toBeUndefined();
  });

  it("reports a new document that declares items, and a body that grew with its declaration", () => {
    expect(upsertDocuments(db, [day(THREE)]).itemDeclarationChanges).toEqual([documentRow()!.id]);
    expect(upsertDocuments(db, [day(FOUR)]).itemDeclarationChanges).toEqual([documentRow()!.id]);
  });

  it("reports a declaration cleared by a newer body sent without one, and not a kept one", () => {
    upsertDocuments(db, [day(THREE)]);
    expect(
      upsertDocuments(db, [day(THREE, { withItems: false })]).itemDeclarationChanges,
    ).toBeUndefined();
    expect(upsertDocuments(db, [day(FOUR, { withItems: false })]).itemDeclarationChanges).toEqual([
      documentRow()!.id,
    ]);
  });

  it("reports nothing for documents that never declared items", () => {
    expect(upsertDocuments(db, [plain("note", "first")]).itemDeclarationChanges).toBeUndefined();
    expect(upsertDocuments(db, [plain("note", "second")]).itemDeclarationChanges).toBeUndefined();
  });

  it("names only the documents of a batch whose declaration moved", () => {
    upsertDocuments(db, [
      day(THREE, { withItems: false }),
      day(THREE, { externalId: "team/2026-03-03" }),
    ]);
    const result = upsertDocuments(db, [
      day(THREE),
      day(THREE, { externalId: "team/2026-03-03" }),
      plain("note", "first"),
    ]);
    expect(result.itemDeclarationChanges).toEqual([documentRow()!.id]);
  });

  it("carries what earlier chunks reported across a page that yields between them", () => {
    const days = ["team/2026-03-01", "team/2026-03-02", "team/2026-03-03"];
    upsertDocuments(
      db,
      days.map((externalId) => day(THREE, { externalId, withItems: false })),
    );
    let yields = 0;
    let outcome = upsertWithCursorYieldable(
      db,
      {
        providerId: PROVIDER,
        sourceId: SOURCE,
        documents: prepareDocumentsForWrite(days.map((externalId) => day(THREE, { externalId }))),
        hasMore: false,
        cursor: { page: 1 },
      },
      { token: { requested: () => true }, chunkSize: 1 },
    );
    while (outcome.kind === "yield") {
      yields += 1;
      if (yields > days.length) throw new Error("the page never finished");
      outcome = upsertWithCursorYieldable(db, outcome.resume, {
        token: { requested: () => true },
        chunkSize: 1,
      });
    }
    expect(yields, "the page was written in one piece").toBeGreaterThan(0);
    expect([...(outcome.value.itemDeclarationChanges ?? [])].sort()).toEqual(
      days.map((externalId) => documentRow(externalId)!.id).sort(),
    );
  });
});

describe("replicated sources", () => {
  const policy = { replicaVersionPolicies: { [SOURCE]: "source-updated-at" as const } };

  it("does not let an older replica's copy write items", () => {
    const newer = day([...THREE, message("m4", "09:00", MAYA, "Lunch?")], {
      sourceUpdatedAt: "2026-03-02T09:00:00.000Z",
    });
    upsertDocuments(db, [newer], policy);
    itemWrites();
    layoutWrites();
    const older = day(THREE, { sourceUpdatedAt: "2026-03-02T08:30:00.000Z" });
    const result = upsertDocuments(db, [older], policy);
    expect(result.ignoredReplicaDocuments).toEqual([
      { sourceId: SOURCE, externalId: "team/2026-03-02" },
    ]);
    expect(itemWrites()).toEqual([]);
    expect(layoutWrites()).toEqual([]);
    expect(documentRow()!.content).toBe(newer.content);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("does not let an older replica's copy without items clear them", () => {
    upsertDocuments(db, [day(THREE, { sourceUpdatedAt: "2026-03-02T09:00:00.000Z" })], policy);
    upsertDocuments(
      db,
      [
        day([THREE[0]!], {
          withItems: false,
          sourceUpdatedAt: "2026-03-02T08:30:00.000Z",
          continuation: undefined,
        }),
      ],
      policy,
    );
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("stores items from the replica that sends the very same document", () => {
    const doc = day(THREE, { sourceUpdatedAt: "2026-03-02T09:00:00.000Z", withItems: false });
    upsertDocuments(db, [doc], policy);
    upsertDocuments(db, [day(THREE, { sourceUpdatedAt: "2026-03-02T09:00:00.000Z" })], policy);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
  });
});

function split(base: string, parts: number, only?: readonly number[]): DocumentInput[] {
  return Array.from({ length: parts }, (_, index) => index + 1)
    .filter((part) => !only || only.includes(part))
    .map((part) =>
      plain(continuationExternalId(base, part), `${base} part ${part} of ${parts}`, {
        continuation: { of: base, part, parts },
      }),
    );
}

function storedExternalIds(): string[] {
  return db
    .prepare<[], { external_id: string }>(
      "SELECT external_id FROM documents WHERE stream_id = '' ORDER BY external_id",
    )
    .all()
    .map((row) => row.external_id);
}

function continuationRows() {
  return db
    .prepare<[], { external_id: string; base_external_id: string; part: number; parts: number }>(
      `SELECT d.external_id, c.base_external_id, c.part, c.parts
         FROM document_continuations c JOIN documents d ON d.id = c.document_id
        ORDER BY c.base_external_id, c.part`,
    )
    .all();
}

describe("the parts of a split document", () => {
  it("records each part and lets every part find the others", () => {
    upsertDocuments(db, split("day", 3));
    expect(continuationRows()).toEqual([
      { external_id: "day", base_external_id: "day", part: 1, parts: 3 },
      { external_id: "day#part-2", base_external_id: "day", part: 2, parts: 3 },
      { external_id: "day#part-3", base_external_id: "day", part: 3, parts: 3 },
    ]);
    const ids = ["day", "day#part-2", "day#part-3"].map(
      (externalId) => documentRow(externalId)!.id,
    );
    for (const id of ids) {
      expect(readDocumentParts(db, id)).toEqual(
        ids.map((documentId, index) => ({ documentId, part: index + 1, parts: 3 })),
      );
    }
    expect(sourceHasContinuations(db, SOURCE, "")).toBe(true);
    expect(sourceHasContinuations(db, SOURCE, "another-stream")).toBe(false);
    expect(sourceHasContinuations(db, "synth-chat:other", "")).toBe(false);
  });

  it("says a document that is not split has no parts", () => {
    upsertDocuments(db, [plain("whole", "one body")]);
    expect(readDocumentParts(db, documentRow("whole")!.id)).toEqual([]);
    expect(readDocumentParts(db, "no-such-document")).toEqual([]);
  });

  it("updates the count on stored siblings when one part says the whole grew", () => {
    upsertDocuments(db, split("day", 2));
    upsertDocuments(db, split("day", 4, [3]));
    expect(continuationRows().map((row) => [row.part, row.parts])).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
    ]);
  });

  it("keeps the parts of two wholes, and of two streams, apart", () => {
    upsertDocuments(db, [...split("day-a", 2), ...split("day-b", 3)]);
    upsertDocuments(db, split("day-a", 5), { streams: { [SOURCE]: "phone-2" } });
    expect(readDocumentParts(db, documentRow("day-a")!.id).map((part) => part.parts)).toEqual([
      2, 2,
    ]);
    expect(readDocumentParts(db, documentRow("day-b")!.id)).toHaveLength(3);
    expect(readDocumentParts(db, documentRow("day-a", "phone-2")!.id)).toHaveLength(5);
  });

  it("forgets that a later part was a part once it arrives as a document of its own", () => {
    upsertDocuments(db, split("day", 3));
    upsertDocuments(db, [plain("day#part-3", "a document that happens to carry that name")]);
    expect(continuationRows().map((row) => [row.external_id, row.parts])).toEqual([
      ["day", 3],
      ["day#part-2", 3],
    ]);
    expect(readDocumentParts(db, documentRow("day#part-3")!.id)).toEqual([]);
    expect(storedExternalIds()).toEqual(["day", "day#part-2", "day#part-3"]);
    expect(count("snapshot_absence_cascade_outbox")).toBe(0);
  });

  it("does not look up an unchanged document of a source that never split one", () => {
    upsertDocuments(db, [plain("whole", "one body")]);
    const prepare = vi.spyOn(db, "prepare");
    upsertDocuments(db, [plain("whole", "one body")]);
    const statements = prepare.mock.calls.map((call) => String(call[0]));
    expect(statements.some((sql) => sql.includes("document_item_layouts"))).toBe(false);
    expect(statements.filter((sql) => sql.includes("document_continuations"))).toHaveLength(1);
  });

  describe("a whole that needs fewer parts", () => {
    function cascades() {
      return db
        .prepare<[], { id: number; document_ids: string }>(
          "SELECT id, document_ids FROM snapshot_absence_cascade_outbox ORDER BY id",
        )
        .all()
        .map((row) => ({ id: row.id, documentIds: JSON.parse(row.document_ids) as string[] }));
    }

    function idsOf(...externalIds: string[]): string[] {
      return externalIds.map((externalId) => documentRow(externalId)!.id);
    }

    it("removes the parts past a smaller count, whichever part says so", () => {
      for (const only of [undefined, [1], [2]] as const) {
        const base = `day-${only?.[0] ?? "all"}`;
        upsertDocuments(db, split(base, 4));
        const gone = idsOf(`${base}#part-3`, `${base}#part-4`);
        const result = upsertDocuments(db, split(base, 2, only));
        expect(result.stalePartCascades?.map((cascade) => cascade.documentIds.sort())).toEqual([
          [...gone].sort(),
        ]);
        expect(readDocumentParts(db, documentRow(base)!.id).map((p) => [p.part, p.parts])).toEqual([
          [1, 2],
          [2, 2],
        ]);
        expect(documentRow(`${base}#part-3`)).toBeUndefined();
        expect(documentRow(`${base}#part-4`)).toBeUndefined();
      }
    });

    it("removes them the way any deletion does: recorded, queued for cleanup, counted", () => {
      upsertDocuments(db, split("day", 4));
      const gone = idsOf("day#part-3", "day#part-4").sort();
      const deletionsBefore = count("document_deletions");
      const result = upsertDocuments(db, split("day", 2));
      expect(count("document_deletions") - deletionsBefore).toBe(2);
      expect(
        db
          .prepare<[], { document_id: string }>(
            "SELECT document_id FROM document_deletions ORDER BY document_id",
          )
          .all()
          .map((row) => row.document_id)
          .filter((id) => gone.includes(id)),
      ).toEqual(gone);
      // The queued entry is the one handed back, so a caller that drops the
      // result still leaves the index and cognition cleanup to the sweep.
      expect(
        cascades().map((entry) => ({ ...entry, documentIds: entry.documentIds.sort() })),
      ).toEqual(
        result.stalePartCascades!.map((cascade) => ({
          id: cascade.id,
          documentIds: [...cascade.documentIds].sort(),
        })),
      );
      expect(result.stalePartCascades![0]).toMatchObject({
        indexDone: false,
        cognitionDone: false,
      });
      expect(count("document_continuations")).toBe(2);
      expect(
        db
          .prepare<[string], { total_documents: number }>(
            "SELECT COUNT(*) AS total_documents FROM documents WHERE source_id = ?",
          )
          .get(SOURCE)!.total_documents,
      ).toBe(2);
      // No tombstone stops a later, larger whole from bringing the names back.
      expect(count("removed_documents")).toBe(0);
      upsertDocuments(db, split("day", 3));
      expect(storedExternalIds()).toEqual(["day", "day#part-2", "day#part-3"]);
    });

    it("removes every later part when the first part arrives declared whole", () => {
      upsertDocuments(db, split("day", 4));
      const gone = idsOf("day#part-2", "day#part-3", "day#part-4").sort();
      const result = upsertDocuments(db, [
        plain("day", "the whole day in one body", {
          continuation: { of: "day", part: 1, parts: 1 },
        }),
      ]);
      expect(result.stalePartCascades?.flatMap((cascade) => cascade.documentIds).sort()).toEqual(
        gone,
      );
      expect(storedExternalIds()).toEqual(["day"]);
      expect(count("document_continuations")).toBe(0);
      expect(readDocumentParts(db, documentRow("day")!.id)).toEqual([]);
    });

    it("removes every later part when the unchanged first part is re-sent declared whole", () => {
      upsertDocuments(db, split("day", 3));
      const first = split("day", 3)[0]!;
      // Same body and hash: the document row is left as it was, and the
      // declaration that it is no longer split still takes effect.
      const result = upsertDocuments(db, [
        { ...first, continuation: { of: "day", part: 1, parts: 1 } },
      ]);
      expect(result.stalePartCascades?.[0]?.documentIds).toHaveLength(2);
      expect(storedExternalIds()).toEqual(["day"]);
      expect(count("document_continuations")).toBe(0);
    });

    it("removes no part when the first part arrives declaring no continuation", () => {
      upsertDocuments(db, split("day", 3));
      const first = split("day", 3)[0]!;
      for (const document of [
        { ...first, continuation: undefined },
        plain("day", "a body cut short by a producer that cannot split"),
      ]) {
        expect(upsertDocuments(db, [document]).stalePartCascades).toBeUndefined();
        expect(storedExternalIds()).toEqual(["day", "day#part-2", "day#part-3"]);
        expect(continuationRows().map((row) => [row.external_id, row.part, row.parts])).toEqual([
          ["day", 1, 3],
          ["day#part-2", 2, 3],
          ["day#part-3", 3, 3],
        ]);
      }
    });

    it("removes nothing when the count is the same or larger, or nothing is split", () => {
      upsertDocuments(db, [...split("day", 3), plain("note", "a note")]);
      for (const documents of [
        split("day", 3),
        split("day", 5),
        split("day", 5, [2]),
        [plain("note", "a note, edited")],
        [],
      ]) {
        expect(upsertDocuments(db, documents).stalePartCascades).toBeUndefined();
      }
      expect(count("snapshot_absence_cascade_outbox")).toBe(0);
      expect(count("document_deletions")).toBe(0);
    });

    it("leaves other wholes and unrelated documents alone", () => {
      upsertDocuments(db, [...split("day-a", 3), ...split("day-b", 3), plain("note", "a note")]);
      upsertDocuments(db, [...split("day-a", 2), plain("note", "a note, edited")]);
      expect(storedExternalIds()).toEqual([
        "day-a",
        "day-a#part-2",
        "day-b",
        "day-b#part-2",
        "day-b#part-3",
        "note",
      ]);
    });

    it("keeps a later part the same call stores as a document of its own", () => {
      upsertDocuments(db, split("day", 4));
      // The whole now has two parts, and the name of its old third part
      // arrives as a document in its own right: only the fourth is stale.
      upsertDocuments(db, [...split("day", 2), plain("day#part-3", "kept on purpose")]);
      expect(storedExternalIds()).toEqual(["day", "day#part-2", "day#part-3"]);
      expect(documentRow("day#part-3")!.content).toBe("kept on purpose");
    });

    it("goes by the count stored last when one call declares two for a whole", () => {
      upsertDocuments(db, split("day", 5));
      upsertDocuments(db, [...split("day", 2, [1]), ...split("day", 4, [2])]);
      expect(storedExternalIds()).toEqual(["day", "day#part-2", "day#part-3", "day#part-4"]);
      expect(continuationRows().map((row) => row.parts)).toEqual([4, 4, 4, 4]);
    });

    it("does not read an unsound continuation on the first part as none: the later parts stay", () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      upsertDocuments(db, split("day", 3));
      upsertDocuments(db, [
        plain("day", "the day, declared badly", {
          continuation: { of: "elsewhere", part: 1, parts: 9 },
        }),
      ]);
      expect(storedExternalIds()).toEqual(["day", "day#part-2", "day#part-3"]);
      expect(continuationRows().map((row) => row.parts)).toEqual([3, 3, 3]);
    });

    it("is scoped to the stream that stored the smaller whole", () => {
      upsertDocuments(db, split("day", 4), { streams: { [SOURCE]: "phone-1" } });
      upsertDocuments(db, split("day", 4), { streams: { [SOURCE]: "phone-2" } });
      upsertDocuments(db, split("day", 4));
      upsertDocuments(db, split("day", 3), { streams: { [SOURCE]: "phone-1" } });
      const perStream = db
        .prepare<[], { stream_id: string; n: number }>(
          "SELECT stream_id, COUNT(*) AS n FROM documents GROUP BY stream_id ORDER BY stream_id",
        )
        .all();
      expect(perStream).toEqual([
        { stream_id: "", n: 4 },
        { stream_id: "phone-1", n: 3 },
        { stream_id: "phone-2", n: 4 },
      ]);
    });

    it("removes nothing when a replicated source ignores the copy that declares fewer", () => {
      const policy = { replicaVersionPolicies: { [SOURCE]: "source-updated-at" as const } };
      const newer = split("day", 4).map((part) => ({
        ...part,
        sourceUpdatedAt: "2026-03-02T09:00:00.000Z",
      }));
      upsertDocuments(db, newer, policy);
      const older = split("day", 2).map((part) => ({
        ...part,
        sourceUpdatedAt: "2026-03-02T08:30:00.000Z",
      }));
      const result = upsertDocuments(db, older, policy);
      expect(result.ignoredReplicaDocuments).toHaveLength(2);
      expect(result.stalePartCascades).toBeUndefined();
      expect(continuationRows().map((row) => [row.part, row.parts])).toEqual([
        [1, 4],
        [2, 4],
        [3, 4],
        [4, 4],
      ]);
      // The ignored copy of the first part arriving as a whole changes
      // nothing either.
      const whole = plain("day", "an older whole day", {
        sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
      });
      expect(upsertDocuments(db, [whole], policy).stalePartCascades).toBeUndefined();
      expect(storedExternalIds()).toHaveLength(4);
      expect(count("snapshot_absence_cascade_outbox")).toBe(0);
    });

    it("removes the stale parts of the newer copy a replicated source accepts", () => {
      const policy = { replicaVersionPolicies: { [SOURCE]: "source-updated-at" as const } };
      upsertDocuments(db, split("day", 4), policy);
      const newer = split("day", 2).map((part) => ({
        ...part,
        sourceUpdatedAt: "2026-03-02T09:00:00.000Z",
      }));
      expect(upsertDocuments(db, newer, policy).stalePartCascades).toHaveLength(1);
      expect(storedExternalIds()).toEqual(["day", "day#part-2"]);
    });

    it("removes nothing when the write is refused for a stale epoch", () => {
      upsertDocuments(db, split("day", 4));
      const result = upsertDocuments(db, split("day", 2), { writeEpochs: { [SOURCE]: 7 } });
      expect(result.rejectedSourceIds).toEqual([SOURCE]);
      expect(result.stalePartCascades).toBeUndefined();
      expect(storedExternalIds()).toHaveLength(4);
    });

    it("removes the stale parts in the transaction of the chunk that stored the smaller whole", () => {
      upsertDocuments(db, [...split("day-a", 3), ...split("day-b", 3)]);
      const result = upsertDocuments(
        db,
        [...split("day-a", 2), plain("filler", "between the two"), ...split("day-b", 1)],
        { token: { requested: () => false }, chunkSize: 2 },
      );
      expect(result.remaining).toEqual([]);
      // One entry per chunk that removed anything.
      expect(result.stalePartCascades).toHaveLength(2);
      expect(cascades()).toHaveLength(2);
      expect(storedExternalIds()).toEqual(["day-a", "day-a#part-2", "day-b", "filler"]);
    });

    it("hands back what it removed before yielding, and the rest when resumed", () => {
      upsertDocuments(db, [...split("day-a", 3), ...split("day-b", 3)]);
      let polls = 0;
      const first = upsertDocuments(db, [...split("day-a", 2), ...split("day-b", 2)], {
        token: { requested: () => ++polls >= 1 },
        chunkSize: 2,
      });
      expect(first.remaining).toHaveLength(2);
      expect(first.stalePartCascades).toHaveLength(1);
      expect(storedExternalIds()).toEqual([
        "day-a",
        "day-a#part-2",
        "day-b",
        "day-b#part-2",
        "day-b#part-3",
      ]);
      const second = upsertDocuments(db, first.remaining);
      expect(second.stalePartCascades).toHaveLength(1);
      expect(storedExternalIds()).toEqual(["day-a", "day-a#part-2", "day-b", "day-b#part-2"]);
    });
  });
});

describe("deleting a document", () => {
  function seed(): void {
    upsertDocuments(db, [
      day(THREE),
      ...split("big", 2).map((part, index) => ({
        ...part,
        ...(() => {
          const out = new ItemizedText();
          out.item({ id: `big-${index}`, at: "2026-03-02T10:00:00.000Z" }, (w) => w.text("words"));
          const { content, items } = out.finish();
          return { content, contentHash: `hash:${content}:${index}`, items };
        })(),
      })),
    ]);
    expect(count("document_items")).toBe(5);
    expect(count("document_item_layouts")).toBe(3);
    expect(count("document_continuations")).toBe(2);
  }

  function expectEmpty(): void {
    expect(count("document_items")).toBe(0);
    expect(count("document_item_layouts")).toBe(0);
    expect(count("document_continuations")).toBe(0);
  }

  it("has foreign keys on for the connection, which is what removes the rows", () => {
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("removes everything when the source names the documents as gone", () => {
    seed();
    deleteDocuments(db, PROVIDER, SOURCE, ["team/2026-03-02", "big", "big#part-2"]);
    expectEmpty();
  });

  it("removes a split document's rows, part by part, and leaves the others", () => {
    seed();
    // Naming one part names the whole.
    deleteDocuments(db, PROVIDER, SOURCE, ["big#part-2"]);
    expect(count("document_items")).toBe(3);
    expect(count("document_item_layouts")).toBe(1);
    expect(continuationRows()).toEqual([]);
  });

  it("removes exactly the rows of a document deleted by id", () => {
    seed();
    deleteDocumentsByIds(db, [documentRow("big#part-2")!.id]);
    expect(count("document_items")).toBe(4);
    expect(count("document_item_layouts")).toBe(2);
    expect(continuationRows().map((row) => row.external_id)).toEqual(["big"]);
  });

  it("removes everything on a delete by document id", () => {
    seed();
    deleteDocumentsByIds(db, db.prepare<[], string>("SELECT id FROM documents").pluck().all());
    expectEmpty();
  });

  it.each([
    ["with a tombstone", true],
    ["without one", false],
  ])("removes everything on the owner's delete %s", (_, tombstone) => {
    seed();
    for (const externalId of ["team/2026-03-02", "big", "big#part-2"]) {
      deleteDocumentForUser(db, PROVIDER, SOURCE, externalId, "", tombstone);
    }
    expectEmpty();
  });

  it("removes everything on a retention delete", () => {
    seed();
    for (const externalId of ["team/2026-03-02", "big"]) {
      expect(deleteDocumentForRetention(db, PROVIDER, SOURCE, externalId)).not.toBeNull();
    }
    expectEmpty();
  });

  it("removes everything when the source's documents are deleted", () => {
    seed();
    deleteAllBySource(db, SOURCE);
    expectEmpty();
  });

  it("removes everything when the provider's documents are deleted", () => {
    seed();
    deleteAllByProvider(db, PROVIDER);
    expectEmpty();
  });

  it("removes one stream's rows when that stream is wiped", () => {
    upsertDocuments(db, [day(THREE), ...split("big", 2)], { streams: { [SOURCE]: "phone-1" } });
    upsertDocuments(db, [day(THREE), ...split("big", 2)], { streams: { [SOURCE]: "phone-2" } });
    expect(count("document_items")).toBe(6);
    deleteAllByStream(db, SOURCE, "phone-1");
    expect(count("document_items")).toBe(3);
    expect(count("document_item_layouts")).toBe(1);
    expect(count("document_continuations")).toBe(2);
    expect(sourceHasContinuations(db, SOURCE, "phone-1")).toBe(false);
    expect(sourceHasContinuations(db, SOURCE, "phone-2")).toBe(true);
  });

  it("stores a fresh declaration for a document pushed again after a delete that allows it", () => {
    upsertDocuments(db, [day(THREE)]);
    const before = documentRow()!.id;
    deleteDocumentForUser(db, PROVIDER, SOURCE, "team/2026-03-02", "", false);
    expect(count("document_items")).toBe(0);
    itemWrites();
    upsertDocuments(db, [day([THREE[0]!, THREE[1]!])]);
    expect(documentRow()!.id).not.toBe(before);
    expect(itemWrites()).toEqual(["insert:m1", "insert:m2"]);
    expect(storedItems()!.map((item) => item.id)).toEqual(["m1", "m2"]);
  });

  it("stores nothing for a document the owner deleted for good", () => {
    upsertDocuments(db, [day(THREE)]);
    deleteDocumentForUser(db, PROVIDER, SOURCE, "team/2026-03-02", "", true);
    const result = upsertDocuments(db, [day(THREE)]);
    expect(result.suppressedDocuments).toHaveLength(1);
    expect(documentRow()).toBeUndefined();
    expectEmpty();
  });
});

describe("a source's items ahead of its wipe", () => {
  const DAYS = 12;
  const PER_DAY = 40;

  /** A source with many messages, an email beside each day, and a second source. */
  function fill(): void {
    const days = Array.from({ length: DAYS }, (_, n) =>
      day(
        Array.from({ length: PER_DAY }, (_unused, index) =>
          message(`d${n}-m${index}`, `08:${String(index).padStart(2, "0")}`, MAYA, `Line ${index}`),
        ),
        { externalId: `team/day-${n}` },
      ),
    );
    const notes = days.map((_, n) => plain(`note-${n}`, `A note with no items, number ${n}`));
    upsertDocuments(db, [
      ...days.filter((_, n) => n % 2 === 0),
      ...notes,
      day(THREE, { sourceId: "synth-chat:other" as DocumentInput["sourceId"] }),
    ]);
    upsertDocuments(
      db,
      days.filter((_, n) => n % 2 === 1),
      { streams: { [SOURCE]: "phone-b" } },
    );
    db.exec("DELETE FROM item_writes");
  }

  const itemsOf = (sourceId: string, streamId?: string) =>
    db
      .prepare<[string], { n: number }>(
        `SELECT COUNT(*) AS n FROM document_items i JOIN documents d ON d.id = i.document_id
          WHERE d.source_id = ?${streamId === undefined ? "" : ` AND d.stream_id = '${streamId}'`}`,
      )
      .get(sourceId)!.n;

  /** Run the steps to the end; how many item rows each one deleted. */
  function steps(
    scope: { sourceId: string; streamId?: string },
    limits: { documents?: number; items?: number },
  ): number[] {
    const deleted: number[] = [];
    for (let after: number | null = 0; after !== null;) {
      const before = count("document_items");
      after = deleteSourceItemsStep(db, scope, after, limits);
      deleted.push(before - count("document_items"));
      expect(deleted.length, "the steps never ended").toBeLessThan(1_000);
    }
    return deleted;
  }

  it("deletes them in steps no larger than the bound, and every one of them", () => {
    fill();
    expect(itemsOf(SOURCE)).toBe(DAYS * PER_DAY);

    const deleted = steps({ sourceId: SOURCE }, { items: 100 });

    // A step stops at the document that takes it to the bound.
    expect(Math.max(...deleted)).toBe(Math.ceil(100 / PER_DAY) * PER_DAY);
    expect(deleted.filter((n) => n > 0).length).toBe(DAYS / Math.ceil(100 / PER_DAY));
    expect(itemsOf(SOURCE)).toBe(0);
    expect(itemsOf("synth-chat:other"), "another source lost items").toBe(THREE.length);
    // The documents stay, each one now a document with no items.
    expect(count("documents")).toBe(DAYS * 2 + 1);
    expect(count("document_item_layouts")).toBe(1);
    expect(storedItems("team/day-0")).toBeNull();
  });

  it("ends on a source that declares no items, a bounded number of documents at a time", () => {
    upsertDocuments(
      db,
      Array.from({ length: 25 }, (_, n) => plain(`note-${n}`, `A note, number ${n}`)),
    );
    expect(steps({ sourceId: SOURCE }, { documents: 10 })).toEqual([0, 0, 0]);
  });

  it("stays inside the stream it is asked about", () => {
    fill();
    steps({ sourceId: SOURCE, streamId: "phone-b" }, { items: 100 });
    expect(itemsOf(SOURCE, "phone-b")).toBe(0);
    expect(itemsOf(SOURCE, "")).toBe((DAYS / 2) * PER_DAY);
  });

  it("leaves the wipe that follows no item row to cascade", async () => {
    fill();
    // What each document still declared at the moment the wipe deleted it.
    db.exec(`
      CREATE TEMP TABLE wiped (items INTEGER NOT NULL);
      CREATE TEMP TRIGGER wipe_sees BEFORE DELETE ON main.documents
        BEGIN
          INSERT INTO wiped
            SELECT COUNT(*) FROM main.document_items WHERE document_id = OLD.id;
        END;
    `);

    expect(await directWriteGate(db).deleteAllBySource(SOURCE)).toBe(DAYS * 2);

    const wiped = db.prepare<[], { items: number }>("SELECT items FROM temp.wiped").all();
    expect(wiped).toHaveLength(DAYS * 2);
    expect(wiped.filter((row) => row.items > 0)).toEqual([]);
    expect(count("documents")).toBe(1);
    expect(itemsOf("synth-chat:other")).toBe(THREE.length);
  });

  it("walks the source's documents through the index on the source, without sorting", () => {
    const plan = db
      .prepare<[string, number, number], { detail: string }>(
        `EXPLAIN QUERY PLAN ${SOURCE_ITEMS_STEP_SQL}`,
      )
      .all(SOURCE, 0, 10)
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toContain("idx_documents_source_id");
    expect(plan).not.toMatch(/TEMP B-TREE|SCAN/);
  });
});
