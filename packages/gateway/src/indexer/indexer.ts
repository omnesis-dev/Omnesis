// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Core indexing loop.
 * Fetches new/updated documents from the gateway, chunks them,
 * generates embeddings, and stores in the index database.
 *
 * Watermark safety: the watermark only advances to the max updated_at
 * of successfully processed documents, and only once a scan is complete.
 * Failed documents are tracked and retried on the next cycle to prevent
 * permanent data loss. An unfinished scan keeps its position in index.db
 * instead (scan-progress.ts), so a stop or a restart resumes it.
 */

import { createHash } from "node:crypto";
import { createLogger, deriveAuthor } from "@omnesis/core";
import {
  getWatermark,
  setWatermark,
  getIndexedDocumentStates,
  chunkingKey,
  adoptIndexedDocumentSourceEvent,
  markIndexedDocumentEvent,
  removeIndexedDocument,
  getAllIndexedDocumentIds,
  upsertChunksAndMarkIndexed,
  upsertChunksAndMarkIndexedBatch,
  deleteChunksByDocument,
  getChunkSourceUrls,
  updateChunkSourceUrls,
  updateChunkNonEmbeddingMetadata,
  getIndexedSourceIds,
  getChunkDocumentIdsBySource,
  repointChunkSource,
  getChunkCount,
  getIndexedDocumentCount,
  recordIndexError,
  recordIndexDegraded,
  clearIndexError,
  getErroredDocumentIds,
  indexedRelevance,
  type ChunkUpsertInput,
} from "./db.js";
import { buildDocumentEmbeddingPreamble } from "./chunker.js";
import { isBeforeCutoff } from "./indexable-documents.js";
import { normalizeContent } from "./normalize.js";
import { embedChunksResilient } from "./resilient-embed.js";
import { ScanPacer, type ScanPacingOptions, type ScanPressureSignal } from "./scan-pacer.js";
import {
  clearScanProgress,
  readScanProgress,
  writeScanProgress,
  VERIFIED_WATERMARK_KEY,
  type ScanProgress,
} from "./scan-progress.js";
import type {
  DocumentSource,
  Chunker,
  Chunk,
  Embedder,
  IndexableDocument,
  LightweightDocumentHeader,
  ItemLayoutCursor,
} from "./types.js";
import type Database from "better-sqlite3";
type Db = Database.Database;

const log = createLogger("indexer");

// PAGE_SIZE + BETWEEN_PAGE_SLEEP_MS defaults kept as module constants
// only as a last-resort fallback for direct `new Indexer(...)` callers
// that don't pass tuning opts (tests today). Production callers go
// through the indexer worker which resolves them at boot from
// `indexer.pageSize` / `indexer.betweenPageSleep` in `omnesis.json`
// (+ `OMNESIS_INDEXER_PAGE_SIZE` / `OMNESIS_INDEXER_BETWEEN_PAGE_SLEEP`
// env overrides) — see packages/gateway/src/mitigations.ts.
const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_BETWEEN_PAGE_SLEEP_MS = 500;
const DEFAULT_DB_WRITE_BATCH_SIZE = 50;
// Log every 5000 docs rather than every 500 — at steady-state "skip"
// throughput (~15k docs/s on already-indexed content) the old value
// produced 30 log lines/sec, which saturated the gateway's stdout pipe
// (16KB kernel buffer) and stalled HTTP. 5000 keeps the progress visible
// without flooding.
const PROGRESS_LOG_INTERVAL = 5000;
/** How often an unfinished scan records its position, at most. */
const DEFAULT_PROGRESS_WRITE_INTERVAL_MS = 1_000;
const NO_PRESSURE: ScanPressureSignal = { userActive: false, walPendingFrames: 0 };

export class Indexer {
  private dataCutoff: string | null;
  private getCutoffForDoc: ((doc: IndexableDocument) => string | null) | null;
  private pageSize: number;
  private betweenPageSleepMs: number;
  private dbWriteBatchSize: number;
  private pacing: ScanPacingOptions;
  private getPressure: () => ScanPressureSignal;
  private progressWriteIntervalMs: number;
  /** Document IDs that failed in a previous cycle, to be retried */
  private failedDocIds = new Set<string>();
  /**
   * Docs we've already logged a failure for. Certain errors (notably the
   * "longer than the context size" case) are deterministic per doc —
   * retrying them fails the same way every cycle and logs the same error.
   * At 50+ such docs the log flood can saturate the gateway's stdout pipe
   * and cause HTTP stalls. We log each doc's failure once per process;
   * follow-up retries stay silent.
   */
  private loggedFailedDocIds = new Set<string>();
  /** Set to true to cooperatively abort in-flight indexing work (shutdown). */
  private stopping = false;
  private readonly canGrow: () => boolean;
  private indexWriteOptions?: import("./db.js").IndexWriteOptions;
  private onPageScanned?: (documentIds: readonly string[]) => void;

  constructor(
    private db: Db,
    private source: DocumentSource,
    private chunker: Chunker,
    private embedder: Embedder | null,
    opts?: {
      /**
       * Static fallback cutoff. Used by tests and when no per-doc resolver
       * is provided. Production callers (the indexer worker) pass
       * `getCutoff` instead so the cutoff can be resolved per source.
       */
      dataCutoff?: string | null;
      /**
       * Per-doc cutoff resolver. When set, takes precedence over `dataCutoff`.
       * Returns the ISO cutoff string for a given document (typically derived
       * from the doc's source ID via getSourceCutoffDate), or null for "no cutoff".
       * Called once per doc per filter site, so it should be cheap.
       */
      getCutoff?: (doc: IndexableDocument) => string | null;
      /** Docs per listDocuments call. Default 200. */
      pageSize?: number;
      /** Sleep between pages under backlog, ms. 0 = no sleep. Default 500ms. */
      betweenPageSleepMs?: number;
      /** Docs per batch DB transaction. Default 50. */
      dbWriteBatchSize?: number;
      /**
       * Catch-up pacing (see scan-pacer.ts). Absent, every page keeps
       * `pageSize` and `betweenPageSleepMs`.
       */
      catchUp?: { enabled: boolean; maxPageSize: number; minSleepMs: number };
      /** Backpressure the scan consults between pages. */
      getPressure?: () => ScanPressureSignal;
      /** Live reversible capacity admission, checked between bounded work pages. */
      canGrow?: () => boolean;
      /** Least time between two writes of an unfinished scan's position, ms. Default 1s. */
      progressWriteIntervalMs?: number;
      /** Optional usearch HNSW handle for dual-index writes. */
      indexWriteOptions?: import("./db.js").IndexWriteOptions;
      /**
       * Called with the ids of each page the scan has gone through, whether or
       * not their vectors changed: the index's copy of filter details follows
       * every record write the scan sees.
       */
      onPageScanned?: (documentIds: readonly string[]) => void;
    },
  ) {
    this.canGrow = opts?.canGrow ?? (() => true);
    this.dataCutoff = opts?.dataCutoff ?? null;
    this.getCutoffForDoc = opts?.getCutoff ?? null;
    this.pageSize = opts?.pageSize ?? DEFAULT_PAGE_SIZE;
    this.betweenPageSleepMs = opts?.betweenPageSleepMs ?? DEFAULT_BETWEEN_PAGE_SLEEP_MS;
    this.dbWriteBatchSize = opts?.dbWriteBatchSize ?? DEFAULT_DB_WRITE_BATCH_SIZE;
    this.pacing = {
      basePageSize: this.pageSize,
      baseSleepMs: this.betweenPageSleepMs,
      adaptive: opts?.catchUp?.enabled ?? false,
      maxPageSize: opts?.catchUp?.maxPageSize ?? this.pageSize,
      minSleepMs: opts?.catchUp?.minSleepMs ?? this.betweenPageSleepMs,
    };
    this.getPressure = opts?.getPressure ?? (() => NO_PRESSURE);
    this.progressWriteIntervalMs =
      opts?.progressWriteIntervalMs ?? DEFAULT_PROGRESS_WRITE_INTERVAL_MS;
    this.indexWriteOptions = opts?.indexWriteOptions;
    this.onPageScanned = opts?.onPageScanned;
    if (this.dataCutoff) {
      log.info(`Data cutoff: ${this.dataCutoff}`);
    }
  }

