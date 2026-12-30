// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createNestedClaimIndex } from "./nested-claims.js";
import { createRootChangeIndex } from "./root-changes.js";
import { createKnowledgeCueIndex } from "./cue-index.js";
import { migrateKnowledgeSourceRevisions } from "./source-revision.js";
import { installKnowledgeReconciliationTriggers } from "./reconciliation.js";
import type Database from "better-sqlite3";

/** Called by the shared schema migration. These tables use the gateway's encrypted store. */
export function createKnowledgeTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_nodes (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('wiki','root','loop','doc_annotation','person_annotation','observation')),
      owner_id TEXT,
      title TEXT NOT NULL,
      markdown TEXT NOT NULL,
      plain_text TEXT NOT NULL,
      revision INTEGER NOT NULL,
      meaning_revision INTEGER NOT NULL,
      meaning_hash TEXT NOT NULL,
      validity TEXT NOT NULL CHECK(validity IN ('current','stale')),
      metadata_json TEXT NOT NULL,
      fields_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_single_root ON knowledge_nodes(kind) WHERE kind='root';
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_owner ON knowledge_nodes(kind,owner_id) WHERE owner_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS knowledge_outcome_assessments (
      owner_id TEXT NOT NULL,
      policy TEXT NOT NULL, fingerprint TEXT NOT NULL, decision_id TEXT NOT NULL,
      review_batch_id TEXT, status TEXT NOT NULL CHECK(status IN ('pass','skip','unavailable')),
      retry_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(owner_id,fingerprint)
    );
    CREATE TABLE IF NOT EXISTS knowledge_outcome_assessment_sources (
      owner_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      document_id TEXT NOT NULL, PRIMARY KEY(owner_id,fingerprint,document_id),
      FOREIGN KEY(owner_id,fingerprint) REFERENCES knowledge_outcome_assessments(owner_id,fingerprint) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS knowledge_outcome_assessment_source ON knowledge_outcome_assessment_sources(document_id);
    CREATE TRIGGER IF NOT EXISTS knowledge_outcome_assessment_node_delete AFTER DELETE ON knowledge_nodes
      WHEN OLD.kind='loop' BEGIN
        DELETE FROM knowledge_outcome_assessments WHERE owner_id=COALESCE(OLD.owner_id,OLD.id);
      END;
    CREATE TABLE IF NOT EXISTS knowledge_claims (
      node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      text TEXT NOT NULL,
      parent_id TEXT,
      span_start INTEGER NOT NULL,
      span_end INTEGER NOT NULL,
      support_logic TEXT NOT NULL,
      attribution TEXT,
      modality TEXT NOT NULL DEFAULT 'observation',
      epistemic_status TEXT NOT NULL DEFAULT 'asserted',
      verification TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      meaning_revision INTEGER NOT NULL,
      meaning_hash TEXT NOT NULL,
      verifier TEXT,
      witness_refs_json TEXT NOT NULL DEFAULT '[]',
      valid_from INTEGER,
      valid_until INTEGER,
      PRIMARY KEY(node_id,id)
    );
    CREATE TABLE IF NOT EXISTS knowledge_dependencies (
      node_id TEXT NOT NULL,
      claim_id TEXT NOT NULL,
      ref TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_kind TEXT NOT NULL CHECK(target_kind IN ('source','node')),
      relation TEXT NOT NULL,
      input_version_json TEXT NOT NULL,
      PRIMARY KEY(node_id,claim_id,ref),
      FOREIGN KEY(node_id,claim_id) REFERENCES knowledge_claims(node_id,id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS knowledge_dependents ON knowledge_dependencies(target_kind,target_id);
    CREATE TABLE IF NOT EXISTS knowledge_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      revision TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_changes_entity ON knowledge_changes(entity_id);
    CREATE TABLE IF NOT EXISTS knowledge_revisions (
      node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, previous_revision INTEGER NOT NULL,
      title TEXT NOT NULL, markdown TEXT NOT NULL, plain_text TEXT NOT NULL,
      fields_json TEXT NOT NULL, validity TEXT NOT NULL,
      claims_json TEXT NOT NULL, diff_json TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(node_id,revision)
    );
    -- Everything a node's retained history ever cited, each target once, at
    -- the earliest revision that cited it. It is a set per node, not a
    -- per-revision snapshot: a target a later revision still cites has no
    -- second row. Readers ask which targets a node's history reaches (privacy
    -- closures) or whether any history cites a target; neither needs more.
    -- Rows leave only with the whole node (purge).
    CREATE TABLE IF NOT EXISTS knowledge_revision_dependencies (
      node_id TEXT NOT NULL, revision INTEGER NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
      PRIMARY KEY(node_id,revision,target_kind,target_id),
      FOREIGN KEY(node_id,revision) REFERENCES knowledge_revisions(node_id,revision) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS knowledge_revision_dependents ON knowledge_revision_dependencies(target_kind,target_id);
    CREATE TABLE IF NOT EXISTS knowledge_owner_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, owner_id TEXT NOT NULL,
      operation TEXT NOT NULL, changed_at INTEGER NOT NULL, UNIQUE(kind,owner_id)
    );
    CREATE TABLE IF NOT EXISTS knowledge_owner_write_guard (kind TEXT NOT NULL, owner_id TEXT NOT NULL, PRIMARY KEY(kind,owner_id));
    CREATE TABLE IF NOT EXISTS knowledge_projection_cleanup (document_id TEXT PRIMARY KEY,node_id TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_owner_withdraw_guard (owner_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS knowledge_owner_retire_guard (owner_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS knowledge_retired_loop_sources (loop_id TEXT NOT NULL, document_id TEXT NOT NULL, PRIMARY KEY(loop_id,document_id));
    CREATE INDEX IF NOT EXISTS knowledge_retired_source ON knowledge_retired_loop_sources(document_id,loop_id);
    CREATE TABLE IF NOT EXISTS knowledge_node_tombstones (id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
    -- Legacy owners the conversion sweep set aside: why, and the input
    -- fingerprint and retry time that make it eligible again.
    CREATE TABLE IF NOT EXISTS knowledge_conversion_deferrals (
      kind TEXT NOT NULL, owner_id TEXT NOT NULL, reason TEXT NOT NULL,
      input_fingerprint TEXT NOT NULL, attempts INTEGER NOT NULL,
      first_deferred_at INTEGER NOT NULL, last_attempt_at INTEGER NOT NULL,
      retry_at INTEGER NOT NULL, PRIMARY KEY(kind,owner_id)
    );
    CREATE TABLE IF NOT EXISTS knowledge_cascade_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL, revision TEXT NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(kind,target_kind,target_id,revision)
    );
    CREATE TABLE IF NOT EXISTS knowledge_cascade_frontier (
      job_id INTEGER NOT NULL REFERENCES knowledge_cascade_jobs(id) ON DELETE CASCADE,
      target_kind TEXT NOT NULL, target_id TEXT NOT NULL, after_node_id TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,target_kind,target_id)
    );
    CREATE INDEX IF NOT EXISTS knowledge_cascade_work ON knowledge_cascade_frontier(job_id,done);
    CREATE INDEX IF NOT EXISTS knowledge_cascade_jobs_kind ON knowledge_cascade_jobs(kind,id);
    CREATE TABLE IF NOT EXISTS knowledge_evidence (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL, content_hash TEXT NOT NULL,
      quote TEXT NOT NULL, span_start INTEGER NOT NULL, span_end INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_evidence_document ON knowledge_evidence(document_id);
    CREATE TABLE IF NOT EXISTS knowledge_source_revisions (
      document_id TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 0,
      source_context TEXT
    );
  `);
  createKnowledgeCueIndex(db);
  migrateKnowledgeSourceRevisions(db);
  if (
    !(db.prepare("PRAGMA table_info(knowledge_claims)").all() as Array<{ name: string }>).some(
      (column) => column.name === "witness_refs_json",
    )
  ) {
    db.exec("ALTER TABLE knowledge_claims ADD COLUMN witness_refs_json TEXT NOT NULL DEFAULT '[]'");
    // An older experimental proof did not retain its accepted alternative.
    db.exec(
      "UPDATE knowledge_claims SET verification='unverified',verifier=NULL WHERE support_logic='any' AND verification='verified'",
    );
  }
  const claimColumns = new Set(
    (db.prepare("PRAGMA table_info(knowledge_claims)").all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  for (const [name, definition] of [
    ["attribution", "TEXT"],
    ["modality", "TEXT NOT NULL DEFAULT 'observation'"],
    ["epistemic_status", "TEXT NOT NULL DEFAULT 'asserted'"],
  ])
    if (!claimColumns.has(name!))
      db.exec(`ALTER TABLE knowledge_claims ADD COLUMN ${name} ${definition}`);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='open_loops'").get())
    db.exec(`CREATE TRIGGER IF NOT EXISTS knowledge_outcome_assessment_owner_delete AFTER DELETE ON open_loops BEGIN
      DELETE FROM knowledge_outcome_assessments WHERE owner_id=OLD.id;
    END;`);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'").get())
    db.exec(`CREATE TRIGGER IF NOT EXISTS knowledge_outcome_assessment_source_delete BEFORE DELETE ON documents BEGIN
      DELETE FROM knowledge_outcome_assessments WHERE owner_id IN (SELECT owner_id FROM knowledge_outcome_assessment_sources WHERE document_id=OLD.id);
    END;`);
  installKnowledgeReconciliationTriggers(db);
  createRootChangeIndex(db);
  createNestedClaimIndex(db);
}
