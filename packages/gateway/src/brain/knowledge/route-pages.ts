// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { KnowledgeStorageError } from "./types.js";
import type Database from "better-sqlite3";

const PREFIX = "knowledge:route:";
const END = "knowledge:route;";
export const ROUTE_PAGE_SIZE = 32;

export interface RouteKey {
  sourceId: string;
  sourceRevision: string;
  claimId: string;
}
export interface RouteReview {
  nodeId: string;
  batchId: string;
  inputFingerprint: string;
  revision: number;
  review: boolean;
}

const pendingReview = z.strictObject({
  nodeId: z.string().min(1),
  batchId: z.string().min(1),
  inputFingerprint: z.string().min(1),
  revision: z.number().int().positive().safe(),
  review: z.boolean(),
  cursor: z.strictObject({ offset: z.number().int().nonnegative().safe(), after: z.string() }),
});
export type PendingReview = z.infer<typeof pendingReview>;
type Position = PendingReview["cursor"];
export type RouteVersions = Readonly<Record<string, string | number>>;
interface Slice {
  keys: RouteKey[];
  next: Position | null;
}
export interface RoutePage extends Slice {
  pending: PendingReview;
}

/** A discovery with no claim pairs is common on old pages. The foreign key
 * bounds hints by discovery targets. When those fit on one page, skip ordinary
 * dependencies without probing them. The cursor retains the original offsets
 * even if a target is later deleted. */
function sparseTargets(db: Database.Database, nodeId: string, count: number) {
  if (count <= ROUTE_PAGE_SIZE) return;
  const rows = db
    .prepare<[string, number], { source_id: string }>(
      "SELECT source_id FROM knowledge_discovery_targets WHERE node_id=? LIMIT ?",
    )
    .all(nodeId, ROUTE_PAGE_SIZE + 1);
  if (rows.length > ROUTE_PAGE_SIZE) return;
  return new Set(rows.map((row) => "source:" + row.source_id));
}

/** The source list is already durable and immutable under this fingerprint.
 * Seek into the claim portion of each source-generation primary key. Limit
 * both empty probes and raw rows, before testing eligibility or outcomes. */
export function routeSlice(
  db: Database.Database,
  nodeId: string,
  versions: RouteVersions,
  limit: number,
  cursor: Position = { offset: 0, after: "" },
  entries = Object.keys(versions),
): Slice {
  const targets = sparseTargets(db, nodeId, entries.length);
  const select = db.prepare<[string, string, string, string, number], { claim_id: string }>(
    `SELECT claim_id FROM knowledge_routing_hints
      WHERE source_id=? AND source_revision=? AND node_id=? AND claim_id>?
      ORDER BY claim_id LIMIT ?`,
  );
  const keys: RouteKey[] = [];
  let { offset, after } = cursor;
  let probes = 0;
  while (offset < entries.length) {
    const ref = entries[offset]!;
    if (targets && !targets.has(ref)) {
      offset++;
      after = "";
      continue;
    }
    if (probes++ >= ROUTE_PAGE_SIZE || keys.length === limit)
      return { keys, next: { offset, after } };
    const sourceRevision = versions[ref];
    if (ref.startsWith("source:") && typeof sourceRevision === "string") {
      const sourceId = ref.slice(7);
      const rows = select.all(sourceId, sourceRevision, nodeId, after, limit - keys.length + 1);
      for (const { claim_id: claimId } of rows) {
        if (keys.length === limit) return { keys, next: { offset, after } };
        keys.push({ sourceId, sourceRevision, claimId });
        after = claimId;
      }
    }
    offset++;
    after = "";
  }
  return { keys, next: null };
}

export function routeVersions(
  db: Database.Database,
  review: Pick<RouteReview, "nodeId" | "batchId" | "inputFingerprint">,
): RouteVersions {
  const row = db
    .prepare<[string, string, string], { versions: string }>(
      "SELECT input_versions_json versions FROM knowledge_frontier WHERE batch_id=? AND node_id=? AND input_fingerprint=?",
    )
    .get(review.batchId, review.nodeId, review.inputFingerprint);
  if (!row) throw new KnowledgeStorageError("revision_conflict", "Missing reconciliation frontier");
  return JSON.parse(row.versions) as RouteVersions;
}

// The work ledger can be absent on isolated canonical stores. Only cache
// a positive check, as schema setup can install it later on this handle.
const workStores = new WeakSet<Database.Database>();
function hasWorkLedger(db: Database.Database) {
  if (workStores.has(db)) return true;
  if (
    !db
      .prepare(
        "SELECT 1 FROM main.sqlite_master WHERE type='table' AND name='knowledge_checkpoints'",
      )
      .get()
  )
    return false;
  workStores.add(db);
  return true;
}

