// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { originalVisibilityClause } from "../../brain/knowledge/storage-source-fence.js";
import { readConversationEvidence } from "./evidence-projection.js";
import { OMNESIS_CHAT_SOURCE_ID, OMNESIS_CHAT_PROVIDER_ID } from "./ids.js";
import type Database from "better-sqlite3";

/** Bounded, ephemeral topic comparison. Never export queries, tool arguments,
 * snippets, conversation identifiers or assistant prose to a background run.
 * The callback tokenizes the authenticated request locally. */
export function recentRetrievalOutcomes(
  db: Database.Database,
  since: number,
  now: number,
  words: (text: string) => Set<string>,
) {
  const rows = db
    .prepare<[string, string], { id: string; content: string; at: string; providerId: string }>(
      `WITH sample AS MATERIALIZED (
       SELECT rowid AS rid FROM documents INDEXED BY idx_documents_source_id_updated_at
       WHERE source_id=? AND updated_at>=? ORDER BY updated_at DESC LIMIT 8
     )
     SELECT d.id,d.content,d.source_updated_at AS at,d.provider_id AS providerId
     FROM sample s CROSS JOIN documents d ON d.rowid=s.rid
     WHERE octet_length(d.content) <= 65536${originalVisibilityClause(db)}
       AND NOT EXISTS(SELECT 1 FROM removed_sources WHERE id=d.source_id)
       AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions WHERE document_id=d.id AND deleted=1)`,
    )
    .all(OMNESIS_CHAT_SOURCE_ID, new Date(since).toISOString());
  return rows.flatMap((row) => {
    if (row.providerId !== OMNESIS_CHAT_PROVIDER_ID) return [];
    const sealed = readConversationEvidence(db, row.id, row.content);
    // Unattributed historical outcomes cannot steer owner feedback. A
    // metadata-only save cannot move an older miss ahead of a recovery.
    if (!sealed) return [];
    const events = [...(sealed.priorRetrievals ?? [])];
    if (sealed.ownerTurnAt !== undefined && sealed.lastRetrieval)
      events.push({
        utterance: sealed.utterances.findLastIndex((u) => u.role === "user"),
        outcome: sealed.lastRetrieval,
        at: sealed.ownerTurnAt,
      });
    return events.flatMap(({ at, utterance, outcome }) => {
      const request = sealed.utterances[utterance];
      if (at < since || at > now || !(at <= Date.parse(row.at))) return [];
      if (request?.role !== "user" || request.end - request.start > 1600) return [];
      // No failure details or distinction between an empty search and a
      // refused proof are needed to select a later independent record.
      return [
        {
          terms: words(row.content.slice(request.start, request.end)),
          missed: outcome === "empty" || outcome === "proof_gap",
          at,
        },
      ];
    });
  });
}
