// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Consumption provenance — which observations/loops were built on which annotation
 * PRIORS. One `cognition_consumption_edges` row per (prior annotation →
 * dependent observation/loop) pair, recorded mechanically by the Brain tool
 * layer: "consumed" means the model explicitly declared that the annotation
 * materially informed that particular observation/loop mutation. The declaration
 * is accepted only when the prior was actually surfaced earlier in the run
 * (through `annotation_search`, a prompt-inlined prior, or self-memory).
 *
 * The edges are the teeth's lookup table: when a prior is invalidated or
 * superseded, the provenance-recheck sweep walks its LIVE dependents and
 * enqueues a re-examination instead of leaving them silently resting on a
 * dead belief. Edges reference their endpoints by id only (no FKs — observations
 * and loops hard-delete on their own lifecycles, and a dangling edge is
 * simply never returned by the live-dependent reads).
 *
 * House style matches the sibling stores: plain functions over a
 * better-sqlite3 handle, explicit `now`, single-writer in production.
 */

import { randomUUID } from "node:crypto";
import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { pendingRemovalClause } from "../knowledge/storage-source-fence.js";
import { knowledgeSourceRevisionSql } from "../knowledge/source-revision.js";
import { persistOutcomeAssessment } from "../knowledge/outcome-assessment.js";
import {
  isKnowledgeOwnerReadable,
  knowledgeOwnerReadPredicate,
} from "../knowledge/storage-fence.js";
import { provenanceRecheckDedupeKey } from "../run-payloads.js";
import {
  outcomeWriteConflict,
  type OutcomeWriteFence,
  type OutcomeWriteConflict,
} from "./outcome-write-fence.js";
import { getDocAnnotation } from "./annotations.js";
import { getPersonAnnotation } from "./person-annotations.js";
import { transitionObservation } from "./observations.js";
import {
  temporalObservationCurrent,
  type TemporalObservationPair,
} from "./temporal-observation.js";
import { enqueueCognitionRun } from "./run-queue.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

/**
 * DDL — idempotent, so it is called both from `runSchemaSetup` (fresh
 * installs) and from the numbered migration that introduced it (upgrades),
 * exactly like `createAnnotationStorageTables`.
 */
