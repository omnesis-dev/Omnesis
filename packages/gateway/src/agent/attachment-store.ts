// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Encrypted binary store for Ask conversation attachments (`ask-attachments.db`).
 *
 * Mirrors `DocumentPreviewStore` (`previews.db`): kept in its own SQLite file
 * with its own wrapped DEK (`ask-attachments-db`) so multi-megabyte media
 * uploads never block the main `omnesis.db` writer thread, and conversation
 * JSON transcripts (`FsConversationStore`) stay small by referencing
 * `attachmentId` rather than embedding base64 payloads.
 *
 * Lifecycle:
 *   1. Client uploads bytes via `POST /agent/attachments` → `stage(...)` writes
 *      a row with `conversation_id = NULL`.
 *   2. Client submits a message referencing `attachmentIds` →
 *      `claimForConversation(ids, conversationId)` atomically binds staged rows
 *      to that conversation (idempotent if already bound to the same
 *      conversation; rejects IDs owned by another conversation).
 *   3. Conversation deletion / retention / history cleanup calls
 *      `deleteForConversation(conversationId)`.
 *   4. A periodic sweep calls `pruneStaleStaged(maxAgeMs)` to remove abandoned
 *      uploads that were never attached to a message.
 */

import { createHash, randomUUID } from "node:crypto";
import { ASK_ATTACHMENTS_STORE_SCHEMA_VERSION } from "@omnesis/core";
import { openEncryptedSqlite, type EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import type { AskAttachmentModality } from "@omnesis/core/models";

export interface StoredAskAttachmentMeta {
  id: string;
  conversationId: string | null;
  filename: string;
  mimeType: string;
  modality: AskAttachmentModality;
  byteLength: number;
  sha256: string;
  etag: string;
  createdAt: string;
}

export interface StoredAskAttachment extends StoredAskAttachmentMeta {
  bytes: Buffer;
}

export interface StageAskAttachmentInput {
  id?: string;
  filename: string;
  mimeType: string;
  modality: AskAttachmentModality;
  bytes: Uint8Array;
  createdAt?: string;
}

export class AskAttachmentStoreVersionError extends Error {
  readonly code = "ASK_ATTACHMENT_STORE_VERSION_UNSUPPORTED";
  constructor(path: string, found: number) {
    super(
      `Ask attachment store at ${path} has schema ${found}, newer than this build's ${ASK_ATTACHMENTS_STORE_SCHEMA_VERSION}`,
    );
    this.name = "AskAttachmentStoreVersionError";
  }
}

export class AskAttachmentNotFoundError extends Error {
  readonly code = "ATTACHMENT_NOT_FOUND";
  constructor(id: string) {
    super(`Attachment not found: ${id}`);
    this.name = "AskAttachmentNotFoundError";
  }
}

export class AskAttachmentOwnershipError extends Error {
  readonly code = "ATTACHMENT_OWNERSHIP_CONFLICT";
  constructor(id: string) {
    super(`Attachment ${id} belongs to another conversation`);
    this.name = "AskAttachmentOwnershipError";
  }
}

interface MetaRow {
  id: string;
  conversation_id: string | null;
  filename: string;
  mime_type: string;
  modality: string;
  byte_length: number;
  sha256: string;
  etag: string;
  created_at: string;
}

interface FullRow extends MetaRow {
  bytes: Buffer;
}

const META_COLUMNS =
  "id, conversation_id, filename, mime_type, modality, byte_length, sha256, etag, created_at";

function rowToMeta(row: MetaRow): StoredAskAttachmentMeta {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    filename: row.filename,
    mimeType: row.mime_type,
    modality: row.modality as AskAttachmentModality,
    byteLength: row.byte_length,
    sha256: row.sha256,
    etag: row.etag,
    createdAt: row.created_at,
  };
}

function rowToFull(row: FullRow): StoredAskAttachment {
  return {
    ...rowToMeta(row),
    bytes: Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes),
  };
}

function sanitizeFilename(raw: string): string {
  const base = raw
    .replace(/[\r\n\0]/g, "")
    .split(/[\\/]/)
    .pop()
    ?.trim();
  if (!base) return "attachment";
  return base.length > 200 ? base.slice(0, 200) : base;
}

