// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import type Database from "better-sqlite3";

// Inputs to captureOwnerOrientation, the page note and the owner profile.
// Track publications and removals as well as edits. A new pending input
// can disqualify an old claim without changing its text or source version.
// Keep the original-document and graph checks separate from this clock.
const inputs = [
  "documents",
  "knowledge_source_revisions",
  "removed_sources",
  "removed_documents",
  "conversation_evidence_projections",
  "knowledge_evidence",
  "knowledge_nodes",
  "knowledge_claims",
  "knowledge_dependencies",
  "knowledge_node_tombstones",
  "knowledge_cascade_jobs",
  "knowledge_owner_changes",
  "observation_related_loops",
  "knowledge_routing_hints",
  "knowledge_revisions",
  "knowledge_checkpoints",
  "knowledge_cues",
  "knowledge_cue_owners",
  "knowledge_cue_pending",
  "open_loops",
  "open_loop_docs",
  "lab_features",
  "document_temporal_projections",
  "pending_source_pages",
  "people",
  "person_annotations",
  "person_annotation_evidence",
] as const;

const triggers = inputs.flatMap((table) =>
  ["INSERT", "UPDATE", "DELETE"].map((op) => {
    // Link extraction, indexing progress and interaction counters do not
    // change the snapshot. Metadata (such as an RSVP) and identity do.
    const columns =
      op !== "UPDATE"
        ? ""
        : table === "documents"
          ? " OF rowid,_rowid_,oid,id,provider_id,source_id,external_id,stream_id,title,content,content_hash,extracted_content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at,source_url,partition_key,source_version"
          : table === "people"
            ? " OF id,is_self,merged_into"
            : "";
    const name = `knowledge_orientation_${table}_${op.toLowerCase()}`;
    return {
      name,
      sql: `CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${op}${columns} ON ${table}
      BEGIN UPDATE knowledge_reconciliation_revisions SET revision=revision+1
            WHERE collection='owner_orientation'; END`,
    };
  }),
);

export function seedOrientationRevision(db: Database.Database): void {
  db.exec(
    "INSERT OR IGNORE INTO knowledge_reconciliation_revisions(collection) VALUES('owner_orientation')",
  );
}

/** Install after table rebuilds and the conversation projection. Restore
 * also takes this path when an older backup lacks the singleton. */
export function installOrientationRevision(db: Database.Database): void {
  seedOrientationRevision(db);
  for (const trigger of triggers) db.exec(trigger.sql);
}

/** Check on first use and after each schema change. A routine index
 * rebuild can change the cookie without losing any triggers. */
export function orientationCoverage(db: Database.Database) {
  let checked: number | undefined;
  let complete = false;
  return (schema: number) => {
    if (schema !== checked) {
      const count = db
        .prepare<[number, string]>(
          `SELECT count(*) FROM sqlite_master
        WHERE type='trigger' AND (SELECT schema_version FROM pragma_schema_version)=?
          AND name IN (SELECT value FROM json_each(?))`,
        )
        .pluck()
        .get(schema, JSON.stringify(triggers.map((t) => t.name)));
      complete = count === triggers.length;
      checked = schema;
    }
    return complete;
  };
}
