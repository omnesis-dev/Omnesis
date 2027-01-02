// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Migrations identified by key.
 *
 * Every migration after the numbered chain (`LEGACY_SCHEMA_HEAD`) lives here.
 * A database records the keys it has applied in `applied_migrations`, and the
 * runner applies, in list order, every key it has not. A key is permanent: a
 * migration ported from a fork or cherry-picked onto a release branch keeps
 * its key, so a database that already ran it never runs it again under
 * another name. An obsolete migration becomes a no-op tombstone under the
 * same key rather than being removed.
 *
 * Because a release branch or a fork can apply these in a different order
 * than this list does, each `up` must reach the same schema whichever of the
 * other migrations already ran; the convergence test
 * (`migration-convergence.test.ts`) replays every recorded release's order to
 * prove it. Like every migration, `up` must also be idempotent.
 *
 * To add one, append an entry whose key is today's date and a short name, and
 * decide `invalidatesSourceCursors` explicitly.
 */

import { createHash } from "node:crypto";
import { createMorningDeliveryTable } from "../brain/storage/morning-delivery.js";
import { createNestedClaimIndex } from "../brain/knowledge/nested-claims.js";
import { createRootChangeIndex } from "../brain/knowledge/root-changes.js";
import { seedOrientationRevision } from "../brain/knowledge/orientation-version.js";
import {
  createOrientationDeadlineIndex,
  createOrientationPageIndex,
  createOrientationSlotIndex,
} from "../brain/knowledge/orientation-index.js";
import {
  createKnowledgeSourceContextIndex,
  createKnowledgeSourceSupportIndex,
  migrateKnowledgeAnswerRoutes,
  migrateCompactKnowledgeCues,
  migrateKnowledgeCues,
  migrateRoutingPairs,
} from "../brain/knowledge/cue-index.js";
import { createShareTables } from "../shares/storage.js";
import {
  addRealtimeCallingLabFeature,
  addImageUnderstandingLabFeature,
  addSignInAnywhereLabFeature,
  addSourceFiltersLabFeature,
  initializeLabFlags,
} from "../lab/store.js";
import { createScopePolicyStore } from "../access/scope-policy-store.js";
import { createDocumentFilterNamesTable } from "../access/filter-names.js";
import {
  createDocumentFilterValueTables,
  createFilterValueQueueTriggers,
} from "../access/filter-values.js";
import { createSourceFilterIndexingTable } from "../access/filter-indexing.js";
import { removeUnusedLegacyScopeFloor } from "../access/scope-storage-floor.js";
import { createAnswerScopeSchema } from "../privacy/answer-scope-schema.js";
import { addContentPassGone, addSourceContentPasses } from "./migration-source-content-passes.js";
import { addFilterListEquivalence } from "./migration-filter-list-equivalence.js";
import { addAnswerAgentAppApprovalsColumn } from "./migration-agent-app-approvals.js";
import { invalidateFilterIdentifierProjections } from "./migration-filter-identifier-projection.js";
import { addRetainedSyncCursor } from "./migration-retained-sync-cursor.js";
import { migrateWatchLifecycle } from "./migration-watch-lifecycle.js";
import { addWatchApprovalNotificationReadiness } from "./migration-watch-approval-notifications.js";
import { createMembershipInventoryTables } from "./migration-membership-inventories.js";
import { createReplicaSnapshotObservationsTable } from "./migration-replica-snapshot-observations.js";
import { addApprovalHookAttribution } from "./migration-approval-hook.js";
import { migrateMcpWatchEvents } from "./migration-mcp-watch-events.js";
import { migrateWatchFiringDelivery } from "./migration-watch-firing-delivery.js";
import { addWatchAgentHostColumns } from "./migration-watch-agent-hosts.js";
import { addWatchHookColumns } from "./migration-watch-hooks.js";
import { createMcpEventStreamTables } from "./migration-mcp-event-streams.js";
import { addEventPollStoppedTold, createMcpEventPollTable } from "./migration-mcp-event-polls.js";
import { createWatchInstructionsTable } from "./migration-watch-instructions.js";
import { createWatchDecisionAuditIndex } from "./migration-watch-decision-audit.js";
import { addSourceVersionDeclarations } from "./migration-source-version-declarations.js";
import { addSourceFilterLists } from "./migration-source-filter-lists.js";
import { addSourceVersion } from "./migration-source-version.js";
import { addInventoryFullRead } from "./migration-inventory-full-read.js";
import { createWatchActivityByWatchIndexes } from "./migration-watch-activity-by-watch.js";
import { KEYED_SCHEMA_VERSION } from "./schema-version.js";
import { createDocumentDeletionsTable } from "./document-deletions.js";
import { createDocumentCaptionsTable } from "./document-captions.js";
import { createSourceFrontiersTable } from "./repositories/SourceFrontierRepository.js";
import { createPictureDocumentIndex } from "./picture-documents.js";
import { addDocumentItemTranscribed, createDocumentItemTables } from "./document-items.js";
import type { Db } from "./types.js";

