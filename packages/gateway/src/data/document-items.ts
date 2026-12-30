// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a document's items are kept.
 *
 * Two tables, because an item has two kinds of facts that change at different
 * rates. What an item *is* — its id, time, author, parent, the fingerprint of
 * its words — changes only when the item does, and lives in one row per item
 * in `document_items`. Where an item *sits* in the body changes whenever
 * anything earlier in the body does (a message arrives out of order, a name is
 * relabelled), so the positions of every item of a document are one value in
 * `document_item_layouts`, replaced whole. A new message in a day of two
 * thousand is then one inserted row and one rewritten layout, not two
 * thousand shifted rows.
 *
 * A layout names the body it describes by content hash. A reader checks that
 * against the document before trusting an offset, so a body rewritten by a
 * path that says nothing about items leaves the items unreadable rather than
 * pointing into the wrong text.
 *
 * `document_continuations` records that a document is one part of something
 * split across several, so the parts can find each other and a part that no
 * longer exists can be removed.
 */

import {
  DOCUMENT_ITEM_FLAGS,
  continuationDeclaresWhole,
  documentContinuationProblem,
  documentItemsProblem,
  itemFingerprint,
  type DocumentContinuation,
  type DocumentItemAuthor,
  type DocumentItemFlag,
  type DocumentItems,
} from "@omnesis/types";
import type { Db } from "./types.js";