  /**
   * Resolve the effective cutoff for a source, preferring the per-doc resolver
   * (hot-reloadable) over the static `dataCutoff` (boot snapshot). The
   * resolver reads only `sourceId` (see `resolveCutoff` in indexer-worker.ts),
   * so a minimal stub satisfies it wherever only the source is known: a
   * lightweight header, or the per-source query behind `reindexMissing`.
   */
  private cutoffForSource(sourceId: string): string | null {
    if (this.getCutoffForDoc) return this.getCutoffForDoc({ sourceId } as IndexableDocument);
    return this.dataCutoff;
  }

  private get growthPaused(): boolean {
    return this.stopping || !this.canGrow();
  }

  /** Signal terminal shutdown; capacity pauses use the reversible canGrow gate. */
  stop(): void {
    this.stopping = true;
  }

  /**
   * Run one indexing cycle: process new/updated documents.
   *
   * Two-phase fetch: a lightweight first pass reads only
   * `(id, content_hash, source_created_at, updated_at)` from the
   * gateway DB, compares hashes against the index in batch, and
   * full-fetches only the subset that actually needs re-embedding.
   * At steady-state (~95% unchanged) this avoids materialising
   * gigabytes of content strings that would be immediately discarded.
   *
   * Pipelining: after chunking a page, the embed HTTP call is fired
   * and the next page's lightweight scan starts immediately. The
   * synchronous SQLite read runs while the HTTP round-trip is in
   * flight; when the sync work finishes, the embed response is
   * typically already buffered. The embed result from the previous
   * page is then written to the DB before processing the next batch.
   */
  async indexUpdated(): Promise<{
    indexed: number;
    updated: number;
    skipped: number;
    errors: number;
    /** Fully scanned input boundary, not proof every document embedded successfully. */
    scannedThrough?: string;
    /** True when this call continued a scan an earlier call or process left in progress. */
    resumed?: boolean;
  }> {
    // A scan a stop or a restart interrupted resumes with the bounds it began
    // with, after the last page it committed (see scan-progress.ts).
    const resumedScan = this.growthPaused ? null : readScanProgress(this.db);
    const watermark = resumedScan ? resumedScan.since : getWatermark(this.db, "last_updated_at");
    // UUID pagination can pass a write before its transaction commits. Hold
    // the checkpoint at the highest timestamp already committed when the
    // scan begins, rather than wall-clock time: an in-flight transaction can
    // have an older stamp than the clock, but serialized monotonic writers
    // cannot give it an older stamp than this committed boundary.
    const committedBoundary = resumedScan
      ? resumedScan.boundary
      : await this.source.getUpdatedAtBoundary();
    let indexed = 0;
    let updated = 0;
    let skipped = 0;
    let errors = 0;
    let total = 0;
    let safeWatermark = resumedScan ? resumedScan.maxSeen : watermark; // only advances past successful docs
    let afterId: string | undefined = resumedScan?.afterId ?? undefined;
    /** Last id through which every page's writes are committed. */
    let durableAfterId: string | undefined = afterId;
    let hasMore = true;
    let pageAbandoned = false;
    let lastProgressLog = 0;
    const newFailedIds = new Set<string>();
    const pacer = new ScanPacer(this.pacing);

    const runStartedAt = new Date().toISOString();
    const progress: ScanProgress = resumedScan
      ? {
          ...resumedScan,
          resumes: resumedScan.resumes + 1,
          runStartedAt,
          runScanned: 0,
          runIndexed: 0,
        }
      : {
          version: 1,
          since: watermark,
          boundary: committedBoundary,
          afterId: null,
          maxSeen: watermark,
          startedAt: runStartedAt,
          resumes: 0,
          runStartedAt,
          scanned: 0,
          indexed: 0,
          runScanned: 0,
          runIndexed: 0,
          pageSize: pacer.current().pageSize,
          sleepMs: pacer.current().sleepMs,
          pressure: "none",
          updatedAt: runStartedAt,
        };
    const progressBase = { scanned: progress.scanned, indexed: progress.indexed };
    let progressWritten = resumedScan !== null;
    let lastProgressWriteMs = Number.NEGATIVE_INFINITY;
    const saveProgress = (): void => {
      progress.afterId = durableAfterId ?? null;
      progress.maxSeen = safeWatermark;
      progress.scanned = progressBase.scanned + total;
      progress.indexed = progressBase.indexed + indexed;
      progress.runScanned = total;
      progress.runIndexed = indexed;
      Object.assign(progress, pacer.current());
      progress.updatedAt = new Date().toISOString();
      writeScanProgress(this.db, progress);
      progressWritten = true;
      lastProgressWriteMs = performance.now();
    };

    if (resumedScan) {
      // Documents that failed before the restart were behind the cursor and
      // their in-memory retry set is gone; their durable error rows bring them
      // back into this scan's retry pass.
      for (const id of getErroredDocumentIds(this.db)) this.failedDocIds.add(id);
      log.info(
        `Resuming indexing scan after ${resumedScan.afterId ?? "the first page"}: ${resumedScan.scanned} scanned, ${resumedScan.indexed} indexed since ${resumedScan.startedAt} (resume ${resumedScan.resumes + 1})`,
      );
    }

    // Pipelining state: the in-flight embed promise from the previous
    // page, plus the prepared data it operates on. Resolved and written
    // at the top of the next iteration (or after the loop for the last
    // page).
    type PendingEmbed = {
      embedPromise: Promise<Float32Array[] | null>;
      toEmbed: Prepared[];
      /** Last id of the page; committed once these writes land. */
      lastId: string | undefined;
    };
    let pendingEmbed: PendingEmbed | null = null;

    type Prepared = {
      doc: IndexableDocument;
      chunks: ReturnType<Chunker["chunk"]>;
      isUpdate: boolean;
    };

    /** Resolve a pending embed and write results to the DB. */
    const flushPendingEmbed = async (): Promise<void> => {
      if (!pendingEmbed) return;
      const { embedPromise, toEmbed, lastId } = pendingEmbed;
      pendingEmbed = null;

      let allEmbeddings = await embedPromise;
      // The fast path slices this batch positionally across docs; a misaligned
      // length would silently drop chunks, so discard it and re-embed each doc
      // resiliently instead.
      const expectedEmbeddings = toEmbed.reduce((n, { chunks }) => n + chunks.length, 0);
      if (allEmbeddings && allEmbeddings.length !== expectedEmbeddings) {
        log.warn(
          `embed batch returned ${allEmbeddings.length} vectors for ${expectedEmbeddings} chunks; isolating per-doc`,
        );
        allEmbeddings = null;
      }
      // A stop quiesces the embedder, which fails the chunks it had not
      // started. Write nothing and leave the scan cursor where it was: the
      // page stays pending for the next worker instead of being recorded as
      // failed document by document.
      if (!allEmbeddings && this.stopping) return;

      type WritePayload = {
        documentId: string;
        contentHash: string;
        chunks: ChunkUpsertInput[];
        sourceEventAt: string;
        itemCuts: string;
        isUpdate: boolean;
      };
      const writeBatch: WritePayload[] = [];
      const writeMetadata: Array<{
        doc: IndexableDocument;
        isUpdate: boolean;
        truncated: number;
        dropped: number;
      }> = [];

      let offset = 0;
      for (const { doc, chunks, isUpdate } of toEmbed) {
        try {
          let chunkRows: ChunkUpsertInput[];
          let truncated = 0;
          let dropped = 0;
          if (allEmbeddings) {
            // Page batch succeeded — every chunk embedded cleanly.
            chunkRows = buildChunkRows(
              doc,
              chunks,
              allEmbeddings.slice(offset, offset + chunks.length),
            );
            offset += chunks.length;
          } else {
            // Page batch failed — embed this doc resiliently in isolation.
            ({ chunkRows, truncated, dropped } = await this.embedDocChunks(doc, chunks));
          }
          writeBatch.push({
            documentId: doc.id,
            contentHash: doc.contentHash,
            chunks: chunkRows,
            isUpdate,
            sourceEventAt: doc.updatedAt,
            itemCuts: chunkingKey(doc),
          });
          writeMetadata.push({ doc, isUpdate, truncated, dropped });
        } catch (err) {
          errors++;
          newFailedIds.add(doc.id);
          recordIndexError(
            this.db,
            doc.id,
            doc.sourceId,
            err instanceof Error ? err.message : String(err),
          );
          if (!this.loggedFailedDocIds.has(doc.id)) {
            this.loggedFailedDocIds.add(doc.id);
            log.error(
              `Failed to index "${doc.title}" (${doc.id}): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }

      // A delete that landed while this page was embedding must win. The HTTP
      // cascade (privacy delete, sync tombstone, stream wipe) removes the
      // gateway row and the index rows from the main thread; this page was read
      // before that and is written after it, so re-writing would put the
      // document's title and full chunk text back into `chunks` and leave it
      // searchable until the hourly deletion reconcile. One indexed lookup over
      // the ids about to be written closes all but the microseconds between
      // this check and the write.
      await this.dropVanishedDocuments(writeBatch, writeMetadata);

      for (let i = 0; i < writeBatch.length; i += this.dbWriteBatchSize) {
        const slice = writeBatch.slice(i, i + this.dbWriteBatchSize);
        upsertChunksAndMarkIndexedBatch(this.db, slice, this.indexWriteOptions);
      }
      for (const { doc, isUpdate, truncated, dropped } of writeMetadata) {
        if (isUpdate) updated++;
        else indexed++;
        if (truncated > 0 || dropped > 0) {
          recordIndexDegraded(this.db, doc.id, doc.sourceId, truncated, dropped);
        }
        if (!safeWatermark || doc.updatedAt > safeWatermark) safeWatermark = doc.updatedAt;
        this.failedDocIds.delete(doc.id);
      }
      durableAfterId = lastId;
    };

    while (hasMore) {
      if (this.growthPaused) break;
      const pageStartMs = performance.now();
      const sizing = pacer.next();
      // ── Phase 1: lightweight scan ─────────────────────────────────
      // Fetch only (id, content_hash, source_created_at, updated_at)
      // to determine which docs need re-embedding.
      const lightPage = await this.source.listUpdatedLightweight(
        watermark,
        sizing.pageSize,
        afterId,
      );
      const headers = lightPage.documents;

      // Indexed event-state comparison, batched over every header the
      // retention cutoff keeps.
      const candidateIds: string[] = [];
      for (const header of headers) {
        if (!this.cutoffSkips(header)) candidateIds.push(header.id);
      }

      // A matching content hash alone is insufficient: title and selected
      // metadata fields participate in the embedding preamble, while any real
      // gateway update must still become a subscription event even when its
      // current vectors can be reused.
      const indexedStates = getIndexedDocumentStates(this.db, candidateIds);
      const needFetchIds: string[] = [];
      // The page ends early once it holds as many documents to embed as the
      // pacer allows; the headers after that are the next page's.
      let processed = 0;
      for (const header of headers) {
        const id = header.id;
        if (this.cutoffSkips(header)) {
          skipped++;
          if (!safeWatermark || header.updatedAt > safeWatermark) safeWatermark = header.updatedAt;
          processed++;
          continue;
        }
        const existing = indexedStates.get(id);
        if (
          existing &&
          existing.contentHash === header.contentHash &&
          existing.sourceEventAt === ""
        ) {
          // Rows created before the source-event clock existed cannot prove
          // whether metadata changed. Honor the no-backfill contract: adopt
          // the current gateway revision without manufacturing a new event.
          adoptIndexedDocumentSourceEvent(this.db, id, header.updatedAt);
          const chunkUrls = getChunkSourceUrls(this.db, id);
          if (chunkUrls.some((url) => url !== header.sourceUrl)) {
            const touched = updateChunkSourceUrls(this.db, id, header.sourceUrl);
            if (touched > 0) updated++;
            else skipped++;
          } else {
            skipped++;
          }
          if (!safeWatermark || header.updatedAt > safeWatermark) safeWatermark = header.updatedAt;
          processed++;
          continue;
        }
        if (
          existing &&
          existing.contentHash === header.contentHash &&
          existing.sourceEventAt === header.updatedAt
        ) {
          // No new gateway event. A URL can still drift after an index repair;
          // keep the denormalized search column coherent without manufacturing
          // a subscription event.
          const chunkUrls = getChunkSourceUrls(this.db, id);
          if (chunkUrls.some((u) => u !== header.sourceUrl)) {
            const touched = updateChunkSourceUrls(this.db, id, header.sourceUrl);
            if (touched > 0) updated++;
            else skipped++;
          } else {
            skipped++;
          }
          if (!safeWatermark || header.updatedAt > safeWatermark) safeWatermark = header.updatedAt;
          processed++;
          continue;
        }
        if (needFetchIds.length >= sizing.embedDocs) break;
        needFetchIds.push(id);
        processed++;
      }
      total += processed;
      const embedLimited = processed < headers.length;
      const pageLastId = processed > 0 ? headers[processed - 1].id : afterId;

      // ── Phase 2: full fetch + chunk (only changed docs) ───────────
      const toEmbed: Prepared[] = [];
      if (needFetchIds.length > 0) {
        if (this.growthPaused) {
          pageAbandoned = true;
        } else {
          const fullDocs = await this.source.getByIds(needFetchIds);
          for (const doc of fullDocs) {
            if (this.growthPaused) {
              pageAbandoned = true;
              break;
            }
            normalizeForChunking(doc);
            const existing = indexedStates.get(doc.id);
            const embeddingChanged =
              !existing ||
              existing.contentHash !== doc.contentHash ||
              existing.embeddingPreamble !== buildDocumentEmbeddingPreamble(doc);
            if (!embeddingChanged) {
              // A source timestamp, URL, tags, relevance, or other non-preamble
              // metadata field changed. Preserve the current vectors but stamp a
              // fresh semantic event so every real corpus update still reaches
              // the subscription precision pipeline.
              const metadataTouched = updateChunkNonEmbeddingMetadata(this.db, doc.id, {
                sourceUrl: doc.metadata.sourceUrl ?? null,
                tags: doc.metadata.tags,
                relevanceScore: indexedRelevance(doc.metadata),
              });
              const eventTouched = markIndexedDocumentEvent(this.db, doc.id, doc.updatedAt);
              if (eventTouched || metadataTouched > 0) updated++;
              else skipped++;
              if (!safeWatermark || doc.updatedAt > safeWatermark) safeWatermark = doc.updatedAt;
              this.failedDocIds.delete(doc.id);
              continue;
            }
            const chunks = this.chunker.chunk(doc);
            // A doc that chunks to nothing (e.g. whitespace-only large content)
            // still flows through so it gets a terminal indexed marker (zero
            // chunks) — it counts toward 100% and isn't reprocessed every cycle.
            toEmbed.push({ doc, chunks, isUpdate: existing !== undefined });
          }
        }
      }

      // ── Phase 3: pipeline — fire embed, flush previous ────────────
      // Fire this page's embedding first, then write the previous page's
      // result: the embedder starts on this page while the previous one is
      // written instead of idling until it is. Writes still happen in page
      // order, since each flush awaits its own page before the next.
      let nextEmbed: PendingEmbed | null = null;
      if (toEmbed.length > 0) {
        if (this.growthPaused) {
          pageAbandoned = true;
        } else {
          const allInputs = toEmbed.flatMap(({ chunks }) => chunks.map((c) => c.embeddingInput));
          const embedPromise = this.embedder
            ? this.embedder.embed(allInputs).catch((): null => null)
            : Promise.resolve(null);
          nextEmbed = { embedPromise, toEmbed, lastId: pageLastId };
        }
      }
      await flushPendingEmbed();
      pendingEmbed = nextEmbed;
      // Every page before this one is written. This page is too unless its
      // embedding is still in flight or a stop cut it short.
      if (!pendingEmbed && !pageAbandoned) durableAfterId = pageLastId;

      // Periodic progress logging
      if (total - lastProgressLog >= PROGRESS_LOG_INTERVAL) {
        lastProgressLog = total;
        const stats = this.getStats();
        const pace = pacer.current();
        log.info(
          `Indexing progress: ${total} processed, ${indexed} indexed, ${updated} updated, ${skipped} skipped, ${errors} errors, ${stats.chunks} chunks (page ${pace.pageSize}, pause ${pace.sleepMs}ms, pressure ${pace.pressure})`,
        );
      }

      this.onPageScanned?.(headers.slice(0, processed).map((header) => header.id));
      hasMore = lightPage.hasMore || embedLimited;
      afterId = pageLastId;
      if (pageAbandoned) break;

      // Yield between pages so the writer worker's commits have gaps
      // to land in without a reader mid-page. Skipped when there's no
      // more work so the cycle ends promptly once caught up.
      if (hasMore && !this.growthPaused) {
        const sleepMs = pacer.settle(
          { elapsedMs: performance.now() - pageStartMs, embedLimited },
          this.getPressure(),
        );
        if (performance.now() - lastProgressWriteMs >= this.progressWriteIntervalMs) saveProgress();
        if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
      }
    }

    // Flush the last page's embed (the loop only flushes at the top of
    // the *next* iteration, so the final page is still pending here).
    await flushPendingEmbed();

    const scanComplete = !hasMore && !pageAbandoned;
    // Keep the boundary inclusive: another transaction can commit the same
    // millisecond after the cursor passed its ID. An initially empty source
    // has no safe checkpoint even if documents arrive during this scan.
    // The watermark moves only when the scan is complete: a cursor walks ids,
    // not timestamps, so the highest timestamp an unfinished scan has seen says
    // nothing about the documents it has not reached yet.
    const finishScan = (): void => {
      this.db.transaction(() => {
        const verified =
          watermark === null || getWatermark(this.db, VERIFIED_WATERMARK_KEY) === watermark;
        if (safeWatermark && committedBoundary) {
          const next = safeWatermark > committedBoundary ? committedBoundary : safeWatermark;
          if (!watermark || next > watermark) setWatermark(this.db, "last_updated_at", next);
        }
        const published = getWatermark(this.db, "last_updated_at");
        if (verified && published) setWatermark(this.db, VERIFIED_WATERMARK_KEY, published);
        if (progressWritten) clearScanProgress(this.db);
      })();
    };

    // Cooperative shutdown: keep the scan's position and bail before
    // retry/reconcile work that would keep the disposed embedder busy.
    if (this.growthPaused) {
      if (scanComplete) finishScan();
      else if (progressWritten || durableAfterId !== undefined) saveProgress();
      return {
        indexed,
        updated,
        skipped,
        errors,
        ...(scanComplete && committedBoundary ? { scannedThrough: committedBoundary } : {}),
        ...(resumedScan ? { resumed: true } : {}),
      };
    }

    // Retry previously failed documents that are now behind the watermark
    if (this.failedDocIds.size > 0) {
      const retried = await this.retryFailed();
      indexed += retried.indexed;
      errors += retried.errors;
      if (retried.indexed > 0) {
        log.info(`Retried ${retried.indexed} previously failed documents`);
      }
    }

    // Update the failed set for next cycle. The union, not the page scan's
    // failures alone: `retryFailed` leaves the documents that failed AGAIN in
    // `this.failedDocIds`, and the watermark has already moved past them, so
    // overwriting the set would strand a twice-failed document until the
    // hourly `reindexMissing` backstop.
    for (const id of this.failedDocIds) newFailedIds.add(id);
    this.failedDocIds = newFailedIds;

    // Advance watermark only to the safe point
    finishScan();

    for (const stream of ["item layout", "picture description"] as const) {
      const recut = await this.reconcileChunking(stream);
      updated += recut.updated;
      errors += recut.errors;
    }

    if (indexed > 0 || updated > 0 || errors > 0) {
      log.info(
        `Indexing cycle complete: ${indexed} indexed, ${updated} updated, ${skipped} skipped, ${errors} errors, ${getChunkCount(this.db)} chunks`,
      );
    }

    return {
      indexed,
      updated,
      skipped,
      errors,
      ...(!this.growthPaused && committedBoundary ? { scannedThrough: committedBoundary } : {}),
      ...(resumedScan ? { resumed: true } : {}),
    };
  }

  /** Whether the retention cutoff keeps this document out of the index. */
  private cutoffSkips(header: LightweightDocumentHeader): boolean {
    return isBeforeCutoff(
      this.cutoffForSource(header.sourceId),
      header.sourceCreatedAt,
      header.documentType,
    );
  }

  /**
   * Remove, in place, every entry of a page's write batch whose document no
   * longer exists in the gateway.
   *
   * The two arrays are the same page in two shapes — `batch` is what is
   * written, `metadata` is what the counters and the watermark are derived
   * from — so both have to lose the same entries or the cycle would report
   * indexing a document it did not write.
   *
   * `getSourceIdsByIds` omits ids that are gone, which makes it the cheapest
   * existence probe the `DocumentSource` contract already offers.
   */
  private async dropVanishedDocuments(
    batch: Array<{ documentId: string }>,
    metadata: Array<{ doc: IndexableDocument }>,
  ): Promise<void> {
    if (batch.length === 0) return;
    const present = await this.source.getSourceIdsByIds(batch.map((w) => w.documentId));
    if (present.size === batch.length) return;
    const vanished = batch.filter((w) => !present.has(w.documentId)).map((w) => w.documentId);
    log.info(
      `Skipping ${vanished.length} document(s) deleted while their page was embedding: ${vanished.join(", ")}`,
    );
    const gone = new Set(vanished);
    let write = 0;
    for (let read = 0; read < batch.length; read += 1) {
      if (gone.has(batch[read].documentId)) continue;
      batch[write] = batch[read];
      metadata[write] = metadata[read];
      write += 1;
    }
    batch.length = write;
    metadata.length = write;
  }

  /**
   * Retry documents that failed in a previous cycle.
   *
   * Batched fetch via `source.getByIds`, one page at a time. A single call
   * over the whole set would materialise every failed document's full
   * CONTENT at once — an embedder outage across a backlog puts the entire
   * corpus in the worker's heap — so this walks `pageSize` ids per fetch,
   * the same bound every other fetch in this file obeys.
   */
  private async retryFailed(): Promise<{ indexed: number; errors: number }> {
    let indexed = 0;
    let errors = 0;
    const stillFailed = new Set<string>();

    if (this.failedDocIds.size === 0) return { indexed, errors };
    const failedIds = Array.from(this.failedDocIds);

    for (let start = 0; start < failedIds.length; start += this.pageSize) {
      if (this.growthPaused) break;
      const page = failedIds.slice(start, start + this.pageSize);
      const docs = await this.source.getByIds(page);
      const docsById = new Map(docs.map((d) => [d.id, d]));
      const indexedStates = getIndexedDocumentStates(this.db, page);

      for (const docId of page) {
        if (this.growthPaused) break;
        const doc = docsById.get(docId);
        if (!doc) continue; // Document may have been deleted from the source

        if (
          isBeforeCutoff(
            this.cutoffForSource(doc.sourceId),
            doc.metadata.sourceCreatedAt,
            doc.metadata.documentType,
          )
        ) {
          continue; // Intentionally skipped
        }

        try {
          const existing = indexedStates.get(doc.id);
          if (
            existing &&
            existing.contentHash === doc.contentHash &&
            existing.sourceEventAt === doc.updatedAt &&
            existing.embeddingPreamble === buildDocumentEmbeddingPreamble(doc)
          ) {
            continue; // Already indexed (maybe by another path)
          }
          if (existing) {
            deleteChunksByDocument(this.db, doc.id, this.indexWriteOptions);
          }
          await this.indexDocument(doc);
          indexed++;
        } catch (err) {
          errors++;
          stillFailed.add(docId);
          if (!this.loggedFailedDocIds.has(doc.id)) {
            this.loggedFailedDocIds.add(doc.id);
            log.error(
              `Retry failed for "${doc.title}" (${doc.id}): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
    }

    // Keep only the ones that still failed
    this.failedDocIds = stillFailed;
    return { indexed, errors };
  }

  /**
   * Re-index documents that exist in the gateway but are missing from the index.
   * This fixes gaps caused by the watermark-advancement bug where failed docs
   * were permanently skipped.
   *
   * Uses the same batched embed pattern as `indexUpdated()`: fetches pages of
   * missing docs via `source.getByIds()`, chunks all docs in the page, sends
   * all chunks to `embedder.embed()` in one call, then distributes vectors
   * and writes per-doc. On batch embed failure, falls back to per-doc
   * embedding so one bad doc doesn't block the rest of the page.
   *
   * "Missing" counts only documents the retention cutoff leaves in scope
   * (`indexable-documents.ts`): an older document a source keeps but the
   * indexer skips is neither listed nor fetched, and comes back into scope on
   * the next pass once its cutoff is widened or lifted.
   */
  async reindexMissing(): Promise<{ indexed: number; errors: number }> {
    const indexableIds = new Set(
      await this.source.listIndexableIds((sourceId) => this.cutoffForSource(sourceId)),
    );
    const indexedIds = getAllIndexedDocumentIds(this.db);

    const missingIds: string[] = [];
    for (const id of indexableIds) {
      if (!indexedIds.has(id)) {
        missingIds.push(id);
      }
    }

    let indexed = 0;
    let errors = 0;
    let lastProgressLog = 0;

    if (missingIds.length > 0) {
      log.info(`Found ${missingIds.length} documents missing from index, re-indexing...`);
    }

    // Every document here needs embedding, so the batch is the pacer's
    // embedding bound: the configured page size under pressure, adapted to the
    // page time while catching up.
    const pacer = new ScanPacer(this.pacing);
    for (let batchStart = 0; batchStart < missingIds.length;) {
      if (this.growthPaused) break;
      const batchStartMs = performance.now();

      const batchIds = missingIds.slice(batchStart, batchStart + pacer.next().embedDocs);
      const docs = await this.source.getByIds(batchIds);
      const docsProcessed = batchStart + batchIds.length;
      batchStart = docsProcessed;

      // Phase 1: chunk all docs in this batch. `listIndexableIds` already
      // left cutoff-skipped docs out of the missing set; the re-check costs
      // nothing and holds if the cutoff narrowed since the list was read.
      type Prepared = {
        doc: IndexableDocument;
        chunks: ReturnType<Chunker["chunk"]>;
      };
      const toEmbed: Prepared[] = [];

      for (const doc of docs) {
        if (this.growthPaused) break;
        if (
          isBeforeCutoff(
            this.cutoffForSource(doc.sourceId),
            doc.metadata.sourceCreatedAt,
            doc.metadata.documentType,
          )
        )
          continue;

        normalizeForChunking(doc);
        const chunks = this.chunker.chunk(doc);
        // Zero-chunk docs still flow through for a terminal indexed marker.
        toEmbed.push({ doc, chunks });
      }

      // Phase 2: batch-embed all chunks across all docs in one call.
      // On batch failure, fall back to per-document embedding so one bad
      // doc doesn't block the rest of the batch.
      if (toEmbed.length > 0 && !this.growthPaused) {
        const allInputs = toEmbed.flatMap(({ chunks }) => chunks.map((c) => c.embeddingInput));
        let allEmbeddings: Float32Array[] | null = null;
        try {
          allEmbeddings = this.embedder ? await this.embedder.embed(allInputs) : null;
        } catch {
          // Batch failed — fall back to per-document embedding below.
        }
        // Guard the positional slice mapping: a misaligned length would
        // silently drop chunks, so isolate per-doc instead.
        if (allEmbeddings && allEmbeddings.length !== allInputs.length) {
          allEmbeddings = null;
        }
        // A stop cut the batch short: leave these documents pending.
        if (!allEmbeddings && this.stopping) break;

        // Phase 3: distribute embeddings back, prepare write payloads,
        // and batch-write to DB.
        type WritePayload = {
          documentId: string;
          contentHash: string;
          chunks: ChunkUpsertInput[];
          sourceEventAt: string;
          itemCuts: string;
        };
        const writeBatch: WritePayload[] = [];
        const degradedByDoc: Array<{
          doc: IndexableDocument;
          truncated: number;
          dropped: number;
        }> = [];

        let offset = 0;
        for (const { doc, chunks } of toEmbed) {
          try {
            let chunkRows: ChunkUpsertInput[];
            let truncated = 0;
            let dropped = 0;
            if (allEmbeddings) {
              // Page batch succeeded — every chunk embedded cleanly.
              chunkRows = buildChunkRows(
                doc,
                chunks,
                allEmbeddings.slice(offset, offset + chunks.length),
              );
              offset += chunks.length;
            } else {
              // Page batch failed — embed this doc resiliently in isolation.
              ({ chunkRows, truncated, dropped } = await this.embedDocChunks(doc, chunks));
            }
            writeBatch.push({
              documentId: doc.id,
              contentHash: doc.contentHash,
              chunks: chunkRows,
              sourceEventAt: doc.updatedAt,
              itemCuts: chunkingKey(doc),
            });
            if (truncated > 0 || dropped > 0) {
              degradedByDoc.push({ doc, truncated, dropped });
            }
          } catch (err) {
            errors++;
            recordIndexError(
              this.db,
              doc.id,
              doc.sourceId,
              err instanceof Error ? err.message : String(err),
            );
            if (!this.loggedFailedDocIds.has(doc.id)) {
              this.loggedFailedDocIds.add(doc.id);
              log.error(
                `Failed to re-index "${doc.title}" (${doc.id}): ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }

        // Flush write payloads in batches of dbWriteBatchSize.
        for (let i = 0; i < writeBatch.length; i += this.dbWriteBatchSize) {
          const slice = writeBatch.slice(i, i + this.dbWriteBatchSize);
          upsertChunksAndMarkIndexedBatch(this.db, slice, this.indexWriteOptions);
        }
        for (const { doc, truncated, dropped } of degradedByDoc) {
          recordIndexDegraded(this.db, doc.id, doc.sourceId, truncated, dropped);
        }
        indexed += writeBatch.length;
      }

      // Periodic progress logging
      if (docsProcessed - lastProgressLog >= PROGRESS_LOG_INTERVAL) {
        lastProgressLog = docsProcessed;
        log.info(
          `Re-index progress: ${docsProcessed}/${missingIds.length} processed, ${indexed} indexed, ${errors} errors`,
        );
      }

      // Yield between batches so other work (HTTP, writer commits) can land.
      const hasMoreBatches = batchStart < missingIds.length;
      if (hasMoreBatches && !this.growthPaused) {
        const sleepMs = pacer.settle(
          { elapsedMs: performance.now() - batchStartMs, embedLimited: true },
          this.getPressure(),
        );
        if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
      }
    }

    if (missingIds.length > 0) {
      log.info(`Re-indexed ${indexed} missing documents (${errors} errors)`);
    }

    // Reconcile persistent error rows against the live index so a transient
    // failure recorded in a prior session (whose in-memory retry set was lost
    // on restart) doesn't linger as a phantom "failed" forever.
    const reconciled = await this.reconcilePersistentErrors();
    indexed += reconciled.indexed;
    errors += reconciled.errors;
    return { indexed, errors };
  }

  /**
   * Re-cut the chunks of documents whose item layout moved, or whose picture
   * was given a description or lost one, while their body stayed the same.
   * Such a write leaves the document's update timestamp alone, so the update
   * scan never revisits it; this pass walks each stream of changes after a
   * cursor of its own instead, one page per cycle. A re-cut keeps the
   * document's recorded source event: nothing happened to the document itself,
   * so it is not a corpus update. A document not indexed yet, or indexed at
   * another body, is left to the update scan, which chunks it from whatever
   * layout and description it then has.
   */
  private async reconcileChunking(
    stream: "item layout" | "picture description",
  ): Promise<{ updated: number; errors: number }> {
    const none = { updated: 0, errors: 0 };
    if (this.growthPaused) return none;
    const cursorKey = stream === "item layout" ? ITEM_LAYOUT_CURSOR_KEY : CAPTION_CURSOR_KEY;
    const after = parseChangeCursor(getWatermark(this.db, cursorKey));
    const changes: Array<ItemLayoutCursor & { contentHash?: string }> =
      (stream === "item layout"
        ? await this.source.listItemLayoutChanges?.(after, this.pageSize)
        : await this.source.listCaptionChanges?.(after, this.pageSize)) ?? [];
    if (changes.length === 0) return none;
    const states = getIndexedDocumentStates(
      this.db,
      changes.map((change) => change.documentId),
    );
    const stale = changes.filter(({ documentId, contentHash }) => {
      const state = states.get(documentId);
      return state && (contentHash === undefined || state.contentHash === contentHash);
    });
    const docs = new Map(
      (stale.length > 0 ? await this.source.getByIds(stale.map((c) => c.documentId)) : []).map(
        (doc) => [doc.id, doc],
      ),
    );
    const writes: Array<{
      documentId: string;
      contentHash: string;
      chunks: ChunkUpsertInput[];
      isUpdate: boolean;
      sourceEventAt: string;
      itemCuts: string;
    }> = [];
    const written: Array<{ doc: IndexableDocument; truncated: number; dropped: number }> = [];
    let through: (typeof changes)[number] | undefined;
    let errors = 0;
    for (const change of changes) {
      if (this.growthPaused) break;
      const doc = docs.get(change.documentId);
      const existing = states.get(change.documentId);
      if (doc && existing && existing.contentHash === doc.contentHash) {
        const itemCuts = chunkingKey(doc);
        if (itemCuts !== existing.itemCuts) {
          normalizeForChunking(doc);
          try {
            const { chunkRows, truncated, dropped } = await this.embedDocChunks(
              doc,
              this.chunker.chunk(doc),
            );
            writes.push({
              documentId: doc.id,
              contentHash: doc.contentHash,
              chunks: chunkRows,
              isUpdate: true,
              sourceEventAt: existing.sourceEventAt,
              itemCuts,
            });
            written.push({ doc, truncated, dropped });
          } catch (err) {
            // The document stays searchable at its old cuts; the cursor
            // stops before it so the next cycle tries it again.
            errors++;
            log.warn(
              `Could not re-cut ${doc.id} for its ${stream}: ${err instanceof Error ? err.message : String(err)}`,
            );
            break;
          }
        }
      }
      through = change;
    }
    await this.dropVanishedDocuments(writes, written);
    for (let i = 0; i < writes.length; i += this.dbWriteBatchSize) {
      upsertChunksAndMarkIndexedBatch(
        this.db,
        writes.slice(i, i + this.dbWriteBatchSize),
        this.indexWriteOptions,
      );
    }
    for (const { doc, truncated, dropped } of written) {
      if (truncated > 0 || dropped > 0) {
        recordIndexDegraded(this.db, doc.id, doc.sourceId, truncated, dropped);
      }
    }
    if (through) {
      setWatermark(this.db, cursorKey, formatChangeCursor(through));
    }
    if (writes.length > 0) {
      log.info(`Re-cut ${writes.length} document(s) after a change of ${stream}`);
    }
    return { updated: writes.length, errors };
  }

  /**
   * Reconcile rows in `indexing_errors` (severity = 'error') against the live
   * index. The in-memory retry set is lost across a restart, so a doc that
   * errored transiently in a prior session and is otherwise fine would linger
   * as a phantom "failed" forever. For each errored doc:
   *  - gone from the gateway → clear the row;
   *  - indexed at the current content, preamble, and source event → clear the
   *    row (the error was stale);
   *  - indexed at stale content or metadata → re-attempt through the resilient
   *    path (which clears, degrades, or re-records as appropriate).
   * Docs missing from the index entirely are left to `reindexMissing`'s main
   * pass and skipped here.
   */
  private async reconcilePersistentErrors(): Promise<{ indexed: number; errors: number }> {
    const erroredIds = getErroredDocumentIds(this.db);
    if (erroredIds.length === 0) return { indexed: 0, errors: 0 };

    let indexed = 0;
    let errors = 0;
    let cleared = 0;
    // Paged for the same reason `retryFailed` is: `getByIds` materialises full
    // document CONTENT, and after an embedder outage this set can be the whole
    // corpus.
    for (let start = 0; start < erroredIds.length; start += this.pageSize) {
      if (this.growthPaused) break;
      const page = erroredIds.slice(start, start + this.pageSize);
      const docs = await this.source.getByIds(page);
      const docById = new Map(docs.map((d) => [d.id, d]));
      const indexedStates = getIndexedDocumentStates(this.db, page);

      for (const id of page) {
        if (this.growthPaused) break;
        const doc = docById.get(id);
        if (!doc) {
          clearIndexError(this.db, id); // no longer in the gateway
          cleared++;
          continue;
        }
        const existing = indexedStates.get(id);
        if (!existing) continue; // missing from index — reindexMissing handles it
        if (
          existing.contentHash === doc.contentHash &&
          existing.sourceEventAt === doc.updatedAt &&
          existing.embeddingPreamble === buildDocumentEmbeddingPreamble(doc)
        ) {
          clearIndexError(this.db, id); // index is current; the error was stale
          cleared++;
          continue;
        }
        // Indexed at stale content — re-attempt the current content.
        try {
          deleteChunksByDocument(this.db, id, this.indexWriteOptions);
          await this.indexDocument(doc);
          indexed++;
        } catch {
          // indexDocument already recorded the (transient) error; leave pending.
          errors++;
        }
      }
    }
    if (cleared > 0) log.info(`Reconciled ${cleared} stale indexing-error row(s)`);
    return { indexed, errors };
  }

  /**
   * Reconcile deletions: find documents in our index that no longer
   * exist in the gateway and remove them.
   */
  async reconcileDeletedDocuments(): Promise<number> {
    const gatewayIds = new Set(await this.source.listAllIds());
    const indexedIds = getAllIndexedDocumentIds(this.db);
    let deleted = 0;

    for (const id of indexedIds) {
      if (this.stopping) break;
      if (!gatewayIds.has(id)) {
        deleteChunksByDocument(this.db, id, this.indexWriteOptions);
        removeIndexedDocument(this.db, id);
        clearIndexError(this.db, id);
        deleted++;
      }
    }

    if (deleted > 0) {
      log.info(`Reconciled ${deleted} deleted documents`);
    }

    return deleted;
  }

  /**
   * Repair denormalized `chunks.source_id` that drifted from the document's
   * current source in the gateway.
   *
   * A one-time migration can re-home documents onto a different source without
   * changing their content — legacy browser-extension pages were folded into
   * the `web` source. The incremental scan
   * skips content-unchanged docs (it only repairs `source_url` drift in place),
   * so the chunks keep the retired `source_id`. The per-source index
   * stats then count those docs under a source that no longer has any
   * documents, leaving the survivor stuck below 100% indexed forever and a
   * phantom retired source lingering in `/index/stats`.
   *
   * The repair compares the per-source chunk attribution against which sources
   * still own documents: a source with indexed chunks but zero gateway
   * documents has been re-homed *wholesale*, so each of its documents is
   * re-pointed onto its current source — fanning out across multiple survivors
   * if the fold split one source into several (documents that no longer exist
   * at all are left to `reconcileDeletedDocuments`). No re-embed — only the
   * denormalized column moves. Cheap and a no-op in steady state, so it runs on
   * every worker boot.
   *
   * Scope: only a *whole-source* re-home is detected — a source where every
   * document moved away. A partial re-home (some documents move, some stay)
   * keeps the source alive, so its moved documents' chunks would not be caught
   * here. That is acceptable because the only re-homes that happen are
   * whole-source folds; a steady-state producer never changes an
   * individual document's `source_id` (the incremental scan's drift path
   * likewise only covers `source_url`, not `source_id`).
   *
   * Repairs chunks only; the caller is responsible for rebuilding the per-source
   * summary afterwards (the indexer worker's boot `refreshIndexStats` does, so
   * the first `/index/stats` already drops the retired source and credits the
   * survivor).
   */
  async reconcileSourceAttribution(): Promise<{ repaired: number; sources: number }> {
    let repaired = 0;
    let sources = 0;

    for (const sourceId of getIndexedSourceIds(this.db)) {
      if (this.stopping) break;
      // A source that still owns documents owns its chunks — nothing to repair.
      if (await this.source.hasDocuments(sourceId)) continue;

      const docIds = getChunkDocumentIdsBySource(this.db, sourceId);
      if (docIds.length === 0) continue;
      const currentBySource = await this.source.getSourceIdsByIds(docIds);

      // Group the orphaned source's documents by their current (new) source.
      const idsByNewSource = new Map<string, string[]>();
      for (const id of docIds) {
        const newSourceId = currentBySource.get(id);
        // Absent → deleted (left to reconcileDeletedDocuments); unchanged →
        // already correct (defensive — hasDocuments said this source is empty).
        if (!newSourceId || newSourceId === sourceId) continue;
        const bucket = idsByNewSource.get(newSourceId);
        if (bucket) bucket.push(id);
        else idsByNewSource.set(newSourceId, [id]);
      }

      let repairedHere = 0;
      for (const [newSourceId, ids] of idsByNewSource) {
        repairedHere += repointChunkSource(this.db, ids, newSourceId);
      }
      if (repairedHere > 0) {
        repaired += repairedHere;
        sources += 1;
        log.info(
          `Re-pointed ${repairedHere} chunk(s) of re-homed source "${sourceId}" onto ${idsByNewSource.size} surviving source(s)`,
        );
      }
    }

    return { repaired, sources };
  }

  /**
   * Resiliently embed a document's chunks and assemble its index rows. Drops
   * chunks the embedder can't handle (so one bad chunk never blocks the whole
   * document) and reports how many were truncated / dropped so the caller can
   * record the degradation. Throws only on transient failures, leaving the
   * document pending for a later retry.
   */
  private async embedDocChunks(
    doc: IndexableDocument,
    chunks: Chunk[],
  ): Promise<{ chunkRows: ChunkUpsertInput[]; truncated: number; dropped: number }> {
    if (!this.embedder) {
      return {
        chunkRows: buildChunkRows(
          doc,
          chunks,
          chunks.map(() => null),
          true,
        ),
        truncated: 0,
        dropped: 0,
      };
    }
    let truncated = 0;
    let dropped = 0;
    const embeddings = await embedChunksResilient(
      this.embedder,
      chunks.map((c) => c.embeddingInput),
      {
        onTruncate: () => {
          truncated++;
        },
        onDrop: () => {
          dropped++;
        },
      },
    );
    return { chunkRows: buildChunkRows(doc, chunks, embeddings), truncated, dropped };
  }

  /**
   * Index a single document: chunk, embed, and store.
   *
   * The document always reaches a terminal indexed state — chunks the embedder
   * can't handle are degraded (truncated) or dropped rather than failing the
   * whole document, and even a zero-chunk document gets an indexed marker so it
   * counts toward 100% and isn't reprocessed every cycle. A genuinely transient
   * failure throws, so `indexDocument` records a retryable error and the doc
   * stays pending. Degraded outcomes are recorded for the /index/stats signal.
   */
  private async indexDocument(doc: IndexableDocument): Promise<void> {
    try {
      return await this.indexDocumentInner(doc);
    } catch (err) {
      recordIndexError(
        this.db,
        doc.id,
        doc.sourceId,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  private async indexDocumentInner(doc: IndexableDocument): Promise<void> {
    const chunks = this.chunker.chunk(doc);
    const { chunkRows, truncated, dropped } = await this.embedDocChunks(doc, chunks);
    upsertChunksAndMarkIndexed(
      this.db,
      doc.id,
      doc.contentHash,
      chunkRows,
      this.indexWriteOptions,
      doc.updatedAt,
      chunkingKey(doc),
    );
    if (truncated > 0 || dropped > 0) {
      recordIndexDegraded(this.db, doc.id, doc.sourceId, truncated, dropped);
    }
  }

  getStats(): { documents: number; chunks: number } {
    return {
      documents: getIndexedDocumentCount(this.db),
      chunks: getChunkCount(this.db),
    };
  }
}

/** Where {@link Indexer.reconcileChunking} has walked each stream of changes to. */
const ITEM_LAYOUT_CURSOR_KEY = "item_layout_cursor";
const CAPTION_CURSOR_KEY = "caption_cursor";

function formatChangeCursor(cursor: ItemLayoutCursor): string {
  return `${cursor.changedAt}:${cursor.documentId}`;
}

function parseChangeCursor(raw: string | null): ItemLayoutCursor | null {
  if (raw === null) return null;
  const split = raw.indexOf(":");
  const changedAt = Number(raw.slice(0, split));
  if (split < 0 || !Number.isSafeInteger(changedAt)) return null;
  return { changedAt, documentId: raw.slice(split + 1) };
}

/**
 * Structured offsets refer to the literal stored content, so a document that
 * carries any (conversation turns, chunk boundaries, item starts) keeps it
 * as stored and the chunker normalizes each extracted section. Anything else
 * is normalized whole.
 */
function normalizeForChunking(doc: IndexableDocument): void {
  if (
    (doc.metadata.documentType !== "conversation" ||
      doc.metadata.extra?.conversationTurns === undefined) &&
    doc.metadata.extra?.chunkBoundaries === undefined &&
    doc.itemStarts === undefined
  ) {
    doc.content = normalizeContent(doc.content);
  }
}

/**
 * Build index rows for a document, one per successfully-embedded chunk.
 * Chunks whose embedding is `null` (dropped by the resilient embedder) are
 * skipped, so a document with some unembeddable chunks still indexes the rest.
 */
function buildChunkRows(
  doc: IndexableDocument,
  chunks: Chunk[],
  embeddings: Array<Float32Array | null>,
  lexicalOnly = false,
): ChunkUpsertInput[] {
  const rows: ChunkUpsertInput[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const embedding = embeddings[i];
    if (!embedding && !lexicalOnly) continue;
    rows.push({
      id: chunkId(doc.id, chunks[i].index),
      documentId: doc.id,
      chunkIndex: chunks[i].index,
      content: chunks[i].text,
      embedding,
      sourceId: doc.sourceId,
      documentType: doc.metadata.documentType,
      title: doc.title,
      sourceUrl: doc.metadata.sourceUrl,
      sourceCreatedAt: doc.metadata.sourceCreatedAt,
      author: deriveAuthor(doc.metadata.people),
      tags: doc.metadata.tags,
      relevanceScore: indexedRelevance(doc.metadata),
      ...(chunks[i].isCaption ? { isCaption: true as const } : {}),
    });
  }
  return rows;
}

/** Deterministic chunk ID from document ID + chunk index. */
function chunkId(documentId: string, chunkIndex: number): string {
  return createHash("sha256").update(`${documentId}#${chunkIndex}`).digest("hex").slice(0, 32);
}