export function askAttachmentUrl(conversationId: string, attachmentId: string): string {
  return `/agent/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export class AskAttachmentStore {
  private readonly db: EncryptedSqliteDatabase;

  private constructor(db: EncryptedSqliteDatabase) {
    this.db = db;
  }

  static open(path: string, key: Buffer | null): AskAttachmentStore {
    const db = openEncryptedSqlite(path, { key });
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = NORMAL");
      db.pragma("busy_timeout = 5000");
      migrate(db, path);
    } catch (err) {
      db.close();
      throw err;
    }
    return new AskAttachmentStore(db);
  }

  stage(input: StageAskAttachmentInput): StoredAskAttachmentMeta {
    const id = input.id ?? randomUUID();
    const filename = sanitizeFilename(input.filename);
    const bytes = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const etag = `"${sha256.slice(0, 32)}"`;
    const createdAt = input.createdAt ?? new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO ask_attachments
           (id, conversation_id, filename, mime_type, modality, byte_length, sha256, etag, created_at, bytes)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        filename,
        input.mimeType,
        input.modality,
        bytes.byteLength,
        sha256,
        etag,
        createdAt,
        bytes,
      );

    return {
      id,
      conversationId: null,
      filename,
      mimeType: input.mimeType,
      modality: input.modality,
      byteLength: bytes.byteLength,
      sha256,
      etag,
      createdAt,
    };
  }

  claimForConversation(ids: readonly string[], conversationId: string): StoredAskAttachmentMeta[] {
    if (ids.length === 0) return [];
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }

    const selectStmt = this.db.prepare<string, MetaRow>(
      `SELECT ${META_COLUMNS} FROM ask_attachments WHERE id = ?`,
    );
    const bindStmt = this.db.prepare(
      `UPDATE ask_attachments SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL`,
    );

    const claimTx = this.db.transaction((targetIds: string[]): StoredAskAttachmentMeta[] => {
      const result: StoredAskAttachmentMeta[] = [];
      for (const id of targetIds) {
        const row = selectStmt.get(id);
        if (!row) throw new AskAttachmentNotFoundError(id);
        if (row.conversation_id !== null && row.conversation_id !== conversationId) {
          throw new AskAttachmentOwnershipError(id);
        }
        if (row.conversation_id === null) {
          bindStmt.run(conversationId, id);
        }
        result.push({ ...rowToMeta(row), conversationId });
      }
      return result;
    });

    return claimTx(deduped);
  }

  getMeta(id: string): StoredAskAttachmentMeta | null {
    const row = this.db
      .prepare<string, MetaRow>(`SELECT ${META_COLUMNS} FROM ask_attachments WHERE id = ?`)
      .get(id);
    return row ? rowToMeta(row) : null;
  }

  getForConversation(conversationId: string, id: string): StoredAskAttachment | null {
    const row = this.db
      .prepare<[string, string], FullRow>(
        `SELECT ${META_COLUMNS}, bytes FROM ask_attachments WHERE id = ? AND conversation_id = ?`,
      )
      .get(id, conversationId);
    return row ? rowToFull(row) : null;
  }

  getManyForConversation(
    conversationId: string,
    ids: readonly string[],
  ): Map<string, StoredAskAttachment> {
    const out = new Map<string, StoredAskAttachment>();
    if (ids.length === 0) return out;
    const stmt = this.db.prepare<[string, string], FullRow>(
      `SELECT ${META_COLUMNS}, bytes FROM ask_attachments WHERE id = ? AND conversation_id = ?`,
    );
    for (const id of ids) {
      if (out.has(id)) continue;
      const row = stmt.get(id, conversationId);
      if (row) out.set(id, rowToFull(row));
    }
    return out;
  }

  deleteForConversation(conversationId: string): number {
    const info = this.db
      .prepare(`DELETE FROM ask_attachments WHERE conversation_id = ?`)
      .run(conversationId);
    return info.changes;
  }

  pruneStaleStaged(maxAgeMs: number, nowMs = Date.now()): number {
    const cutoff = new Date(nowMs - Math.max(0, maxAgeMs)).toISOString();
    const info = this.db
      .prepare(`DELETE FROM ask_attachments WHERE conversation_id IS NULL AND created_at < ?`)
      .run(cutoff);
    return info.changes;
  }

  close(): void {
    this.db.close();
  }
}

function migrate(db: EncryptedSqliteDatabase, path: string): void {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version > ASK_ATTACHMENTS_STORE_SCHEMA_VERSION) {
    throw new AskAttachmentStoreVersionError(path, version);
  }
  if (version === ASK_ATTACHMENTS_STORE_SCHEMA_VERSION) return;

  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ask_attachments (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        modality TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        etag TEXT NOT NULL,
        created_at TEXT NOT NULL,
        bytes BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ask_attachments_conversation
        ON ask_attachments (conversation_id);
      CREATE INDEX IF NOT EXISTS idx_ask_attachments_staged
        ON ask_attachments (created_at)
        WHERE conversation_id IS NULL;
    `);
    db.pragma(`user_version = ${ASK_ATTACHMENTS_STORE_SCHEMA_VERSION}`);
  })();
}
