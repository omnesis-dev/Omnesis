// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Every route that serves data derived from one document hides that document
 * exactly when `GET /documents/:id` does. The case covered here is the window
 * after a source's removal is recorded and before the background sweep deletes
 * its rows: the documents and their sidecar rows still exist, but no read
 * route may serve them, and a surviving document may not name them.
 */
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL, type Scope } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { createServer } from "../../server.js";
import { createIndexDatabase } from "../../indexer/db.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { markSourceRemoved } from "../../data/repositories/SourceRepository.js";
import { setActiveAlgoVersion } from "../../near-dupes/meta.js";
import type { SourceId } from "@omnesis/core";
import type Database from "better-sqlite3";

type Db = Database.Database;

const REMOVED = "fixture-mail";
const KEPT = "fixture-notes";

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

async function ingest(sourceId: string, externalId: string): Promise<string> {
  const res = await req("/documents", {
    method: "POST",
    body: JSON.stringify({
      documents: [
        {
          providerId: "fixture",
          sourceId,
          externalId,
          title: `Title of ${externalId}`,
          content: `Body of ${externalId}: the review is on 12 March 2025.`,
          contentHash: `hash-${externalId}`,
          metadata: { documentType: "note" },
          sourceCreatedAt: "2025-01-15T10:00:00Z",
          sourceUpdatedAt: "2025-01-15T10:00:00Z",
        },
      ],
    }),
  });
  expect(res.status).toBe(200);
  return db
    .prepare<[string, string], { id: string }>(
      "SELECT id FROM documents WHERE source_id = ? AND external_id = ?",
    )
    .get(sourceId, externalId)!.id;
}

interface Fixture {
  /** A document of the source that is removed. */
  removed: string;
  /** An extracted attachment of {@link Fixture.removed}. */
  attachment: string;
  /** A document of a source that stays, linked to and near-duplicating `removed`. */
  kept: string;
}

async function seed(): Promise<Fixture> {
  const removed = await ingest(REMOVED, "message-1");
  const attachment = await ingest(REMOVED, "message-1/att/a1");
  const kept = await ingest(KEPT, "note-1");

  db.prepare(
    `INSERT INTO document_extracted_dates
       (document_id, kind, resolved_start, resolved_end, relative, matched_text, timex, char_start, char_end)
     VALUES (?, 'date', '2025-03-12', '2025-03-12', 0, '12 March 2025', '2025-03-12', 30, 43)`,
  ).run(removed);

  const link = db.prepare(
    `INSERT INTO document_links (source_doc_id, link_type, raw_target, normalized_target, target_doc_id,
       resolved_at, created_at, provenance_kind, provenance_origin, declared_at)
     VALUES (?, 'reference', ?, ?, ?, 'T', 'T', 'source-declared', 'fixture', 'T')`,
  );
  link.run(removed, kept, kept, kept);
  link.run(kept, removed, removed, removed);

  const [a, b] = removed < kept ? [removed, kept] : [kept, removed];
  db.prepare(
    `INSERT INTO near_dup_edges (doc_a, doc_b, algo_version, jaccard, pair_unique_df2,
       pair_unique_df5, containment_min, gate_family, computed_at)
     VALUES (?, ?, 'v1', 0.9, 5, 10, 0.95, 'note', 0)`,
  ).run(a, b);
  setActiveAlgoVersion(db, "v1");

  db.prepare(
    `INSERT INTO people (id, canonical_name, source, first_seen, last_seen, created_at, updated_at)
     VALUES ('person-fixture', 'fixture person', 'fixture', 'T', 'T', 'T', 'T')`,
  ).run();
  db.prepare(
    `INSERT INTO document_people (document_id, person_id, role, source_id)
     VALUES (?, 'person-fixture', 'sender', ?)`,
  ).run(removed, REMOVED);

  return { removed, attachment, kept };
}

/** Records a source removal whose background sweep has not run yet. */
function removeSourceBeforeSweep(): void {
  markSourceRemoved(db, REMOVED as SourceId, { cleanupPending: true });
}

async function peopleBulk(ids: string[]) {
  const res = await req("/documents/people-bulk", {
    method: "POST",
    body: JSON.stringify({ ids }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { docs: Record<string, { total: number }> }).docs;
}

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-removed-fence-${randomUUID()}.db`);
  indexDbPath = join(tmpdir(), `omnesis-removed-fence-index-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  indexDb = createIndexDatabase(indexDbPath);
  adminToken = mintToken([SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL]);
  readToken = mintToken([SCOPE_READ]);
  app = createServer(db, dbPath, { indexDb });
});

