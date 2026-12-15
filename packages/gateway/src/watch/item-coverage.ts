// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a source's documents can be read by their items, judged by what its
 * producers write rather than by what its type declares.
 *
 * A source type's profile is its grammar: what a document of that type can
 * carry. Any collector on any build may publish it, whether or not it hosts an
 * account of the type, and the gateway keeps the newest. So a profile that
 * declares items says that some build can write items, not that the devices
 * producing this install's documents do: one account may be synced by a
 * collector on an older build, a replicated source may have one member on each
 * side of an upgrade, and a sync lease can move from one to the other.
 *
 * A watch that reads a source only through its items hears nothing from a
 * producer that writes plain documents. So an existing watch is moved onto
 * items only when the evidence says every producer writes them, and a moved
 * watch goes back to the plan it replaced the moment a plain document reaches
 * it (see `item-recompile.ts`). The evidence is gateway-observed, per account:
 *
 * - **Some producer declares items**: the item ledger has read a declaration
 *   from one of its streams (`item_ledger_streams`).
 * - **The newest document stored declares them**: the last writer, whichever
 *   device it was, is writing items now.
 * - **No producer is still writing plain bodies.** A body stored without items
 *   on a source whose type declares them was written by a producer that does
 *   not declare them (`item_stream_writes`). Who that was decides how long it
 *   counts:
 *   - On a stream one device writes — an exclusive source, a source with one
 *     member, each device's stream of a partitioned source — a declared body
 *     stored after the last plain one is the same device writing items now.
 *   - On a stream several members write — a replicated or handoff source with
 *     more than one member — a declared body says nothing about the member
 *     that wrote the plain one: the lease may simply have moved. Such a member
 *     is taken as active, and the account as uncovered, for
 *     {@link ITEM_COVERAGE_QUIET_MS} after its last plain body: the same seven
 *     days beyond which an item is no longer news.
 *
 * A source type is covered when every account of it the install has is, and
 * it has at least one. An account is a source of the type the gateway has a
 * row for, or one the journal has seen write: documents can be pushed for an
 * account that was never registered. That covers a host on an older build, an older-revision
 * account of the same type, a replicated member on each side of an upgrade and
 * a new account that joins on an old build: each one's first plain write
 * uncovers the type. A member that writes nothing for longer than the window
 * and returns on an old build, or a new member whose first write follows the
 * swap, is foreseen by none of this, which is why the swap back exists.
 */

import { sourceTypeOf } from "@omnesis/types";
import { Ontology, type JournalEvent, type WatchDefinition } from "@omnesis/watch";
import type { Db } from "../data/types.js";
import type { WatchJournalStore } from "./store.js";

/** How long a producer that stored a plain body keeps a source uncovered. */
export const ITEM_COVERAGE_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

/** One source type's item coverage. */
export interface ItemCoverage {
  /** Whether every producer of every account of the type is writing items. */
  readonly covered: boolean;
  /**
   * The last plain body any account of the type stored, or 0 for none. Part of
   * the key a recompile is recorded under, so a watch moved back after a plain
   * write may be moved again once the type is covered once more.
   */
  readonly lastPlainMs: number;
}

export interface ItemCoverageDeps {
  /** The main database, read for the accounts and their newest documents. */
  readonly db: Db;
  readonly journal: Pick<WatchJournalStore, "itemProducers" | "itemSourcesOfType">;
  readonly now?: () => number;
}

/** Read the item coverage of source types. */
export function itemCoverageReader(deps: ItemCoverageDeps): (sourceType: string) => ItemCoverage {
  const now = deps.now ?? Date.now;
  return (sourceType) => {
    const modes = new Map(
      deps.db
        .prepare<[string], { id: string; multi_device_mode: string }>(
          "SELECT id, multi_device_mode FROM sources WHERE type = ?",
        )
        .all(sourceType)
        .map((row) => [row.id, row.multi_device_mode]),
    );
    // Documents can be pushed for an account the gateway has no row for, so
    // an account the journal has seen write counts as one too.
    const accounts = [...new Set([...modes.keys(), ...deps.journal.itemSourcesOfType(sourceType)])]
      .sort()
      .map((id) => ({ id, multi_device_mode: modes.get(id) ?? "exclusive" }));
    let covered = accounts.length > 0;
    let lastPlainMs = 0;
    const horizon = now() - ITEM_COVERAGE_QUIET_MS;
    for (const account of accounts) {
      const producers = deps.journal.itemProducers(account.id);
      const shared = sharedStream(deps.db, account.id, account.multi_device_mode);
      for (const stream of producers.streams) {
        if (stream.lastPlainMs === null) continue;
        lastPlainMs = Math.max(lastPlainMs, stream.lastPlainMs);
        const stillPlain = shared
          ? stream.lastPlainMs > horizon
          : stream.lastDeclaredMs === null || stream.lastDeclaredMs <= stream.lastPlainMs;
        if (stillPlain) covered = false;
      }
      if (!producers.declared || !newestDeclaresItems(deps.db, account.id)) covered = false;
    }
    return { covered, lastPlainMs };
  };
}

