// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A document's items over HTTP: declared on the ingest routes, and served by
 * `GET /documents/:id` with authors resolved to people and replies resolved to
 * the documents they answer.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  continuationExternalId,
  ItemizedText,
  SCOPE_ADMIN,
  SCOPE_READ,
  SCOPE_WRITE_ALL,
  AccountId,
  SourceType,
  type DocumentItemFacts,
  type Scope,
} from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { createServer } from "../../server.js";
import { createIndexDatabase, EMBEDDING_DIM, upsertChunks } from "../../indexer/db.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createSource } from "../../data/repositories/SourceRepository.js";
import { documentItemViews } from "../../domain/document-item-view.js";
import { defaultAuthorizationScope } from "../../access/store.js";
import { authorizeInteractiveAccess } from "../../access/test-utils.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

const PROVIDER = "fixture-chat";
const SOURCE = "fixture-chat";

let db: Db;
let indexDb: Db;
let app: ReturnType<typeof createServer>;
let dbPath: string;
let indexDbPath: string;
let adminToken: string;
let readToken: string;

function cleanupDb(path: string) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

function mintToken(scopes: readonly Scope[]): string {
  const device = createDevice(db, { name: `test-${randomUUID()}`, kind: "cli" });
  return createToken(db, device.id, scopes).token;
}

function req(path: string, init: RequestInit = {}, token = adminToken) {
  return app.request(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...init.headers,
    },
  });
}

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-document-items-${randomUUID()}.db`);
  indexDbPath = join(tmpdir(), `omnesis-document-items-index-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  indexDb = createIndexDatabase(indexDbPath);
  adminToken = mintToken([SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL]);
  readToken = mintToken([SCOPE_READ]);
  app = createServer(db, dbPath, { indexDb });
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  indexDb.close();
  cleanupDb(dbPath);
  cleanupDb(indexDbPath);
});

interface Message {
  id: string;
  time: string;
  name: string;
  words: string;
  transcribed?: true;
  facts?: Partial<DocumentItemFacts>;
}

interface WireDocument {
  providerId: string;
  sourceId: string;
  externalId: string;
  title: string;
  content: string;
  contentHash: string;
  metadata: Record<string, unknown>;
  sourceCreatedAt: string;
  sourceUpdatedAt: string;
  items?: unknown;
  continuation?: unknown;
}

function plain(
  externalId: string,
  content: string,
  extra: Partial<WireDocument> = {},
): WireDocument {
  return {
    providerId: PROVIDER,
    sourceId: SOURCE,
    externalId,
    title: `Title of ${externalId}`,
    content,
    contentHash: `hash:${externalId}:${content.length}:${content.slice(0, 40)}`,
    metadata: { documentType: "chat" },
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...extra,
  };
}

/** A day of a chat rendered the way a chat source renders one, with its items. */
function day(externalId: string, messages: readonly Message[], withItems = true): WireDocument {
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
  return plain(externalId, content, withItems ? { items } : {});
}

async function push(documents: readonly WireDocument[]) {
  const res = await req("/documents", { method: "POST", body: JSON.stringify({ documents }) });
  expect(res.status).toBe(200);
  return res;
}

async function page(body: Record<string, unknown>) {
  return req("/documents/with-cursor", {
    method: "POST",
    body: JSON.stringify({
      providerId: PROVIDER,
      sourceId: SOURCE,
      hasMore: false,
      cursor: { position: 1 },
      ...body,
    }),
  });
}

function idOf(externalId: string): string | undefined {
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalId)?.id;
}

function count(table: string): number {
  return db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
}

interface ServedItem {
  id: string;
  at: string;
  start: number;
  end: number;
  textStart?: number;
  textEnd?: number;
  flags: string[];
  author?: Record<string, unknown>;
  parent?: Record<string, unknown>;
}

interface ServedDocument {
  id: string;
  content: string;
  items?: ServedItem[];
  continuation?: { part: number; parts: number; documents: { id: string; part: number }[] };
  [key: string]: unknown;
}

async function read(externalId: string, token = readToken): Promise<ServedDocument> {
  const res = await req(`/documents/${idOf(externalId)}`, {}, token);
  expect(res.status).toBe(200);
  return (await res.json()) as ServedDocument;
}

function addPerson(
  id: string,
  name: string,
  extra: { self?: boolean; mergedInto?: string; firstSeen?: string } = {},
) {
  db.prepare(
    `INSERT INTO people (id, canonical_name, merged_into, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, ?, 'fixture', ?, ?, 'T', 'T', 'T')`,
  ).run(id, name, extra.mergedInto ?? null, extra.self ? 1 : 0, extra.firstSeen ?? "2026-01-01");
}