afterEach(() => {
  db.close();
  indexDb.close();
  cleanupDb(dbPath);
  cleanupDb(indexDbPath);
});

const PER_DOCUMENT_ROUTES = [
  "",
  "/dates",
  "/refs",
  "/refs/inbound",
  "/refs/outbound",
  "/edges",
  "/annotations",
  "/near-dupes",
  "/attachments",
  "/people",
  "/graph",
  "/trail",
] as const;

describe("document reads during a source's removal", () => {
  test("every per-document route serves the document before its source is removed", async () => {
    const { removed } = await seed();
    for (const suffix of PER_DOCUMENT_ROUTES) {
      const res = await req(`/documents/${removed}${suffix}`);
      expect(res.status, `GET /documents/:id${suffix}`).toBe(200);
    }
    const dates = await req(`/documents/${removed}/dates`, {}, readToken);
    expect(dates.status).toBe(200);
    expect(await dates.json()).toMatchObject({ dates: [{ text: "12 March 2025" }] });
  });

  test("every per-document route answers 404 once the removal is recorded", async () => {
    const { removed } = await seed();
    removeSourceBeforeSweep();
    // The sweep has not run: the rows the routes would read are all still there.
    expect(db.prepare("SELECT 1 FROM documents WHERE id = ?").get(removed)).toBeTruthy();
    expect(
      db.prepare("SELECT 1 FROM document_extracted_dates WHERE document_id = ?").get(removed),
    ).toBeTruthy();

    for (const suffix of PER_DOCUMENT_ROUTES) {
      const res = await req(`/documents/${removed}${suffix}`);
      expect(res.status, `GET /documents/:id${suffix}`).toBe(404);
    }
    const dates = await req(`/documents/${removed}/dates`, {}, readToken);
    expect(dates.status).toBe(404);
    expect(JSON.stringify(await dates.json())).not.toContain("12 March 2025");
  });

  test("an id prefix does not resolve to a removed source's document", async () => {
    const { removed } = await seed();
    removeSourceBeforeSweep();
    const prefix = removed.slice(0, 12);
    for (const suffix of ["/dates", "/edges", "/refs", "/people"]) {
      expect((await req(`/documents/${prefix}${suffix}`)).status, suffix).toBe(404);
    }
  });

  test("a graph walk cannot start from a removed source's document", async () => {
    const { removed } = await seed();
    removeSourceBeforeSweep();
    const res = await req("/graph/walk", {
      method: "POST",
      body: JSON.stringify({ start: [{ kind: "document", id: removed }] }),
    });
    expect(res.status).toBe(404);
  });

  test("a surviving document stops naming the removed source's documents", async () => {
    const { removed, kept } = await seed();

    const before = (await (await req(`/documents/${kept}/near-dupes`)).json()) as {
      edges: Array<{ otherDocId: string }>;
    };
    expect(before.edges.map((edge) => edge.otherDocId)).toEqual([removed]);

    removeSourceBeforeSweep();

    const nearDupes = await req(`/documents/${kept}/near-dupes`);
    expect(nearDupes.status).toBe(200);
    expect(await nearDupes.json()).toEqual({ edges: [], nextCursor: null });

    const edges = await req(`/documents/${kept}/edges`);
    expect(edges.status).toBe(200);
    expect(JSON.stringify(await edges.json())).not.toContain(removed);
  });

  test("people-bulk reports no people for a removed source's document", async () => {
    const { removed, kept } = await seed();
    expect((await peopleBulk([removed, kept]))[removed]!.total).toBe(1);

    removeSourceBeforeSweep();

    expect(await peopleBulk([removed, kept])).toEqual({
      [removed]: { people: [], total: 0 },
      [kept]: { people: [], total: 0 },
    });
  });

  test("a parent's attachment list omits an attachment that is no longer readable", async () => {
    const { removed, attachment } = await seed();
    const listed = (await (await req(`/documents/${removed}/attachments`)).json()) as {
      attachments: Array<{ id: string }>;
    };
    expect(listed.attachments.map((child) => child.id)).toEqual([attachment]);

    // The source ledger marks one document deleted while its row awaits cleanup.
    const marked = db
      .prepare("UPDATE knowledge_source_revisions SET deleted = 1 WHERE document_id = ?")
      .run(attachment);
    expect(marked.changes).toBe(1);

    const after = await req(`/documents/${removed}/attachments`);
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ attachments: [] });
  });
});
