// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { deleteDocumentsByIds } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import {
  clearSourceRemoved,
  markSourceRemoved,
} from "@omnesis/gateway/src/data/repositories/SourceRepository.js";
import { sourceHasDiscoveryObligation } from "@omnesis/gateway/src/brain/knowledge/discovery-gate.js";
import { KnowledgeGraph } from "@omnesis/gateway/src/brain/knowledge/engine-graph.js";
import { KnowledgeStorageError } from "@omnesis/gateway/src/brain/knowledge/types.js";
import { recordKnowledgeDiscoveryTargets } from "@omnesis/gateway/src/brain/knowledge/work-lifecycle.js";
import {
  matchWorldChanges,
  type ReconciliationMatch,
} from "@omnesis/gateway/src/brain/knowledge/world-routing.js";
import { exact, type Note, type Situation } from "./cases.mjs";
import { openReview, reopenReview, type Source } from "./maintenance.mjs";
import {
  addLibrary,
  ambientSource,
  arrival,
  authorities,
  day,
  deliver,
  history,
  inbox,
  put,
  ref,
  type Library,
} from "./store.mjs";

type Db = Database.Database;
type Pair = Pick<ReconciliationMatch, "nodeId" | "claimId">;
type Review = Awaited<ReturnType<typeof reopenReview>>;

const unique = <T,>(values: T[]) => [...new Set(values)];
const pages = (pairs: Pair[]) => unique(pairs.map((p) => p.nodeId));

function match(db: Db, source: Source, excluded: string[] = []) {
  const start = performance.now();
  const all = matchWorldChanges(db, {
    id: source.id,
    revision: source.revision,
    tasks: false,
    excluded,
  });
  const ms = performance.now() - start;
  const routes = all.filter((r) => r.reason !== "possible_reply");
  return { all, routes, advisory: all.length - routes.length, ms };
}

function record(db: Db, source: Source, routes: ReconciliationMatch[], now: number) {
  if (routes.length)
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId: source.id,
        sourceRevision: source.revision,
        nodeIds: pages(routes),
        routes,
      },
      now,
    );
}

// Exact live source generation at both ends. An old hint elsewhere in the
// same database or a page-level match alone cannot count for a claim.
function persisted(db: Db, source: Source, expected: ReconciliationMatch[], issues: Set<string>) {
  const hints = db
    .prepare<[string, string], Pair>(
      `SELECT node_id AS nodeId,claim_id AS claimId FROM knowledge_routing_hints
      WHERE source_id=? AND source_revision=? AND disposition IS NULL`,
    )
    .all(source.id, source.revision);
  const targets = db
    .prepare<[string, string], { node_id: string }>(
      "SELECT node_id FROM knowledge_discovery_targets WHERE source_id=? AND source_revision=?",
    )
    .all(source.id, source.revision)
    .map((row) => row.node_id);
  const graph = new KnowledgeGraph(db, () => 64)
    .arcs("source:" + source.id)
    .map((a) => a.dependent);
  const required = sourceHasDiscoveryObligation(db, source.id);
  if (
    !exact(hints.map(ref), expected.map(ref)) ||
    !exact(targets, pages(expected)) ||
    !exact(graph, targets) ||
    required !== !!targets.length
  )
    issues.add("persistence");
  return hints.filter((h) => required && targets.includes(h.nodeId) && graph.includes(h.nodeId));
}

function wiki(db: Db) {
  return JSON.stringify([
    db.prepare("SELECT * FROM knowledge_nodes WHERE kind='wiki' ORDER BY id").all(),
    db.prepare("SELECT * FROM knowledge_claims ORDER BY node_id,id").all(),
  ]);
}

function indexLibrary(facts: Library) {
  const byRef = facts.map(ref);
  return (pairs: Pair[]) =>
    pairs.map((pair) => {
      const index = byRef.indexOf(ref(pair));
      if (index < 0) throw new Error("Unknown claim in response");
      return index;
    });
}

export type Receipt = Awaited<ReturnType<typeof runJourney>>;