export function createDocumentItemTables(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_items (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      at_ms INTEGER NOT NULL,
      author TEXT,
      flags INTEGER NOT NULL DEFAULT 0,
      parent_item_id TEXT,
      parent_external_id TEXT,
      fingerprint TEXT NOT NULL,
      row_hash TEXT NOT NULL,
      PRIMARY KEY (document_id, item_id)
    ) WITHOUT ROWID
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_document_items_item ON document_items(item_id)");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_document_items_parent
      ON document_items(parent_item_id) WHERE parent_item_id IS NOT NULL
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_item_layouts (
      document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
      content_hash TEXT NOT NULL,
      items_hash TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      layout TEXT NOT NULL,
      changed_at INTEGER NOT NULL
    ) WITHOUT ROWID
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_document_item_layouts_changed
      ON document_item_layouts(changed_at, document_id)
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_continuations (
      document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      stream_id TEXT NOT NULL,
      base_external_id TEXT NOT NULL,
      part INTEGER NOT NULL,
      parts INTEGER NOT NULL
    ) WITHOUT ROWID
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_document_continuations_base
      ON document_continuations(source_id, stream_id, base_external_id, part)
  `);
}

/**
 * Add the mark of an item whose words are a transcript. Idempotent. Rows
 * already stored read as written words until their source sends them again.
 */
export function addDocumentItemTranscribed(db: Db): void {
  const columns = db.pragma("table_info(document_items)") as { name: string }[];
  if (columns.length === 0 || columns.some(({ name }) => name === "transcribed")) return;
  db.exec("ALTER TABLE document_items ADD COLUMN transcribed INTEGER NOT NULL DEFAULT 0");
}

const FLAG_BITS = new Map<DocumentItemFlag, number>(
  DOCUMENT_ITEM_FLAGS.map((flag, index) => [flag, 1 << index]),
);

export function encodeItemFlags(flags: readonly DocumentItemFlag[] | undefined): number {
  let mask = 0;
  for (const flag of flags ?? []) mask |= FLAG_BITS.get(flag) ?? 0;
  return mask;
}

export function decodeItemFlags(mask: number): DocumentItemFlag[] {
  return DOCUMENT_ITEM_FLAGS.filter((flag) => (mask & (FLAG_BITS.get(flag) ?? 0)) !== 0);
}

/** One item's stable facts, in the shape its row takes. */
export interface PreparedItemRow {
  itemId: string;
  atMs: number;
  author: string | null;
  flags: number;
  parentItemId: string | null;
  parentExternalId: string | null;
  fingerprint: string;
  transcribed: boolean;
  /** Changes when any other column of the row would. */
  rowHash: string;
}

/**
 * A document's item declaration, worked out before the document reaches the
 * writer: the rows as they will be stored, the layout already serialised, and
 * one hash over both so an unchanged declaration costs the writer one read.
 */
export interface PreparedDocumentItems {
  rows: PreparedItemRow[];
  layout: string;
  itemsHash: string;
}

/** `[itemId, start, end, textStart, textEnd]`, the text range `null` when absent. */
type LayoutEntry = [string, number, number, number | null, number | null];

function canonicalAuthor(author: DocumentItemAuthor | undefined): string | null {
  if (!author) return null;
  const out: DocumentItemAuthor = {};
  if (author.name !== undefined) out.name = author.name;
  if (author.identifiers && author.identifiers.length > 0) {
    out.identifiers = author.identifiers.map(({ kind, value }) => ({ kind, value }));
  }
  if (author.isSelf) out.isSelf = true;
  if (author.kind === "agent") out.kind = "agent";
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/** Turn a checked declaration into what the writer stores. */
export function prepareDocumentItems(items: DocumentItems): PreparedDocumentItems {
  const rows: PreparedItemRow[] = [];
  const layout: LayoutEntry[] = [];
  for (const item of items.items) {
    const author = canonicalAuthor(item.author);
    const flags = encodeItemFlags(item.flags);
    const atMs = Date.parse(item.at);
    const parentItemId = item.parent?.id ?? null;
    const parentExternalId = item.parent?.externalId ?? null;
    const transcribed = item.transcribed === true;
    rows.push({
      itemId: item.id,
      atMs,
      author,
      flags,
      parentItemId,
      parentExternalId,
      fingerprint: item.fingerprint,
      transcribed,
      rowHash: itemFingerprint(
        JSON.stringify([
          atMs,
          author,
          flags,
          parentItemId,
          parentExternalId,
          item.fingerprint,
          // Named only when set, so the hash of any other row is what it was
          // before the column existed and the row is not written again.
          ...(transcribed ? ["transcribed"] : []),
        ]),
      ),
    });
    layout.push([item.id, item.start, item.end, item.textStart ?? null, item.textEnd ?? null]);
  }
  const serialised = JSON.stringify(layout);
  return {
    rows,
    layout: serialised,
    itemsHash: itemFingerprint(`${serialised}\n${rows.map((row) => row.rowHash).join(",")}`),
  };
}

/**
 * What a document arriving from outside says about items and continuation,
 * with anything unsound removed.
 *
 * A declaration that does not describe the body it came with is dropped and
 * the document is stored without it: refusing the document would stall the
 * source's cursor on one bad page for good, and a document with no items is
 * exactly what every reader already handles.
 *
 * A continuation that cannot be read is not the same as none. A document that
 * declares none is a whole on its own, and the parts stored under its id go;
 * one whose declaration this build cannot read has said it is a part of
 * something, so `continuationUnreadable` tells the writer to leave what is
 * stored about the whole as it is.
 */
export function checkedItemDeclarations(document: {
  externalId: string;
  content: string;
  items?: unknown;
  continuation?: unknown;
}): {
  items?: DocumentItems;
  continuation?: DocumentContinuation;
  continuationUnreadable?: true;
  problems: string[];
} {
  const problems: string[] = [];
  const out: {
    items?: DocumentItems;
    continuation?: DocumentContinuation;
    continuationUnreadable?: true;
    problems: string[];
  } = { problems };
  if (document.items !== undefined && document.items !== null) {
    const problem = documentItemsProblem(document.content, document.items);
    if (problem) problems.push(problem);
    else out.items = document.items as DocumentItems;
  }
  if (document.continuation !== undefined && document.continuation !== null) {
    const problem = documentContinuationProblem(document.externalId, document.continuation);
    if (problem) {
      problems.push(problem);
      out.continuationUnreadable = true;
    } else out.continuation = document.continuation as DocumentContinuation;
  }
  return out;
}

/** What {@link writeDocumentItems} did. */
export type DocumentItemsWrite = "unchanged" | "written" | "cleared";

/**
 * Store what a document says about its items. Runs on the writer, inside the
 * transaction that stored the document.
 *
 * With a declaration: replace the layout and write only the rows that differ.
 * Without one: the source said nothing, so what is stored stays while it
 * still describes this body, and goes once the body has moved on.
 */
export function writeDocumentItems(
  db: Db,
  documentId: string,
  contentHash: string,
  prepared: PreparedDocumentItems | undefined,
  now: number,
): DocumentItemsWrite {
  const current = db
    .prepare<[string], { content_hash: string; items_hash: string }>(
      "SELECT content_hash, items_hash FROM document_item_layouts WHERE document_id = ?",
    )
    .get(documentId);
  if (!prepared) {
    if (!current || current.content_hash === contentHash) return "unchanged";
    db.prepare("DELETE FROM document_items WHERE document_id = ?").run(documentId);
    db.prepare("DELETE FROM document_item_layouts WHERE document_id = ?").run(documentId);
    return "cleared";
  }
  if (
    current &&
    current.items_hash === prepared.itemsHash &&
    current.content_hash === contentHash
  ) {
    return "unchanged";
  }
  const stored = new Map(
    db
      .prepare<[string], { item_id: string; row_hash: string }>(
        "SELECT item_id, row_hash FROM document_items WHERE document_id = ?",
      )
      .all(documentId)
      .map((row) => [row.item_id, row.row_hash]),
  );
  const upsert = db.prepare(`
    INSERT INTO document_items
      (document_id, item_id, at_ms, author, flags, parent_item_id, parent_external_id, fingerprint, transcribed, row_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(document_id, item_id) DO UPDATE SET
      at_ms = excluded.at_ms,
      author = excluded.author,
      flags = excluded.flags,
      parent_item_id = excluded.parent_item_id,
      parent_external_id = excluded.parent_external_id,
      fingerprint = excluded.fingerprint,
      transcribed = excluded.transcribed,
      row_hash = excluded.row_hash
  `);
  for (const row of prepared.rows) {
    const had = stored.get(row.itemId);
    stored.delete(row.itemId);
    if (had === row.rowHash) continue;
    upsert.run(
      documentId,
      row.itemId,
      row.atMs,
      row.author,
      row.flags,
      row.parentItemId,
      row.parentExternalId,
      row.fingerprint,
      row.transcribed ? 1 : 0,
      row.rowHash,
    );
  }
  if (stored.size > 0) {
    const remove = db.prepare("DELETE FROM document_items WHERE document_id = ? AND item_id = ?");
    for (const itemId of stored.keys()) remove.run(documentId, itemId);
  }
  db.prepare(
    `INSERT INTO document_item_layouts
       (document_id, content_hash, items_hash, item_count, layout, changed_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id) DO UPDATE SET
       content_hash = excluded.content_hash,
       items_hash = excluded.items_hash,
       item_count = excluded.item_count,
       layout = excluded.layout,
       changed_at = excluded.changed_at`,
  ).run(documentId, contentHash, prepared.itemsHash, prepared.rows.length, prepared.layout, now);
  return "written";
}

/** A split whole, named by where its parts are stored. */
export interface ContinuationBase {
  sourceId: string;
  streamId: string;
  baseExternalId: string;
}

/**
 * Record a document's place among the parts of a split whole, and return the
 * whole whose stored parts this may have left behind (`null` when none can
 * be). Runs on the writer, with the document.
 *
 * A part says how many parts there are now, and every stored part of the
 * same whole takes that count. A document that declares itself part 1 of 1
 * is a whole on its own: any record of it as a part goes, and the parts
 * stored under its id are told there is one, whether or not it was itself
 * recorded as their first. In both cases a stored part numbered past the
 * count is one the source no longer writes;
 * {@link staleContinuationDocumentIds} finds it.
 *
 * A document that declares no continuation at all says nothing about the
 * parts around it: it comes from a producer that cannot split (an older
 * build, or an older replica that cuts the body short), so it cannot tell a
 * whole that shrank from one it could not render in full. Its own body is
 * stored, and the later parts stored under its id stay with their count
 * until a producer that splits writes the whole again. Until then the first
 * part holds the older producer's text and the later parts the last split
 * rendering, so nothing written by either is lost from search. A later part
 * arriving that way is recorded as a document of its own.
 */
export function writeDocumentContinuation(
  db: Db,
  document: {
    id: string;
    providerId: string;
    sourceId: string;
    streamId: string;
    externalId: string;
  },
  continuation: DocumentContinuation | undefined,
): ContinuationBase | null {
  if (!continuation) {
    db.prepare("DELETE FROM document_continuations WHERE document_id = ? AND part != 1").run(
      document.id,
    );
    return null;
  }
  if (continuationDeclaresWhole(continuation)) {
    db.prepare("DELETE FROM document_continuations WHERE document_id = ?").run(document.id);
    const later = db
      .prepare(
        `UPDATE document_continuations SET parts = 1
          WHERE source_id = ? AND stream_id = ? AND base_external_id = ?`,
      )
      .run(document.sourceId, document.streamId, document.externalId);
    if (later.changes === 0) return null;
    return {
      sourceId: document.sourceId,
      streamId: document.streamId,
      baseExternalId: document.externalId,
    };
  }
  db.prepare(
    `INSERT INTO document_continuations
       (document_id, provider_id, source_id, stream_id, base_external_id, part, parts)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id) DO UPDATE SET
       base_external_id = excluded.base_external_id,
       part = excluded.part,
       parts = excluded.parts`,
  ).run(
    document.id,
    document.providerId,
    document.sourceId,
    document.streamId,
    continuation.of,
    continuation.part,
    continuation.parts,
  );
  db.prepare(
    `UPDATE document_continuations SET parts = ?
      WHERE source_id = ? AND stream_id = ? AND base_external_id = ? AND parts != ?`,
  ).run(
    continuation.parts,
    document.sourceId,
    document.streamId,
    continuation.of,
    continuation.parts,
  );
  return {
    sourceId: document.sourceId,
    streamId: document.streamId,
    baseExternalId: continuation.of,
  };
}

/** Whether a source holds any part of a split document in this stream. */
export function sourceHasContinuations(db: Db, sourceId: string, streamId: string): boolean {
  return (
    db
      .prepare<[string, string], { found: number }>(
        "SELECT 1 AS found FROM document_continuations WHERE source_id = ? AND stream_id = ? LIMIT 1",
      )
      .get(sourceId, streamId) !== undefined
  );
}

/**
 * The stored parts the source no longer writes: those numbered past the count
 * their whole now has, for each of `bases`.
 *
 * A source that splits a large body sends every current part and says how
 * many there are; it keeps no memory of how many there were. Staleness is
 * therefore read from what the writer stored, after it stored it, so a
 * document the writer declined (an older replica's copy) decides nothing.
 * One indexed lookup per whole.
 */
export function staleContinuationDocumentIds(db: Db, bases: Iterable<ContinuationBase>): string[] {
  const read = db.prepare<[string, string, string], { document_id: string }>(
    `SELECT document_id FROM document_continuations
      WHERE source_id = ? AND stream_id = ? AND base_external_id = ? AND part > parts`,
  );
  const stale: string[] = [];
  for (const base of bases) {
    for (const row of read.all(base.sourceId, base.streamId, base.baseExternalId)) {
      stale.push(row.document_id);
    }
  }
  return stale;
}

/** How many ids one whole-expanding `IN (...)` lookup names. */
const WHOLE_LOOKUP_CHUNK = 500;

/**
 * The external id of the whole each of `externalIds` is stored as a part of,
 * read from the stored continuation rows: the first part names itself. An id
 * stored as no part names nothing, so a `#part-N` suffix alone groups nothing.
 */
function storedWholeBases(
  db: Db,
  sourceId: string,
  streamId: string,
  externalIds: readonly string[],
): Set<string> {
  const bases = new Set<string>();
  for (let from = 0; from < externalIds.length; from += WHOLE_LOOKUP_CHUNK) {
    const chunk = externalIds.slice(from, from + WHOLE_LOOKUP_CHUNK);
    const rows = db
      .prepare<unknown[], { base_external_id: string }>(
        `SELECT DISTINCT c.base_external_id
           FROM documents d JOIN document_continuations c ON c.document_id = d.id
          WHERE d.source_id = ? AND d.stream_id = ?
            AND d.external_id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(sourceId, streamId, ...chunk);
    for (const row of rows) bases.add(row.base_external_id);
  }
  return bases;
}

/**
 * {@link wholeExternalIds} together with the id of each whole those parts
 * belong to, whether or not a document is stored under that id. A delete for
 * good tombstones that id too: the tombstone of a whole's own id suppresses
 * every part it has later, and the whole itself when it returns, even when
 * only a later part was stored when it was deleted.
 */
export function wholeExternalIdsWithBases(
  db: Db,
  sourceId: string,
  streamId: string,
  externalIds: readonly string[],
): string[] {
  const whole = wholeExternalIds(db, sourceId, streamId, externalIds);
  if (whole.length === 0 || !sourceHasContinuations(db, sourceId, streamId)) return whole;
  return [...new Set([...whole, ...storedWholeBases(db, sourceId, streamId, whole)])];
}

/**
 * The external ids of every stored document that shares a split whole with
 * one of `externalIds`, the given ids included: naming the first part or any
 * later one names them all. An id that is no part of a split whole stands
 * for itself. One indexed lookup for a source that stores no split document.
 */
export function wholeExternalIds(
  db: Db,
  sourceId: string,
  streamId: string,
  externalIds: readonly string[],
): string[] {
  if (externalIds.length === 0 || !sourceHasContinuations(db, sourceId, streamId)) {
    return [...externalIds];
  }
  // A named id is a whole's base either because it is stored as a part of
  // that whole, or because parts are stored under it while it is not.
  const bases = new Set([...externalIds, ...storedWholeBases(db, sourceId, streamId, externalIds)]);
  const whole = new Set(externalIds);
  const baseIds = [...bases];
  for (let from = 0; from < baseIds.length; from += WHOLE_LOOKUP_CHUNK) {
    const chunk = baseIds.slice(from, from + WHOLE_LOOKUP_CHUNK);
    const rows = db
      .prepare<unknown[], { external_id: string }>(
        `SELECT d.external_id
           FROM document_continuations c JOIN documents d ON d.id = c.document_id
          WHERE c.source_id = ? AND c.stream_id = ?
            AND c.base_external_id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(sourceId, streamId, ...chunk);
    for (const row of rows) whole.add(row.external_id);
  }
  return [...whole];
}

/**
 * `externalIds` with each id that names a stored later part of a split whole
 * replaced by the id of that whole, without duplicates. What is recorded
 * about a document — a replica's verdict on its deletion — is kept under the
 * whole's id, whichever part a page named. An id that is not stored as a
 * later part stands for itself.
 */
export function baseExternalIds(
  db: Db,
  sourceId: string,
  streamId: string,
  externalIds: readonly string[],
): string[] {
  if (externalIds.length === 0 || !sourceHasContinuations(db, sourceId, streamId)) {
    return [...externalIds];
  }
  const baseOf = new Map<string, string>();
  for (let from = 0; from < externalIds.length; from += WHOLE_LOOKUP_CHUNK) {
    const chunk = externalIds.slice(from, from + WHOLE_LOOKUP_CHUNK);
    const rows = db
      .prepare<unknown[], { external_id: string; base_external_id: string }>(
        `SELECT d.external_id, c.base_external_id
           FROM documents d JOIN document_continuations c ON c.document_id = d.id
          WHERE d.source_id = ? AND d.stream_id = ? AND c.part > 1
            AND d.external_id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(sourceId, streamId, ...chunk);
    for (const row of rows) baseOf.set(row.external_id, row.base_external_id);
  }
  if (baseOf.size === 0) return [...externalIds];
  return [...new Set(externalIds.map((id) => baseOf.get(id) ?? id))];
}

/**
 * The ids of every stored document that shares a split whole with one of
 * `documentIds`, the given ids included. The id-addressed form of
 * {@link wholeExternalIds}.
 */
export function wholeDocumentIds(db: Db, documentIds: readonly string[]): string[] {
  if (
    documentIds.length === 0 ||
    db.prepare("SELECT 1 FROM document_continuations LIMIT 1").get() === undefined
  ) {
    return [...documentIds];
  }
  const whole = new Set(documentIds);
  for (let from = 0; from < documentIds.length; from += WHOLE_LOOKUP_CHUNK) {
    const chunk = documentIds.slice(from, from + WHOLE_LOOKUP_CHUNK);
    const rows = db
      .prepare<unknown[], { document_id: string }>(
        `SELECT c.document_id
           FROM documents d
           JOIN document_continuations c
             ON c.source_id = d.source_id AND c.stream_id = d.stream_id
            AND c.base_external_id = COALESCE(
                  (SELECT own.base_external_id FROM document_continuations own
                    WHERE own.document_id = d.id),
                  d.external_id)
          WHERE d.id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(...chunk);
    for (const row of rows) whole.add(row.document_id);
  }
  return [...whole];
}

/**
 * For each stored later part of a split whole in this source and stream, the
 * external id of the whole it belongs to, keyed by the part's document id.
 * The first part is its own base and is left out. Cost follows the number of
 * stored parts, not the number of documents.
 */
export function readLaterPartBases(
  db: Db,
  sourceId: string,
  streamId: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of db
    .prepare<[string, string], { document_id: string; base_external_id: string }>(
      `SELECT document_id, base_external_id FROM document_continuations
        WHERE source_id = ? AND stream_id = ? AND part > 1`,
    )
    .iterate(sourceId, streamId)) {
    out.set(row.document_id, row.base_external_id);
  }
  return out;
}

/** One stored item, with its position in the body it was declared against. */
export interface StoredDocumentItem {
  id: string;
  atMs: number;
  /**
   * Items of one read that store the same author share one object, so a
   * caller resolving authors does it once per author, not once per item.
   */
  author: DocumentItemAuthor | null;
  flags: DocumentItemFlag[];
  parent: { id: string; externalId: string | null } | null;
  start: number;
  end: number;
  textStart: number | null;
  textEnd: number | null;
  /** The words are the transcript of a recording. */
  transcribed: boolean;
  fingerprint: string;
}

function parseAuthor(raw: string | null): DocumentItemAuthor | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DocumentItemAuthor;
  } catch {
    return null;
  }
}

