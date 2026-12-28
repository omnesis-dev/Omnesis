// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf } from "@omnesis/types";
import { getSourceDocumentProfile } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
type Peer = { documentId: string; direction: "inbound" | "outbound"; edgeType: "replies-to" };
const MAX_MEMBERS = 32;
const indexed = new WeakSet<Db>();

function value(field: unknown, path: string): unknown {
  if (typeof path !== "string" || !path || path.length > 256) return;
  for (const key of path.split(".")) {
    if (!field || typeof field !== "object" || Array.isArray(field) || !Object.hasOwn(field, key))
      return;
    field = (field as Record<string, unknown>)[key];
  }
  return field;
}
function identifier(v: unknown) {
  return typeof v === "string" && v.length > 0 && v.length <= 512 && v.trim() === v ? v : undefined;
}

/** Local navigation only. Providers describe the opaque keys they already
 * stored. Do not resync a source or persist a second copy of its headers.
 * Thread membership narrows an indexed seek and never establishes a reply.
 * Call inside the caller's snapshot after authorizing the seed. */
export function messageReplies(db: Db, source: string, from: string, check?: () => void): Peer[] {
  check?.();
  // Minimal replay databases may have only the evidence tables. An
  // unindexed fallback here would scan the corpus on every arrival.
  if (!indexed.has(db)) {
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_documents_thread_id'",
        )
        .get()
    )
      return [];
    indexed.add(db);
  }
  const spec = getSourceDocumentProfile(db, sourceTypeOf(source))?.messageReply;
  if (
    !spec ||
    typeof spec.documentType !== "string" ||
    !spec.documentType ||
    spec.messageIdPath === spec.inReplyToPath ||
    isCognitionAuthoredDocument(source, spec.documentType)
  )
    return [];
  check?.();
  const seed = db
    .prepare<[string, string], { thread: unknown; provider: string; stream: string }>(
      `
    SELECT json_extract(d.metadata,'$.extra.threadId') thread,d.provider_id provider,d.stream_id stream
    FROM documents d WHERE d.id=? AND d.source_id=? AND ${boundedOriginalHeaderSql}`,
    )
    .get(from, source);
  const thread = identifier(seed?.thread);
  if (!seed || !thread) return [];
  check?.();
  const rows = db
    .prepare<
      [string, string, number],
      {
        id: string;
        metadata: string | null;
        provider: string;
        stream: string;
        part: number | null;
        deleted: number;
      }
    >(
      `
    SELECT d.id,d.provider_id provider,d.stream_id stream,c.part,
      CASE WHEN ${boundedOriginalHeaderSql} THEN d.metadata END metadata,
      COALESCE(r.deleted,0) deleted
    FROM documents d INDEXED BY idx_documents_thread_id
    LEFT JOIN document_continuations c ON c.document_id=d.id
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE d.source_id=? AND json_extract(d.metadata,'$.extra.threadId')=? LIMIT ?`,
    )
    .all(source, thread, MAX_MEMBERS + 1);
  if (rows.length > MAX_MEMBERS) return [];
  const messages = new Map<string, { key: string; parent?: string }>();
  const owners = new Map<string, string | null>();
  for (const row of rows) {
    check?.();
    if (
      row.provider !== seed.provider ||
      row.stream !== seed.stream ||
      row.deleted ||
      (row.part !== null && row.part !== 1)
    )
      continue;
    // An oversized envelope could contain an indistinguishable duplicate.
    if (!row.metadata) return [];
    const meta: unknown = JSON.parse(row.metadata);
    if (value(meta, "documentType") !== spec.documentType) continue;
    const draft = spec.draftPath ? value(meta, spec.draftPath) : undefined;
    if (draft !== undefined && draft !== false) continue;
    const key = identifier(value(meta, spec.messageIdPath));
    if (!key) continue;
    messages.set(row.id, { key, parent: identifier(value(meta, spec.inReplyToPath)) });
    owners.set(key, owners.has(key) ? null : row.id);
  }
  const self = messages.get(from);
  if (!self || owners.get(self.key) !== from) return [];
  const peers: Peer[] = [];
  for (const [documentId, other] of messages) {
    if (documentId === from || owners.get(other.key) !== documentId) continue;
    const parent = self.parent === other.key,
      child = other.parent === self.key;
    if (parent !== child)
      peers.push({
        documentId,
        direction: parent ? "outbound" : "inbound",
        edgeType: "replies-to",
      });
  }
  return peers;
}