function addAlias(personId: string, type: "email" | "phone" | "lid", alias: string) {
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, source_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'T')`,
  ).run(randomUUID(), personId, alias, type, SOURCE);
}

const MAYA = "Maya Reeves";
const JAMIE = "Jamie Lopez";

const THREE: Message[] = [
  { id: "m1", time: "08:16", name: MAYA, words: "On my way" },
  { id: "m2", time: "08:17", name: JAMIE, words: "See you there 👋" },
  { id: "m3", time: "08:30", name: MAYA, words: "Parked 🚗" },
];

describe("declaring items on ingest", () => {
  test("a collector page with items stores them", async () => {
    const doc = day("team/2026-03-02", THREE);
    const res = await page({ documents: [doc] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ingested: 1 });
    expect(count("document_items")).toBe(3);
    expect(count("document_item_layouts")).toBe(1);
    const served = await read("team/2026-03-02");
    expect(served.content).toBe(doc.content);
    expect(served.items!.map((item) => served.content.slice(item.textStart, item.textEnd))).toEqual(
      ["On my way", "See you there 👋", "Parked 🚗"],
    );
  });

  test("a page from a collector that predates items is stored exactly as it always was", async () => {
    const legacy = day("team/2026-03-02", THREE, false);
    expect(Object.keys(legacy)).not.toContain("items");
    expect(Object.keys(legacy)).not.toContain("continuation");
    const prepare = vi.spyOn(db, "prepare");
    const res = await page({ documents: [legacy] });
    const statements = prepare.mock.calls.map((call) => String(call[0]));
    prepare.mockRestore();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ingested: 1, reconciledDeleted: 0, tombstonedDeleted: 0 });

    // A page of new documents that names no items neither reads nor writes
    // anything about them. The one statement it adds asks whether the source
    // has ever stored a split document.
    expect(statements.some((sql) => /document_items|document_item_layouts/.test(sql))).toBe(false);
    const continuations = statements.filter((sql) => sql.includes("document_continuations"));
    expect(continuations).toHaveLength(1);
    expect(continuations[0]!.trimStart().startsWith("SELECT")).toBe(true);
    expect(body).not.toHaveProperty("stalePartsDeleted");
    expect(count("document_items")).toBe(0);
    expect(count("document_item_layouts")).toBe(0);
    expect(count("document_continuations")).toBe(0);

    expect(
      db
        .prepare(
          `SELECT provider_id, source_id, external_id, title, content, content_hash,
                  source_created_at, source_updated_at FROM documents`,
        )
        .all(),
    ).toEqual([
      {
        provider_id: PROVIDER,
        source_id: SOURCE,
        external_id: "team/2026-03-02",
        title: legacy.title,
        content: legacy.content,
        content_hash: legacy.contentHash,
        source_created_at: legacy.sourceCreatedAt,
        source_updated_at: legacy.sourceUpdatedAt,
      },
    ]);

    // The page answers with the same fields whether or not its documents declare items.
    const withItems = await page({
      documents: [day("team/2026-03-03", THREE)],
      cursor: { position: 2 },
    });
    expect(Object.keys((await withItems.json()) as object).sort()).toEqual(
      Object.keys(body).sort(),
    );

    const served = await read("team/2026-03-02");
    expect(served).not.toHaveProperty("items");
    expect(served).not.toHaveProperty("continuation");
  });

  test("a legacy re-send keeps the stored items while the body is unchanged", async () => {
    await page({ documents: [day("team/2026-03-02", THREE)] });
    const res = await page({
      documents: [day("team/2026-03-02", THREE, false)],
      cursor: { position: 2 },
    });
    expect(res.status).toBe(200);
    expect((await read("team/2026-03-02")).items).toHaveLength(3);
  });

  test("a page whose declaration does not describe the body still stores the document", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = day("team/2026-03-02", THREE);
    const res = await page({
      documents: [{ ...doc, items: { version: 1, items: [{ id: "m1", start: 0, end: 10_000 }] } }],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ingested: 1 });
    const served = await read("team/2026-03-02");
    expect(served.content).toBe(doc.content);
    expect(served).not.toHaveProperty("items");
  });

  describe("a split document", () => {
    const BASE = "team/2026-03-02";
    const WHOLE = { of: BASE, part: 1, parts: 1 };
    const parts = (total: number, label: string, base = BASE) =>
      Array.from({ length: total }, (_, index) =>
        plain(continuationExternalId(base, index + 1), `${label} part ${index + 1}`, {
          continuation: { of: base, part: index + 1, parts: total },
        }),
      );
    const partIds = (numbers: readonly number[], base = BASE) =>
      numbers.map((part) => idOf(continuationExternalId(base, part))!);
    const storedExternalIds = () =>
      db
        .prepare<[], string>("SELECT external_id FROM documents ORDER BY external_id")
        .pluck()
        .all();
    const deletedDocumentIds = () =>
      db
        .prepare<[], string>("SELECT document_id FROM document_deletions ORDER BY seq")
        .pluck()
        .all()
        .sort();

    /** Index a stored document the way the indexer would, as `chunks` chunks. */
    function indexChunks(documentId: string, chunks = 2): void {
      upsertChunks(
        indexDb,
        Array.from({ length: chunks }, (_, index) => ({
          id: `${documentId}-chunk-${index}`,
          documentId,
          chunkIndex: index,
          content: `chunk ${index}`,
          embedding: new Float32Array(EMBEDDING_DIM).fill(0.01),
          sourceId: SOURCE,
          documentType: "chat" as const,
          title: "Team chat",
          sourceCreatedAt: "2026-03-02T08:00:00.000Z",
        })),
      );
    }
    const chunkCount = (documentId: string) =>
      indexDb
        .prepare<[string], { n: number }>("SELECT COUNT(*) AS n FROM chunks WHERE document_id = ?")
        .get(documentId)!.n;

    test("a sync page removes the stale parts as deletions, counted apart from its tombstones", async () => {
      const first = await page({ documents: parts(4, "long day") });
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as Record<string, unknown>;
      expect(firstBody).toMatchObject({ ingested: 4, tombstonedDeleted: 0 });
      expect(firstBody).not.toHaveProperty("stalePartsDeleted");
      const staleIds = partIds([3, 4]);
      const keptIds = partIds([1, 2]);
      for (const id of [...keptIds, ...staleIds]) indexChunks(id);
      expect((await read(BASE)).continuation).toEqual({
        part: 1,
        parts: 4,
        documents: [...keptIds, ...staleIds].map((id, index) => ({ id, part: index + 1 })),
      });

      const second = await page({ documents: parts(2, "shorter day"), cursor: { position: 2 } });
      expect(second.status).toBe(200);
      // The page named no deletion, so its tombstone and reconcile counters
      // stay at zero; the index rows cleaned for the stale parts are counted.
      expect(await second.json()).toEqual({
        ingested: 2,
        reconciledDeleted: 0,
        tombstonedDeleted: 0,
        stalePartsDeleted: 2,
        indexCleanedRows: 4,
      });

      expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
      expect(deletedDocumentIds()).toEqual([...staleIds].sort());
      expect(count("document_continuations")).toBe(2);
      for (const id of staleIds) {
        expect((await req(`/documents/${id}`)).status).toBe(404);
        expect(chunkCount(id)).toBe(0);
      }
      for (const id of keptIds) expect(chunkCount(id)).toBe(2);
      // Both halves of the queued cleanup were finished by the request.
      expect(count("snapshot_absence_cascade_outbox")).toBe(0);
      // A stale part is not a deletion the source asserted: nothing stops a
      // later, larger whole from storing the same names again.
      expect(count("removed_documents")).toBe(0);
      expect(count("document_absences")).toBe(0);
      expect((await read(`${BASE}#part-2`)).continuation).toEqual({
        part: 2,
        parts: 2,
        documents: keptIds.map((id, index) => ({ id, part: index + 1 })),
      });

      // Back to one document declared whole: the remaining later part goes
      // the same way, and the first part stops being a part.
      const third = await page({
        documents: [plain(BASE, "a quiet day after all", { continuation: WHOLE })],
        cursor: { position: 3 },
      });
      expect(await third.json()).toMatchObject({
        ingested: 1,
        tombstonedDeleted: 0,
        stalePartsDeleted: 1,
        indexCleanedRows: 2,
      });
      expect(count("documents")).toBe(1);
      expect(count("document_continuations")).toBe(0);
      expect(await read(BASE)).not.toHaveProperty("continuation");

      // And it can grow again into the names that were removed.
      const fourth = await page({ documents: parts(3, "busy again"), cursor: { position: 4 } });
      const fourthBody = (await fourth.json()) as Record<string, unknown>;
      expect(fourthBody).toMatchObject({ ingested: 3, tombstonedDeleted: 0 });
      expect(fourthBody).not.toHaveProperty("stalePartsDeleted");
      expect((await read(BASE)).continuation).toMatchObject({ part: 1, parts: 3 });
    });

    test("a page's own tombstones and its stale parts are counted separately", async () => {
      await page({ documents: [...parts(3, "long day"), plain("note", "a note")] });
      const noteId = idOf("note")!;
      const staleId = partIds([3])[0]!;
      indexChunks(noteId, 1);
      indexChunks(staleId, 3);
      const res = await page({
        documents: parts(2, "shorter day"),
        deletedExternalIds: ["note"],
        cursor: { position: 2 },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        ingested: 2,
        tombstonedDeleted: 1,
        stalePartsDeleted: 1,
        indexCleanedRows: 4,
      });
      expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
      expect(deletedDocumentIds()).toEqual([noteId, staleId].sort());
      expect(count("snapshot_absence_cascade_outbox")).toBe(0);
    });

    test("a page that names a stale part as deleted itself removes it once, as a tombstone", async () => {
      await page({ documents: parts(3, "long day") });
      const res = await page({
        documents: parts(2, "shorter day"),
        deletedExternalIds: [`${BASE}#part-3`],
        cursor: { position: 2 },
      });
      const body = (await res.json()) as Record<string, unknown>;
      // The documents are stored first, so the stale part is already gone
      // when the tombstone is applied; either way it is deleted exactly once.
      expect(
        (body.tombstonedDeleted as number) + ((body.stalePartsDeleted as number | undefined) ?? 0),
      ).toBe(1);
      expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
      expect(deletedDocumentIds()).toHaveLength(1);
    });

    test("an unchanged page removes nothing, and neither does one that grows the whole", async () => {
      await page({ documents: parts(3, "long day") });
      for (const [position, documents] of [
        [2, parts(3, "long day")],
        [3, parts(5, "longer day")],
        [4, parts(5, "longer day").slice(1, 2)],
      ] as const) {
        const res = await page({ documents, cursor: { position } });
        expect(await res.json()).not.toHaveProperty("stalePartsDeleted");
      }
      expect(count("documents")).toBe(5);
      expect(count("document_deletions")).toBe(0);
    });

    test("a rejected page removes nothing", async () => {
      await page({ documents: parts(4, "long day") });
      const res = await page({
        documents: parts(2, "shorter day"),
        wipeEpoch: 99,
        cursor: { position: 2 },
      });
      expect(await res.json()).toMatchObject({ rejected: true, ingested: 0 });
      expect(count("documents")).toBe(4);
      expect(count("document_deletions")).toBe(0);
      expect(count("snapshot_absence_cascade_outbox")).toBe(0);
    });

    test("a push removes the stale parts of a document it shrinks", async () => {
      await push(parts(4, "long day"));
      const staleIds = partIds([3, 4]);
      const keptIds = partIds([1, 2]);
      for (const id of [...keptIds, ...staleIds]) indexChunks(id);

      const res = await push(parts(2, "shorter day"));
      expect(await res.json()).toEqual({ ingested: 2, stalePartsDeleted: 2 });
      expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
      expect(deletedDocumentIds()).toEqual([...staleIds].sort());
      for (const id of staleIds) expect(chunkCount(id)).toBe(0);
      for (const id of keptIds) expect(chunkCount(id)).toBe(2);
      expect(count("snapshot_absence_cascade_outbox")).toBe(0);
      expect((await read(BASE)).continuation).toMatchObject({ part: 1, parts: 2 });
    });

    test("a push of the whole day as one document removes every later part", async () => {
      await push([...parts(3, "long day"), ...parts(2, "another day", "team/2026-03-03")]);
      const staleIds = partIds([2, 3]);
      for (const id of staleIds) indexChunks(id, 1);
      const res = await push([plain(BASE, "the whole day in one body", { continuation: WHOLE })]);
      expect(await res.json()).toEqual({ ingested: 1, stalePartsDeleted: 2 });
      expect(storedExternalIds()).toEqual([BASE, "team/2026-03-03", "team/2026-03-03#part-2"]);
      for (const id of staleIds) expect(chunkCount(id)).toBe(0);
      expect(await read(BASE)).not.toHaveProperty("continuation");
      expect((await read("team/2026-03-03")).continuation).toMatchObject({ part: 1, parts: 2 });

      // Pushing the same whole again removes nothing more.
      const again = await push([plain(BASE, "the whole day in one body", { continuation: WHOLE })]);
      expect(await again.json()).toEqual({ ingested: 1 });
    });

    test("a push of one document declaring no continuation removes no part", async () => {
      await push(parts(3, "long day"));
      const res = await push([plain(BASE, "a day cut short by a producer that cannot split")]);
      expect(await res.json()).toEqual({ ingested: 1 });
      expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`, `${BASE}#part-3`]);
      expect((await read(BASE)).continuation).toMatchObject({ part: 1, parts: 3 });
    });

    test("a sync page naming the document deletes every part, counted and cleaned", async () => {
      await page({ documents: [...parts(3, "long day"), plain("note", "a note")] });
      const ids = partIds([1, 2, 3]);
      for (const id of ids) indexChunks(id);
      const res = await page({ deletedExternalIds: [BASE], cursor: { position: 2 } });
      expect(await res.json()).toEqual({
        ingested: 0,
        reconciledDeleted: 0,
        tombstonedDeleted: 3,
        indexCleanedRows: 6,
      });
      expect(storedExternalIds()).toEqual(["note"]);
      expect(deletedDocumentIds()).toEqual([...ids].sort());
      for (const id of ids) expect(chunkCount(id)).toBe(0);
      expect(count("document_continuations")).toBe(0);
    });

    test("a sync page naming only a later part deletes the whole document", async () => {
      await page({ documents: [...parts(3, "long day"), plain("note", "a note")] });
      const res = await page({
        deletedExternalIds: [`${BASE}#part-2`],
        cursor: { position: 2 },
      });
      expect(await res.json()).toMatchObject({ tombstonedDeleted: 3 });
      expect(storedExternalIds()).toEqual(["note"]);
    });

    test("the owner's delete of any part deletes the document for good", async () => {
      await push([...parts(3, "long day"), ...parts(2, "another day", "team/2026-03-03")]);
      const ids = partIds([1, 2, 3]);
      for (const id of ids) indexChunks(id);

      const removed = await req(`/documents/${ids[1]}`, { method: "DELETE" });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ deleted: 3 });
      expect(storedExternalIds()).toEqual(["team/2026-03-03", "team/2026-03-03#part-2"]);
      for (const id of ids) {
        expect(chunkCount(id)).toBe(0);
        expect((await req(`/documents/${id}`)).status).toBe(404);
      }

      // The source sends the day again, now longer: every part is refused,
      // and none is stored as a document on its own.
      const again = await push(parts(4, "long day"));
      expect(await again.json()).toEqual({
        ingested: 0,
        suppressed: [BASE, `${BASE}#part-2`, `${BASE}#part-3`, `${BASE}#part-4`],
      });
      const viaPage = await page({ documents: parts(4, "long day").slice(1) });
      expect(viaPage.status).toBe(200);
      expect(storedExternalIds()).toEqual(["team/2026-03-03", "team/2026-03-03#part-2"]);
    });

    test("the owner's delete of this copy only lets the whole document return", async () => {
      await push(parts(3, "long day"));
      const last = partIds([3])[0]!;
      const removed = await req(`/documents/${last}?tombstone=0`, { method: "DELETE" });
      expect(await removed.json()).toEqual({ deleted: 3 });
      expect(count("documents")).toBe(0);
      expect(count("removed_documents")).toBe(0);

      const again = await push(parts(3, "long day"));
      expect(await again.json()).toEqual({ ingested: 3 });
      expect((await read(BASE)).continuation).toMatchObject({ part: 1, parts: 3 });
    });

    test("a whole pushed declared whole removes later parts left under its id", async () => {
      await push(parts(3, "long day"));
      // Only the first part's row is gone; its later parts are still stored.
      db.prepare("DELETE FROM documents WHERE external_id = ?").run(BASE);
      const res = await push([plain(BASE, "the whole day in one body", { continuation: WHOLE })]);
      expect(await res.json()).toEqual({ ingested: 1, stalePartsDeleted: 2 });
      expect(storedExternalIds()).toEqual([BASE]);
    });
  });

  test("an item whose words are a transcript is served as one, whatever its source", async () => {
    await push([day("team/2026-03-02", THREE)]);
    const typed = await read("team/2026-03-02");
    for (const item of typed.items!) expect(item).not.toHaveProperty("transcribed");

    // The same body declared again, as a source does once it marks transcripts.
    await push([
      day("team/2026-03-02", [THREE[0]!, { ...THREE[1]!, transcribed: true }, THREE[2]!]),
    ]);
    const marked = await read("team/2026-03-02");
    expect(marked.content).toBe(typed.content);
    expect(marked.items).toEqual(
      typed.items!.map((item) => (item.id === "m2" ? { ...item, transcribed: true } : item)),
    );
  });

  test("a push source's documents declare items too", async () => {
    const doc = day("team/2026-03-02", THREE);
    const res = await push([doc]);
    expect(await res.json()).toMatchObject({ ingested: 1 });
    expect(count("document_items")).toBe(3);
    const served = await read("team/2026-03-02");
    expect(served.items!.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);

    // An edit pushed later replaces the layout and the one changed row.
    await push([
      day("team/2026-03-02", [
        THREE[0]!,
        { ...THREE[1]!, words: "See you at the gate", facts: { flags: ["edited"] } },
        THREE[2]!,
      ]),
    ]);
    const edited = await read("team/2026-03-02");
    expect(edited.items![1]).toMatchObject({ id: "m2", flags: ["edited"] });
    expect(edited.content.slice(edited.items![1]!.textStart, edited.items![1]!.textEnd)).toBe(
      "See you at the gate",
    );
  });

  test("deleting a document and pushing it again serves the new declaration", async () => {
    await push([day("team/2026-03-02", THREE)]);
    const before = idOf("team/2026-03-02")!;
    const removed = await req(`/documents/${before}?tombstone=0`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(count("document_items")).toBe(0);
    expect(count("document_item_layouts")).toBe(0);
    await push([day("team/2026-03-02", [THREE[0]!])]);
    expect(idOf("team/2026-03-02")).not.toBe(before);
    expect((await read("team/2026-03-02")).items!.map((item) => item.id)).toEqual(["m1"]);

    // Deleted for good, the same document is refused and nothing is stored for it.
    const forGood = await req(`/documents/${idOf("team/2026-03-02")}`, { method: "DELETE" });
    expect(forGood.status).toBe(200);
    await push([day("team/2026-03-02", THREE)]);
    expect(idOf("team/2026-03-02")).toBeUndefined();
    expect(count("document_items")).toBe(0);
  });
});