export function createConsumptionEdgesTables(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cognition_consumption_edges (
      prior_store TEXT NOT NULL,
      prior_annotation_id TEXT NOT NULL,
      dependent_kind TEXT NOT NULL,
      dependent_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (prior_store, prior_annotation_id, dependent_kind, dependent_id)
    )
  `);
  // "What was this observation/loop built on" — the recheck prompt's claim-time read.
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_cognition_consumption_dependent ON cognition_consumption_edges(dependent_kind, dependent_id)",
  );
}

/** Which annotation store a prior lives in. */
export type ConsumptionPriorStore = "doc" | "person";

/** What kind of cognition output depends on a prior. */
export type ConsumptionDependentKind = "observation" | "loop";

/** One prior→dependent edge as the tool layer records it. */
export interface ConsumptionEdgeInput {
  priorStore: ConsumptionPriorStore;
  priorAnnotationId: string;
  dependentKind: ConsumptionDependentKind;
  dependentId: string;
  /** The first run known to have made this dependent rely on the prior. */
  runId: string;
}

/** Priors selected by one output mutation, before its dependent id is known. */
export interface ConsumptionDependencyContext {
  /** Trusted loop snapshot for asynchronous outcome judgments. */
  outcomeFence?: OutcomeWriteFence;
  /** Noticing captures every original citation before asynchronous scoring. */
  observationSources?: readonly { id: string; sourceId: string; revision: string }[];
  /** Two exact annotations and the original chosen to support each one. */
  temporalPair?: TemporalObservationPair;
  priors: readonly {
    priorStore: ConsumptionPriorStore;
    priorAnnotationId: string;
  }[];
  runId: string;
}

export type ConsumptionMutationResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      conflict?: OutcomeWriteConflict;
      dead: Array<{ priorStore: ConsumptionPriorStore; priorAnnotationId: string }>;
    };

/**
 * Record a batch of edges in one transaction. `INSERT OR IGNORE` on the
 * (prior, dependent) tuple: re-recording the same dependency — a later
 * update of the same observation in the same run, or a retried run — is a no-op,
 * and the FIRST run to record the pair keeps the attribution. Returns how
 * many edges were newly inserted.
 */
export function recordConsumptionEdges(
  db: Db,
  edges: readonly ConsumptionEdgeInput[],
  now: number,
): number {
  if (edges.length === 0) return 0;
  const insert = db.prepare<[string, string, string, string, string, number]>(
    `INSERT OR IGNORE INTO cognition_consumption_edges
       (prior_store, prior_annotation_id, dependent_kind, dependent_id, run_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const txn = db.transaction((): number => {
    let inserted = 0;
    for (const e of edges) {
      inserted += insert.run(
        e.priorStore,
        e.priorAnnotationId,
        e.dependentKind,
        e.dependentId,
        e.runId,
        now,
      ).changes;
    }
    return inserted;
  });
  return txn();
}

/**
 * Validate selected priors, mutate one output, and insert its edges in one
 * writer transaction. This closes the invalidation race between a dependent
 * write and its provenance becoming visible to the recheck sweep.
 */
export function mutateWithConsumptionDependencies<T>(
  db: Db,
  context: ConsumptionDependencyContext,
  dependentKind: ConsumptionDependentKind,
  dependentId: string,
  now: number,
  mutate: () => T,
): ConsumptionMutationResult<T> {
  const txn = db.transaction((): ConsumptionMutationResult<T> => {
    if (context.observationSources || context.temporalPair) {
      // The note schema permits up to 100 citations including unquoted
      // originals. Seek each document, generation and tombstone by key.
      const sources = context.observationSources;
      if (
        dependentKind !== "observation" ||
        !sources?.length ||
        sources.length > 100 ||
        (context.temporalPair &&
          !temporalObservationCurrent(db, context.temporalPair, sources, now))
      )
        return { ok: false, dead: [], conflict: "evidence_changed" };
      const current = db.prepare<
        [string, string],
        { revision: string; kind: string | null; harness: string | null }
      >(
        `SELECT ${knowledgeSourceRevisionSql()} AS revision, json_extract(d.metadata, '$.documentType') AS kind,
            json_extract(d.metadata, '$.extra.harness') AS harness FROM documents d
          WHERE d.id=? AND d.source_id=?
          AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions WHERE document_id=d.id AND deleted=1)
          ${pendingRemovalClause(db)}`,
      );
      if (
        sources.some(({ id, sourceId, revision }) => {
          // Classification may change without changing the quoted bytes.
          const row = current.get(id, sourceId);
          return (
            !row ||
            row.revision !== revision ||
            !!row.harness ||
            isCognitionAuthoredDocument(sourceId, row.kind)
          );
        })
      )
        return { ok: false, dead: [], conflict: "evidence_changed" };
    }
    if (context.outcomeFence) {
      if (dependentKind !== "loop") return { ok: false, dead: [], conflict: "outcome_changed" };
      const conflict = outcomeWriteConflict(db, dependentId, context.outcomeFence);
      if (conflict) return { ok: false, dead: [], conflict };
    }
    const dead = context.priors.filter(({ priorStore, priorAnnotationId }) => {
      const annotation =
        priorStore === "doc"
          ? getDocAnnotation(db, priorAnnotationId)
          : getPersonAnnotation(db, priorAnnotationId);
      return annotation === null || annotation.invalidatedAt !== null;
    });
    if (dead.length > 0) return { ok: false, dead: [...dead] };

    const value = mutate();
    if (value !== null) {
      if (dependentKind === "loop" && context.outcomeFence?.assessment)
        persistOutcomeAssessment(
          db,
          dependentId,
          context.outcomeFence.assessment,
          context.outcomeFence.sources,
          now,
        );
      recordConsumptionEdges(
        db,
        context.priors.map((prior) => ({
          ...prior,
          dependentKind,
          dependentId,
          runId: context.runId,
        })),
        now,
      );
    }
    return { ok: true, value };
  });
  return txn();
}

/**
 * Hard-retract one annotation and durably enqueue rechecks for every live
 * output that consumed it, in the same writer transaction. The historical
 * edges deliberately remain: once the annotation row is gone they are the
 * claim-time signal that the prior was hard-retracted, and the recheck prompt
 * renders them without retaining the deleted claim text.
 *
 * Serializing the dependent read, delete, and outbox inserts with output
 * mutations closes both races: an output committed first is captured here;
 * an output attempted after this transaction observes a missing prior and is
 * refused by `mutateWithConsumptionDependencies`.
 */
export function retractAnnotationWithDependentRechecks(
  db: Db,
  store: ConsumptionPriorStore,
  annotationId: string,
  now: number,
  retract: () => boolean,
): boolean {
  const txn = db.transaction((): boolean => {
    const dependents = listLiveDependentsForAnnotation(db, store, annotationId);
    if (!retract()) return false;
    for (const dependent of dependents) recheckDependent(db, dependent.kind, dependent.id, now);
    return true;
  });
  return txn();
}

/**
 * React to a dependent whose prior died. A loop gets a provenance recheck run;
 * an open observation is simply dropped as stale — it is a short-lived note,
 * and the next relevant run can note it again from current evidence.
 */
function recheckDependent(
  db: Db,
  kind: ConsumptionDependentKind,
  dependentId: string,
  now: number,
): void {
  if (kind === "observation") {
    transitionObservation(db, dependentId, { state: "dropped", reason: "stale" }, now);
    return;
  }
  enqueueCognitionRun(
    db,
    {
      id: `run_${randomUUID()}`,
      kind: "feedback",
      payload: {
        recheckDependentKind: kind,
        recheckDependentId: dependentId,
        recheckGeneration: randomUUID(),
      },
      dedupeKey: provenanceRecheckDedupeKey(kind, dependentId),
    },
    now,
  );
}

/**
 * One-time upgrade repair for hard retracts performed before they had a
 * transactional recheck outbox. Missing priors retain only their edge ids;
 * enqueueing by live dependent is enough because the prompt re-reads every
 * consumed prior and renders missing rows as hard-retracted.
 */
export function enqueueRechecksForMissingConsumptionPriors(db: Db, now: number): number {
  const dependents = db
    .prepare<[], { dependent_kind: string; dependent_id: string }>(
      `SELECT DISTINCT e.dependent_kind, e.dependent_id
         FROM cognition_consumption_edges e
         LEFT JOIN doc_annotations d
           ON e.prior_store = 'doc' AND d.id = e.prior_annotation_id
         LEFT JOIN person_annotations p
           ON e.prior_store = 'person' AND p.id = e.prior_annotation_id
         LEFT JOIN observations b
           ON e.dependent_kind = 'observation' AND b.id = e.dependent_id
         LEFT JOIN open_loops l
           ON e.dependent_kind = 'loop' AND l.id = e.dependent_id
        WHERE ((e.prior_store = 'doc' AND d.id IS NULL)
            OR (e.prior_store = 'person' AND p.id IS NULL))
          AND (b.id IS NOT NULL OR l.id IS NOT NULL)
          AND ${knowledgeOwnerReadPredicate(db, "e.dependent_id")}`,
    )
    .all();
  for (const dependent of dependents)
    recheckDependent(
      db,
      dependent.dependent_kind as ConsumptionDependentKind,
      dependent.dependent_id,
      now,
    );
  return dependents.length;
}

/** One live dependent of a prior, title-enriched for the operator surface. */
export interface ConsumptionDependentRow {
  kind: ConsumptionDependentKind;
  id: string;
  runId: string;
  createdAt: number;
  /** The dependent observation/loop's current title. */
  title: string;
}

/**
 * The LIVE dependents of one annotation — edges whose observation/loop row still
 * exists (a hard-deleted dependent simply drops out; its edge is inert).
 * Newest-recorded first.
 */
export function listLiveDependentsForAnnotation(
  db: Db,
  store: ConsumptionPriorStore,
  annotationId: string,
  options: {
    limit?: number;
    before?: { createdAt: number; kind: ConsumptionDependentKind; id: string };
  } = {},
): ConsumptionDependentRow[] {
  // Mixed directions, so no single row-value comparison: bound the leading
  // column, then exclude the cursor's own tie and what precedes it.
  const cursor = options.before
    ? `AND e.created_at <= ?
       AND NOT (e.created_at = ? AND (e.dependent_kind, e.dependent_id) <= (?, ?))`
    : "";
  const params: Array<string | number> = [store, annotationId];
  if (options.before) {
    params.push(
      options.before.createdAt,
      options.before.createdAt,
      options.before.kind,
      options.before.id,
    );
  }
  const limit = options.limit === undefined ? "" : "LIMIT ?";
  if (options.limit !== undefined) params.push(options.limit);
  return db
    .prepare<
      (string | number)[],
      {
        dependent_kind: string;
        dependent_id: string;
        run_id: string;
        created_at: number;
        title: string;
      }
    >(
      `SELECT e.dependent_kind, e.dependent_id, e.run_id, e.created_at,
              COALESCE(b.summary, l.title) AS title
         FROM cognition_consumption_edges e
         LEFT JOIN observations b ON e.dependent_kind = 'observation' AND b.id = e.dependent_id
         LEFT JOIN open_loops l ON e.dependent_kind = 'loop' AND l.id = e.dependent_id
        WHERE e.prior_store = ? AND e.prior_annotation_id = ?
          AND (b.id IS NOT NULL OR l.id IS NOT NULL)
          AND ${knowledgeOwnerReadPredicate(db, "e.dependent_id")}
          ${cursor}
        ORDER BY e.created_at DESC, e.dependent_kind ASC, e.dependent_id ASC
        ${limit}`,
    )
    .all(...params)
    .map((r) => ({
      kind: r.dependent_kind as ConsumptionDependentKind,
      id: r.dependent_id,
      runId: r.run_id,
      createdAt: r.created_at,
      title: r.title,
    }));
}

/** Count live dependents without materialising their titles/payloads. */
export function countLiveDependentsForAnnotation(
  db: Db,
  store: ConsumptionPriorStore,
  annotationId: string,
): number {
  return (
    db
      .prepare<[string, string], { n: number }>(
        `SELECT COUNT(*) AS n
           FROM cognition_consumption_edges e
           LEFT JOIN observations b ON e.dependent_kind = 'observation' AND b.id = e.dependent_id
           LEFT JOIN open_loops l ON e.dependent_kind = 'loop' AND l.id = e.dependent_id
          WHERE e.prior_store = ? AND e.prior_annotation_id = ?
            AND (b.id IS NOT NULL OR l.id IS NOT NULL)
          AND ${knowledgeOwnerReadPredicate(db, "e.dependent_id")}`,
      )
      .get(store, annotationId)?.n ?? 0
  );
}

/** One consumed prior of a dependent, with its current lifecycle state. */
export interface ConsumedPriorRow {
  store: ConsumptionPriorStore;
  annotationId: string;
  /** False when the prior was invalidated/superseded (or hard-retracted). */
  live: boolean;
  /** Claim fields, still readable on soft-dead rows; null after a retract. */
  claimType: string | null;
  claimText: string | null;
  /** The successor annotation when the prior was superseded; else null. */
  supersededBy: string | null;
}

/**
 * Every prior a dependent consumed, joined to the prior's CURRENT lifecycle
 * state — the provenance-recheck prompt's claim-time read, so the run judges
 * present reality (which priors are dead NOW), not a snapshot from enqueue
 * time. A hard-retracted prior surfaces as dead with null claim fields.
 */
export function listConsumedPriorsForDependent(
  db: Db,
  kind: ConsumptionDependentKind,
  dependentId: string,
): ConsumedPriorRow[] {
  if (!isKnowledgeOwnerReadable(db, dependentId)) return [];
  return db
    .prepare<
      [string, string],
      {
        prior_store: string;
        prior_annotation_id: string;
        invalidated_at: number | null;
        known: number;
        claim_type: string | null;
        claim_text: string | null;
        superseded_by: string | null;
      }
    >(
      `SELECT e.prior_store, e.prior_annotation_id,
              COALESCE(d.invalidated_at, p.invalidated_at) AS invalidated_at,
              (d.id IS NOT NULL OR p.id IS NOT NULL) AS known,
              COALESCE(d.claim_type, p.claim_type) AS claim_type,
              COALESCE(d.claim_text, p.claim_text) AS claim_text,
              COALESCE(d.superseded_by, p.superseded_by) AS superseded_by
         FROM cognition_consumption_edges e
         LEFT JOIN doc_annotations d ON e.prior_store = 'doc' AND d.id = e.prior_annotation_id
          AND ${knowledgeOwnerReadPredicate(db, "d.id")}
         LEFT JOIN person_annotations p ON e.prior_store = 'person' AND p.id = e.prior_annotation_id
          AND ${knowledgeOwnerReadPredicate(db, "p.id")}
        WHERE e.dependent_kind = ? AND e.dependent_id = ?
        ORDER BY e.created_at ASC`,
    )
    .all(kind, dependentId)
    .map((r) => ({
      store: r.prior_store as ConsumptionPriorStore,
      annotationId: r.prior_annotation_id,
      live: r.known !== 0 && r.invalidated_at === null,
      claimType: r.claim_type,
      claimText: r.claim_text,
      supersededBy: r.superseded_by,
    }));
}

/** One newly-dead prior with a live dependent — the recheck sweep's unit. */
export interface DeadPriorDependentRow {
  priorStore: ConsumptionPriorStore;
  priorAnnotationId: string;
  /** When the prior died (its `invalidated_at`). */
  invalidatedAt: number;
  dependentKind: ConsumptionDependentKind;
  dependentId: string;
}

/**
 * Priors that died (invalidated OR superseded — both stamp `invalidated_at`)
 * inside the (`sinceExclusive`, `until`] window and still have LIVE
 * dependents, ordered oldest death first — the provenance-recheck sweep's
 * watermark scan. Hard retracts leave no row to join and are handled
 * synchronously by `retractAnnotationWithDependentRechecks` instead.
 */
export function listDeadPriorDependents(
  db: Db,
  opts: { sinceExclusive: number; until: number },
): DeadPriorDependentRow[] {
  const one = (store: ConsumptionPriorStore, table: string): DeadPriorDependentRow[] =>
    db
      .prepare<
        [number, number],
        {
          prior_annotation_id: string;
          invalidated_at: number;
          dependent_kind: string;
          dependent_id: string;
        }
      >(
        `SELECT e.prior_annotation_id, a.invalidated_at, e.dependent_kind, e.dependent_id
           FROM cognition_consumption_edges e
           JOIN ${table} a ON a.id = e.prior_annotation_id
           LEFT JOIN observations b ON e.dependent_kind = 'observation' AND b.id = e.dependent_id
           LEFT JOIN open_loops l ON e.dependent_kind = 'loop' AND l.id = e.dependent_id
          WHERE e.prior_store = '${store}'
            AND a.invalidated_at IS NOT NULL AND a.invalidated_at > ? AND a.invalidated_at <= ?
            AND (b.id IS NOT NULL OR l.id IS NOT NULL)
          AND ${knowledgeOwnerReadPredicate(db, "e.dependent_id")}`,
      )
      .all(opts.sinceExclusive, opts.until)
      .map((r) => ({
        priorStore: store,
        priorAnnotationId: r.prior_annotation_id,
        invalidatedAt: r.invalidated_at,
        dependentKind: r.dependent_kind as ConsumptionDependentKind,
        dependentId: r.dependent_id,
      }));
  return [...one("doc", "doc_annotations"), ...one("person", "person_annotations")].sort(
    (a, b) => a.invalidatedAt - b.invalidatedAt,
  );
}
