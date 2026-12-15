// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The parts a split document leaves behind when its whole needs fewer are
 * removed as a consequence of storing the smaller whole. They are not the
 * page's tombstones, so the rules that guard a tombstone — deletion authority
 * on a replicated source, the snapshot parameters a page was read with — do
 * not apply to them, and nothing is recorded against a replica for them.
 *
 * A tombstone is the opposite case: it names a document, the rules of the
 * named id decide whether it applies, and every part of that document then
 * goes or stays with it.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { continuationExternalId, SCOPE_WRITE_ALL, type DocumentInput } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { createIndexDatabase, EMBEDDING_DIM, upsertChunks } from "../../indexer/db.js";
import {
  directIndexWriteGate,
  IndexCleanupPendingError,
  type IndexWriteGate,
} from "../../indexer/index-write-gate.js";
import { directWriteGate } from "../../write-gate.js";
import {
  computeSnapshotAbsencePlan,
  listPendingAbsenceCascades,
} from "../../data/repositories/AbsenceRepository.js";
import { planRestorerSnapshot } from "../../absence/restorer-snapshot.js";
import { beginSyncAttempt, getSyncState } from "../../data/repositories/SyncStateRepository.js";
import { upsertWithCursorYieldable } from "../../data/repositories/DocumentRepository.js";
import { writerYieldableHandlers } from "../../scheduler/writer-handlers.js";
import { PreemptBuffer, PreemptToken } from "../../scheduler/preempt.js";
import { EventService } from "./EventService.js";
import { DocumentService, type DocumentServiceDeps } from "./DocumentService.js";
import type { Db } from "../../data/types.js";

const PROVIDER = "fixture";
const SOURCE = "fixture:shared";
const BASE = "team/2026-03-02";
const MEMBER_PARAMS = { folder: "member" };

type PageRequest = Parameters<DocumentService["upsertWithCursor"]>[0];
type DropFirst<T extends unknown[]> = T extends [unknown, ...infer Rest] ? Rest : never;

let db: Db;
let indexDb: Db;
let dbPath: string;
let indexDbPath: string;
let epoch: number;
let position = 0;