/**
 * Whether more than one device writes the account's one stream: a replicated
 * or handoff source with several members whose devices are not revoked.
 */
function sharedStream(db: Db, sourceId: string, mode: string): boolean {
  if (mode !== "replicated" && mode !== "handoff") return false;
  const members = db
    .prepare<[string], { n: number }>(
      `SELECT COUNT(*) AS n FROM source_devices AS m
         JOIN devices AS d ON d.id = m.device_id
        WHERE m.source_id = ? AND d.revoked_at IS NULL`,
    )
    .get(sourceId);
  return (members?.n ?? 0) > 1;
}

/**
 * Whether the newest document stored for a source carries an item declaration.
 * One seek on `idx_documents_source_id_updated_at` and one primary-key read.
 */
function newestDeclaresItems(db: Db, sourceId: string): boolean {
  const newest = db
    .prepare<[string], { id: string }>(
      "SELECT id FROM documents WHERE source_id = ? ORDER BY updated_at DESC LIMIT 1",
    )
    .get(sourceId);
  return newest !== undefined && hasItemLayout(db, newest.id);
}

function hasItemLayout(db: Db, docId: string): boolean {
  return (
    db
      .prepare<[string], { one: number }>(
        "SELECT 1 AS one FROM document_item_layouts WHERE document_id = ?",
      )
      .get(docId) !== undefined
  );
}

/**
 * The ontology with an item declaration only on the sources that are covered.
 *
 * What decides anything about an existing watch reads this view: which of its
 * nodes should read items, the key its recompile is recorded under, and what
 * the compiler that rewrites it is offered. The fingerprint is the full
 * ontology's, so a document compiled against the view is stamped exactly as one
 * compiled against the ontology would be.
 */
export function coveredOntology(
  ontology: Ontology,
  coverage: (sourceType: string) => ItemCoverage,
): Ontology {
  const sources = ontology.snapshot.sources.map((source) => {
    if (source.profile.items === undefined || coverage(source.sourceId).covered) return source;
    const { items: _uncovered, ...profile } = source.profile;
    return { ...source, profile };
  });
  return new Ontology({ ...ontology.snapshot, sources });
}

/** The source types the item nodes of a watch read. */
export function itemNodeSources(watch: WatchDefinition): Set<string> {
  const sources = new Set<string>();
  for (const node of watch.nodes) {
    if (node.type !== "source.document_item") continue;
    for (const id of typeof node.filter.source === "string"
      ? [node.filter.source]
      : node.filter.source) {
      sources.add(id);
    }
  }
  return sources;
}

/**
 * The position of the first event in `events` that an item-reading plan of
 * `watch` cannot hear: a document created or updated on a source one of its
 * item nodes reads, stored without an item declaration. `-1` when there is
 * none.
 *
 * Asked of the document as it is stored now. A plain body that a producer
 * writing items has since replaced is not a message lost — the item ledger
 * announces what the newer body added — and a declaration that has since
 * disappeared moves the plan back at the earlier of the two events, which
 * costs nothing the plan it replaced would have heard.
 */
export function firstPlainWrite(
  db: Db,
  watch: WatchDefinition,
  events: readonly JournalEvent[],
): number {
  const read = itemNodeSources(watch);
  if (read.size === 0) return -1;
  const exists = db.prepare<[string], { one: number }>(
    "SELECT 1 AS one FROM documents WHERE id = ?",
  );
  for (const [index, event] of events.entries()) {
    if (event.kind !== "doc.event" || event.payload.op === "deleted") continue;
    if (!read.has(sourceTypeOf(event.payload.sourceId))) continue;
    const docId = event.payload.docId;
    if (exists.get(docId) === undefined) continue;
    if (!hasItemLayout(db, docId)) return index;
  }
  return -1;
}