interface ItemRow {
  item_id: string;
  at_ms: number;
  author: string | null;
  flags: number;
  parent_item_id: string | null;
  parent_external_id: string | null;
  fingerprint: string;
  transcribed: number;
}

/**
 * A document's items in body order, or `null` when it has none that describe
 * `contentHash`: it never declared any, or its body has changed since.
 */
export function readDocumentItems(
  db: Db,
  documentId: string,
  contentHash: string,
): StoredDocumentItem[] | null {
  const layoutRow = db
    .prepare<[string], { content_hash: string; layout: string }>(
      "SELECT content_hash, layout FROM document_item_layouts WHERE document_id = ?",
    )
    .get(documentId);
  if (!layoutRow || layoutRow.content_hash !== contentHash) return null;
  let layout: LayoutEntry[];
  try {
    layout = JSON.parse(layoutRow.layout) as LayoutEntry[];
  } catch {
    return null;
  }
  const rows = new Map(
    db
      .prepare<[string], ItemRow>(
        `SELECT item_id, at_ms, author, flags, parent_item_id, parent_external_id, fingerprint,
                transcribed
           FROM document_items WHERE document_id = ?`,
      )
      .all(documentId)
      .map((row) => [row.item_id, row]),
  );
  const authors = new Map<string, DocumentItemAuthor | null>();
  const authorOf = (raw: string | null): DocumentItemAuthor | null => {
    if (raw === null) return null;
    let author = authors.get(raw);
    if (author === undefined) {
      author = parseAuthor(raw);
      authors.set(raw, author);
    }
    return author;
  };
  const out: StoredDocumentItem[] = [];
  for (const [id, start, end, textStart, textEnd] of layout) {
    const row = rows.get(id);
    if (!row) continue;
    out.push({
      id,
      atMs: row.at_ms,
      author: authorOf(row.author),
      flags: decodeItemFlags(row.flags),
      parent: row.parent_item_id
        ? { id: row.parent_item_id, externalId: row.parent_external_id }
        : null,
      start,
      end,
      textStart,
      textEnd,
      transcribed: row.transcribed === 1,
      fingerprint: row.fingerprint,
    });
  }
  return out;
}