function removeFiles(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
}

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  indexDbPath = join(tmpdir(), `omnesis-test-index-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  indexDb = createIndexDatabase(indexDbPath);
  db.prepare(
    "INSERT INTO devices(id,name,kind,paired_at) VALUES('owner','Owner','collector',1),('member','Member','collector',1)",
  ).run();
  db.prepare(
    `INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at,config)
     VALUES(?, 'fixture', 'shared', 'owner', 'replicated', 1, 1, '{"params":{"folder":"owner"}}')`,
  ).run(SOURCE);
  db.prepare(
    "INSERT INTO source_devices(source_id,device_id,config_override,added_at) VALUES(?, 'member', ?, 1)",
  ).run(SOURCE, JSON.stringify({ params: MEMBER_PARAMS }));
  epoch = beginSyncAttempt(db, SOURCE);
  position = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  indexDb.close();
  removeFiles(dbPath);
  removeFiles(indexDbPath);
});

function service(indexWriteGate: IndexWriteGate = directIndexWriteGate(indexDb)): DocumentService {
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const deps = {
    configStore: {
      get: () => ({}),
      captureRevisionFence: () => ({ buffer: revision.buffer, revision: 0 }),
    },
    db,
    writeGate: directWriteGate(db),
    indexWriteGate,
    events: new EventService(db, undefined, false),
    ioGate: {
      snapshotAbsencePlan: async (
        ...args: DropFirst<Parameters<typeof computeSnapshotAbsencePlan>>
      ) => computeSnapshotAbsencePlan(db, ...args),
      restorerSnapshot: async (...args: DropFirst<Parameters<typeof planRestorerSnapshot>>) =>
        planRestorerSnapshot(db, ...args),
    },
  };
  return new DocumentService(deps as unknown as DocumentServiceDeps);
}

function parts(
  total: number,
  label: string,
  updatedAt = "2026-03-02T08:00:00.000Z",
): DocumentInput[] {
  return Array.from({ length: total }, (_, index) => {
    const content = `${label} part ${index + 1} of ${total}`;
    return {
      providerId: PROVIDER as DocumentInput["providerId"],
      sourceId: SOURCE as DocumentInput["sourceId"],
      externalId: continuationExternalId(BASE, index + 1),
      title: "Team chat",
      content,
      contentHash: `hash:${content}`,
      metadata: { documentType: "chat" },
      sourceCreatedAt: "2026-03-02T08:00:00.000Z",
      sourceUpdatedAt: updatedAt,
      continuation: { of: BASE, part: index + 1, parts: total },
    } satisfies DocumentInput;
  });
}

function page(
  svc: DocumentService,
  documents: DocumentInput[],
  request: Partial<Omit<PageRequest, "body">> = {},
  body: Partial<PageRequest["body"]> = {},
) {
  position += 1;
  return svc.upsertWithCursor({
    callerScopes: [SCOPE_WRITE_ALL],
    ...request,
    body: {
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents,
      hasMore: false,
      cursor: { position },
      wipeEpoch: epoch,
      ...body,
    },
  });
}

function storedExternalIds(): string[] {
  return db
    .prepare<[], string>("SELECT external_id FROM documents ORDER BY external_id")
    .pluck()
    .all();
}

function idOf(part: number): string {
  return db
    .prepare<[string], string>("SELECT id FROM documents WHERE external_id = ?")
    .pluck()
    .get(continuationExternalId(BASE, part))!;
}

function count(table: string): number {
  return db.prepare<[], number>(`SELECT COUNT(*) FROM ${table}`).pluck().get()!;
}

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

function chunkCount(documentId: string): number {
  return indexDb
    .prepare<[string], number>("SELECT COUNT(*) FROM chunks WHERE document_id = ?")
    .pluck()
    .get(documentId)!;
}

/** What a replicated member's page carries: no authority to delete or reconcile. */
const NON_HOLDER = {
  cursorDeviceId: "member",
  replicaClaimDeviceId: "member",
  replicaVersionPolicy: "source-updated-at",
  deletionAuthority: false,
  reconcileAuthority: false,
} as const;

/** The lease holder's page on the same replicated source. */
const HOLDER = {
  cursorDeviceId: "owner",
  replicaClaimDeviceId: "owner",
  replicaVersionPolicy: "source-updated-at",
  deletionAuthority: true,
  reconcileAuthority: true,
} as const;

describe("a replicated source", () => {
  beforeEach(() => {
    beginSyncAttempt(db, SOURCE, "member");
    beginSyncAttempt(db, SOURCE, "owner");
  });

  test("an older copy that declares fewer parts is ignored and removes nothing", async () => {
    const svc = service();
    await page(svc, parts(4, "long day", "2026-03-02T09:00:00.000Z"), HOLDER);
    const result = await page(
      svc,
      parts(2, "an earlier, shorter day", "2026-03-02T08:30:00.000Z"),
      {
        ...NON_HOLDER,
      },
    );
    expect(result).toMatchObject({ ingested: 0, tombstonedDeleted: 0, indexCleanedRows: 0 });
    expect(result).not.toHaveProperty("stalePartsDeleted");
    expect(result).not.toHaveProperty("rejected");
    expect(storedExternalIds()).toHaveLength(4);
    expect(
      db.prepare<[], number>("SELECT DISTINCT parts FROM document_continuations").pluck().all(),
    ).toEqual([4]);
    expect(count("document_deletions")).toBe(0);
    expect(count("snapshot_absence_cascade_outbox")).toBe(0);

    // The older copy of the first part alone, sent as a whole, is ignored too.
    const whole = { ...parts(1, "an even earlier day", "2026-03-02T08:00:00.000Z")[0]! };
    delete (whole as { continuation?: unknown }).continuation;
    const second = await page(svc, [whole], NON_HOLDER);
    expect(second).not.toHaveProperty("stalePartsDeleted");
    expect(storedExternalIds()).toHaveLength(4);
  });

  test("a member without deletion authority shrinks a split document and its page is not refused", async () => {
    const svc = service();
    await page(svc, parts(4, "long day"), HOLDER);
    const staleIds = [idOf(3), idOf(4)];
    for (const id of staleIds) indexChunks(id);
    const ownerCursor = getSyncState(db, SOURCE, "owner");

    const result = await page(svc, parts(2, "shorter day", "2026-03-02T09:00:00.000Z"), NON_HOLDER);
    expect(result).toEqual({
      membershipInventory: undefined,
      ingested: 2,
      reconciledDeleted: 0,
      tombstonedDeleted: 0,
      stalePartsDeleted: 2,
      indexCleanedRows: 4,
    });
    expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
    for (const id of staleIds) expect(chunkCount(id)).toBe(0);
    // The member's cursor advanced with the page.
    expect(getSyncState(db, SOURCE, "member")?.cursor).toBe(JSON.stringify({ position }));

    // No verdict about the stale parts is recorded against either replica,
    // no absence is observed, and the holder's cursor is not reset.
    expect(count("replica_deletion_claims")).toBe(0);
    expect(count("document_absences")).toBe(0);
    expect(count("removed_documents")).toBe(0);
    expect(getSyncState(db, SOURCE, "owner")).toEqual(ownerCursor);
    expect(count("snapshot_absence_cascade_outbox")).toBe(0);
  });

  test("the same member is still refused a tombstone it may not lead", async () => {
    const svc = service();
    await page(svc, parts(4, "long day"), HOLDER);
    const result = await page(
      svc,
      parts(2, "shorter day", "2026-03-02T09:00:00.000Z"),
      NON_HOLDER,
      { deletedExternalIds: [continuationExternalId(BASE, 4)] },
    );
    // The page is replayed for the holder as a whole: nothing was stored, so
    // nothing became stale.
    expect(result).toMatchObject({ rejected: true, reason: "lease", deletionDeferred: true });
    expect(result).not.toHaveProperty("stalePartsDeleted");
    expect(storedExternalIds()).toHaveLength(4);
    expect(count("document_deletions")).toBe(0);
  });
});

describe("a tombstone on a replicated source that names a split document", () => {
  beforeEach(() => {
    beginSyncAttempt(db, SOURCE, "member");
    beginSyncAttempt(db, SOURCE, "owner");
  });

  test("from the holder, naming the document deletes every part and cleans each one's index", async () => {
    const svc = service();
    await page(svc, parts(3, "long day"), HOLDER);
    const ids = [idOf(1), idOf(2), idOf(3)];
    for (const id of ids) indexChunks(id);
    const result = await page(svc, [], HOLDER, { deletedExternalIds: [BASE] });
    expect(result).toMatchObject({ ingested: 0, tombstonedDeleted: 3, indexCleanedRows: 6 });
    expect(result).not.toHaveProperty("rejected");
    expect(storedExternalIds()).toEqual([]);
    expect(count("document_continuations")).toBe(0);
    for (const id of ids) expect(chunkCount(id)).toBe(0);
  });

  test("from the holder, naming one later part deletes the whole document", async () => {
    const svc = service();
    await page(svc, parts(3, "long day"), HOLDER);
    const result = await page(svc, [], HOLDER, {
      deletedExternalIds: [continuationExternalId(BASE, 3)],
    });
    expect(result).toMatchObject({ tombstonedDeleted: 3 });
    expect(storedExternalIds()).toEqual([]);
  });

  test("from a member that may not lead it, is refused and keeps every part", async () => {
    const svc = service();
    await page(svc, parts(3, "long day"), HOLDER);
    for (const named of [BASE, continuationExternalId(BASE, 2)]) {
      const result = await page(svc, [], NON_HOLDER, { deletedExternalIds: [named] });
      expect(result).toMatchObject({ rejected: true, reason: "lease", deletionDeferred: true });
    }
    expect(storedExternalIds()).toHaveLength(3);
    expect(count("document_deletions")).toBe(0);
  });

  test("once a member restored the document, the holder's repeat is disputed and keeps every part", async () => {
    const svc = service();
    await page(svc, parts(3, "long day"), HOLDER);
    await page(svc, [], HOLDER, { deletedExternalIds: [BASE] });
    expect(storedExternalIds()).toEqual([]);

    // The member's replica still holds the day and sends it again.
    const memberEpoch = beginSyncAttempt(db, SOURCE, "member");
    const restored = await page(svc, parts(3, "long day"), NON_HOLDER, { wipeEpoch: memberEpoch });
    expect(restored).toMatchObject({ ingested: 3 });
    expect(storedExternalIds()).toHaveLength(3);

    // Whichever part the holder names, the dispute is the document's.
    for (const named of [BASE, continuationExternalId(BASE, 2), continuationExternalId(BASE, 3)]) {
      const repeat = await page(svc, [], HOLDER, { deletedExternalIds: [named] });
      expect(repeat).toMatchObject({ tombstonedDeleted: 0, deletionDisputed: 1 });
      expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`, `${BASE}#part-3`]);
    }
    expect(
      db.prepare<[], number>("SELECT DISTINCT parts FROM document_continuations").pluck().all(),
    ).toEqual([3]);
    expect(getSyncState(db, SOURCE, "member")?.last_synced_at).not.toBeNull();

    // The restorer agrees, naming a later part: the whole document goes,
    // without the lease.
    const settled = await page(svc, [], NON_HOLDER, {
      deletedExternalIds: [continuationExternalId(BASE, 2)],
      wipeEpoch: memberEpoch,
    });
    expect(settled).toMatchObject({ tombstonedDeleted: 3 });
    expect(settled).not.toHaveProperty("deletionDeferred");
    expect(storedExternalIds()).toEqual([]);
  });
});