describe("GET /documents/:id", () => {
  test("a document without items answers with exactly the fields it always had", async () => {
    await push([plain("note-1", "A plain note about the Q4 budget review.")]);
    const served = await read("note-1");
    expect(Object.keys(served).sort()).toEqual(
      [
        "content",
        "content_hash",
        "device_name",
        "external_id",
        "id",
        "ingested_at",
        "internal",
        "metadata",
        "provider_id",
        "source_created_at",
        "source_id",
        "source_updated_at",
        "stream_id",
        "title",
        "updated_at",
      ].sort(),
    );
    // And by id prefix, the other way the route finds a document.
    const byPrefix = await req(`/documents/${served.id.slice(0, 13)}`, {}, readToken);
    expect(Object.keys((await byPrefix.json()) as object).sort()).toEqual(
      Object.keys(served).sort(),
    );
  });

  test("items add one field and leave the others as they were", async () => {
    await push([day("team/2026-03-01", THREE, false), day("team/2026-03-02", THREE)]);
    const without = await read("team/2026-03-01");
    const withItems = await read("team/2026-03-02");
    expect(Object.keys(withItems).sort()).toEqual([...Object.keys(without), "items"].sort());
    const byPrefix = await req(`/documents/${withItems.id.slice(0, 13)}`, {}, readToken);
    expect(((await byPrefix.json()) as ServedDocument).items).toEqual(withItems.items);
  });

  test("serves each item's range, time and flags against the served content", async () => {
    await push([
      day("team/2026-03-02", [
        { id: "m1", time: "08:16", name: "山田太郎", words: "了解しました。明日また 🙇" },
        {
          id: "m2",
          time: "08:17",
          name: "דנה",
          words: "שלום, מה שלומך?",
          facts: { flags: ["edited", "mentionsSelf"], parent: { id: "m1" } },
        },
      ]),
    ]);
    // A system line has no author and no words.
    const out = new ItemizedText();
    out.item({ id: "sys", at: "2026-03-03T07:00:00.000Z", flags: ["system"] }, (w) =>
      w.append("_Jamie joined_"),
    );
    const system = out.finish();
    await push([plain("team/2026-03-03", system.content, { items: system.items })]);

    const served = await read("team/2026-03-02");
    expect(served.items).toEqual([
      {
        id: "m1",
        at: "2026-03-02T08:16:00.000Z",
        start: 13,
        end: served.items![0]!.end,
        textStart: served.items![0]!.textStart,
        textEnd: served.items![0]!.textEnd,
        flags: [],
        author: { name: "山田太郎" },
      },
      {
        id: "m2",
        at: "2026-03-02T08:17:00.000Z",
        start: served.items![1]!.start,
        end: served.content.length,
        textStart: served.items![1]!.textStart,
        textEnd: served.content.length,
        flags: ["mentionsSelf", "edited"],
        author: { name: "דנה" },
        parent: { id: "m1", at: "2026-03-02T08:16:00.000Z", authorName: "山田太郎" },
      },
    ]);
    expect(served.content.slice(served.items![0]!.start, served.items![0]!.end)).toBe(
      "**08:16** 山田太郎: 了解しました。明日また 🙇",
    );
    expect(served.content.slice(served.items![0]!.textStart, served.items![0]!.textEnd)).toBe(
      "了解しました。明日また 🙇",
    );
    expect(served.content.slice(served.items![1]!.textStart, served.items![1]!.textEnd)).toBe(
      "שלום, מה שלומך?",
    );
    expect((await read("team/2026-03-03")).items).toEqual([
      { id: "sys", at: "2026-03-03T07:00:00.000Z", start: 0, end: 14, flags: ["system"] },
    ]);
  });

  test("omits items once the body moved on without a declaration", async () => {
    await push([day("team/2026-03-02", THREE)]);
    db.prepare("UPDATE documents SET content = 'rewritten', content_hash = 'rewritten'").run();
    expect(await read("team/2026-03-02")).not.toHaveProperty("items");
  });

  test("serves an empty list for a document that declares no items", async () => {
    await push([day("team/2026-03-02", [])]);
    expect((await read("team/2026-03-02")).items).toEqual([]);
  });

  describe("authors", () => {
    const from = (
      identifiers: { kind: "email" | "phone" | "lid"; value: string }[],
      name = MAYA,
    ) => ({
      author: { name, identifiers },
    });

    async function authorsOf(messages: Message[]) {
      await push([day("team/2026-03-02", messages)]);
      return (await read("team/2026-03-02")).items!.map((item) => item.author);
    }

    test("resolve through an identifier's alias to the person and their name", async () => {
      addPerson("person-maya", "Maya R. Reeves");
      addAlias("person-maya", "email", "maya@example.com");
      addAlias("person-maya", "phone", "+15550100101");
      addPerson("person-jamie", "Jamie Lopez");
      addAlias("person-jamie", "lid", "whatsapp:900100");
      expect(
        await authorsOf([
          { ...THREE[0]!, facts: from([{ kind: "email", value: "Maya@Example.com" }]) },
          { ...THREE[1]!, facts: from([{ kind: "lid", value: "900100" }], JAMIE) },
          { ...THREE[2]!, facts: from([{ kind: "phone", value: "+15550100101" }]) },
        ]),
      ).toEqual([
        { name: MAYA, personId: "person-maya", personName: "Maya R. Reeves" },
        { name: JAMIE, personId: "person-jamie", personName: "Jamie Lopez" },
        { name: MAYA, personId: "person-maya", personName: "Maya R. Reeves" },
      ]);
    });

    test("follow merges to the surviving person", async () => {
      addPerson("person-final", "Maya Reeves");
      addPerson("person-middle", "M. Reeves", { mergedInto: "person-final" });
      addPerson("person-old", "maya@example.com", { mergedInto: "person-middle" });
      addAlias("person-old", "email", "maya@example.com");
      expect(
        await authorsOf([
          { ...THREE[0]!, facts: from([{ kind: "email", value: "maya@example.com" }], "maya") },
        ]),
      ).toEqual([{ name: "maya", personId: "person-final", personName: "Maya Reeves" }]);
    });

    test("leave the person out when no identifier resolves, and for a name alone", async () => {
      addPerson("person-maya", MAYA);
      addAlias("person-maya", "email", "maya@example.com");
      expect(
        await authorsOf([
          { ...THREE[0]!, facts: from([{ kind: "email", value: "stranger@example.org" }]) },
          { ...THREE[1]!, facts: { author: { name: MAYA } } },
          {
            ...THREE[2]!,
            facts: { author: { identifiers: [{ kind: "phone", value: "+15550100199" }] } },
          },
        ]),
      ).toEqual([{ name: MAYA }, { name: MAYA }, undefined]);
    });

    test("resolve the owner's own items to the self person, whatever identifiers they carry", async () => {
      addPerson("person-self", "Sarah Mendez", { self: true });
      addPerson("person-maya", MAYA);
      addAlias("person-maya", "email", "maya@example.com");
      expect(
        await authorsOf([
          {
            ...THREE[0]!,
            facts: {
              author: {
                name: "You",
                isSelf: true,
                identifiers: [{ kind: "email", value: "maya@example.com" }],
              },
              flags: ["fromSelf"],
            },
          },
        ]),
      ).toEqual([
        { name: "You", personId: "person-self", personName: "Sarah Mendez", isSelf: true },
      ]);
    });

    test("say an item is the owner's even before a self person exists", async () => {
      expect(
        await authorsOf([{ ...THREE[0]!, facts: { author: { name: "You", isSelf: true } } }]),
      ).toEqual([{ name: "You", isSelf: true }]);
    });

    test("never resolve an agent to a person", async () => {
      addPerson("person-maya", MAYA);
      addAlias("person-maya", "email", "maya@example.com");
      expect(
        await authorsOf([
          {
            ...THREE[0]!,
            facts: {
              author: {
                name: "Build bot",
                kind: "agent",
                identifiers: [{ kind: "email", value: "maya@example.com" }],
              },
              flags: ["automated"],
            },
          },
        ]),
      ).toEqual([{ name: "Build bot", kind: "agent" }]);
    });

    test("link identifiers that name several people to the earliest-seen one", async () => {
      addPerson("person-late", "Later Person", { firstSeen: "2026-02-01" });
      addPerson("person-early", "Earlier Person", { firstSeen: "2025-06-01" });
      addAlias("person-late", "email", "shared@example.com");
      addAlias("person-early", "phone", "+15550100150");
      expect(
        await authorsOf([
          {
            ...THREE[0]!,
            facts: from([
              { kind: "email", value: "shared@example.com" },
              { kind: "phone", value: "+15550100150" },
            ]),
          },
        ]),
      ).toEqual([{ name: MAYA, personId: "person-early", personName: "Earlier Person" }]);
    });

    test("do not resolve through an address known to be shared", async () => {
      addPerson("person-team", "Cloud Team");
      addAlias("person-team", "email", "no-reply@example.com");
      db.prepare(
        "INSERT INTO non_identifying_emails (email, reason, detected_at) VALUES ('no-reply@example.com', 'shared', 'T')",
      ).run();
      expect(
        await authorsOf([
          { ...THREE[0]!, facts: from([{ kind: "email", value: "no-reply@example.com" }]) },
        ]),
      ).toEqual([{ name: MAYA }]);
    });

    test("ignore an alias whose person no longer exists", async () => {
      addPerson("person-ghost", "Ghost", { mergedInto: "person-missing" });
      addAlias("person-ghost", "email", "ghost@example.com");
      expect(
        await authorsOf([
          { ...THREE[0]!, facts: from([{ kind: "email", value: "ghost@example.com" }]) },
        ]),
      ).toEqual([{ name: MAYA }]);
    });
  });

  describe("parents", () => {
    const reply = (id: string, parent: { id: string; externalId?: string }): Message => ({
      id,
      time: "09:00",
      name: JAMIE,
      words: `Reply ${id}`,
      facts: { parent },
    });

    test("resolve a reply to the document that holds what it answers", async () => {
      await push([
        day("team/2026-03-01", [
          { id: "old-1", time: "21:40", name: MAYA, words: "Dinner on Friday?" },
        ]),
        day("team/2026-03-02", [
          reply("r1", { id: "old-1", externalId: "team/2026-03-01" }),
          reply("r2", { id: "r1" }),
          reply("r3", { id: "r1", externalId: "team/2026-03-02" }),
          reply("r4", { id: "not-stored", externalId: "team/2026-03-01" }),
          reply("r5", { id: "gone-from-this-day" }),
        ]),
      ]);
      const parents = (await read("team/2026-03-02")).items!.map((item) => item.parent);
      expect(parents).toEqual([
        {
          id: "old-1",
          documentId: idOf("team/2026-03-01"),
          title: "Title of team/2026-03-01",
          at: "2026-03-02T21:40:00.000Z",
          authorName: MAYA,
        },
        { id: "r1", at: "2026-03-02T09:00:00.000Z", authorName: JAMIE },
        { id: "r1", at: "2026-03-02T09:00:00.000Z", authorName: JAMIE },
        {
          id: "not-stored",
          documentId: idOf("team/2026-03-01"),
          title: "Title of team/2026-03-01",
        },
        { id: "gone-from-this-day" },
      ]);
    });

    test("say only that an item is a reply when the other document does not exist", async () => {
      await push([
        day("team/2026-03-02", [reply("r1", { id: "old-1", externalId: "team/2026-02-27" })]),
      ]);
      expect((await read("team/2026-03-02")).items![0]!.parent).toEqual({ id: "old-1" });
    });

    test("say only that an item is a reply when the other document is not readable", async () => {
      await push([
        day("team/2026-03-01", [
          { id: "old-1", time: "21:40", name: MAYA, words: "Dinner on Friday?" },
        ]),
        day("team/2026-03-02", [reply("r1", { id: "old-1", externalId: "team/2026-03-01" })]),
      ]);
      const parentId = idOf("team/2026-03-01")!;
      expect((await read("team/2026-03-02")).items![0]!.parent).toMatchObject({
        documentId: parentId,
      });
      // The fence `GET /documents/:id` itself applies: the parent now answers 404.
      db.prepare(
        "INSERT OR REPLACE INTO knowledge_source_revisions (document_id, content_hash, deleted, updated_at) VALUES (?, 'h', 1, 0)",
      ).run(parentId);
      expect((await req(`/documents/${parentId}`)).status).toBe(404);
      const served = await read("team/2026-03-02");
      expect(served.items![0]!.parent).toEqual({ id: "old-1" });
      expect(JSON.stringify(served.items)).not.toContain(parentId);
      expect(JSON.stringify(served.items)).not.toContain("Title of team/2026-03-01");
    });

    test("do not resolve a parent into another source or another stream", async () => {
      await push([
        {
          ...day("team/2026-03-01", [
            { id: "old-1", time: "21:40", name: MAYA, words: "Elsewhere" },
          ]),
          providerId: "fixture-notes",
          sourceId: "fixture-notes",
        },
        day("team/2026-03-02", [reply("r1", { id: "old-1", externalId: "team/2026-03-01" })]),
      ]);
      expect((await read("team/2026-03-02")).items![0]!.parent).toEqual({ id: "old-1" });
      db.prepare(
        "UPDATE documents SET source_id = ?, provider_id = ?, stream_id = 'phone-2' WHERE external_id = 'team/2026-03-01'",
      ).run(SOURCE, PROVIDER);
      expect((await read("team/2026-03-02")).items![0]!.parent).toEqual({ id: "old-1" });
    });
  });

  describe("parents in a document split into parts", () => {
    const reply = (id: string, parent: { id: string; externalId?: string }): Message => ({
      id,
      time: "09:00",
      name: JAMIE,
      words: `Reply ${id}`,
      facts: { parent },
    });
    /** One part of a split day, with its own items. */
    const part = (base: string, number: number, total: number, messages: readonly Message[]) => ({
      ...day(continuationExternalId(base, number), messages),
      continuation: { of: base, part: number, parts: total },
    });
    const said = (id: string, name: string, time = "21:40"): Message => ({
      id,
      time,
      name,
      words: `Said ${id}`,
    });
    const YESTERDAY = "team/2026-03-01";
    const TODAY = "team/2026-03-02";

    test("find the item in whichever part of the named document holds it", async () => {
      await push([
        part(YESTERDAY, 1, 3, [said("y-1", MAYA)]),
        part(YESTERDAY, 2, 3, [said("y-2", JAMIE, "22:10")]),
        part(YESTERDAY, 3, 3, [said("y-3", MAYA, "23:05")]),
        day(TODAY, [
          reply("r1", { id: "y-1", externalId: YESTERDAY }),
          reply("r2", { id: "y-2", externalId: YESTERDAY }),
          reply("r3", { id: "y-3", externalId: YESTERDAY }),
          reply("r4", { id: "y-missing", externalId: YESTERDAY }),
        ]),
      ]);
      const partId = (number: number) => idOf(continuationExternalId(YESTERDAY, number))!;
      expect((await read(TODAY)).items!.map((item) => item.parent)).toEqual([
        {
          id: "y-1",
          documentId: partId(1),
          title: `Title of ${YESTERDAY}`,
          at: "2026-03-02T21:40:00.000Z",
          authorName: MAYA,
        },
        {
          id: "y-2",
          documentId: partId(2),
          title: `Title of ${YESTERDAY}#part-2`,
          at: "2026-03-02T22:10:00.000Z",
          authorName: JAMIE,
        },
        {
          id: "y-3",
          documentId: partId(3),
          title: `Title of ${YESTERDAY}#part-3`,
          at: "2026-03-02T23:05:00.000Z",
          authorName: MAYA,
        },
        // No part stores it: the document that carries the named id stands in.
        { id: "y-missing", documentId: partId(1), title: `Title of ${YESTERDAY}` },
      ]);
    });

    test("find a parent in another part of the same split document", async () => {
      await push([
        part(TODAY, 1, 2, [said("t-1", MAYA, "08:00"), reply("t-2", { id: "t-1" })]),
        part(TODAY, 2, 2, [
          // Named the three ways a source may point back into its own day.
          reply("t-3", { id: "t-1" }),
          reply("t-4", { id: "t-1", externalId: TODAY }),
          reply("t-5", { id: "t-2", externalId: `${TODAY}#part-2` }),
          reply("t-6", { id: "t-3" }),
          reply("t-7", { id: "nowhere" }),
        ]),
      ]);
      const first = idOf(TODAY)!;
      const crossPart = {
        documentId: first,
        title: `Title of ${TODAY}`,
      };
      expect((await read(`${TODAY}#part-2`)).items!.map((item) => item.parent)).toEqual([
        { id: "t-1", ...crossPart, at: "2026-03-02T08:00:00.000Z", authorName: MAYA },
        { id: "t-1", ...crossPart, at: "2026-03-02T08:00:00.000Z", authorName: MAYA },
        { id: "t-2", ...crossPart, at: "2026-03-02T09:00:00.000Z", authorName: JAMIE },
        // In this very part: no document is named.
        { id: "t-3", at: "2026-03-02T09:00:00.000Z", authorName: JAMIE },
        { id: "nowhere" },
      ]);
      // The first part's own reply stays inside it.
      expect((await read(TODAY)).items![1]!.parent).toEqual({
        id: "t-1",
        at: "2026-03-02T08:00:00.000Z",
        authorName: MAYA,
      });
    });

    test("skip a part the caller may not read, and name no document when none is readable", async () => {
      await push([
        part(YESTERDAY, 1, 2, [said("y-1", MAYA)]),
        part(YESTERDAY, 2, 2, [said("y-2", JAMIE)]),
        day(TODAY, [
          reply("r1", { id: "y-1", externalId: YESTERDAY }),
          reply("r2", { id: "y-2", externalId: YESTERDAY }),
        ]),
      ]);
      const hide = (documentId: string) =>
        db
          .prepare(
            "INSERT OR REPLACE INTO knowledge_source_revisions (document_id, content_hash, deleted, updated_at) VALUES (?, 'h', 1, 0)",
          )
          .run(documentId);
      const second = idOf(`${YESTERDAY}#part-2`)!;
      hide(second);
      let parents = (await read(TODAY)).items!.map((item) => item.parent);
      expect(parents[0]).toMatchObject({ id: "y-1", documentId: idOf(YESTERDAY) });
      // Its item sits in the hidden part: the readable first part stands in,
      // and nothing of the hidden one is served.
      expect(parents[1]).toEqual({
        id: "y-2",
        documentId: idOf(YESTERDAY),
        title: `Title of ${YESTERDAY}`,
      });
      expect(JSON.stringify(parents)).not.toContain(second);

      hide(idOf(YESTERDAY)!);
      parents = (await read(TODAY)).items!.map((item) => item.parent);
      expect(parents).toEqual([{ id: "y-1" }, { id: "y-2" }]);
    });

    test("do not look in the parts of another source's or another stream's document", async () => {
      await push([
        part(YESTERDAY, 1, 2, [said("y-1", MAYA)]),
        part(YESTERDAY, 2, 2, [said("y-2", JAMIE)]),
        day(TODAY, [reply("r1", { id: "y-2", externalId: YESTERDAY })]),
      ]);
      db.prepare(
        "UPDATE documents SET stream_id = 'phone-2' WHERE external_id LIKE 'team/2026-03-01%'",
      ).run();
      db.prepare("UPDATE document_continuations SET stream_id = 'phone-2'").run();
      expect((await read(TODAY)).items![0]!.parent).toEqual({ id: "y-2" });
    });

    test("when two parts store the same item id, the earlier part answers", async () => {
      await push([
        part(YESTERDAY, 1, 2, [said("dup", MAYA, "10:00")]),
        part(YESTERDAY, 2, 2, [said("dup", JAMIE, "11:00")]),
        day(TODAY, [reply("r1", { id: "dup", externalId: YESTERDAY })]),
      ]);
      expect((await read(TODAY)).items![0]!.parent).toMatchObject({
        documentId: idOf(YESTERDAY),
        authorName: MAYA,
      });
    });
  });

  describe("what one item is called", () => {
    const publish = (sourceType: string, profile: Record<string, unknown>) =>
      db
        .prepare(
          "INSERT OR REPLACE INTO source_document_profiles (source_type, profile_json, output_revision, published_at) VALUES (?, ?, 1, 1)",
        )
        .run(sourceType, JSON.stringify(profile));

    test("is served from the source's published profile", async () => {
      publish(SOURCE, {
        documentTypes: ["chat"],
        items: { noun: "message", authored: true, threaded: true, flags: [] },
      });
      await push([day("team/2026-03-02", THREE)]);
      expect((await read("team/2026-03-02")).itemNoun).toBe("message");
    });

    test("is left out when the profile names none, or the document has no items", async () => {
      await push([day("team/2026-03-02", THREE), plain("plain", "no items here")]);
      // No profile at all.
      expect(await read("team/2026-03-02")).not.toHaveProperty("itemNoun");
      // A profile without items, and one whose noun is not a usable string.
      for (const profile of [
        { documentTypes: ["chat"] },
        { documentTypes: ["chat"], items: { noun: "" } },
        { documentTypes: ["chat"], items: { noun: 7 } },
      ]) {
        publish(SOURCE, profile);
        expect(await read("team/2026-03-02")).not.toHaveProperty("itemNoun");
      }
      publish(SOURCE, { documentTypes: ["chat"], items: { noun: "message" } });
      expect(await read("plain")).not.toHaveProperty("itemNoun");
      // Another source type's profile says nothing about this one.
      publish(SOURCE, { documentTypes: ["chat"] });
      publish("fixture-notes", { items: { noun: "note" } });
      expect(await read("team/2026-03-02")).not.toHaveProperty("itemNoun");
    });

    test("is read by source type for a source with an account", async () => {
      publish("fixture-chat", { items: { noun: "call" } });
      const doc = { ...day("team/2026-03-02", THREE), sourceId: "fixture-chat:work" };
      await push([doc]);
      expect((await read("team/2026-03-02")).itemNoun).toBe("call");
    });
  });

  test("a day of two thousand messages costs the queries a day of two hundred does", async () => {
    addPerson("person-self", "Sarah Mendez", { self: true });
    const cast = Array.from({ length: 6 }, (_, index) => {
      addPerson(`person-${index}`, `Person ${index}`);
      addAlias(`person-${index}`, "email", `person${index}@example.com`);
      return {
        name: `Person ${index}`,
        identifiers: [{ kind: "email" as const, value: `person${index}@example.com` }],
      };
    });
    const earlier = ["team/2026-02-26", "team/2026-02-27", "team/2026-02-28"];
    await push(
      earlier.map((externalId) =>
        day(
          externalId,
          Array.from({ length: 40 }, (_, index) => ({
            id: `${externalId}:${index}`,
            time: "10:00",
            name: MAYA,
            words: `Earlier ${index}`,
          })),
        ),
      ),
    );
    const messages = (total: number, prefix: string): Message[] =>
      Array.from({ length: total }, (_, index) => {
        const facts: Partial<DocumentItemFacts> =
          index % 7 === 0
            ? { author: { name: "You", isSelf: true }, flags: ["fromSelf"] }
            : { author: cast[index % cast.length]! };
        if (index % 3 === 1) {
          const target = earlier[index % earlier.length]!;
          facts.parent = { id: `${target}:${index % 40}`, externalId: target };
        } else if (index % 3 === 2) {
          facts.parent = { id: `${prefix}${index - 1}` };
        }
        return {
          id: `${prefix}${index}`,
          time: "11:00",
          name: "x",
          words: `Message ${index} 🙂`,
          facts,
        };
      });
    await push([day("small", messages(200, "s")), day("large", messages(2000, "l"))]);

    const statements = (externalId: string): number => {
      const row = db
        .prepare<[string], { id: string; content_hash: string }>(
          "SELECT id, content_hash FROM documents WHERE external_id = ?",
        )
        .get(externalId)!;
      const prepare = vi.spyOn(db, "prepare");
      const views = documentItemViews(db, {
        id: row.id,
        providerId: PROVIDER,
        sourceId: SOURCE,
        streamId: "",
        externalId,
        contentHash: row.content_hash,
      })!;
      const prepared = prepare.mock.calls.length;
      prepare.mockRestore();
      expect(views).toHaveLength(externalId === "small" ? 200 : 2000);
      return prepared;
    };
    const small = statements("small");
    const large = statements("large");
    expect(large).toBe(small);
    expect(large).toBeLessThan(60);

    const served = await read("large");
    expect(served.items).toHaveLength(2000);
    expect(served.items![1]).toMatchObject({
      author: { name: "Person 1", personId: "person-1", personName: "Person 1" },
      parent: {
        id: "team/2026-02-27:1",
        documentId: idOf("team/2026-02-27"),
        at: "2026-03-02T10:00:00.000Z",
      },
    });
    expect(served.items![7]).toMatchObject({
      author: { name: "You", personId: "person-self", isSelf: true },
      flags: ["fromSelf"],
    });
    expect(served.items![1999]!.parent).toBeDefined();
    expect(served.content.slice(served.items![1999]!.textStart, served.items![1999]!.textEnd)).toBe(
      "Message 1999 🙂",
    );
  });

  test("applies the route's own access control to a document with items", async () => {
    await push([day("team/2026-03-02", THREE)]);
    const id = idOf("team/2026-03-02")!;
    expect(
      (await req(`/documents/${id}`, { headers: { Authorization: "Bearer nope" } })).status,
    ).toBe(401);
    const writeOnly = mintToken([SCOPE_WRITE_ALL]);
    expect((await req(`/documents/${id}`, {}, writeOnly)).status).toBe(403);
    db.prepare(
      "INSERT OR REPLACE INTO knowledge_source_revisions (document_id, content_hash, deleted, updated_at) VALUES (?, 'h', 1, 0)",
    ).run(id);
    expect((await req(`/documents/${id}`, {}, readToken)).status).toBe(404);
  });

  test("is not a route an external agent's access reaches, whatever its grant shows or hides", async () => {
    await push([
      day("team/2026-03-01", [
        { id: "old-1", time: "21:40", name: MAYA, words: "Dinner on Friday?" },
      ]),
      day("team/2026-03-02", [
        {
          id: "r1",
          time: "09:00",
          name: JAMIE,
          words: "Friday works",
          facts: { parent: { id: "old-1", externalId: "team/2026-03-01" } },
        },
      ]),
    ]);
    const parentId = idOf("team/2026-03-01")!;
    const replyId = idOf("team/2026-03-02")!;
    const resource = "https://gateway.example.org/mcp";
    const agent = (sources: { mode: "all" | "allowlist" | "denylist"; sourceIds: string[] }) =>
      authorizeInteractiveAccess(db, {
        resource,
        scope: defaultAuthorizationScope(),
        selection: {
          kind: "new-principal",
          principalName: `Fictional assistant ${randomUUID()}`,
          grantName: "Direct",
          rules: [{ capability: "direct", sources }],
          credentialLabel: "Fictional client",
          expiresAt: null,
        },
      }).tokens.accessToken;

    // A grant names connected sources, so the chat and one other are connected.
    const device = createDevice(db, { name: "Fixture collector", kind: "collector" });
    const [chat, notes] = [SOURCE, "fixture-notes"].map(
      (type) =>
        createSource(db, {
          type: SourceType(type),
          accountId: AccountId("local"),
          deviceId: device.id,
          config: {},
        }).id,
    );

    // An agent granted every source, one whose grant hides the chat, and one
    // whose grant shows nothing else: the document read answers none of them,
    // so no item, author or parent is served to an agent from here.
    for (const sources of [
      { mode: "all" as const, sourceIds: [] },
      { mode: "denylist" as const, sourceIds: [chat!] },
      { mode: "allowlist" as const, sourceIds: [notes!] },
    ]) {
      const token = agent(sources);
      for (const id of [replyId, parentId]) {
        const response = await req(`/documents/${id}`, {}, token);
        expect(response.status, `${sources.mode} grant, document ${id}`).toBe(401);
        const body = await response.text();
        expect(body).not.toContain("items");
        expect(body).not.toContain(parentId);
        expect(body).not.toContain("Dinner on Friday");
      }
    }

    // A grant is about agents: the owner's own read is what it was.
    const served = await read("team/2026-03-02");
    expect(served.items![0]!.parent).toMatchObject({ id: "old-1", documentId: parentId });
  });

  test("leaves an unreadable part out of the continuation and keeps the count", async () => {
    await push(
      [1, 2, 3].map((part) =>
        plain(continuationExternalId("long", part), `part ${part}`, {
          continuation: { of: "long", part, parts: 3 },
        }),
      ),
    );
    const ids = [1, 2, 3].map((part) => idOf(continuationExternalId("long", part))!);
    db.prepare(
      "INSERT OR REPLACE INTO knowledge_source_revisions (document_id, content_hash, deleted, updated_at) VALUES (?, 'h', 1, 0)",
    ).run(ids[1]);
    expect((await read("long#part-3")).continuation).toEqual({
      part: 3,
      parts: 3,
      documents: [
        { id: ids[0], part: 1 },
        { id: ids[2], part: 3 },
      ],
    });
  });
});