export async function runJourney(input: Situation, ambient: Note[]) {
  let db = createFreshTestMemoryDatabase();
  try {
    const issues = new Set<string>();
    const facts = addLibrary(db, input);
    const ordinals = indexLibrary(facts);
    const before = wiki(db);
    const initial = authorities(db, facts, arrival - 1);
    const eligible = facts.length - initial.withheld.length;
    const inspect = (when: number, missing: number[], label: string) => {
      const current = authorities(db, facts, when);
      if (!exact(current.withheld, missing)) issues.add(label);
      if (current.focused.some((proof, i) => proof && proof !== initial.focused[i]))
        issues.add("alteredProof");
      if (before !== wiki(db)) issues.add("wikiWrite");
      return current.withheld;
    };

    const source = deliver(db, input, facts);
    const primary = match(db, source);
    const mandatory = ordinals(primary.routes);
    for (const account of [history, inbox]) {
      if (match(db, source, [account]).all.length) issues.add("excluded");
    }
    inspect(arrival, [], "earlyBlock");

    function audit(review: Review, saved: Pair[]) {
      if (
        !exact(review.planned, pages(primary.routes)) ||
        !exact(review.shown, review.planned) ||
        !exact(review.reserved, review.planned) ||
        !exact(ordinals(review.pending), ordinals(review.presented)) ||
        !exact(ordinals(review.reconciliations), mandatory)
      )
        issues.add("handoff");
      const confirmed = [review.pending, review.presented, review.reconciliations, saved].map(
        ordinals,
      );
      const ready = mandatory.filter(
        (i) =>
          confirmed.every((ids) => ids.includes(i)) && review.planned.includes(facts[i]!.nodeId),
      );
      if (ready.length !== mandatory.length) issues.add("handoff");
      return ready;
    }

    const first = await openReview(db, source, () => {
      persisted(db, source, primary.routes, issues);
      return inspect(arrival, mandatory, "immediate");
    });
    if (first.offered !== !!mandatory.length || first.asked !== (mandatory.length ? 0 : 1))
      issues.add("classification");
    const saved = persisted(db, source, primary.routes, issues);
    const ready = audit(first, saved);
    const immediate = first.immediate;
    inspect(arrival, mandatory, "handoff");
    // Do not let a replay repair an engine miss.
    if (exact(ordinals(saved), mandatory)) record(db, source, primary.routes, arrival + 1);
    persisted(db, source, primary.routes, issues);
    inspect(arrival + 1, mandatory, "replay");

    const background = { documents: 0, pages: 0, mandatory: 0, advisory: 0, ms: 0 };
    const incidental: number[] = [];
    for (const [index, note] of ambient.entries()) {
      const at = arrival + (index + 1) * 60000;
      const other = put(db, ambientSource, "note" + index, note, at);
      const result = match(db, other);
      background.documents++;
      background.mandatory += result.routes.length;
      background.advisory += result.advisory;
      background.pages += pages(result.routes).length;
      background.ms += result.ms;
      record(db, other, result.routes, at);
      if (result.routes.length)
        incidental.push(...ordinals(persisted(db, other, result.routes, issues)));
    }

    // A new connection and engine cannot recover from a warm object cache.
    const snapshot = db.serialize();
    db.close();
    db = new Database(snapshot);
    db.pragma("foreign_keys = ON");
    const later = arrival + 14 * day;
    const rest = unique(incidental);
    const combined = unique([...mandatory, ...rest]);
    const delayed = inspect(later, combined, "delayed");
    const retained = persisted(db, source, primary.routes, issues);
    const resumed = await reopenReview(db, source, later);
    const stillReady = audit(resumed, retained);
    inspect(later, combined, "resume");
    const durable = ready.filter(
      (i) => stillReady.includes(i) && immediate.includes(i) && delayed.includes(i),
    );

    let rejected = 0;
    const obsolete = (previous: Source, routes: ReconciliationMatch[]) => {
      if (match(db, previous).all.length) issues.add("obsoleteMatch");
      if (!routes.length) return;
      try {
        record(db, previous, routes, later + 5);
        issues.add("obsoleteWrite");
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError) || error.code !== "revision_conflict")
          throw error;
        rejected++;
      }
    };
    markSourceRemoved(db, inbox, { cleanupPending: true });
    obsolete(source, primary.routes);
    inspect(later, rest, "revoked");
    clearSourceRemoved(db, inbox);
    inspect(later, combined, "restored");

    const edit = put(
      db,
      inbox,
      "letter",
      ["Lens care", "The microfiber cloth lives in the stationery drawer."],
      source.created,
      later + 1,
    );
    if (edit.id !== source.id || edit.revision === source.revision) issues.add("editIdentity");
    obsolete(source, primary.routes);
    if (sourceHasDiscoveryObligation(db, edit.id)) issues.add("staleObligation");
    inspect(later + 1, rest, "edited");

    const back = put(db, inbox, "letter", input.note, source.created, later + 2);
    if (
      back.id !== source.id ||
      back.revision === source.revision ||
      back.contentHash !== source.contentHash
    )
      issues.add("generation");
    obsolete(source, primary.routes);
    if (sourceHasDiscoveryObligation(db, back.id)) issues.add("staleObligation");
    inspect(later + 2, rest, "beforeRematch");
    const again = match(db, back);
    if (!exact(ordinals(again.routes), mandatory)) issues.add("rematch");
    record(db, back, again.routes, later + 2);
    persisted(db, back, again.routes, issues);
    inspect(later + 2, combined, "rematched");

    const removed = deleteDocumentsByIds(db, [back.id]);
    if (!exact(removed, [back.id]) || sourceHasDiscoveryObligation(db, back.id))
      issues.add("deletion");
    obsolete(back, again.routes);
    inspect(later + 3, rest, "deleted");
    return {
      eligible,
      mandatory,
      durable,
      immediate,
      delayed,
      advisory: primary.advisory,
      offered: first.offered,
      planned: first.planned.length,
      pending: first.pending.length,
      reviewBytes: first.reviewBytes,
      rejected,
      background,
      ms: primary.ms,
      issues: [...issues],
    };
  } finally {
    if (db.open) db.close();
  }
}