describe("a page read with other source parameters than the stored ones", () => {
  const stale = sourceParamsFingerprint({ folder: "somewhere else" });
  const member = { snapshotDeviceId: "member" };

  test("stores the smaller whole and removes its stale parts while its snapshot is set aside", async () => {
    const svc = service();
    await page(svc, parts(4, "long day"));
    const result = await page(svc, parts(2, "shorter day"), member, {
      snapshotParamsFingerprint: stale,
      presentExternalIds: [BASE, `${BASE}#part-2`],
    });
    expect(result).toMatchObject({
      ingested: 2,
      tombstonedDeleted: 0,
      stalePartsDeleted: 2,
      reconcileDeferred: true,
    });
    expect(result).not.toHaveProperty("rejected");
    expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
    expect(count("document_absences")).toBe(0);
  });

  test("is still refused whole when it names a deletion, and then removes nothing", async () => {
    const svc = service();
    await page(svc, parts(4, "long day"));
    const result = await page(svc, parts(2, "shorter day"), member, {
      snapshotParamsFingerprint: stale,
      deletedExternalIds: ["something-else"],
    });
    expect(result).toMatchObject({ rejected: true, reason: "parameters", ingested: 0 });
    expect(storedExternalIds()).toHaveLength(4);
    expect(count("document_deletions")).toBe(0);
  });
});