describe("advertising document items", () => {
  test("/status and /health name the capability", async () => {
    const status = (await (await req("/status")).json()) as {
      capabilities: Record<string, unknown>;
    };
    expect(status.capabilities.documentItems).toEqual({ min: 1, max: 1 });
    const health = (await (await app.request("/health")).json()) as {
      capabilities: Record<string, unknown>;
    };
    expect(health.capabilities.documentItems).toEqual({ min: 1, max: 1 });
  });
});

describe("a page sent in slices", () => {
  const whole = (parts: number) =>
    Array.from({ length: parts }, (_, index) =>
      plain(continuationExternalId("report", index + 1), `report part ${index + 1}`, {
        continuation: { of: "report", part: index + 1, parts },
      }),
    );
  const storedCursor = () =>
    db
      .prepare<[string], { cursor: string }>("SELECT cursor FROM sync_state WHERE source_id = ?")
      .get(SOURCE)?.cursor;

  test("a slice without a cursor writes its parts and leaves the cursor; the last slice commits", async () => {
    expect((await page({ documents: [], cursor: { position: 1 } })).status).toBe(200);
    const [first, second, third] = whole(3);

    const slice = await page({ documents: [first, second], hasMore: true, cursor: undefined });
    expect(slice.status).toBe(200);
    expect(await slice.json()).toMatchObject({ ingested: 2 });
    expect(JSON.parse(storedCursor()!)).toEqual({ position: 1 });
    expect(idOf("report#part-2")).toBeDefined();

    const commit = await page({
      documents: [third],
      cursor: { position: 2 },
      presentExternalIds: ["report", "report#part-2", "report#part-3"],
    });
    expect(commit.status).toBe(200);
    expect(JSON.parse(storedCursor()!)).toEqual({ position: 2 });
    expect(idOf("report#part-3")).toBeDefined();
  });

  test("a slice without a cursor that also asserts the page's end is refused", async () => {
    const res = await page({
      documents: whole(2),
      hasMore: true,
      cursor: undefined,
      deletedExternalIds: ["gone"],
    });
    expect(res.status).toBe(400);
    expect(idOf("report")).toBeUndefined();
  });
});
