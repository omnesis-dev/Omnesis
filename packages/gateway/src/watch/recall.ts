// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The recall stage of a semantic match, against the install's real embeddings.
 *
 * Per-chunk max cosine, which is the measure the shipped semantic evaluator
 * already uses and the number every threshold in a compiled plan was chosen
 * against. Taking the max over chunks rather than a document-level vector is
 * what lets a long document match on the paragraph that is about the thing.
 *
 * Nomination is not firing. A score over the threshold puts a document in front
 * of the judge and nothing more, so this stage is allowed to be generous — and
 * the query embedding is cached per watch-node, because a watch asks the same
 * question of every document it sees.
 *
 * An item is scored differently, because it has no chunks of its own: the
 * index embeds a document, and an item event arrives before its document is
 * re-indexed. So the item's own words are read and embedded when it is scored,
 * and compared with the query's vector. Both sides go through the query
 * embedder, so an item score is a similarity between two short texts and is
 * not on the same scale as a document's chunk score under an embedding model
 * that treats queries and passages differently.
 */

import { createLogger, type Logger } from "@omnesis/core";
import type { ItemRecallRequest, RecallRequest, RecallScorer } from "@omnesis/watch";
import type { ItemWordsRequest } from "./item-text.js";
import type { Db } from "../data/types.js";

const log: Logger = createLogger("gateway").child("watch-v2:recall");

/**
 * Cosine similarity between two vectors.
 *
 * Both norms are divided out rather than assumed. An embedder is not obliged to
 * hand back unit vectors — the local nomic-embed model returns raw hidden
 * states with norms around 20 — and treating a dot product as a cosine on those
 * gives a number that is not a similarity at all. The extra pass is negligible
 * beside the embedding it compares.
 *
 * Vectors of different widths score zero. An install whose embedding model
 * changed leaves chunks of both widths behind, and arithmetic across them would
 * be arithmetic on unrelated numbers.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

interface ChunkVectorRow {
  embedding: Buffer;
}

export interface LiveRecallDeps {
  /** Read handle on `index.db`, where chunk embeddings live. */
  readonly indexDb: Db | null;
  /** The embedder, or null when the role is unassigned. */
  readonly embedder: () => { embedQuery(text: string): Promise<number[]> } | null;
  /**
   * Reads one item's own words off the calling thread: null when the item or
   * the words its fingerprint names are gone. Absent, no item is scored.
   */
  readonly itemWords?: (request: ItemWordsRequest) => string | null | Promise<string | null>;
}

/** Item vectors kept, so several nodes asking about one item embed it once. */
const ITEM_VECTORS_KEPT = 512;
/** The most characters of an item's words that are embedded. */
const ITEM_WORDS_EMBEDDED = 8_000;

export class LiveRecall implements RecallScorer {
  /** Query vectors, keyed by the query text. A watch asks one question. */
  private readonly queries = new Map<string, Float32Array>();
  /**
   * Item vectors by source, item and fingerprint, oldest first. The
   * fingerprint is in the key, so an edited item is embedded again and a
   * vector is never reused for words it was not taken of.
   */
  private readonly items = new Map<string, Float32Array>();

  constructor(private readonly deps: LiveRecallDeps) {}

  async score(request: RecallRequest): Promise<number> {
    const indexDb = this.deps.indexDb;
    if (!indexDb) return 0;

    const query = await this.queryVector(request.query);
    // A score of zero nominates nothing. That is the right answer when the
    // question cannot be embedded: a semantic arm with no embedder has not
    // declined a document, it has failed to consider it, and nominating on a
    // failure would put the whole corpus in front of the judge.
    if (!query) return 0;

    // An install whose embedding model changed leaves chunks of both widths
    // behind. `cosineSimilarity` scores a mismatched pair zero rather than
    // doing arithmetic on unrelated numbers, so a stale chunk simply never
    // wins the max.
    let best = 0;
    for (const chunk of this.chunkVectors(indexDb, request.documentId)) {
      const score = cosineSimilarity(query, chunk);
      if (score > best) best = score;
    }
    return best;
  }

  /**
   * How close an item's own words are to the query, or null when that cannot
   * be said: the item or those words are gone, no embedder is assigned, or
   * the embedding failed. Null nominates nothing, where a zero would claim
   * the words had been considered and found unrelated.
   */
  async scoreItem(request: ItemRecallRequest): Promise<number | null> {
    const itemVector = await this.itemVector(request);
    if (itemVector === null) return null;
    // An item with no words of its own is unlike every query.
    if (itemVector.length === 0) return 0;
    const query = await this.queryVector(request.query);
    if (!query) return null;
    return Math.max(0, cosineSimilarity(query, itemVector));
  }

  /** The vector of an item's words; empty for an item without words. */
  private async itemVector(request: ItemRecallRequest): Promise<Float32Array | null> {
    const key = `${request.sourceId}\u0000${request.streamId ?? ""}\u0000${request.itemId}\u0000${request.fingerprint}`;
    const cached = this.items.get(key);
    if (cached) return cached;
    const read = this.deps.itemWords;
    const embedder = this.deps.embedder();
    if (!read || !embedder) return null;
    try {
      const words = await read({
        sourceId: request.sourceId,
        ...(request.streamId === undefined ? {} : { streamId: request.streamId }),
        documentId: request.documentId,
        itemId: request.itemId,
        fingerprint: request.fingerprint,
      });
      if (words === null) return null;
      const text = words.trim().slice(0, ITEM_WORDS_EMBEDDED);
      const vector =
        text.length === 0
          ? new Float32Array(0)
          : Float32Array.from(await embedder.embedQuery(text));
      this.items.set(key, vector);
      if (this.items.size > ITEM_VECTORS_KEPT) {
        this.items.delete(this.items.keys().next().value!);
      }
      return vector;
    } catch (err) {
      log.warn(`could not score a watch item: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private async queryVector(query: string): Promise<Float32Array | null> {
    const cached = this.queries.get(query);
    if (cached) return cached;
    const embedder = this.deps.embedder();
    if (!embedder) return null;
    try {
      const vector = Float32Array.from(await embedder.embedQuery(query));
      this.queries.set(query, vector);
      return vector;
    } catch (err) {
      log.warn(
        `could not embed a watch query: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private chunkVectors(indexDb: Db, documentId: string): Float32Array[] {
    const rows = indexDb
      .prepare<[string], ChunkVectorRow>(
        "SELECT embedding FROM chunks WHERE document_id = ? AND embedding IS NOT NULL",
      )
      .all(documentId);
    return rows.map((row) =>
      new Float32Array(
        row.embedding.buffer,
        row.embedding.byteOffset,
        row.embedding.byteLength / 4,
      ).slice(),
    );
  }
}
