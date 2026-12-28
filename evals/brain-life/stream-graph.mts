// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolveLink, resolveInboundLinks } from "@omnesis/gateway/src/domain/LinkGraphService.js";
import {
  relatedOriginals,
  type RecallFocus,
} from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import type { database } from "./replay.mjs";
import type { StreamDocument } from "./stream/index.js";

/** Populate only structural metadata explicitly present in the synthetic
 * stream. A thread resolves to one document, not an all-pairs clique. A
 * direct reply declares a document ID, as a provider-resolved edge would.
 * Read previews through the production reader. No semantic or gold edges. */
export function streamGraph(db: ReturnType<typeof database>) {
  // The production reader checks per-document tombstones before physical
  // deletion. This replay has one synthetic provider, one default stream
  // per channel, and uses the authored id as both external and local id.
  db.exec(`ALTER TABLE documents ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE documents ADD COLUMN provider_id TEXT NOT NULL DEFAULT 'synthetic';
  ALTER TABLE documents ADD COLUMN external_id TEXT GENERATED ALWAYS AS (id) VIRTUAL;
  ALTER TABLE documents ADD COLUMN stream_id TEXT NOT NULL DEFAULT '';
  CREATE TABLE removed_documents(
    provider_id TEXT NOT NULL, source_id TEXT NOT NULL, external_id TEXT NOT NULL,
    stream_id TEXT NOT NULL DEFAULT '', removed_at INTEGER NOT NULL, original_document_id TEXT,
    PRIMARY KEY(provider_id,source_id,external_id,stream_id));
  CREATE TABLE removed_sources(id TEXT PRIMARY KEY);
  CREATE TABLE refresh_meta(job TEXT PRIMARY KEY, dirty_version INTEGER, needs_refresh INTEGER);
  CREATE TABLE document_links(id INTEGER PRIMARY KEY,source_doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,link_type TEXT,
     normalized_target TEXT,target_doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL,resolved_at TEXT);
  CREATE INDEX outgoing ON document_links(source_doc_id,link_type);
  CREATE INDEX incoming ON document_links(target_doc_id,link_type);
  CREATE INDEX by_thread ON documents(json_extract(metadata,'$.extra.threadId'),source_id);
  CREATE INDEX by_conversation ON documents(json_extract(metadata,'$.extra.conversationId'),source_id);
  CREATE INDEX by_channel ON documents(source_id);`);
  const metadata = db.prepare("UPDATE documents SET metadata=? WHERE id=?");
  const exists = db.prepare("SELECT 1 FROM documents WHERE id=?");
  const write = db.prepare(
    "INSERT INTO document_links(source_doc_id,link_type,normalized_target,target_doc_id) VALUES (?,?,?,?)",
  );
  const pending = db.prepare(
    "UPDATE document_links SET target_doc_id=? WHERE target_doc_id IS NULL AND link_type='replies-to' AND normalized_target=?",
  );
  let readFailure: Error | undefined;
  return {
    add(d: StreamDocument) {
      pending.run(d.id, d.id);
      if (d.replyTo && d.replyTo !== d.id)
        write.run(d.id, "replies-to", d.replyTo, exists.get(d.replyTo) ? d.replyTo : null);
      if (!d.thread || d.thread === d.id) return;
      metadata.run(JSON.stringify({ extra: { threadId: d.thread } }), d.id);
      const edge = resolveLink(
        db,
        { type: "part-of-thread", rawTarget: d.thread, normalizedTarget: d.thread },
        d.channel,
        d.id,
        [],
      );
      write.run(d.id, "part-of-thread", d.thread, edge?.docId ?? null);
      resolveInboundLinks(db, d.id, null, d.channel, d.id);
    },
    read: async (ids: string[], focus?: RecallFocus) => {
      try {
        return relatedOriginals(db, ids, focus);
      } catch (error) {
        // Interactive recall can fall back to search alone. A replay with a
        // broken graph must stop before that fallback becomes a scored miss.
        readFailure =
          error instanceof Error ? error : new Error("Graph read failed", { cause: error });
        throw readFailure;
      }
    },
    assertHealthy() {
      if (readFailure) throw readFailure;
    },
  };
}
