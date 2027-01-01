// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { originalVisibilityClause } from "../../brain/knowledge/storage-source-fence.js";
import { readConversationEvidence } from "./evidence-projection.js";
import { OMNESIS_CHAT_SOURCE_ID, OMNESIS_CHAT_PROVIDER_ID } from "./ids.js";
import type { ConversationEvidenceProjection } from "./evidence-projection.js";
import type Database from "better-sqlite3";

type Outcome = NonNullable<ConversationEvidenceProjection["lastRetrieval"]>;

/** Bounded, ephemeral topic comparison. Never export queries, tool arguments,
 * snippets, conversation identifiers or assistant prose to a background run.
 * The callback tokenizes the authenticated request locally. */
export function recentRetrievalOutcomes(
  db: Database.Database,
  since: number,
  now: number,
  words: (text: string) => Set<string>,
) {
  return readRecentOutcomes(db, since, now, (outcome, at, request) => ({
    terms: words(request()),
    missed: outcome === "empty" || outcome === "proof_gap",
    at,
  }));
}

/** Count the same sealed sample before topic matching, without extracting
 * any request text or disclosing per-conversation outcomes. */
export function recentRetrievalOutcomeCounts(db: Database.Database, since: number, now: number) {
  const outcomes = readRecentOutcomes(db, since, now, (outcome) => outcome);
  const empty = outcomes.filter((outcome) => outcome === "empty").length;
  const proofGap = outcomes.filter((outcome) => outcome === "proof_gap").length;
  return { total: outcomes.length, missed: empty + proofGap, empty, proofGap };
}

function readRecentOutcomes<T>(
  db: Database.Database,
  since: number,
  now: number,
  project: (outcome: Outcome, at: number, request: () => string) => T,
): T[] {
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
      return [project(outcome, at, () => row.content.slice(request.start, request.end))];
    });
  });
}