/** The parts of the whole a document belongs to, in order; empty when it is not split. */
export function readDocumentParts(
  db: Db,
  documentId: string,
): { documentId: string; part: number; parts: number }[] {
  const own = db
    .prepare<[string], { source_id: string; stream_id: string; base_external_id: string }>(
      "SELECT source_id, stream_id, base_external_id FROM document_continuations WHERE document_id = ?",
    )
    .get(documentId);
  if (!own) return [];
  return db
    .prepare<[string, string, string], { document_id: string; part: number; parts: number }>(
      `SELECT document_id, part, parts FROM document_continuations
        WHERE source_id = ? AND stream_id = ? AND base_external_id = ?
        ORDER BY part`,
    )
    .all(own.source_id, own.stream_id, own.base_external_id)
    .map((row) => ({ documentId: row.document_id, part: row.part, parts: row.parts }));
}

/** How many ids one `IN (...)` lookup names. */
const ITEM_LOOKUP_CHUNK = 500;

/**
 * Where each declared item starts, for the documents whose declaration still
 * describes the body named by `contentHash`. Documents without one are absent
 * from the result.
 */
export function readItemStarts(
  db: Db,
  documents: readonly { id: string; contentHash: string }[],
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const hashes = new Map(documents.map((document) => [document.id, document.contentHash]));
  const ids = [...hashes.keys()];
  for (let from = 0; from < ids.length; from += ITEM_LOOKUP_CHUNK) {
    const chunk = ids.slice(from, from + ITEM_LOOKUP_CHUNK);
    const rows = db
      .prepare<unknown[], { document_id: string; content_hash: string; layout: string }>(
        `SELECT document_id, content_hash, layout FROM document_item_layouts
          WHERE document_id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(...chunk);
    for (const row of rows) {
      if (hashes.get(row.document_id) !== row.content_hash) continue;
      try {
        const layout = JSON.parse(row.layout) as LayoutEntry[];
        if (layout.length > 0) {
          out.set(
            row.document_id,
            layout.map((entry) => entry[1]),
          );
        }
      } catch {
        // An unreadable layout is the same as none: the document is chunked
        // by its type's ordinary rules.
      }
    }
  }
  return out;
}

/**
 * Layouts changed after a position, oldest first, keyset-paged on
 * `(changed_at, document_id)` so the walk is an index range however many
 * layouts the gateway holds.
 */
export function listItemLayoutChanges(
  db: Db,
  after: { changedAt: number; documentId: string } | null,
  limit: number,
): { documentId: string; contentHash: string; changedAt: number }[] {
  const rows = after
    ? db
        .prepare<
          [number, string, number],
          { document_id: string; content_hash: string; changed_at: number }
        >(
          `SELECT document_id, content_hash, changed_at FROM document_item_layouts
            WHERE (changed_at, document_id) > (?, ?)
            ORDER BY changed_at, document_id LIMIT ?`,
        )
        .all(after.changedAt, after.documentId, limit)
    : db
        .prepare<[number], { document_id: string; content_hash: string; changed_at: number }>(
          `SELECT document_id, content_hash, changed_at FROM document_item_layouts
            ORDER BY changed_at, document_id LIMIT ?`,
        )
        .all(limit);
  return rows.map((row) => ({
    documentId: row.document_id,
    contentHash: row.content_hash,
    changedAt: row.changed_at,
  }));
}

/** How many of a source's documents one step of {@link deleteSourceItemsStep} looks at. */
export const SOURCE_ITEMS_STEP_DOCUMENTS = 5_000;
/** How many item rows one step deletes before it stops looking at further documents. */
export const SOURCE_ITEMS_STEP_ITEMS = 5_000;

/** The documents a step looks at, exported so a test can read its query plan. */
export const SOURCE_ITEMS_STEP_SQL = `
  SELECT rowid AS cursor, id, stream_id FROM documents INDEXED BY idx_documents_source_id
   WHERE source_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`;

/** Where a pass over a source's documents has got to; `null` once it has seen them all. */
export type SourceItemsCursor = number | null;

/**
 * Delete the item rows and layouts of the next documents of a source, or of
 * one stream of it, and say where to go on from.
 *
 * Deleting a document cascades to one row and two index entries for every
 * item it declares, so deleting every document of a chat source in a single
 * statement holds the writer for as long as the source has messages. A wipe
 * calls this first, a step at a time, each step its own writer operation, so
 * the statement that then deletes the documents finds few item rows left and
 * other writes run in between.
 *
 * A step is bounded twice over: by the documents it looks at, since most
 * sources declare no items and a step must still end, and by the item rows it
 * deletes. One document's rows go in one statement whatever their number; a
 * source keeps that bounded by storing a long document in parts. A document
 * loses its rows and its layout together, so one a reader finds in between is
 * a document with no items.
 *
 * The documents are walked in rowid order through the index on `source_id`,
 * so a step costs what it looks at and never the source.
 */
export function deleteSourceItemsStep(
  db: Db,
  scope: { sourceId: string; streamId?: string },
  after: number,
  limits: { documents?: number; items?: number } = {},
): SourceItemsCursor {
  const maxDocuments = limits.documents ?? SOURCE_ITEMS_STEP_DOCUMENTS;
  const maxItems = limits.items ?? SOURCE_ITEMS_STEP_ITEMS;
  return db.transaction((): SourceItemsCursor => {
    const documents = db
      .prepare<[string, number, number], { cursor: number; id: string; stream_id: string }>(
        SOURCE_ITEMS_STEP_SQL,
      )
      .all(scope.sourceId, after, maxDocuments);
    const dropItems = db.prepare<[string]>("DELETE FROM document_items WHERE document_id = ?");
    const dropLayout = db.prepare<[string]>(
      "DELETE FROM document_item_layouts WHERE document_id = ?",
    );
    let items = 0;
    let cursor = after;
    for (const document of documents) {
      cursor = document.cursor;
      if (scope.streamId !== undefined && document.stream_id !== scope.streamId) continue;
      if (dropLayout.run(document.id).changes === 0) continue;
      items += dropItems.run(document.id).changes;
      if (items >= maxItems) return cursor;
    }
    return documents.length < maxDocuments ? null : cursor;
  })();
}
