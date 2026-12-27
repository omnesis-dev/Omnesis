// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The image index: which pictures still need a vector, and which pictures are
 * nearest a query. Runs on the image-index worker thread, on its own
 * connection to the preview store.
 *
 * Search compares the query with every picture's vector, held in memory. A
 * library of 100,000 pictures is one pass over a couple of hundred megabytes,
 * a fraction of a second on this thread, and needs no graph to build, keep in
 * step or rebuild when the model changes. `relevance.ts` decides which of the
 * nearest pictures are matches.
 *
 * Writes are one small row at a time: the gateway's main thread writes
 * pictures to the same file and must never wait behind a long transaction.
 */

import { quantize } from "./vector-store.js";
import { difference, matchStrength, matchingSlots, meanVector } from "./relevance.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** Transient failures one picture may have before it is left out of the queue. */
export const MAX_ATTEMPTS = 3;
const QUEUE_PAGE = 512;
const DELETE_BATCH = 200;
/** Pictures the spread of the reference searches is measured on; more change it little. */
const SPREAD_SAMPLE = 512;
const SERVING_MODEL = "serving_model";

export interface PendingImage {
  documentId: string;
  etag: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface ImageIndexCounts {
  embedded: number;
  failed: number;
}

/** A picture that shows what a query describes. */
export interface ImageMatch {
  documentId: string;
  /** How much the match counts beside text results, up to 1. */
  strength: number;
  /** The same for identical pictures. */
  etag: string;
}

export interface ImageIndexMatches {
  matches: ImageMatch[];
  /** Pictures compared with the query. */
  compared: number;
}

interface Row {
  document_id: string;
  etag: string;
  vector: Buffer;
}

/** One model's vectors, packed; a freed slot is reused by the last row. */
class VectorMatrix {
  private data = new Int8Array(0);
  private norms: number[] = [];
  private measured: { size: number; spread: number } | null = null;
  private readonly slots = new Map<string, number>();
  readonly ids: string[] = [];
  readonly etags: string[] = [];

  constructor(readonly dims: number) {}

  get size(): number {
    return this.ids.length;
  }

  set(documentId: string, etag: string, vector: Int8Array): void {
    let slot = this.slots.get(documentId);
    if (slot === undefined) {
      slot = this.ids.length;
      this.slots.set(documentId, slot);
      this.ids.push(documentId);
      this.reserve(this.ids.length);
    }
    this.etags[slot] = etag;
    this.data.set(vector, slot * this.dims);
    let sum = 0;
    for (const value of vector) sum += value * value;
    this.norms[slot] = Math.sqrt(sum);
  }

  etagOf(documentId: string): string | undefined {
    const slot = this.slots.get(documentId);
    return slot === undefined ? undefined : this.etags[slot];
  }

  delete(documentId: string): void {
    const slot = this.slots.get(documentId);
    if (slot === undefined) return;
    const last = this.ids.length - 1;
    if (slot !== last) {
      this.data.copyWithin(slot * this.dims, last * this.dims, (last + 1) * this.dims);
      this.ids[slot] = this.ids[last]!;
      this.etags[slot] = this.etags[last]!;
      this.norms[slot] = this.norms[last]!;
      this.slots.set(this.ids[slot]!, slot);
    }
    this.slots.delete(documentId);
    this.ids.pop();
    this.etags.pop();
    this.norms.pop();
  }

  /**
   * The dot product of `query` with every row scaled to unit length, in slot
   * order; only the first `limit` rows when given.
   */
  products(query: Float32Array, limit = this.size): Float32Array {
    const { data, dims, norms } = this;
    const quantized = quantize(query);
    let dotSelf = 0;
    let scale = 0;
    for (let i = 0; i < dims; i++) {
      dotSelf += quantized[i]! * query[i]!;
      scale += quantized[i]! * quantized[i]!;
    }
    // Undo the byte scaling of the query: the least-squares factor back to its own units.
    const unit = scale === 0 ? 0 : dotSelf / scale;
    const out = new Float32Array(Math.min(limit, this.size));
    for (let slot = 0, at = 0; slot < out.length; slot++) {
      let dot = 0;
      for (let i = 0; i < dims; i++) dot += quantized[i]! * data[at++]!;
      out[slot] = norms[slot] === 0 ? 0 : (dot * unit) / norms[slot]!;
    }
    return out;
  }

  /**
   * How much the reference searches' similarities to the pictures vary around
   * their mean search's. Measured again once the library has doubled.
   */
  spread(reference: readonly Float32Array[], mean: Float32Array): number {
    if (this.measured && this.size < this.measured.size * 2) return this.measured.spread;
    let sum = 0;
    let count = 0;
    for (const vector of reference) {
      for (const value of this.products(difference(vector, mean), SPREAD_SAMPLE)) {
        sum += value * value;
        count += 1;
      }
    }
    const spread = count === 0 ? 0 : Math.sqrt(sum / count);
    this.measured = { size: this.size, spread };
    return spread;
  }

