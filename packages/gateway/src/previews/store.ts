// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The document preview store — one image per document, in its own database
 * beside the document store.
 *
 * Separate on purpose. A preview is a few hundred kilobytes where a document
 * row is a few, and every write to `omnesis.db` goes through one writer
 * thread: a page screenshot written there would hold every other write on the
 * gateway for the length of its blob. Here it is one row on its own
 * connection, so an upload costs the writer nothing, and a document read that
 * wants to know whether a preview exists selects only the small columns ahead
 * of the image and never pulls its overflow pages.
 *
 * The document store is the authority. A preview names its document by id and
 * lives exactly as long as it: every path that deletes documents removes their
 * previews through {@link DocumentPreviewStore.deleteForDocuments}, a read
 * serves a preview only while its document is still readable, and the orphan
 * sweep (`orphan-sweep.ts`) removes any a crash left behind.
 *
 * The file is keyed with its own storage key when the install has live
 * storage encryption armed: a screenshot of a page is corpus material, and is
 * not redacted the way captured text is.
 *
 * Its schema is numbered in its own `user_version`, independent of the main
 * store's migration chain. A file stamped by a newer build is refused rather
 * than guessed at; the gateway then runs without previews.
 */

import { createHash } from "node:crypto";
import { PREVIEW_STORE_SCHEMA_VERSION } from "@omnesis/core";
import { CaptionState, ensureCaptionStateSchema } from "../image-captions/state.js";
import { ensureImageIndexSchema } from "../image-search/vector-store.js";
import {
  ensureSamePictureSchema,
  mayHaveSamePictureLinks,
} from "../same-picture/same-picture-index.js";
import { openEncryptedSqlite, type EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import type Database from "better-sqlite3";

/** Image types a preview may carry. */
export const PREVIEW_CONTENT_TYPES = ["image/webp", "image/jpeg"] as const;
export type PreviewContentType = (typeof PREVIEW_CONTENT_TYPES)[number];

/** Largest image a preview may carry, in bytes. */
export const MAX_PREVIEW_BYTES = 512 * 1024;

/** Largest side of a preview image, in pixels. */
export const MAX_PREVIEW_DIMENSION = 4096;

/**
 * Rows a delete removes per statement before it yields to the event loop.
 * Each row frees up to {@link MAX_PREVIEW_BYTES} of overflow pages, and the
 * statement runs synchronously on the main thread, so the batch stays small
 * enough (at most 8 MB of image pages) to keep one statement well inside the
 * 50 ms stall budget.
 */
export const PREVIEW_DELETE_BATCH = 16;

/** What a reader learns about a stored preview without its bytes. */
export interface StoredPreviewMeta {
  documentId: string;
  sourceId: string;
  contentType: PreviewContentType;
  width: number;
  height: number;
  capturedAt: string;
  byteLength: number;
  etag: string;
  /** Since when these very bytes are kept: storing them again does not move it. */
  storedAt: string;
}

/** The `preview` field documents carry on the wire. */
export interface DocumentPreviewRef {
  url: string;
  contentType: PreviewContentType;
  width: number;
  height: number;
  capturedAt: string;
}

export interface PutPreviewInput {
  documentId: string;
  sourceId: string;
  contentType: PreviewContentType;
  width: number;
  height: number;
  capturedAt: string;
  bytes: Uint8Array;
}

/** How many previews a source has and the disk their images take. */
export interface PreviewUsage {
  sourceId: string;
  images: number;
  bytes: number;
}

interface MetaRow {
  document_id: string;
  source_id: string;
  content_type: string;
  width: number;
  height: number;
  captured_at: string;
  byte_length: number;
  etag: string;
  stored_at: string;
}

interface DeletedRow {
  source_id: string;
  byte_length: number;
}

const META_COLUMNS =
  "document_id, source_id, content_type, width, height, captured_at, byte_length, etag, stored_at";

/** The wire reference for a stored preview. */
export function previewRef(meta: StoredPreviewMeta): DocumentPreviewRef {
  return {
    url: `/documents/${encodeURIComponent(meta.documentId)}/preview`,
    contentType: meta.contentType,
    width: meta.width,
    height: meta.height,
    capturedAt: meta.capturedAt,
  };
}

export class PreviewStoreVersionError extends Error {
  constructor(path: string, found: number) {
    super(
      `Preview store at ${path} has schema ${found}, newer than this build's ${PREVIEW_STORE_SCHEMA_VERSION}`,
    );
    this.name = "PreviewStoreVersionError";
  }
}

/** Told about each change to the kept pictures, after it is committed. */
export interface PreviewStoreListener {
  stored(meta: StoredPreviewMeta): void;
  deleted(documentIds: readonly string[]): void;
}

export class DocumentPreviewStore {
  private readonly listeners = new Set<PreviewStoreListener>();
  /** {@link usageBySource}, read once and kept in step with every change. */
  private usage: Map<string, { images: number; bytes: number }> | undefined;

  private constructor(private readonly db: EncryptedSqliteDatabase) {}

  /** Tell `listener` about every change from now on, until the returned function is called. */
  subscribe(listener: PreviewStoreListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Which pictures are described, kept in this store's file; see `image-captions/state.ts`. */
  captionState(): CaptionState {
    return new CaptionState(this.db);
  }

  /** Whether documents may have links to others that keep the same picture. */
  mayHaveSamePictureLinks(): boolean {
    return mayHaveSamePictureLinks(this.db);
  }

  static open(path: string, key: Buffer | null): DocumentPreviewStore {
    const db = openEncryptedSqlite(path, { key });
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = NORMAL");
      db.pragma("busy_timeout = 5000");
      migrate(db, path);
      ensureImageIndexSchema(db);
      ensureCaptionStateSchema(db);
      ensureSamePictureSchema(db);
    } catch (error) {
      db.close();
      throw error;
    }
    return new DocumentPreviewStore(db);
  }

  /** Store `input` as its document's preview, replacing any earlier one. */
  put(input: PutPreviewInput): StoredPreviewMeta {
    const etag = `"${createHash("sha256").update(input.bytes).digest("hex").slice(0, 32)}"`;
    const replaced = this.describe(input.documentId);
    const storedAt = replaced?.etag === etag ? replaced.storedAt : new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO document_previews
           (document_id, source_id, content_type, width, height, captured_at,
            byte_length, etag, stored_at, image)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(document_id) DO UPDATE SET
           source_id = excluded.source_id,
           content_type = excluded.content_type,
           width = excluded.width,
           height = excluded.height,
           captured_at = excluded.captured_at,
           byte_length = excluded.byte_length,
           etag = excluded.etag,
           stored_at = excluded.stored_at,
           image = excluded.image`,
      )
      .run(
        input.documentId,
        input.sourceId,
        input.contentType,
        input.width,
        input.height,
        input.capturedAt,
        input.bytes.byteLength,
        etag,
        storedAt,
        Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength),
      );
    const meta: StoredPreviewMeta = {
      documentId: input.documentId,
      sourceId: input.sourceId,
      contentType: input.contentType,
      width: input.width,
      height: input.height,
      capturedAt: input.capturedAt,
      byteLength: input.bytes.byteLength,
      etag,
      storedAt,
    };
    if (replaced) this.tally(replaced.sourceId, -1, -replaced.byteLength);
    this.tally(meta.sourceId, 1, meta.byteLength);
    for (const listener of this.listeners) listener.stored(meta);
    return meta;
  }

  describe(documentId: string): StoredPreviewMeta | null {
    const row = this.db
      .prepare<[string], MetaRow>(
        `SELECT ${META_COLUMNS} FROM document_previews WHERE document_id = ?`,
      )
      .get(documentId);
    return row ? toMeta(row) : null;
  }

  /** The previews of `documentIds` that exist, keyed by document id. */
  describeMany(documentIds: readonly string[]): Map<string, StoredPreviewMeta> {
    const out = new Map<string, StoredPreviewMeta>();
    const unique = [...new Set(documentIds)];
    for (let i = 0; i < unique.length; i += 500) {
      const chunk = unique.slice(i, i + 500);
      const rows = this.db
        .prepare<string[], MetaRow>(
          `SELECT ${META_COLUMNS} FROM document_previews
            WHERE document_id IN (${chunk.map(() => "?").join(",")})`,
        )
        .all(...chunk);
      for (const row of rows) out.set(row.document_id, toMeta(row));
    }
    return out;
  }

  read(documentId: string): { meta: StoredPreviewMeta; bytes: Buffer } | null {
    const row = this.db
      .prepare<[string], MetaRow & { image: Buffer }>(
        `SELECT ${META_COLUMNS}, image FROM document_previews WHERE document_id = ?`,
      )
      .get(documentId);
    return row ? { meta: toMeta(row), bytes: row.image } : null;
  }

  /**
   * Delete the previews of `documentIds`, {@link PREVIEW_DELETE_BATCH} rows per
   * statement with a yield between batches, so a source removal of many
   * thousands of documents never holds the event loop. Returns the number of
   * previews removed.
   */
  async deleteForDocuments(documentIds: readonly string[]): Promise<number> {
    const unique = [...new Set(documentIds)];
    let removed = 0;
    for (let i = 0; i < unique.length; i += PREVIEW_DELETE_BATCH) {
      const chunk = unique.slice(i, i + PREVIEW_DELETE_BATCH);
      const statement =
        chunk.length === PREVIEW_DELETE_BATCH
          ? (this.fullBatchDelete ??= this.deleteStatement(PREVIEW_DELETE_BATCH))
          : this.deleteStatement(chunk.length);
      const deleted = statement.all(...chunk);
      for (const row of deleted) this.tally(row.source_id, -1, -row.byte_length);
      if (deleted.length > 0) {
        for (const listener of this.listeners) listener.deleted(chunk);
      }
      removed += deleted.length;
      if (i + PREVIEW_DELETE_BATCH < unique.length) await yieldToEventLoop();
    }
    return removed;
  }

  private fullBatchDelete: Database.Statement<string[], DeletedRow> | undefined;

  private deleteStatement(rows: number): Database.Statement<string[], DeletedRow> {
    return this.db.prepare<string[], DeletedRow>(
      `DELETE FROM document_previews WHERE document_id IN (${Array(rows).fill("?").join(",")})
       RETURNING source_id, byte_length`,
    );
  }

  /** A source's document ids with a preview, in id order after `afterId`. */
  listSourceDocumentIds(sourceId: string, afterId: string, limit: number): string[] {
    return this.db
      .prepare<[string, string, number], { document_id: string }>(
        `SELECT document_id FROM document_previews INDEXED BY document_previews_usage
          WHERE source_id = ? AND document_id > ? ORDER BY document_id LIMIT ?`,
      )
      .all(sourceId, afterId, limit)
      .map((row) => row.document_id);
  }

  /** Document ids with a preview, in id order after `afterId`, for the orphan sweep. */
  listDocumentIds(afterId: string, limit: number): string[] {
    return this.db
      .prepare<[string, number], { document_id: string }>(
        `SELECT document_id FROM document_previews WHERE document_id > ?
          ORDER BY document_id LIMIT ?`,
      )
      .all(afterId, limit)
      .map((row) => row.document_id);
  }

  /**
   * What each source's previews take, largest first. The first call reads an
   * index over every preview; later ones cost nothing.
   */
  usageBySource(): PreviewUsage[] {
    this.usage ??= new Map(
      this.db
        .prepare<[], PreviewUsage>(
          `SELECT source_id AS sourceId, COUNT(*) AS images, SUM(byte_length) AS bytes
             FROM document_previews INDEXED BY document_previews_usage
            GROUP BY source_id`,
        )
        .all()
        .map(({ sourceId, images, bytes }) => [sourceId, { images, bytes }]),
    );
    return [...this.usage]
      .map(([sourceId, taken]) => ({ sourceId, ...taken }))
      .sort((a, b) => b.bytes - a.bytes);
  }

  private tally(sourceId: string, images: number, bytes: number): void {
    if (!this.usage) return;
    const taken = this.usage.get(sourceId) ?? { images: 0, bytes: 0 };
    const now = { images: taken.images + images, bytes: taken.bytes + bytes };
    if (now.images > 0) this.usage.set(sourceId, now);
    else this.usage.delete(sourceId);
  }

  count(): number {
    return (
      this.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM document_previews").get()?.n ??
      0
    );
  }

  close(): void {
    this.db.close();
  }
}

function migrate(db: EncryptedSqliteDatabase, path: string): void {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version > PREVIEW_STORE_SCHEMA_VERSION) throw new PreviewStoreVersionError(path, version);
  if (version === PREVIEW_STORE_SCHEMA_VERSION) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS document_previews (
        document_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        content_type TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        captured_at TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        etag TEXT NOT NULL,
        stored_at TEXT NOT NULL,
        image BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS document_previews_source ON document_previews (source_id);
    `);
    db.pragma(`user_version = ${PREVIEW_STORE_SCHEMA_VERSION}`);
  })();
}

function toMeta(row: MetaRow): StoredPreviewMeta {
  return {
    documentId: row.document_id,
    sourceId: row.source_id,
    contentType: row.content_type as PreviewContentType,
    width: row.width,
    height: row.height,
    capturedAt: row.captured_at,
    byteLength: row.byte_length,
    etag: row.etag,
    storedAt: row.stored_at,
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