export interface KeyedMigration {
  /** `YYYY-MM-DD-short-name`. Unique and never reused or renamed. */
  readonly key: string;
  /** One-line description, used in logs and `applied_migrations.description`. */
  readonly description: string;
  /**
   * Runs `up` outside the runner's transaction, for SQLite's 12-step rebuild
   * of a table other tables reference. Such a migration owns its BEGIN/COMMIT
   * and verifies itself with `PRAGMA foreign_key_check` before committing; the
   * runner records the key only after `up` returns.
   */
  readonly ownTransaction?: boolean;
  /**
   * The migration changes how the gateway interprets a stored sync cursor, so
   * a gateway that does not know it must not resume from a cursor written
   * after it. Required on every keyed migration: each one is decided on.
   * Cursor writes are stamped with every flagged key the writing build knows
   * (`CURSOR_COMPAT_KEYS`), and a gateway that does not know one of a row's
   * keys resets that source.
   */
  readonly invalidatesSourceCursors: boolean;
  /** Imperative body. Runs inside a transaction unless `ownTransaction` is set. */
  up(db: Db): void;
}

/**
 * The keyed migrations a database has applied, one row per key. Created by
 * `runSchemaSetup` and again, in the same transaction, when the runner puts a
 * database into keyed mode.
 */