  private reserve(rows: number): void {
    const needed = rows * this.dims;
    if (needed <= this.data.length) return;
    const grown = new Int8Array(Math.max(needed, Math.ceil(this.data.length * 1.5)));
    grown.set(this.data);
    this.data = grown;
  }
}

export class ImageIndex {
  private readonly matrices = new Map<string, VectorMatrix | null>();
  private queue: { model: string; ids: string[] } = { model: "", ids: [] };

  constructor(private readonly db: Db) {}

  /** The model searches read, or null before any has been chosen. */
  servingModel(): string | null {
    return (
      this.db
        .prepare<[string], { value: string }>("SELECT value FROM image_index_state WHERE key = ?")
        .get(SERVING_MODEL)?.value ?? null
    );
  }

  setServingModel(model: string): void {
    this.db
      .prepare(
        `INSERT INTO image_index_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(SERVING_MODEL, model);
  }

  counts(model: string): ImageIndexCounts {
    const embedded = this.db
      .prepare<[string], { n: number }>("SELECT COUNT(*) AS n FROM image_vectors WHERE model = ?")
      .get(model)!.n;
    const failed = this.db
      .prepare<[string, number], { n: number }>(
        "SELECT COUNT(*) AS n FROM image_vector_failures WHERE model = ? AND attempts >= ?",
      )
      .get(model, MAX_ATTEMPTS)!.n;
    return { embedded, failed };
  }

  /**
   * Up to `limit` pictures without a vector from `model`, newest first, so the
   * photos a person is likeliest to look for become searchable first. A
   * picture whose exact bytes already have a vector takes that vector here
   * and is not returned.
   */
  pending(model: string, limit: number): PendingImage[] {
    const out: PendingImage[] = [];
    let refilled = false;
    while (out.length < limit) {
      if (this.queue.model !== model || this.queue.ids.length === 0) {
        if (refilled) break;
        refilled = true;
        // Those just taken have no vector yet, and still read as missing.
        const taken = new Set(out.map((image) => image.documentId));
        this.queue = { model, ids: this.missingIds(model).filter((id) => !taken.has(id)) };
        if (this.queue.ids.length === 0) break;
      }
      const documentId = this.queue.ids.shift()!;
      const picture = this.db
        .prepare<[string], { etag: string; content_type: string; image: Buffer }>(
          "SELECT etag, content_type, image FROM document_previews WHERE document_id = ?",
        )
        .get(documentId);
      if (!picture) continue;
      const twin = this.db
        .prepare<[string, string], { vector: Buffer }>(
          "SELECT vector FROM image_vectors WHERE model = ? AND etag = ? LIMIT 1",
        )
        .get(model, picture.etag);
      if (twin) {
        this.insert(model, documentId, picture.etag, asInt8(twin.vector));
        continue;
      }
      out.push({
        documentId,
        etag: picture.etag,
        contentType: picture.content_type,
        bytes: new Uint8Array(picture.image),
      });
    }
    return out;
  }

  private missingIds(model: string): string[] {
    // Finding that nothing is missing would otherwise read every picture's row.
    const { embedded, failed } = this.counts(model);
    const kept = this.db
      .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM document_previews")
      .get()!.n;
    if (embedded + failed >= kept) return [];
    return this.db
      .prepare<[string, string, number, number], { document_id: string }>(
        `SELECT p.document_id FROM document_previews p INDEXED BY document_previews_newest
          WHERE NOT EXISTS (SELECT 1 FROM image_vectors v
                             WHERE v.model = ? AND v.document_id = p.document_id)
            AND NOT EXISTS (SELECT 1 FROM image_vector_failures f
                             WHERE f.model = ? AND f.document_id = p.document_id
                               AND f.attempts >= ?)
          ORDER BY p.captured_at DESC LIMIT ?`,
      )
      .all(model, model, MAX_ATTEMPTS, QUEUE_PAGE)
      .map((row) => row.document_id);
  }

  /** Keep `vector` for a picture, unless it was deleted or replaced meanwhile. */
  store(model: string, documentId: string, etag: string, vector: Float32Array): boolean {
    return this.insert(model, documentId, etag, quantize(vector));
  }

  private insert(model: string, documentId: string, etag: string, vector: Int8Array): boolean {
    const matrix = this.matrix(model);
    if (matrix && matrix.size > 0 && matrix.dims !== vector.length) {
      throw new Error(
        `The image model now answers with ${vector.length} dimensions instead of ${matrix.dims}. Choose "Read all pictures again" on the Image search page`,
      );
    }
    const stored =
      this.db
        .prepare(
          `INSERT OR REPLACE INTO image_vectors (model, document_id, etag, vector)
           SELECT ?, document_id, etag, ? FROM document_previews
            WHERE document_id = ? AND etag = ?`,
        )
        .run(
          model,
          Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
          documentId,
          etag,
        ).changes > 0;
    if (!stored) return false;
    this.db
      .prepare("DELETE FROM image_vector_failures WHERE model = ? AND document_id = ?")
      .run(model, documentId);
    let target = this.matrices.get(model);
    if (!target || target.dims !== vector.length) {
      target = new VectorMatrix(vector.length);
      this.matrices.set(model, target);
    }
    target.set(documentId, etag, vector);
    return true;
  }

  /** Record that `model` failed on a picture; `permanent` when asking again is pointless. */
  recordFailure(model: string, documentId: string, permanent: boolean): void {
    this.db
      .prepare(
        `INSERT INTO image_vector_failures (model, document_id, attempts)
         SELECT ?, document_id, ? FROM document_previews WHERE document_id = ?
         ON CONFLICT(model, document_id) DO UPDATE SET attempts = attempts + excluded.attempts`,
      )
      .run(model, permanent ? MAX_ATTEMPTS : 1, documentId);
  }

  /** The store kept a new picture: embed it ahead of the backlog. */
  pictureStored(documentId: string, etag: string): void {
    for (const matrix of this.matrices.values()) {
      if (matrix && matrix.etagOf(documentId) !== etag) matrix.delete(documentId);
    }
    if (this.queue.model && !this.queue.ids.includes(documentId)) {
      this.queue.ids.unshift(documentId);
      if (this.queue.ids.length > QUEUE_PAGE * 2) this.queue.ids.length = QUEUE_PAGE * 2;
    }
  }

  /** The store deleted pictures; their rows are gone already. */
  picturesDeleted(documentIds: readonly string[]): void {
    for (const matrix of this.matrices.values()) {
      for (const documentId of documentIds) matrix?.delete(documentId);
    }
  }

  /**
   * The pictures that show what `query` describes, best first and at most
   * `limit`. `reference` holds the vectors of the
   * searches that describe no picture (`relevance.ts`), from the same model.
   */
  search(
    model: string,
    query: Float32Array,
    reference: readonly Float32Array[],
    limit: number,
  ): ImageIndexMatches {
    const matrix = this.matrix(model);
    if (!matrix || matrix.size === 0) return { matches: [], compared: 0 };
    if (matrix.dims !== query.length) {
      throw new Error(
        `The query has ${query.length} dimensions and the indexed pictures ${matrix.dims}`,
      );
    }
    const mean = meanVector(reference);
    const spread = matrix.spread(reference, mean);
    if (spread === 0) return { matches: [], compared: matrix.size };
    const scores = matrix.products(difference(query, mean)).map((product) => product / spread);
    const matches = matchingSlots(scores, limit).map(({ slot, score }) => ({
      documentId: matrix.ids[slot]!,
      strength: matchStrength(score),
      etag: matrix.etags[slot]!,
    }));
    return { matches, compared: matrix.size };
  }

  /** Read `model`'s vectors into memory, so the next search does not wait for it. */
  load(model: string): void {
    this.matrix(model);
  }

  /** Forget one batch of vectors and failures of `model`; true while any remain. */
  forget(model: string): boolean {
    this.matrices.delete(model);
    if (this.queue.model === model) this.queue = { model: "", ids: [] };
    const removed =
      this.deleteBatch("image_vectors", "model = ?", model) +
      this.deleteBatch("image_vector_failures", "model = ?", model);
    return removed > 0;
  }

  /** Forget one batch of every other model's vectors and failures; true while any remain. */
  forgetOthers(model: string): boolean {
    for (const other of this.matrices.keys()) if (other !== model) this.matrices.delete(other);
    const removed =
      this.deleteBatch("image_vectors", "model <> ?", model) +
      this.deleteBatch("image_vector_failures", "model <> ?", model);
    return removed > 0;
  }

  private deleteBatch(table: string, where: string, model: string): number {
    return this.db
      .prepare(
        `DELETE FROM ${table} WHERE rowid IN
           (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${DELETE_BATCH})`,
      )
      .run(model).changes;
  }

  /** `model`'s vectors in memory, read from the store on first use. */
  private matrix(model: string): VectorMatrix | null {
    const loaded = this.matrices.get(model);
    if (loaded !== undefined) return loaded;
    let matrix: VectorMatrix | null = null;
    for (const row of this.db
      .prepare<[string], Row>("SELECT document_id, etag, vector FROM image_vectors WHERE model = ?")
      .iterate(model)) {
      const vector = asInt8(row.vector);
      matrix ??= new VectorMatrix(vector.length);
      if (matrix.dims === vector.length) matrix.set(row.document_id, row.etag, vector);
    }
    this.matrices.set(model, matrix);
    return matrix;
  }
}

function asInt8(blob: Buffer): Int8Array {
  return new Int8Array(blob.buffer, blob.byteOffset, blob.byteLength);
}
