// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Interfaces for the indexer pipeline.
 * Each boundary is abstracted so components can be swapped
 * (e.g., replace with QMD's search layer in the future).
 */

import type { ListedDocument } from "@omnesis/source-sdk";
import type { DocumentCaption } from "@omnesis/types";

// ---------------------------------------------------------------------------
// Document source — where documents come from
// ---------------------------------------------------------------------------

/**
 * The shape the indexer pipeline operates on.
 * This is now an alias for the canonical `ListedDocument` from
 * `@omnesis/core` — the same shape the gateway's `/documents/list`
 * HTTP route serves and the same shape `DirectDocumentSource` reads
 * from `omnesis.db`. A single field addition lands in core's
 * declaration and propagates to all three consumers.
 *
 * The `IndexableDocument` name is kept as an alias so the existing
 * indexer call sites continue to read naturally ("we're indexing a
 * document"), even though the type itself is shared.
 */
export type IndexableDocument = ListedDocument & {
  /**
   * Where each item the document declares starts in its literal `content`,
   * ascending. Present only when the declaration describes this body; the
   * chunker then never cuts a chunk inside an item.
   */
  itemStarts?: number[];
  /**
   * The description of the picture this document is, indexed as a chunk of its
   * own after the body.
   */
  caption?: DocumentCaption;
};

/**
 * Lightweight projection returned by `listUpdatedLightweight()`.
 * Contains only the columns needed to determine whether a document
 * needs re-embedding (content hash comparison, cutoff filtering)
 * without materialising the potentially-large `content` and
 * `metadata` blobs.
 */
export interface LightweightDocumentHeader {
  id: string;
  sourceId: string;
  contentHash: string;
  /**
   * Canonicalized `documents.source_url`. Carried in the lightweight scan
   * so a URL-only change (content hash unchanged) can be propagated to the
   * denormalized `chunks.source_url` column in place — without paying for a
   * full content fetch + re-embed.
   */
  sourceUrl: string | null;
  sourceCreatedAt: string;
  updatedAt: string;
  /** `metadata.documentType` — the retention cutoff exempts contacts. */
  documentType: string | null;
}

/** A position in the stream of item layout changes: a change time and the document that broke the tie. */
export interface ItemLayoutCursor {
  changedAt: number;
  documentId: string;
}

/** One document whose item layout changed, and the body that layout describes. */
export interface ItemLayoutChange extends ItemLayoutCursor {
  contentHash: string;
}

/** A description written or hidden. */
export type CaptionChange = ItemLayoutCursor;

export interface DocumentSource {
  /**
   * Highest currently committed update timestamp, or null for an empty source.
   * Update timestamps must be monotonic across serialized writer transactions.
   * The indexer retains this boundary inclusively to catch commits that become
   * visible behind its ID cursor, including equal-millisecond timestamps.
   */
  getUpdatedAtBoundary(): Promise<string | null>;

  /** Fetch documents updated since the given timestamp (paginated). */
  listUpdated(
    since: string | null,
    limit: number,
    afterId?: string,
  ): Promise<{ documents: IndexableDocument[]; hasMore: boolean }>;

  /**
   * Lightweight variant of `listUpdated`. Returns only the columns
   * needed for content-hash comparison and cutoff filtering, without
   * materialising `content` or `metadata`. Used by the two-phase fetch
   * in `indexUpdated()` to determine which docs actually need
   * re-embedding before paying the cost of a full content fetch.
   */
  listUpdatedLightweight(
    since: string | null,
    limit: number,
    afterId?: string,
  ): Promise<{ documents: LightweightDocumentHeader[]; hasMore: boolean }>;

  /** Fetch all current document IDs (for deletion reconciliation). */
  listAllIds(): Promise<string[]>;

  /**
   * Ids of the documents the indexer is expected to index: every current
   * document except those created before their source's cutoff, which
   * `cutoffFor` resolves per source (null for none). Contacts are exempt from
   * the cutoff. The set `reindexMissing` compares against the index.
   */
  listIndexableIds(cutoffFor: (sourceId: string) => string | null): Promise<string[]>;

  /**
   * Batch-fetch documents by id. Used by the retry path so re-trying N
   * failed docs costs one source call, not N×M paginated scans.
   * Documents not found in the source are absent from the result.
   */
  getByIds(ids: string[]): Promise<IndexableDocument[]>;

  /**
   * Whether any document currently belongs to `sourceId`. Used by the
   * source-attribution reconcile to tell a live source from a retired one:
   * a source with indexed chunks but zero documents has been re-homed and
   * its chunks need re-pointing onto the surviving source.
   */
  hasDocuments(sourceId: string): Promise<boolean>;

  /**
   * Current `source_id` for each requested document id, keyed by id; ids of
   * documents that no longer exist are absent. Used by the source-attribution
   * reconcile to re-point a re-homed document's index chunks onto its new
   * source.
   */
  getSourceIdsByIds(ids: string[]): Promise<Map<string, string>>;

  /**
   * Documents whose item layout changed after `after`, oldest change first,
   * with the body each layout describes. A layout can change while the body
   * stays byte-identical (a source that starts declaring items re-sends what
   * the gateway already holds), which moves no update timestamp; this is how
   * the indexer learns that such a document's chunk cuts are stale. A source
   * that stores no item layouts omits it.
   */
  listItemLayoutChanges?(
    after: ItemLayoutCursor | null,
    limit: number,
  ): Promise<ItemLayoutChange[]>;

  /**
   * Picture descriptions written or hidden after `after`, oldest change first.
   * Neither touches the document, so this is how the indexer learns that its
   * chunks are out of date. A source without descriptions omits the method.
   */
  listCaptionChanges?(after: ItemLayoutCursor | null, limit: number): Promise<CaptionChange[]>;
}

// ---------------------------------------------------------------------------
// Chunker — splits documents into embeddable pieces
// ---------------------------------------------------------------------------

export interface Chunk {
  /** 0-based index within the document */
  index: number;
  /** The chunk text (stored in the index for display) */
  text: string;
  /** Text with metadata preamble for embedding (not stored) */
  embeddingInput: string;
  /** The text is an AI model's description of the document's picture, not the document's own. */
  isCaption?: true;
}

export interface Chunker {
  chunk(doc: IndexableDocument): Chunk[];
}

// ---------------------------------------------------------------------------
// Embedder — generates vector embeddings
// ---------------------------------------------------------------------------

export interface Embedder {
  /** Embed a batch of document texts. Returns one vector per input. */
  embed(texts: string[]): Promise<Float32Array[]>;
  /** Embed a single search query. */
  embedQuery(query: string): Promise<Float32Array>;
  /** Clean up resources. */
  dispose(): Promise<void>;
  /**
   * Start no further native work: queued inputs fail and the returned promise
   * resolves once the work already running has finished. Optional; only an
   * embedder whose in-flight work can't be abandoned safely implements it.
   */
  quiesce?(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchOptions {
  query: string;
  limit?: number;
  sourceIds?: string[];
  documentTypes?: string[];
  dateFrom?: string;
  dateTo?: string;
}

export interface SearchResult {
  documentId: string;
  sourceId: string;
  documentType: string;
  title: string;
  sourceUrl?: string;
  sourceCreatedAt: string;
  author?: string;
  chunkText: string;
  score: number;
}