export function pendingRouteReview(db: Database.Database, id?: string): PendingReview | undefined {
  if (!hasWorkLedger(db)) return;
  const row =
    id === undefined
      ? db
          .prepare<[string, string], { id: string; value_json: string }>(
            "SELECT id,value_json FROM main.knowledge_checkpoints WHERE id>=? AND id<? ORDER BY id LIMIT 1",
          )
          .get(PREFIX, END)
      : db
          .prepare<[string], { id: string; value_json: string }>(
            "SELECT id,value_json FROM main.knowledge_checkpoints WHERE id=?",
          )
          .get(PREFIX + id);
  if (!row) return;
  const pending = pendingReview.parse(JSON.parse(row.value_json));
  if (PREFIX + pending.nodeId !== row.id || JSON.stringify(pending) !== row.value_json)
    throw new KnowledgeStorageError("revision_conflict", "Invalid reconciliation checkpoint");
  return pending;
}

/** A continuation projects from this exact edit and the original status of
 * each unanswered claim. Keep both stable until its final page commits. */
export function assertRouteReviewComplete(db: Database.Database, nodeId: string) {
  if (!nodeId.startsWith("source:") && pendingRouteReview(db, nodeId))
    throw new KnowledgeStorageError(
      "revision_conflict",
      "A prior reconciliation is finishing. Request the next frontier before retrying.",
    );
}

export function queueRouteReview(db: Database.Database, pending: PendingReview) {
  db.prepare(
    `INSERT INTO knowledge_checkpoints(id,value_json,revision,updated_at)
    SELECT ?,?,1,updated_at FROM knowledge_nodes WHERE id=?`,
  ).run(PREFIX + pending.nodeId, JSON.stringify(pendingReview.parse(pending)), pending.nodeId);
}

export function clearRouteReview(db: Database.Database, nodeId?: string) {
  // A seed exports from an attached database. Never fall through to an
  // imported checkpoint table when the destination omitted it.
  if (!hasWorkLedger(db)) return;
  if (nodeId !== undefined)
    db.prepare("DELETE FROM main.knowledge_checkpoints WHERE id=?").run(PREFIX + nodeId);
  else db.prepare("DELETE FROM main.knowledge_checkpoints WHERE id>=? AND id<?").run(PREFIX, END);
}

/** The cursor contains neither document identities nor prose. A page
 * belongs to a single accepted edit, even across a restart or a batch
 * handoff. Remove the fence in the same transaction as the last writes. */
export function advanceRouteReview(db: Database.Database, page: RoutePage): boolean {
  const { pending, next, keys } = page;
  if (keys.length > ROUTE_PAGE_SIZE) throw new Error("Oversized reconciliation page");
  const id = PREFIX + pending.nodeId;
  const expected = JSON.stringify(pending);
  return !!(
    next
      ? db
          .prepare(
            "UPDATE knowledge_checkpoints SET value_json=?, revision=revision+1 WHERE id=? AND value_json=?",
          )
          .run(JSON.stringify({ ...pending, cursor: next }), id, expected)
      : db
          .prepare("DELETE FROM knowledge_checkpoints WHERE id=? AND value_json=?")
          .run(id, expected)
  ).changes;
}

// Keep at most one weak hint per reader. The frontier is immutable under
// (batch, node, fingerprint). Always confirm its presence in this snapshot.
// A cache miss or a restart only costs a parse of the same ordered keys.
interface OrderedInputs {
  identity: string;
  versions: RouteVersions;
  entries: string[];
}
const recent = new WeakMap<Database.Database, WeakRef<OrderedInputs>>();
function orderedInputs(db: Database.Database, pending: PendingReview): OrderedInputs {
  const { batchId, nodeId, inputFingerprint } = pending;
  const identity = JSON.stringify([batchId, nodeId, inputFingerprint]);
  const last = recent.get(db)?.deref();
  if (
    last?.identity === identity &&
    db
      .prepare(
        "SELECT 1 FROM knowledge_frontier WHERE batch_id=? AND node_id=? AND input_fingerprint=?",
      )
      .get(batchId, nodeId, inputFingerprint)
  )
    return last;
  const versions = routeVersions(db, pending);
  const result = { identity, versions, entries: Object.keys(versions) };
  recent.set(db, new WeakRef(result));
  return result;
}

export function readRoutePage(db: Database.Database, nodeId?: string): RoutePage | null {
  return db.transaction(() => {
    const pending = pendingRouteReview(db, nodeId);
    if (!pending) return null;
    const { versions, entries } = orderedInputs(db, pending);
    return {
      pending,
      ...routeSlice(db, pending.nodeId, versions, ROUTE_PAGE_SIZE, pending.cursor, entries),
    };
  })();
}