describe("cleanup outside the main database", () => {
  test("index cleanup still pending leaves the page stored and the entry to the sweep", async () => {
    const gate: IndexWriteGate = {
      ...directIndexWriteGate(indexDb),
      deleteChunksByDocuments: async () => {
        throw new IndexCleanupPendingError(1);
      },
    };
    const svc = service(gate);
    await page(svc, parts(3, "long day"));
    const staleId = idOf(3);
    const result = await page(svc, parts(2, "shorter day"));
    expect(result).toMatchObject({ ingested: 2, stalePartsDeleted: 1, indexCleanedRows: 1 });
    expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
    expect(listPendingAbsenceCascades(db, 10)).toEqual([
      { id: expect.any(Number), documentIds: [staleId], indexDone: false, cognitionDone: true },
    ]);
  });

  test("a push whose index cleanup is pending still answers, with the entry left to the sweep", async () => {
    const gate: IndexWriteGate = {
      ...directIndexWriteGate(indexDb),
      deleteChunksByDocuments: async () => {
        throw new IndexCleanupPendingError(0);
      },
    };
    const svc = service(gate);
    await svc.ingest(parts(3, "long day"));
    const staleId = idOf(3);
    expect(await svc.ingest(parts(1, "short day"))).toEqual({ ingested: 1, stalePartsDeleted: 2 });
    expect(storedExternalIds()).toEqual([BASE]);
    const pending = listPendingAbsenceCascades(db, 10);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ indexDone: false, cognitionDone: true });
    expect(pending[0]!.documentIds).toContain(staleId);
  });

  test("a failing index store fails the request after the page is stored, and keeps the entry", async () => {
    const gate: IndexWriteGate = {
      ...directIndexWriteGate(indexDb),
      deleteChunksByDocuments: async () => {
        throw new Error("index store unavailable");
      },
    };
    const svc = service(gate);
    await page(svc, parts(3, "long day"));
    await expect(page(svc, parts(2, "shorter day"))).rejects.toThrow("index store unavailable");
    // The smaller whole and the removal committed together; only the index
    // half of the cleanup is still owed.
    expect(storedExternalIds()).toEqual([BASE, `${BASE}#part-2`]);
    expect(listPendingAbsenceCascades(db, 10)).toMatchObject([
      { indexDone: false, cognitionDone: true },
    ]);
  });
});