export function createAppliedMigrationsTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS applied_migrations (
      key TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL
    )
  `);
}

export function tableExists(db: Db, table: string): boolean {
  return (
    db
      .prepare<[string], { present: number }>(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table) !== undefined
  );
}

export function hasColumn(db: Db, table: string, column: string): boolean {
  return db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .some((row) => row.name === column);
}

/**
 * A value that changes whenever a migration is applied to `db`: the
 * `user_version` of a numbered database, or a digest of the applied keys of a
 * keyed one. Stores derived from `omnesis.db` compare it with the value they
 * last reconciled against.
 */
export function migrationGeneration(db: Db): string {
  const version =
    db.prepare<[], { user_version: number }>("PRAGMA user_version").get()?.user_version ?? 0;
  if (version !== KEYED_SCHEMA_VERSION) return String(version);
  const keys = tableExists(db, "applied_migrations")
    ? db
        .prepare<[], { key: string }>("SELECT key FROM applied_migrations ORDER BY key")
        .all()
        .map((row) => row.key)
    : [];
  return `keyed:${createHash("sha256").update(keys.join("\n")).digest("hex").slice(0, 16)}`;
}

/** The shape every key takes. */
export const MIGRATION_KEY_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Only the previous verifier can reuse a selected passage after this
// check. A prior build may still write that verifier after a downgrade,
// so an unmarked old selection must never be enough on its own.
export function qualifyLegacyPassages(db: Db): void {
  if (!tableExists(db, "knowledge_evidence")) return;
  // One document lookup per distinct chosen passage. A byte past the
  // first match finds overlapping copies without treating the stored
  // UTF-16 position as a SQLite character offset.
  db.exec(`WITH chosen AS MATERIALIZED (
    SELECT d.node_id,d.claim_id,d.target_id,
      substr(d.ref,instr(d.ref,'#evidence:')+length('#evidence:')) AS evidence_id
    FROM knowledge_dependencies d
    CROSS JOIN knowledge_claims c ON c.node_id=d.node_id AND c.id=d.claim_id
    WHERE d.target_kind='source' AND d.relation='supports'
      AND instr(d.ref,'#evidence:')>0
      AND c.verification='verified'
      AND c.verifier IN ('contextual-entailment-verifier-v5','annotation-context-verifier-v3')
      AND (c.support_logic!='any' OR d.ref IN (SELECT value FROM json_each(c.witness_refs_json)))
  ), single AS MATERIALIZED (
    SELECT e.id FROM (SELECT DISTINCT target_id,evidence_id FROM chosen) x
    CROSS JOIN knowledge_evidence e ON e.id=x.evidence_id AND e.document_id=x.target_id
    CROSS JOIN documents s ON s.id=e.document_id AND s.content_hash=e.content_hash
    WHERE instr(CAST(s.content AS BLOB),CAST(e.quote AS BLOB))>0
      AND instr(substr(CAST(s.content AS BLOB),
        instr(CAST(s.content AS BLOB),CAST(e.quote AS BLOB))+1),CAST(e.quote AS BLOB))=0
  )
  UPDATE knowledge_claims SET verifier=verifier||'-unique'
  WHERE (node_id,id) IN (
    SELECT node_id,claim_id FROM chosen
    GROUP BY node_id,claim_id HAVING MIN(evidence_id IN (SELECT id FROM single))=1
  )`);
}

/**
 * Ordered keyed migrations. Append only; see the module comment.
 */
export const KEYED_MIGRATIONS: readonly KeyedMigration[] = [
  {
    key: "2026-12-01-sync-cursor-compat-keys",
    description: "stamp each sync cursor with the keyed migrations that changed cursors",
    invalidatesSourceCursors: false,
    up(db) {
      if (!hasColumn(db, "sync_state", "cursor_compat_keys")) {
        db.exec("ALTER TABLE sync_state ADD COLUMN cursor_compat_keys TEXT NOT NULL DEFAULT ''");
      }
    },
  },
  {
    key: "2026-12-02-realtime-calling-lab",
    description: "add the explicit real-time calling Lab opt-in",
    invalidatesSourceCursors: false,
    up: addRealtimeCallingLabFeature,
  },
  {
    key: "2026-12-02-mcp-watch-events",
    description:
      "let MCP connections own watches: grant-owned subscriptions, and the MCP Events tables",
    // Rebuilds `subscriptions`, which other tables reference, so it toggles
    // foreign keys and owns its transaction.
    ownTransaction: true,
    invalidatesSourceCursors: false,
    up: migrateMcpWatchEvents,
  },
  {
    key: "2026-12-02-watch-firing-delivery",
    description: "record what became of each watch firing: route, delivered, handled, gave up",
    invalidatesSourceCursors: false,
    up: migrateWatchFiringDelivery,
  },
  {
    key: "2026-12-02-watch-agent-hosts",
    description:
      "record the agent host agent that keeps each connection watch, and the connection's own hook",
    invalidatesSourceCursors: false,
    up: addWatchAgentHostColumns,
  },
  {
    key: "2026-12-03-watch-hooks",
    description: "let a watch deliver to its own hook: a signed webhook or a Claude scheduled task",
    invalidatesSourceCursors: false,
    up: addWatchHookColumns,
  },
  {
    key: "2026-12-03-mcp-event-streams",
    description: "record MCP Events push streams and the delivery tickets that open one per watch",
    invalidatesSourceCursors: false,
    up: createMcpEventStreamTables,
  },
  {
    key: "2026-12-03-watch-instructions",
    description:
      "keep what a connection's watch says to do when it fires, and a change waiting for the owner",
    invalidatesSourceCursors: false,
    up: createWatchInstructionsTable,
  },
  {
    key: "2026-12-03-snapshot-membership-coverage",
    description: "retain full-history membership authority on corroborated omission evidence",
    invalidatesSourceCursors: false,
    up(db) {
      for (const table of ["document_absences", "replica_deletion_claims"]) {
        if (!hasColumn(db, table, "membership_coverage"))
          db.exec(`ALTER TABLE ${table} ADD COLUMN membership_coverage TEXT
            CHECK (membership_coverage IS NULL OR membership_coverage = 'all-history')`);
        if (!hasColumn(db, table, "membership_coverage_nonce"))
          db.exec(`ALTER TABLE ${table} ADD COLUMN membership_coverage_nonce TEXT`);
      }
      createReplicaSnapshotObservationsTable(db);
      // Older keyed binaries may reopen additive migrations. Their writes must
      // not leave a certificate on evidence they changed without coverage.
      db.exec(`CREATE TRIGGER IF NOT EXISTS document_absences_revoke_coverage
        AFTER UPDATE OF observations, first_absent_at, last_absent_at, generation, provider_id, source_id, stream_id, external_id ON document_absences
        WHEN OLD.membership_coverage IS NOT NULL AND NEW.membership_coverage_nonce IS OLD.membership_coverage_nonce
        BEGIN UPDATE document_absences SET membership_coverage = NULL WHERE document_id = NEW.document_id; END;
        CREATE TRIGGER IF NOT EXISTS replica_claims_revoke_coverage
        AFTER UPDATE OF omissions, first_omitted_at, last_omitted_at, role, namespace, source_id, external_id, device_id ON replica_deletion_claims
        WHEN OLD.membership_coverage IS NOT NULL AND NEW.membership_coverage_nonce IS OLD.membership_coverage_nonce
        BEGIN UPDATE replica_deletion_claims SET membership_coverage = NULL
          WHERE namespace = NEW.namespace AND source_id = NEW.source_id
            AND external_id = NEW.external_id AND device_id = NEW.device_id; END;`);
    },
  },
  {
    key: "2026-12-03-staged-membership-inventories",
    description: "stage bounded whole-source membership with replay-safe scope generations",
    invalidatesSourceCursors: false,
    up: createMembershipInventoryTables,
  },
  {
    key: "2026-12-03-approval-hook-attribution",
    description: "attribute watch privacy decisions to the configured approval service",
    invalidatesSourceCursors: false,
    up: addApprovalHookAttribution,
  },
  {
    key: "2026-12-04-watch-lifecycle-events",
    description: "keep watch lifecycle receipts in the connection event log",
    ownTransaction: true,
    invalidatesSourceCursors: false,
    up: migrateWatchLifecycle,
  },
  {
    key: "2026-12-04-watch-approval-notification-readiness",
    description: "publish watch owner prompts only after privacy policy settlement",
    invalidatesSourceCursors: false,
    up: addWatchApprovalNotificationReadiness,
  },
  {
    key: "2026-12-02-document-deletions",
    description: "record each document a sync deletes, for readers that hear of it afterwards",
    invalidatesSourceCursors: false,
    up(db) {
      createDocumentDeletionsTable(db);
    },
  },
  {
    key: "2026-12-06-watch-decision-audit",
    description: "index owner decisions on watch instruction changes for the Audit page",
    invalidatesSourceCursors: false,
    up: createWatchDecisionAuditIndex,
  },
  {
    key: "2026-12-07-watch-activity-by-watch",
    description: "index connection events, watch calls and decisions by watch for the Audit filter",
    invalidatesSourceCursors: false,
    up: createWatchActivityByWatchIndexes,
  },
  {
    key: "2026-12-06-source-version-declarations",
    description: "record the source version of each published profile and a source's resync cost",
    invalidatesSourceCursors: false,
    up: addSourceVersionDeclarations,
  },
  {
    key: "2026-12-06-source-filter-lists",
    description: "store the lists collectors publish for a source's filterable fields",
    invalidatesSourceCursors: false,
    up: addSourceFilterLists,
  },
  {
    key: "2026-12-06-source-version",
    description: "record the source version on every document, cursor row and inventory",
    // A cursor row's source version says which version its last page was
    // written at; the cursor itself reads the same. A gateway that does not
    // know this writes version 0, which a filter treats as not yet re-read.
    invalidatesSourceCursors: false,
    up: addSourceVersion,
  },
  {
    key: "2026-12-06-inventory-full-read",
    description: "record when an enumeration had read everything its source holds",
    invalidatesSourceCursors: false,
    up: addInventoryFullRead,
  },
  {
    // Saved source filters, with the triggers that keep a gateway built
    // before them from widening a filtered level, and what a filtered Answer
    // read, checked again before the answer is released. New tables only.
    key: "2026-12-06-source-filters",
    description: "store saved source filters and what a filtered Answer read",
    invalidatesSourceCursors: false,
    up(db) {
      createScopePolicyStore(db);
      createAnswerScopeSchema(db);
    },
  },
  {
    // New tables and triggers only. The rows of the records already stored
    // are cut by the background pass, a bounded batch at a time, so an
    // upgrade does not hold the writer for a read of every record.
    key: "2026-12-06-document-filter-values",
    description: "keep the filter details of every record as indexed rows",
    invalidatesSourceCursors: false,
    up: createDocumentFilterValueTables,
  },
  {
    // Source filters become a Lab opt-in, and the work that keeps what they
    // read runs only while it is on or a filter is saved. The triggers on the
    // access tables come with the first saved filter instead of here. A database that
    // already holds a saved filter keeps the editor it was saved with.
    key: "2026-12-08-source-filters-lab",
    description: "add the explicit source filters Lab opt-in and gate filter indexing on it",
    invalidatesSourceCursors: false,
    up(db) {
      addSourceFiltersLabFeature(db);
      createSourceFilterIndexingTable(db);
      createFilterValueQueueTriggers(db, "replace");
      removeUnusedLegacyScopeFloor(db);
      const saved =
        db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'access_scope_policy_sources'",
          )
          .get() !== undefined &&
        db.prepare("SELECT 1 FROM access_scope_policy_sources LIMIT 1").get() !== undefined;
      if (saved) initializeLabFlags(db, { sourceFilters: true });
    },
  },
  {
    key: "2026-12-09-filter-list-equivalence",
    description: "retain source-declared equivalent item ids for explicit picker selections",
    invalidatesSourceCursors: false,
    up: addFilterListEquivalence,
  },
  {
    key: "2026-12-09-filter-identifier-projection",
    description: "rebuild gated people filter projections with the revisioned identifier reader",
    invalidatesSourceCursors: false,
    up: invalidateFilterIdentifierProjections,
  },
  {
    key: "2026-12-09-retained-sync-cursor",
    description:
      "retain one pre-reset cursor for a source's identity bootstrap until a new page commits",
    invalidatesSourceCursors: false,
    up: addRetainedSyncCursor,
  },
  {
    key: "2026-12-14-document-items",
    description:
      "store the separately authored items a document declares, and the parts of a split document",
    invalidatesSourceCursors: false,
    up(db) {
      createDocumentItemTables(db);
    },
  },
  {
    key: "2026-12-16-mcp-event-polls",
    description: "record when each keeper of connection watches last polled for its firings",
    invalidatesSourceCursors: false,
    up: createMcpEventPollTable,
  },
  {
    key: "2026-12-18-mcp-elicitation",
    description:
      "no-op: the option it stored is the agent_app_approvals column of 2026-12-20-agent-app-approvals",
    invalidatesSourceCursors: false,
    up() {},
  },
  {
    key: "2026-12-20-agent-app-approvals",
    description:
      "store where each Answer rule's connections may ask for an approval inside the agent's app",
    invalidatesSourceCursors: false,
    up: addAnswerAgentAppApprovalsColumn,
  },
  {
    key: "2026-12-21-document-filter-names",
    description:
      "store the names each record's mentions carry, for searches of the filter people picker",
    invalidatesSourceCursors: false,
    up: createDocumentFilterNamesTable,
  },
  {
    key: "2026-12-26-sign-in-anywhere-lab",
    description: "add the explicit Sign in from any device Lab opt-in",
    invalidatesSourceCursors: false,
    up: addSignInAnywhereLabFeature,
  },
  {
    key: "2026-12-26-document-captions",
    description: "store the descriptions the image-captioner model writes of pictures",
    invalidatesSourceCursors: false,
    up: createDocumentCaptionsTable,
  },
  {
    // The offers it writes name sources that hold documents by then; a source
    // added later never needs one.
    key: "2026-12-26-source-content-passes",
    description:
      "record the resyncs limited to one kind of content, and offer pictures on stored sources",
    invalidatesSourceCursors: false,
    up: addSourceContentPasses,
  },
  {
    key: "2026-12-24-note-shares",
    description: "Store ordered note attachments and pending share extraction work",
    invalidatesSourceCursors: false,
    up: createShareTables,
  },
  {
    key: "2026-12-27-knowledge-decision-batch",
    description: "look up decisions by maintenance batch without scanning the decision ledger",
    invalidatesSourceCursors: false,
    up(db) {
      db.exec(`CREATE INDEX IF NOT EXISTS knowledge_decision_batch
        ON knowledge_decisions(batch_id) WHERE batch_id IS NOT NULL`);
    },
  },
  {
    key: "2026-12-28-discovery-admission-counts",
    description: "cover historical admission counts without fetching every source work row",
    invalidatesSourceCursors: false,
    up(db) {
      db.exec(`CREATE INDEX IF NOT EXISTS knowledge_work_admission
        ON knowledge_work(subject_kind,reason,status,last_error)
        WHERE subject_kind='source' AND reason IN ('discovery','upgrade')`);
    },
  },
  {
    key: "2026-12-28-picture-documents",
    description: "list the documents that are pictures without reading every document",
    invalidatesSourceCursors: false,
    up: createPictureDocumentIndex,
  },
  {
    key: "2026-12-28-image-understanding-lab",
    description: "add the explicit Image Understanding Lab opt-in",
    invalidatesSourceCursors: false,
    up: addImageUnderstandingLabFeature,
  },
  {
    key: "2026-12-29-content-pass-gone",
    description: "count the files of a content pass that no later pass can read either",
    invalidatesSourceCursors: false,
    up: addContentPassGone,
  },
  {
    key: "2026-12-29-event-poll-stopped-told",
    description: "remember when the owner was told that an app stopped checking its watches",
    invalidatesSourceCursors: false,
    up: addEventPollStoppedTold,
  },
  {
    key: "2026-12-30-document-item-transcribed",
    description: "mark the items whose words are the transcript of a recording",
    invalidatesSourceCursors: false,
    up: addDocumentItemTranscribed,
  },
  {
    key: "2026-12-30-source-frontiers",
    description: "keep how current each contributing device leaves each source",
    invalidatesSourceCursors: false,
    up: createSourceFrontiersTable,
  },
  {
    key: "2026-12-27-knowledge-reconciliation-cues",
    description: "Index active memory subjects for later evidence and unresolved questions",
    invalidatesSourceCursors: false,
    up: migrateKnowledgeCues,
  },
  {
    key: "2026-12-27-knowledge-claim-routes",
    description: "Keep separate outcomes for related evidence on the same synthesis page",
    invalidatesSourceCursors: false,
    up: migrateRoutingPairs,
  },
  {
    key: "2026-12-27-knowledge-answer-routes",
    description: "Bound the lookup of unresolved evidence for a selected claim",
    invalidatesSourceCursors: false,
    up: migrateKnowledgeAnswerRoutes,
  },
  {
    key: "2026-12-28-knowledge-answer-witnesses",
    description: "Keep cited corrections subject to the current proof",
    invalidatesSourceCursors: false,
    up: migrateKnowledgeAnswerRoutes,
  },
  {
    key: "2026-12-28-knowledge-answer-source-seeks",
    description: "Seek the current generation of each source challenging a claim",
    invalidatesSourceCursors: false,
    up: migrateKnowledgeAnswerRoutes,
  },
  {
    key: "2026-12-28-knowledge-source-support",
    description: "Bound reverse lookups of claims supported by a linked original",
    invalidatesSourceCursors: false,
    up: createKnowledgeSourceSupportIndex,
  },
  {
    key: "2026-12-28-knowledge-compact-cues",
    description: "Rebuild derived terms with binary keys and one identity per owner",
    invalidatesSourceCursors: false,
    up: migrateCompactKnowledgeCues,
  },
  {
    key: "2026-12-28-knowledge-active-deadlines",
    description: "Seek active task deadlines for local day and week summaries",
    invalidatesSourceCursors: false,
    up: createOrientationDeadlineIndex,
  },
  {
    key: "2026-12-29-knowledge-route-revision",
    description: "Invalidate bound owner context on changed evidence routes",
    invalidatesSourceCursors: false,
    up(db) {
      // A familiar document can challenge a second claim without a new
      // source, discovery or wiki revision. Count decisions monotonically
      // even when a transaction deletes and reuses the same key.
      db.exec(
        "INSERT OR IGNORE INTO knowledge_reconciliation_revisions(collection) VALUES('owner_routes')",
      );
      for (const op of ["INSERT", "UPDATE", "DELETE"]) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS knowledge_route_clock_${op.toLowerCase()}
          AFTER ${op} ON knowledge_routing_hints BEGIN
            UPDATE knowledge_reconciliation_revisions SET revision=revision+1 WHERE collection='owner_routes';
          END`);
      }
    },
  },
  {
    key: "2026-12-29-knowledge-brief-pages",
    description: "Seek recent wiki pages eligible for owner highlights across archive edits",
    invalidatesSourceCursors: false,
    up: createOrientationPageIndex,
  },
  {
    key: "2026-12-29-knowledge-brief-slots",
    description: "Seek active scheduled and asserted dates before sampling owner highlights",
    invalidatesSourceCursors: false,
    up: createOrientationSlotIndex,
  },
  {
    key: "2026-12-29-knowledge-root-changes",
    description: "Keep recent changes visible when multiple updates share one overview review",
    invalidatesSourceCursors: false,
    up: createRootChangeIndex,
  },
  {
    key: "2026-12-30-knowledge-pending-owner",
    description: "Seek pending owner edits while checking a claim or task and its ancestors",
    invalidatesSourceCursors: false,
    up(db) {
      db.exec(
        "CREATE INDEX IF NOT EXISTS knowledge_pending_owner ON knowledge_owner_changes(owner_id)",
      );
    },
  },
  {
    key: "2026-12-30-observation-source-generation",
    description: "Remember which generation of each original an observation covered",
    invalidatesSourceCursors: false,
    up(db) {
      if (
        tableExists(db, "observation_citations") &&
        !hasColumn(db, "observation_citations", "source_generation")
      )
        db.exec("ALTER TABLE observation_citations ADD COLUMN source_generation INTEGER");
    },
  },
  {
    key: "2026-12-30-morning-delivery",
    description:
      "Bind a published morning message to its original selection across interrupted sends",
    invalidatesSourceCursors: false,
    up: createMorningDeliveryTable,
  },
  {
    key: "2026-12-30-observation-temporal-pair",
    description: "Keep the time entries and supporting links behind an overlap observation",
    invalidatesSourceCursors: false,
    up(db) {
      if (tableExists(db, "observations") && !hasColumn(db, "observations", "temporal_pair_json"))
        db.exec("ALTER TABLE observations ADD COLUMN temporal_pair_json TEXT");
    },
  },
  {
    key: "2026-12-30-knowledge-quote-positions",
    description: "Preserve older proofs only when each selected passage is unique",
    invalidatesSourceCursors: false,
    up: qualifyLegacyPassages,
  },
  {
    key: "2026-12-30-knowledge-nested-claims",
    description: "Index enclosed claims for scoped witness checks",
    invalidatesSourceCursors: false,
    up(db) {
      if (tableExists(db, "knowledge_claims")) createNestedClaimIndex(db);
    },
  },
  {
    key: "2026-12-30-annotation-receipts",
    description: "Tie fresh annotation approvals to the checked wording and originals",
    invalidatesSourceCursors: false,
    up(db) {
      for (const table of ["doc_annotations", "person_annotations"]) {
        if (tableExists(db, table) && !hasColumn(db, table, "verification_receipt"))
          db.exec(`ALTER TABLE ${table} ADD COLUMN verification_receipt TEXT`);
      }
    },
  },
  {
    key: "2026-12-31-knowledge-source-context",
    description: "Seek claims using a direct reply's parent as context",
    invalidatesSourceCursors: false,
    up: createKnowledgeSourceContextIndex,
  },
  {
    key: "2027-01-01-owner-orientation-version",
    description: "Track changes to the inputs of the owner’s live chat context",
    invalidatesSourceCursors: false,
    up: seedOrientationRevision,
  },
];

/**
 * Every migration of `list` that changes how cursors are read, as a cursor
 * stamp: the keys sorted and joined by commas, or `''` when there are none.
 * Every such key matters, not only the newest: a release branch can carry a
 * later cursor-changing migration without an earlier one.
 */
export function cursorChangingKeys(list: readonly KeyedMigration[]): string {
  return list
    .filter((m) => m.invalidatesSourceCursors)
    .map((m) => m.key)
    .sort()
    .join(",");
}

/** The keys a cursor stamp names. */
export function stampKeys(stamp: string): string[] {
  return stamp === "" ? [] : stamp.split(",");
}

/**
 * Every keyed migration this build knows that changes how cursors are read,
 * or `''` while none does. Every cursor write stamps it on
 * `sync_state.cursor_compat_keys`.
 */
export const CURSOR_COMPAT_KEYS: string = cursorChangingKeys(KEYED_MIGRATIONS);