describe("a page large enough to be written in several transactions", () => {
  test("carries what an early chunk removed through a yield into the page's result", () => {
    const filler = Array.from({ length: 6 }, (_, index) => ({
      ...parts(1, `filler ${index}`)[0]!,
      externalId: `filler-${index}`,
      continuation: undefined,
    }));
    upsertWithCursorYieldable(db, {
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents: parts(4, "long day"),
      hasMore: false,
      cursor: { position: 1 },
      wipeEpoch: epoch,
    });
    const staleIds = [idOf(3), idOf(4)].sort();

    // The smaller whole sits in the first chunk; the writer is asked to
    // yield right after it.
    let polls = 0;
    const args = {
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents: [...parts(2, "shorter day"), ...filler],
      hasMore: false,
      cursor: { position: 2 },
      wipeEpoch: epoch,
    };
    const first = upsertWithCursorYieldable(db, args, {
      token: { requested: () => ++polls === 1 },
      chunkSize: 2,
    });
    if (first.kind !== "yield") throw new Error("expected the writer to yield");
    expect(first.resume.stalePartCascades?.map((c) => [...c.documentIds].sort())).toEqual([
      staleIds,
    ]);
    expect(storedExternalIds()).not.toContain(`${BASE}#part-3`);
    // The cursor has not advanced yet; the removal is already durable.
    expect(getSyncState(db, SOURCE)?.cursor).toBe(JSON.stringify({ position: 1 }));
    expect(listPendingAbsenceCascades(db, 10)).toHaveLength(1);

    const second = upsertWithCursorYieldable(db, first.resume, {
      token: { requested: () => false },
      chunkSize: 2,
    });
    if (second.kind !== "done") throw new Error("expected the page to finish");
    expect(second.value.stalePartCascades?.map((c) => [...c.documentIds].sort())).toEqual([
      staleIds,
    ]);
    expect(second.value.tombstoneDeletedDocumentIds).toEqual([]);
    expect(second.value.tombstoneCascade).toBeUndefined();
    expect(getSyncState(db, SOURCE)?.cursor).toBe(JSON.stringify({ position: 2 }));
    expect(storedExternalIds()).toHaveLength(8);
  });

  test("removes stale parts whose smaller whole arrives in the final chunk, with the cursor", () => {
    const filler = Array.from({ length: 4 }, (_, index) => ({
      ...parts(1, `filler ${index}`)[0]!,
      externalId: `filler-${index}`,
      continuation: undefined,
    }));
    upsertWithCursorYieldable(db, {
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents: parts(3, "long day"),
      hasMore: false,
      cursor: { position: 1 },
      wipeEpoch: epoch,
    });
    const staleId = idOf(3);
    const done = upsertWithCursorYieldable(
      db,
      {
        providerId: PROVIDER,
        sourceId: SOURCE,
        documents: [...filler, ...parts(2, "shorter day")],
        hasMore: false,
        cursor: { position: 2 },
        wipeEpoch: epoch,
      },
      { token: { requested: () => false }, chunkSize: 2 },
    );
    if (done.kind !== "done") throw new Error("expected the page to finish");
    expect(done.value.stalePartCascades).toEqual([
      { id: expect.any(Number), documentIds: [staleId], indexDone: false, cognitionDone: false },
    ]);
    expect(storedExternalIds()).toHaveLength(6);
  });
});

describe("the writer's yieldable upsert", () => {
  test("carries what it removed before a yield into the result of the resumed call", () => {
    const handler = writerYieldableHandlers["db.upsertDocuments"];
    type Resume = DropFirst<DropFirst<Parameters<typeof handler>>>;
    const preempt = new PreemptBuffer();
    const token = new PreemptToken(preempt.share());
    handler(db, token, parts(4, "long day"));
    const staleIds = [idOf(3), idOf(4)].sort();
    const filler = Array.from({ length: 8 }, (_, index) => ({
      ...parts(1, `filler ${index}`)[0]!,
      externalId: `filler-${index}`,
      continuation: undefined,
    }));

    preempt.requestYield();
    const first = handler(db, token, [...parts(2, "shorter day"), ...filler]);
    if (!("kind" in first)) throw new Error("expected the writer to yield");
    expect(storedExternalIds()).not.toContain(`${BASE}#part-3`);
    const resume = first.resume as unknown as Resume;
    expect(resume[0].length).toBeGreaterThan(0);

    preempt.reset();
    const second = handler(db, token, ...resume);
    if ("kind" in second) throw new Error("expected the write to finish");
    expect(second.stalePartCascades?.map((c) => [...c.documentIds].sort())).toEqual([staleIds]);
    expect(storedExternalIds()).toHaveLength(10);

    // A write that removes nothing reports nothing.
    const third = handler(db, token, parts(2, "shorter day"));
    expect(third).not.toHaveProperty("stalePartCascades");
  });
});
