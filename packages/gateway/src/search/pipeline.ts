// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * SearchPipeline — orchestrates the search stages.
 *
 * Orchestration: the heavy candidate-generation block — BM25, vector, fusion,
 * boost, and diversity — lives in the synchronous `runCandidateGen` core
 * (`./candidate-gen.ts`), which both this pipeline and (a later slice) a search
 * worker call over byte-identical inputs. The pipeline runs the async / cross-
 * store work that must stay on the caller's thread around that core: it
 * assembles a shared `SearchStageContext`, embeds the query, delegates to
 * `runCandidateGen`, then runs RefCount and the bounded finalize, and maps the
 * context onto the response.
 *
 * The orchestrator class is the only thing that
 * lives here; filter merging is in `./filters.ts` and facet building
 * in `./facets.ts`.
 *
 * The `from:`/`to:` person filter is now resolved to
 * a docId set BEFORE the candidate stages run — so the
 * `resultLimit` contract holds even on selective person filters.
 * `PersonFilterStage` is gone; BM25 + vector apply the docId
 * restriction in their candidate SQL directly.
 */

import { sourceTypeOf, type SourceFilter } from "@omnesis/types";
import { filterFieldsFor } from "../access/filter-fields.js";
import { compileSourceFilter } from "../access/filter-sql.js";
import { readSamePictureLinks } from "../data/same-picture-links.js";
import { countPictureDocuments, packedPictureDocumentIds } from "../data/picture-documents.js";
import { filterReadableDocumentIds, type DocumentAccessGrant } from "../access/filter-decision.js";
import {
  knowledgeDocumentsReadable,
  type KnowledgeReadabilityReads,
} from "../brain/knowledge/retrieval-fence.js";
type Db = Database.Database;
import {
  createLogger,
  experimentalVisible,
  hostTimeZone,
  normalizeTimeZone,
  parseSourceKey,
  resolveSourcePatterns,
} from "@omnesis/core";
import { getSourcePriorDefaults } from "../source-prior-defaults.js";
import {
  canonicalRowKey,
  reconstructRowKey,
  type BoundDocumentBinding,
  type BoundRowKey,
  type BoundRowResolver,
} from "../analytics/bound-documents.js";
import {
  resolveNumericDateOrder,
  type NumericDateOrderSetting,
} from "../enrichment/dates/config.js";
import { getUrlTraversalHubSources } from "../url-graph-roles.js";
import { getActivePriority } from "../priority.js";
import { directReadPort } from "../scheduler/read-port.js";
import { SEARCH_FILTER_READS, type SearchFilterReads } from "./filter-reads.js";
import { literalQuery, parseQuery, pillTokenForRoles } from "./query-parser.js";
import {
  directAgentProvenanceReads,
  type AgentProvenanceReads,
  type ExternalDocumentKey,
} from "./agent-provenance.js";
import { SearchLanes } from "./search-lanes.js";
import { SearchGenerationGate } from "./generation-gate.js";
import { shouldBrowse } from "./browse.js";
import { mergeFilters } from "./filters.js";
import { buildFacets } from "./facets.js";
import { dedupeByContentHashWith, dropRepeatedPictures } from "./dedupe.js";
import { describeQuery } from "./query-log.js";
import { runCandidateGen } from "./candidate-gen.js";
import {
  parseTemporalIntent,
  type TemporalIntent,
  type TemporalIntentOptions,
} from "./temporal-intent.js";
import { eventDocumentsInWindows, type TemporalIndexReader } from "./temporal-event-docs.js";
import { readRetrievalCoverage } from "./retrieval-coverage.js";
import {
  readSearchResultLinks,
  type SearchResultLinkReads,
  type SearchResultLinks,
} from "./result-links.js";
import {
  DEFAULT_SEARCH_PARAMS,
  DEFAULT_VECTOR_CONFIG,
  resolveSearchSettings,
  resolveDiversityConfig,
  resolveSourcePriorsConfig,
  resolveVectorConfig,
  resolveSearchV2Config,
  resolveImageConfig,
  resolveTemporalConfig,
} from "./search-config.js";
import { RefCountStage, type SearchStageContext } from "./stages/index.js";
import type { PersonFilterBucket } from "./person-filter.js";
import type { LexicalRanker } from "./bm25.js";
import type Database from "better-sqlite3";
import type { ImageLaneRequest } from "./image-lane.js";
import type { ImageSearchService } from "../image-search/service.js";
import type { TemporalLaneRequest } from "./temporal-lane.js";
import type { SearchWorkerPool } from "../workers/search-pool.js";
import type {
  CandidateGenRequest,
  CandidateGenResources,
  CandidateGenResult,
} from "./candidate-gen.js";
import type { Embedder } from "../indexer/types.js";
import type { SearchConfig } from "./search-config.js";
import type { SourceDocCount } from "./source-isf-prior.js";
import type {
  LinkRefSource,
  QueryEnricher,
  SearchFilters,
  SearchNotice,
  SearchQuery,
  SearchResponse,
} from "./types.js";

/** A search under source filters runs only on a search worker; none could take it. */
export class FilteredSearchUnavailableError extends Error {
  constructor() {
    super(
      "Search with source filters needs an available search worker. Set gateway.searchWorker.concurrency above 0, or retry when search workers are ready.",
    );
  }
}

/** Where the results of a filtered search are checked against the corpus. */
export interface FilterRecheckReads {
  smallAllowedDocumentIds?(
    grant: DocumentAccessGrant,
    querySourceIds: readonly string[] | undefined,
    limit: number,
  ): Promise<string[] | null>;
  filterReadableDocumentIds(grant: DocumentAccessGrant, documentIds: string[]): Promise<string[]>;
}

/** Where a search learns which documents are pictures. */
export interface PictureDocumentReads {
  packedPictureDocumentIds(): Promise<string>;
  countPictureDocuments(ids: string[]): Promise<number>;
}

const log = createLogger("gateway:search");

/** How long a search waits for the image model before answering from text alone. */
const IMAGE_QUERY_TIMEOUT_MS = 3_000;

/** Matching pictures handed to candidate generation, which keeps those the filters admit. */
const MAX_IMAGE_MATCHES = 5_000;

/** Default column cap for a search hit's `boundRow` projection — rows
 * can be wide; surface a headline subset, never the whole row. */
const BOUND_ROW_COLUMNS = 12;

export interface SearchPipelineOptions {
  indexDb: Db;
  /** Whether the Image Understanding experiment is on. */
  imageUnderstanding?: () => boolean;
  /** Advance the main-thread candidate snapshot after a generation publication. */
  refreshIndexSnapshot?: () => Promise<unknown>;
  embedder?: Embedder;
  usearchRead?: import("../indexer/usearch-index.js").VectorReadSource;
  searchConfig?: SearchConfig;
  /** Model identifier for the embedder — surfaced in SearchResponse.models.embedding. */
  embeddingModelId?: string;
  /**
   * People-graph resolver for `from:`/`to:`/`me` token resolution
   * Concrete impl built from `people.ts` in `index.ts`
   * — `search/` has no compile-time edge into the people subsystem.
   * When omitted, `from:`/`to:` filters fall through silently (test
   * path that doesn't wire a gateway DB).
   */
  queryEnricher?: QueryEnricher;
  /**
   * Inbound-ref source for the post-fusion `RefCountStage`
   * Concrete impl built from `links.ts` in `index.ts`.
   * Stage stays disabled when omitted.
   */
  linkRefSource?: LinkRefSource;
  /**
   * Optional scheduler-introspection callback. When provided, the
   * pipeline calls it at the start of every search and emits an
   * inflight summary on the slow-search log line. Used to attribute
   * slow searches to concurrent writer / background work.
   */
  inflightSummary?: () => Array<{
    runner: string;
    tasks: Array<{ name: string; priority: string; ageMs: number }>;
  }>;
  /**
   * Reader for source-advertised default score priors. Each entry maps
   * a source-type prefix to an additive search-score adjustment.
   * Merged into the resolved sourcePriors config — user
   * `search.sourcePriors.weights` from `omnesis.json` still wins per
   * key. Defaults to the gateway's process-level registry; tests can
   * inject a fixed map.
   */
  getSourcePriorDefaults?: () => Record<string, number>;
  /**
   * Live per-source document counts, used to derive automatic
   * inverse-source-frequency priors when `search.sourcePriors.
   * autoInverseFrequency.enabled` is set. Defaults to none (the auto prior is
   * inert); the gateway injects a cached reader over `source_stats`.
   */
  getSourceDocCounts?: () => readonly SourceDocCount[];
}

export class SearchPipeline {
  /** A completed published scan is not an assertion of exhaustive search recall. */
  retrievalCoverage() {
    return readRetrievalCoverage(this.indexDb, this.gatewayDb);
  }

  private readonly generationGate = new SearchGenerationGate();
  /** Taken before the generation gate, so a search held back holds up no publication. */
  private readonly lanes = new SearchLanes();
  private indexDb: Db;
  private refreshIndexSnapshot?: () => Promise<unknown>;
  private embedder?: Embedder;
  /** Set while the indexer cannot hold the vector graph; the vector lane is skipped. */
  private vectorUnavailableReason: string | null = null;
  private searchConfig?: SearchConfig;
  private gatewayDb?: Db;
  /** Where filtered results are checked; without it, on {@link gatewayDb} on this thread. */
  private filterRecheckReads?: FilterRecheckReads;
  setFilterRecheckReads(reads: FilterRecheckReads): void {
    this.filterRecheckReads = reads;
  }

  /**
   * The hits the corpus lets the grant read. The index offers candidates from
   * its own copy of each record's filter details, which can be a moment
   * behind; whatever the corpus refuses here is dropped before anything is
   * ranked, counted or returned.
   */
  private async filterReadableHits<T extends { documentId: string }>(
    grant: DocumentAccessGrant,
    hits: readonly T[],
  ): Promise<T[]> {
    if (hits.length === 0) return [];
    const ids = [...new Set(hits.map((hit) => hit.documentId))];
    let readable: ReadonlySet<string>;
    try {
      if (this.filterRecheckReads) {
        readable = new Set(await this.filterRecheckReads.filterReadableDocumentIds(grant, ids));
      } else if (this.gatewayDb) {
        readable = filterReadableDocumentIds(this.gatewayDb, grant, ids);
      } else {
        throw new Error("No corpus handle to check filtered results against.");
      }
    } catch (err) {
      if (!this.filterRecheckReads || !this.gatewayDb) throw err;
      log.warn(
        `Filtered result check failed on the read worker, checking on main: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      readable = filterReadableDocumentIds(this.gatewayDb, grant, ids);
    }
    return hits.filter((hit) => readable.has(hit.documentId));
  }
  /** Where the pictures are listed; without it, on {@link gatewayDb} on this thread. */
  private pictureDocumentReads?: PictureDocumentReads;
  setPictureDocumentReads(reads: PictureDocumentReads): void {
    this.pictureDocumentReads = reads;
  }

  private async pictureDocumentIds(): Promise<string> {
    if (this.pictureDocumentReads) return this.pictureDocumentReads.packedPictureDocumentIds();
    if (this.gatewayDb) return packedPictureDocumentIds(this.gatewayDb);
    throw new Error("No corpus handle to list the pictures from.");
  }

  /** How many of the image lane's documents a search for pictures only would keep. */
  private async pictureCount(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    if (this.pictureDocumentReads) return this.pictureDocumentReads.countPictureDocuments(ids);
    return this.gatewayDb ? countPictureDocuments(this.gatewayDb, ids) : ids.length;
  }
  /** Where hits are fenced; without it, on {@link gatewayDb} on this thread. */
  private knowledgeReadability?: KnowledgeReadabilityReads;
  /** Where agent search provenance is walked; without it, on {@link gatewayDb} on this thread. */
  private provenanceReads?: AgentProvenanceReads;
  /** Where results' links are read; without it, on {@link gatewayDb} on this thread. */
  private resultLinkReads?: SearchResultLinkReads;
  /** Where `source:` and person filters are resolved; without it, on {@link gatewayDb} on this thread. */
  private filterReads?: SearchFilterReads;
  private embeddingModelId?: string;
  private queryEnricher?: QueryEnricher;
  private linkRefSource?: LinkRefSource;
  private usearchRead?: import("../indexer/usearch-index.js").VectorReadSource;
  private lexicalRanker?: LexicalRanker;
  private inflightSummary?: SearchPipelineOptions["inflightSummary"];
  private getSourcePriorDefaults: () => Record<string, number>;
  private getSourceDocCounts: () => readonly SourceDocCount[];
  private readonly imageUnderstanding: () => boolean;
  private boundRowResolver?: BoundRowResolver;
  private temporalIndex?: TemporalIndexReader;
  private imageSearch?: Pick<ImageSearchService, "search">;
  private numericDateOrder: NumericDateOrderSetting = "auto";
  /**
   * The one stage the pipeline still orchestrates on the caller's thread: a
   * cross-store `omnesis.db` enrichment that runs AFTER candidate generation
   * and never re-sorts, so the pool order the core produced survives it.
   * BM25, vector, fusion, boost, and diversity all live in the synchronous
   * candidate-generation core (`runCandidateGen`), and the person filter is
   * pushed into the candidate SQL via `allowedDocumentIds`.
   */
  private readonly refCountStage = new RefCountStage();
  /**
   * Optional dedicated search-worker pool. When wired and ready, candidate
   * generation and the query's temporal-intent reading run OFF the main event
   * loop on a worker thread, queueing there when every worker is busy (unless
   * the pool sets an inflight ceiling); on any worker problem the pipeline
   * degrades to the identical `runCandidateGen` / `parseTemporalIntent` inline
   * on main (byte-identical result). `undefined` (the test path and
   * `gateway.searchWorker.concurrency: 0`) means both run on the main thread.
   */
  private searchWorkerPool?: SearchWorkerPool;
  /**
   * Why candidate generation fell back to the main thread, for benchmark
   * observability. `saturated`: pool present but at/over its inflight ceiling
   * (or not-yet-ready/disposed); `error`: a worker call rejected; `unconfigured`:
   * no pool wired. Never surfaced in the response — a counters snapshot for the
   * bench harness / a future /admin/metrics line.
   */
  private searchWorkerFallbacks = { saturated: 0, error: 0, unconfigured: 0 };

  constructor(opts: SearchPipelineOptions) {
    this.indexDb = opts.indexDb;
    this.refreshIndexSnapshot = opts.refreshIndexSnapshot;
    this.embedder = opts.embedder;
    this.searchConfig = opts.searchConfig;
    this.embeddingModelId = opts.embeddingModelId;
    this.queryEnricher = opts.queryEnricher;
    this.linkRefSource = opts.linkRefSource;
    this.usearchRead = opts.usearchRead;
    this.inflightSummary = opts.inflightSummary;
    this.getSourcePriorDefaults = opts.getSourcePriorDefaults ?? getSourcePriorDefaults;
    this.getSourceDocCounts = opts.getSourceDocCounts ?? (() => []);
    this.imageUnderstanding = opts.imageUnderstanding ?? (() => false);
  }

  /** Inject (or replace) the people-graph resolver. */
  setQueryEnricher(enricher: QueryEnricher): void {
    this.queryEnricher = enricher;
  }

  /** Inject (or replace) the link-ref source. */
  setLinkRefSource(source: LinkRefSource): void {
    this.linkRefSource = source;
  }

  /**
   * Attach the in-memory lexical index used to rank BM25 candidates on this
   * thread, replacing any earlier one. FTS5 ranks until one is attached.
   */
  setLexicalRanker(ranker: LexicalRanker): void {
    this.lexicalRanker = ranker;
  }

  /** Attach the gateway database for ref count lookups in search results. */
  setGatewayDb(db: Db): void {
    this.gatewayDb = db;
  }

  /**
   * Fence hits on a read worker instead of the gateway database's own thread.
   * A knowledge mirror's verdict walks its node's ancestors, and search fences
   * its whole candidate pool on every query.
   */
  setKnowledgeReadability(reads: KnowledgeReadabilityReads): void {
    this.knowledgeReadability = reads;
  }

  /**
   * Walk agent search provenance on a read worker instead of the gateway
   * database's own thread. The walk reads a hit's conversation, copies and
   * links, which on a large corpus takes a second or more.
   */
  setProvenanceReads(reads: AgentProvenanceReads): void {
    this.provenanceReads = reads;
  }

  /**
   * Read the returned results' links on a read worker instead of the gateway
   * database's own thread. Each read walks its document's whole text.
   */
  setResultLinkReads(reads: SearchResultLinkReads): void {
    this.resultLinkReads = reads;
  }

  /**
   * Resolve `source:` and person filters on a read worker instead of the
   * gateway database's own thread. A person can be on most of the corpus, and
   * their documents are read before either candidate stage runs.
   */
  setFilterReads(reads: SearchFilterReads): void {
    this.filterReads = reads;
  }

  /**
   * A read from {@link SEARCH_FILTER_READS}, on the read worker when one is
   * attached. A failed read on the worker is retried on this thread rather
   * than failing the search.
   */
  private async filterRead<T>(db: Db, read: (reads: SearchFilterReads) => Promise<T>): Promise<T> {
    const direct = () => read(directReadPort(SEARCH_FILTER_READS, db));
    if (!this.filterReads) return direct();
    try {
      return await read(this.filterReads);
    } catch (err) {
      log.warn(
        `Search filter read failed on the read worker, reading on main: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return direct();
    }
  }

  /**
   * Runs one provenance read where it is configured to run. A failed read on
   * the worker is retried on this thread rather than failing the search.
   */
  private async provenance<T>(
    db: Db,
    read: (reads: AgentProvenanceReads) => Promise<T>,
  ): Promise<T> {
    if (!this.provenanceReads) return read(directAgentProvenanceReads(db));
    try {
      return await read(this.provenanceReads);
    } catch (err) {
      log.warn(
        `Search provenance read failed, walking on main: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return read(directAgentProvenanceReads(db));
    }
  }

  /**
   * The hits whose documents may be shown now, in order. A failed read on the
   * worker is retried on this thread rather than failing the search.
   */
  private async readableHits<T extends { documentId: string; sourceId: string }>(
    db: Db,
    hits: readonly T[],
  ): Promise<T[]> {
    if (hits.length === 0) return [];
    const refs = hits.map((hit) => ({ documentId: hit.documentId, sourceId: hit.sourceId }));
    let verdicts: boolean[];
    try {
      verdicts = this.knowledgeReadability
        ? await this.knowledgeReadability.knowledgeDocumentsReadable(refs)
        : knowledgeDocumentsReadable(db, refs);
    } catch (err) {
      if (!this.knowledgeReadability) throw err;
      log.warn(
        `Search readability read failed, fencing on main: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      verdicts = knowledgeDocumentsReadable(db, refs);
    }
    return hits.filter((_, i) => verdicts[i]);
  }

  /**
   * Attach the cross-store resolver (the `AnalyticsDb`) so that, when a request
   * sets `includeBoundRow`, hits whose source declares a `boundDocument`
   * carry their co-described analytics row. No-op until set (test path).
   */
  setBoundRowResolver(resolver: BoundRowResolver): void {
    this.boundRowResolver = resolver;
  }

  /** Called around each search somebody waits for; new background tasks wait for its release. */
  setBackgroundHold(hold: () => { release(): void }): void {
    this.lanes.setBackgroundHold(hold);
  }

  /**
   * Attach the gateway's time index, which the temporal lane reads for the
   * documents a query's window is about (event time), and how the operator's
   * English numeric dates read. Without it the lane still runs on document
   * time alone.
   */
  setTemporalIndex(reader: TemporalIndexReader, numericDateOrder: NumericDateOrderSetting): void {
    this.temporalIndex = reader;
    this.numericDateOrder = numericDateOrder;
  }

  /** Attach the image index, which the image lane asks for the pictures a query describes. */
  setImageSearch(imageSearch: Pick<ImageSearchService, "search">): void {
    this.imageSearch = imageSearch;
  }

  /**
   * The pictures the query's words describe, or undefined when image search is
   * off. Best effort and bounded in time: a slow or failing image model leaves
   * this one search with its text results.
   */
  private async readImageMatches(
    text: string,
    weight: number,
    signal: AbortSignal | undefined,
  ): Promise<ImageLaneRequest | undefined> {
    if (!this.imageSearch || weight <= 0 || !text.trim()) return undefined;
    const timeout = AbortSignal.timeout(IMAGE_QUERY_TIMEOUT_MS);
    try {
      const found = await this.imageSearch.search(
        text,
        MAX_IMAGE_MATCHES,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      return found ? { ...found, weight } : undefined;
    } catch (err) {
      if (!signal?.aborted) {
        log.warn(
          `Image lane: skipped (${timeout.aborted ? "the image model did not answer in time" : err instanceof Error ? err.message : String(err)})`,
        );
      }
      return undefined;
    }
  }

  /**
   * Attach (or clear) the query embedder after construction. Attaching happens
   * once the indexer loads the model and on every atomic flip. Clearing
   * (`undefined`) is the immediate hard-cutover step: it stops query
   * embedding from calling the old model the instant a hard cutover is
   * confirmed, so vector search degrades cleanly to BM25-only for the
   * documented downtime window instead of embedding queries with a now-invalid
   * old-dimension model against a wiped/new index.
   */
  setEmbedder(embedder: undefined): void;
  setEmbedder(embedder: Embedder, embeddingModelId: string): void;
  setEmbedder(embedder: Embedder | undefined, embeddingModelId?: string): void {
    this.embedder = embedder;
    this.embeddingModelId = embedder ? embeddingModelId : undefined;
    log.info(
      !embedder
        ? "Search pipeline: embedder cleared, vector search degraded to BM25-only"
        : this.vectorUnavailableReason
          ? "Search pipeline: embedder attached, vector search stays off (semantic search degraded)"
          : "Search pipeline: embedder attached, vector search enabled",
    );
  }

  /**
   * Turn the vector lane off with a reason (the indexer released the HNSW graph
   * for lack of memory), or back on with null. Queries are then not embedded,
   * and the vector stage reports the reason as its skip.
   */
  setVectorSearchUnavailable(reason: string | null): void {
    if (reason === this.vectorUnavailableReason) return;
    this.vectorUnavailableReason = reason;
    log.info(
      reason
        ? "Search pipeline: vector search off, keyword search only (semantic search degraded)"
        : "Search pipeline: vector search available",
    );
  }

  /**
   * A query capability for the attached generation. Calls participate in the
   * publication barrier; a capability retained across replacement fails before
   * invoking the retired native model. Callers reacquire after a model change.
   */
  queryEmbedder(): Pick<Embedder, "embedQuery"> | undefined {
    const embedder = this.embedder;
    if (!embedder) return undefined;
    return {
      embedQuery: (text: string) =>
        this.generationGate.read(() => {
          if (this.embedder !== embedder)
            throw new Error(
              "Semantic embedding generation changed; reacquire the query capability",
            );
          return embedder.embedQuery(text);
        }),
    };
  }

  /** Identity for the lifecycle owner deciding whether a native bridge can retire. */
  isQueryEmbedder(embedder: Embedder): boolean {
    return this.embedder === embedder;
  }

  /**
   * Attach (or clear) the dedicated search-worker pool. Wired at boot when
   * `gateway.searchWorker.concurrency > 0`. Clearing (`undefined`) reverts to
   * main-thread candidate generation for unfiltered requests.
   */
  setSearchPool(pool: SearchWorkerPool | undefined): void {
    this.searchWorkerPool = pool;
    log.info(
      pool
        ? "Search pipeline: worker pool attached — candidate generation runs off the main thread when the pool has headroom"
        : "Search pipeline: worker pool cleared — unfiltered candidate generation runs inline",
    );
  }

  /** Fallback-reason counters (benchmark observability). Returns a snapshot copy. */
  getSearchWorkerFallbacks(): { saturated: number; error: number; unconfigured: number } {
    return { ...this.searchWorkerFallbacks };
  }

  /** The main-thread candidate-gen substrate — the fallback for a worker fault. */
  private mainResources(): CandidateGenResources {
    return {
      indexDb: this.indexDb,
      usearchRead: this.usearchRead,
      lexicalRanker: this.lexicalRanker,
    };
  }

  /**
   * Delegate-or-fallback gate for candidate generation (mirrors the io-pool
   * posture). Delegates to the worker while the pool is wired, ready, not
   * disposed, and below its inflight ceiling (none unless an operator set one,
   * so a burst queues on the workers); otherwise — or on any worker
   * rejection — runs the IDENTICAL `runCandidateGen` inline on the main thread.
   * The fallback is byte-identical because it is the same function over the same
   * `index.db` + usearch read handle; the only observable difference is that
   * main's event loop blocks for that one query. Search is therefore never
   * failed by a worker problem — it degrades to pre-Slice-3B behaviour.
   *
   * Once `signal` aborts the search fails with its reason: a call still queued
   * for a worker is withdrawn, never falls back to the main thread, and an
   * inline run stops at its next stage boundary.
   *
   * A filtered request (one carrying `scopeAuthorization`) runs only on a
   * worker, waiting for initial capacity while a pool starts, and fails with
   * `FilteredSearchUnavailableError` when none is available: its
   * SQL-authorized vector scan must never block the main thread.
   */
  private async candidateGen(
    req: CandidateGenRequest,
    signal: AbortSignal | undefined,
  ): Promise<CandidateGenResult> {
    const checkpoint = () => signal?.throwIfAborted();
    const pool = this.searchWorkerPool;
    const scoped = !!req.scopeAuthorization;
    if (
      pool &&
      (pool.isReady || (scoped && pool.isStarting)) &&
      pool.inflightCount < pool.maxInflightBeforeFallback
    ) {
      try {
        return await pool.candidateGen(req, signal);
      } catch (err) {
        checkpoint();
        // Worker crashed / exited / init-failed / call rejected. Never fail the
        // unfiltered search on a dead worker — retain the main-thread fallback.
        this.searchWorkerFallbacks.error += 1;
        if (scoped && err instanceof Error && err.name === "TimeoutError") {
          throw new DOMException(
            "Search with source filters exceeded its time budget. Try a narrower source or query.",
            "TimeoutError",
          );
        }
        if (scoped) throw new FilteredSearchUnavailableError();
        log.warn(
          `search-worker candidate-gen failed, running on main: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return runCandidateGen(this.mainResources(), req, checkpoint);
      }
    }
    // Saturated (or not-yet-ready / disposed) pool, or no pool at all.
    this.searchWorkerFallbacks[pool ? "saturated" : "unconfigured"] += 1;
    if (scoped) throw new FilteredSearchUnavailableError();
    return runCandidateGen(this.mainResources(), req, checkpoint);
  }

  /**
   * The time a query's words name, or null. A malformed time zone or a
   * recognizer fault leaves the query without a temporal lane rather than
   * failing the search; the promise never rejects.
   *
   * The date recognizer is CPU-heavy (building its models takes a second or
   * more), so the reading runs on a search worker whenever a pool is wired:
   * the request carries the moment, zone and numeric-date order resolved
   * here, which is all the reading depends on. A pool that is still starting
   * takes the reading as soon as its first worker is ready. Without a ready
   * or starting pool, past an operator's inflight ceiling, or when the worker
   * fails the call, the identical `parseTemporalIntent` runs inline, as
   * candidate generation does.
   */
  private async readTemporalIntent(
    text: string,
    timeZone: string,
    referenceTime: string | undefined,
    signal: AbortSignal | undefined,
    requireWorker = false,
  ): Promise<TemporalIntent | null> {
    const reference = referenceTime ? Date.parse(referenceTime) : Date.now();
    if (Number.isNaN(reference)) return null;
    const options: TemporalIntentOptions = {
      nowMs: reference,
      timeZone,
      numericDateOrder: resolveNumericDateOrder(this.numericDateOrder, timeZone),
    };
    const pool = this.searchWorkerPool;
    if (
      pool &&
      (pool.isReady || pool.isStarting) &&
      pool.inflightCount < pool.maxInflightBeforeFallback
    ) {
      try {
        return await pool.temporalIntent(text, options, signal);
      } catch (err) {
        // A search given up on fails at its next checkpoint; read nothing more for it.
        if (signal?.aborted) return null;
        log.warn(
          `search-worker temporal intent failed, reading on main: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    if (requireWorker) return null;
    try {
      return parseTemporalIntent(text, options);
    } catch (err) {
      log.warn(
        `Temporal lane: query not read (${err instanceof Error ? err.message : String(err)})`,
      );
      return null;
    }
  }

  async search(
    query: SearchQuery,
    authorization?: {
      readonly sourceIds?: readonly string[];
      readonly scopePolicies?: readonly SourceFilter[];
      /** Sources a filtered search must not read; honoured only beside `scopePolicies`. */
      readonly excludedSourceIds?: readonly string[];
      /** Server-derived all-sources grant; never supplied by a search body. */
      readonly graphContext?: "unrestricted";
    },
    options?: {
      agentContext?: boolean;
      prefixLastToken?: boolean;
      /** Enrich ordinary ranked hits without changing their membership or order. */
      graphContext?: boolean;
      /** Resolved in the provenance read's snapshot; see `AgentSearchProvenanceOptions`. */
      excludeExternalDocuments?: readonly ExternalDocumentKey[];
      /**
       * The caller giving up. The search then fails with its reason: before
       * candidate generation, while waiting for a search worker, or between
       * its stages. The query embedding is not interrupted.
       */
      signal?: AbortSignal;
    },
  ): Promise<SearchResponse> {
    options?.signal?.throwIfAborted();
    return this.lanes.run((deferredMs) => {
      this.searchWorkerPool?.expectSearch();
      return this.generationGate.read(() =>
        this.searchGeneration(query, authorization, options, deferredMs),
      );
    }, options?.signal);
  }

  /** Drain old searches before publishing a model/index pair or retiring its worker. */
  async publishEmbeddingTransition(
    operation: () => void,
    options: { refreshSnapshot?: boolean } = {},
  ): Promise<void> {
    await this.generationGate.publish(async () => {
      operation();
      if (options.refreshSnapshot) {
        try {
          await this.refreshIndexSnapshot?.();
        } catch (error) {
          // Publication is committed. Keep retiring old native resources;
          // the exact-vector generation guard refuses a stale snapshot and
          // the snapshot's normal refresh retries it without blocking workers.
          log.warn(
            `Candidate snapshot refresh after embedding publication failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    });
  }

  private async searchGeneration(
    query: SearchQuery,
    authorization: Parameters<SearchPipeline["search"]>[1],
    options: Parameters<SearchPipeline["search"]>[2],
    deferredMs: number,
  ): Promise<SearchResponse> {
    const signal = options?.signal;
    const scopePolicies = authorization?.scopePolicies ?? [];
    // Exclusion by name exists only on the filtered path. A search without
    // filters lists the sources it may read in `sourceIds` and keeps the
    // ordinary candidate path, so an exclusion alone is a caller's mistake.
    if (!scopePolicies.length && authorization?.excludedSourceIds?.length) {
      throw new Error("Source exclusion requires source filter policies.");
    }
    let filterGrant: DocumentAccessGrant | null = null;
    let compiledFilters: ReturnType<typeof compileSourceFilter>[] = [];
    if (scopePolicies.length) {
      const db = this.gatewayDb;
      if (!db) throw new Error("A filtered search needs the gateway database.");
      compiledFilters = scopePolicies.map((filter) =>
        compileSourceFilter(filter, filterFieldsFor(db, sourceTypeOf(filter.sourceId))),
      );
      filterGrant = {
        capabilityGranted: true,
        permittedSourceIds: authorization?.sourceIds ? new Set(authorization.sourceIds) : null,
        filters: scopePolicies,
        ...(authorization?.excludedSourceIds
          ? { internalSourceIds: authorization.excludedSourceIds }
          : {}),
      };
    }
    const startMs = Date.now();
    // Capture the scheduler's inflight state at search start so we can
    // attribute a slow search to whatever writer / background work was
    // concurrent. Empty array when no scheduler is wired (test path) or
    // when no tasks are in flight (quiet gateway).
    const inflightAtStart = this.inflightSummary?.() ?? [];

    const parsed = query.literal ? literalQuery(query.text) : parseQuery(query.text);
    const effectiveText = parsed.text;
    const filters = mergeFilters(parsed.filters, query.filters);
    // Pipeline collects its own notices alongside the parser's so
    // the response carries one merged feedback channel.
    const notices: SearchNotice[] = [...parsed.notices];
    log.debug(
      `Query parsed: text=${describeQuery(effectiveText)}, filterKeys=${Object.keys(parsed.filters).join(",")}`,
    );

    const settings = resolveSearchSettings(this.searchConfig);
    // BM25 always runs. The vector lane joins it once an embedder is
    // attached; until then — a cold install, a model swap, an index still
    // warming — keyword matching serves the query on its own.
    log.debug(`Search lanes: bm25=true, vector=${!!this.embedder}`);

    if (settings.defaultFilters) {
      const merged = mergeFilters(settings.defaultFilters, filters);
      Object.assign(filters, merged);
    }

    // Cognitive projection (experimental, opt-in): surface the hidden cognitive
    // mirrors (open loops) in ordinary search so the understanding layer is
    // searchable. Gated on experimental — a non-experimental gateway can never
    // set it, so its search is byte-identical to before this flag existed. The
    // The boost pass down-weights the surfaced mirrors so they don't crowd out docs.
    if (query.cognitiveProjection && experimentalVisible()) {
      filters.includeHidden = true;
    }

    // Expand user-facing source filters into the concrete configured
    // source IDs they cover. Handles four shapes: exact source ID
    // (`gmail:alice@x.com`), bare source type (`gmail`), exact provider
    // ID (`google:alice@x.com`), bare provider type (`google`). Values
    // that don't match any configured source are preserved verbatim so
    // the downstream IN-clause resolves to zero rows; the expansion
    // pushes a `source` notice for each one so the caller learns why.
    await this.expandSourcePatterns(filters, notices);
    signal?.throwIfAborted();

    // A corpus authorization is a hard server-derived boundary, not another
    // user/config filter. Apply it only after all ordinary source patterns and
    // defaults have been expanded, and before either candidate lane runs.
    // Empty intersections deliberately become an impossible source id because
    // an empty sourceIds array means "unfiltered" to the search stages.
    if (authorization?.sourceIds !== undefined) {
      const permitted = new Set(authorization.sourceIds);
      const intersection = filters.sourceIds
        ? filters.sourceIds.filter((sourceId) => permitted.has(sourceId))
        : [...permitted];
      if (intersection.length === 0 && scopePolicies.length) {
        return {
          results: [],
          query: { original: query.text },
          timing: { totalMs: Date.now() - startMs },
          facets: { bySource: {}, byType: {} },
        };
      }
      filters.sourceIds =
        intersection.length > 0 ? intersection : ["\u0000omnesis:no-authorized-source"];
    }

    // Resolve every `from:`/`to:`/`with:` PersonFilter to a docId
    // set BEFORE the candidate stages run, so BM25 + vector apply
    // the restriction in their SQL and the limit is enforced AFTER
    // the filter. `undefined` means "no person filter active"; an
    // empty array means "person filter resolved to zero docs" —
    // stages short-circuit to no candidates. Multiple PersonFilters
    // intersect, so `from:alice to:bob` yields docs where alice
    // sends AND bob receives rather than collapsing both refs into
    // the same role bucket. Unresolved person refs (`from:typo`) push
    // a `person` notice so the caller learns why the result set is
    // empty rather than guessing.
    let allowedDocumentIds = await this.resolveAllowedDocumentIds(filters, notices);
    signal?.throwIfAborted();
    let smallDocumentSet = false;

    const ctx: SearchStageContext = {
      query,
      effectiveText,
      parsedFilters: parsed.filters,
      filters,
      settings,
      limit: query.limit ?? settings.params.resultLimit,
      candidateLimit: settings.params.candidateLimit,
      allowedDocumentIds,
      vectorConfig: resolveVectorConfig({
        ...this.searchConfig,
        vector: { ...this.searchConfig?.vector, ...query.vector },
      }),
      sourcePriors: resolveSourcePriorsConfig(this.searchConfig, this.getSourcePriorDefaults(), {
        docCounts: this.getSourceDocCounts(),
        rrfK: settings.params.rrfK,
      }),
      diversity: resolveDiversityConfig(this.searchConfig),
      commonTokenThreshold: this.searchConfig?.bm25?.commonTokenThreshold ?? 0.1,
      results: [],
      timing: { totalMs: 0 },
      stageReports: {},
      deps: {
        indexDb: this.indexDb,
        gatewayDb: this.gatewayDb,
        linkRefSource: this.linkRefSource,
      },
    };

    if (filterGrant && this.filterRecheckReads?.smallAllowedDocumentIds) {
      signal?.throwIfAborted();
      const budget = Math.min(
        DEFAULT_SEARCH_PARAMS.candidateLimit * DEFAULT_VECTOR_CONFIG.hnswOverFetch,
        ctx.candidateLimit * ctx.vectorConfig.hnswOverFetch,
      );
      const small = await this.filterRecheckReads.smallAllowedDocumentIds(
        filterGrant,
        filters.sourceIds,
        budget,
      );
      signal?.throwIfAborted();
      if (small !== null) {
        smallDocumentSet = true;
        const permitted = new Set(small);
        allowedDocumentIds = allowedDocumentIds
          ? allowedDocumentIds.filter((id) => permitted.has(id))
          : small;
        ctx.allowedDocumentIds = allowedDocumentIds;
        if (allowedDocumentIds.length === 0) {
          return {
            results: [],
            query: { original: query.text },
            timing: { totalMs: Date.now() - startMs },
            facets: { bySource: {}, byType: {} },
          };
        }
      }
    }

    // Orchestration:
    //   1. Pre-stage (done above, on this thread): parse, filter merge,
    //      settings resolve, source-pattern expand, person-filter resolve.
    //   2. Embed the query on this thread — the candidate-gen core is embedder-
    //      agnostic, so the caller owns the model. Hybrid path only.
    //   3. Candidate generation (`runCandidateGen`, synchronous): browse OR
    //      bm25 + vector + fusion + boost + diversity, plus full-pool chunk-text
    //      hydration and the content-hash map. This is the heavy block, run on
    //      a search worker when the pool can take it.
    //   4. RefCount (this thread), then the bounded finalize.

    const mode: "browse" | "hybrid" =
      (query.imagesOnly && !effectiveText.trim()) ||
      shouldBrowse(effectiveText, allowedDocumentIds, filters)
        ? "browse"
        : "hybrid";

    // The temporal lane: when the query names a time, read the windows it
    // names and, alongside the embeddings, the documents the time index
    // places in them. Hybrid only — a browse has no words for a time phrase
    // to sit in.
    const temporalConfig = resolveTemporalConfig(this.searchConfig, query.temporal);
    const timeZone = normalizeTimeZone(query.timeZone) ?? hostTimeZone();
    // Read off this thread when a search worker is wired; the query embedding
    // starts alongside it, since only the temporal lane's own embedding and
    // event-time read wait for the reading.
    const reading: Promise<TemporalIntent | null> =
      mode === "hybrid" && temporalConfig.enabled
        ? this.readTemporalIntent(
            effectiveText,
            timeZone,
            query.temporal?.referenceTime,
            signal,
            scopePolicies.length > 0,
          )
        : Promise.resolve(null);

    let queryVector: Float32Array | null = null;
    let laneVector: Float32Array | null = null;
    let embedMs = 0;
    let embedFailure: string | undefined;
    const embedding = async () => {
      if (mode !== "hybrid" || !this.embedder || this.vectorUnavailableReason) return;
      // Embed on this thread, only when an embedder is attached; otherwise
      // `queryVector` stays null and the core records the vector-skip reason.
      // An embed failure (the indexer worker busy past the embed timeout, a
      // model that fails to answer) degrades this one search to BM25 and is
      // reported as the vector stage's skip reason, like a pipeline-wide
      // degradation; the next search embeds again. The temporal lane ranks
      // its window by the query's words without the time phrase, which
      // embeddings would otherwise blur; that embedding is best effort, like
      // the rest of the lane.
      // `embedMs` is the longer of the two embeddings, each timed on its own,
      // so the wait for the reading never counts as embedding time.
      const embedder = this.embedder;
      const timed = async <T>(embed: () => Promise<T>): Promise<T> => {
        const start = Date.now();
        try {
          return await embed();
        } finally {
          embedMs = Math.max(embedMs, Date.now() - start);
        }
      };
      const laneEmbedding = reading.then((intent) => {
        const laneText = intent?.strippedText ?? "";
        return laneText && laneText !== effectiveText
          ? timed(() => embedder.embedQuery(laneText)).catch((err: unknown) => {
              log.warn(
                `Temporal lane: query not embedded (${err instanceof Error ? err.message : String(err)})`,
              );
              return null;
            })
          : null;
      });
      [queryVector, laneVector] = await Promise.all([
        timed(() => embedder.embedQuery(effectiveText)).catch((err: unknown) => {
          embedFailure = `query not embedded (${err instanceof Error ? err.message : String(err)})`;
          log.warn(`Search: ${embedFailure}; this search answers off BM25 alone`);
          return null;
        }),
        laneEmbedding,
      ]);
      const laneText = (await reading)?.strippedText ?? "";
      if (laneText && laneText === effectiveText) laneVector = queryVector;
    };
    let eventMs = 0;
    const eventDocuments = reading.then((intent) => {
      if (!intent || !this.temporalIndex) return [];
      const eventStart = Date.now();
      return eventDocumentsInWindows(
        this.temporalIndex,
        intent.windows,
        timeZone,
        filters.sourceIds,
        { includeAnnotations: !scopePolicies.length },
      ).finally(() => {
        eventMs = Date.now() - eventStart;
      });
    });
    // A picture shows what the words name, never when: the time phrase is left
    // to the temporal lane.
    const imageMatches =
      mode === "hybrid"
        ? reading.then((intent) =>
            this.readImageMatches(
              intent?.strippedText || effectiveText,
              resolveImageConfig(this.searchConfig, query.image).weight,
              signal,
            ),
          )
        : undefined;
    const [, eventDocumentIds, temporalIntent, image, pictureDocumentIds] = await Promise.all([
      embedding(),
      eventDocuments,
      reading,
      imageMatches,
      query.imagesOnly ? this.pictureDocumentIds() : undefined,
    ]);
    signal?.throwIfAborted();
    const temporalWindows = temporalIntent?.windows.map((w) => ({
      start: new Date(w.startMs).toISOString(),
      endExclusive: new Date(w.endExclusiveMs).toISOString(),
      text: w.text,
    }));
    const temporal: TemporalLaneRequest | undefined =
      temporalIntent && temporalWindows
        ? {
            windows: temporalWindows.map(({ start, endExclusive }) => ({ start, endExclusive })),
            eventDocumentIds,
            text: temporalIntent.strippedText,
            vector: laneVector,
            weight: temporalConfig.weight,
          }
        : undefined;

    const generationStartMs = Date.now();
    const cg = await this.candidateGen(
      {
        ...(compiledFilters.length
          ? {
              scopeAuthorization: {
                filters: compiledFilters,
                smallDocumentSet,
                excludedSourceIds: authorization?.excludedSourceIds,
              },
            }
          : {}),
        mode,
        bm25Text: effectiveText,
        prefixLastToken: options?.prefixLastToken,
        ...(query.literal ? { wordsOnly: true } : {}),
        embedderPresent: !!this.embedder && !this.vectorUnavailableReason && !embedFailure,
        queryVector,
        ...(this.vectorUnavailableReason
          ? { vectorUnavailableReason: this.vectorUnavailableReason }
          : {}),
        ...(embedFailure ? { queryEmbedFailure: embedFailure } : {}),
        embedMs,
        // The query-model / active-generation compare that closes the
        // same-dimension embedder-swap hole is wired through the core (see
        // `runVector`), but stays inert here: the pipeline's `embeddingModelId`
        // is the catalog id, while the active generation's `embed_model` is the
        // canonical `(name, dim)` stamp (a file name for a local model) — two
        // namespaces that do not compare equal even in the healthy steady
        // state, so passing it would false-positive-degrade a healthy embedder.
        // Plumbing the canonical query-model identity (including across
        // `setEmbedder` swaps) belongs with a later slice; until then this
        // is null and the compare is a no-op.
        queryModelId: null,
        filters,
        allowedDocumentIds,
        candidateLimit: ctx.candidateLimit,
        limit: ctx.limit,
        settings,
        vectorConfig: ctx.vectorConfig,
        sourcePriors: ctx.sourcePriors,
        diversity: ctx.diversity,
        commonTokenThreshold: ctx.commonTokenThreshold,
        ...(temporal ? { temporal } : {}),
        ...(this.imageUnderstanding() ? { demoteLowSignal: true } : {}),
        ...(image ? { image } : {}),
        ...(pictureDocumentIds !== undefined ? { pictureDocumentIds } : {}),
      },
      signal,
    );
    const generatedMs = Date.now();

    // Merge the core's outputs back onto the shared context so the downstream
    // main-thread stages and the response mapping see them as if the stages had
    // run inline.
    const candidates = filterGrant
      ? await this.filterReadableHits(filterGrant, cg.results)
      : cg.results;
    ctx.results = this.gatewayDb ? await this.readableHits(this.gatewayDb, candidates) : candidates;
    Object.assign(ctx.stageReports, cg.stageReports);
    if (ctx.stageReports.temporal) ctx.stageReports.temporal.eventMs = eventMs;
    if (cg.timing.queueMs !== undefined) ctx.timing.queueMs = cg.timing.queueMs;
    if (cg.timing.bm25Ms !== undefined) ctx.timing.bm25Ms = cg.timing.bm25Ms;
    if (cg.timing.bm25Candidates !== undefined)
      ctx.timing.bm25Candidates = cg.timing.bm25Candidates;
    if (cg.timing.vectorMs !== undefined) ctx.timing.vectorMs = cg.timing.vectorMs;
    if (cg.timing.vectorCandidates !== undefined)
      ctx.timing.vectorCandidates = cg.timing.vectorCandidates;
    if (cg.timing.temporalMs !== undefined) ctx.timing.temporalMs = cg.timing.temporalMs;
    if (cg.timing.temporalCandidates !== undefined)
      ctx.timing.temporalCandidates = cg.timing.temporalCandidates;
    if (cg.timing.imageMs !== undefined) ctx.timing.imageMs = cg.timing.imageMs;
    if (cg.timing.imageCandidates !== undefined)
      ctx.timing.imageCandidates = cg.timing.imageCandidates;
    for (const notice of cg.notices) notices.push(notice);
    const matchedPictures = cg.imageDocumentIds && (await this.pictureCount(cg.imageDocumentIds));

    // RefCount enriches both paths and never re-sorts, so the pool order the
    // core produced is what the finalize slices.
    if (!scopePolicies.length && this.refCountStage.isEnabled(ctx)) {
      await this.refCountStage.execute(ctx);
    }

    // Finalize the full ranked pool before limiting. Legacy searches collapse
    // equal formatted-content hashes. Unrestricted agent searches with v2 group
    // eligible extracted-text identities and retain their provenance. Neither
    // hash establishes identical file bytes. The candidate core already
    // hydrated chunk text and fetched hashes, so neither path rereads index.db.
    // See #269 — retire the disabled-v2 agent fallback after the rollout proves reliable.
    const v2 = resolveSearchV2Config(this.searchConfig);
    const exclusions = { excludeExternalDocuments: options?.excludeExternalDocuments };
    const finalizeVisibleResults = async () => {
      // Rebuild graph context from authoritative rows after the last asynchronous
      // enrichment. Never carry pre-await copies, paths or summaries forward.
      ctx.results = (
        this.gatewayDb ? await this.readableHits(this.gatewayDb, ctx.results) : ctx.results
      ).map(({ provenance: _provenance, ...hit }) => hit);
      // Graph enrichment takes these verdicts, read after the last asynchronous
      // stage other than its own wait for a read worker, instead of fencing
      // each hit again.
      const readableDocumentIds = new Set(ctx.results.map((hit) => hit.documentId));
      if (
        options?.agentContext &&
        v2.enabled &&
        this.gatewayDb &&
        !scopePolicies.length &&
        (!authorization || authorization.graphContext === "unrestricted")
      ) {
        const results = ctx.results;
        ctx.results = await this.provenance(this.gatewayDb, (reads) =>
          reads.agentSearchProvenance(results, {
            ...v2,
            cleanRefCounts: true,
            limit: ctx.limit,
            ...exclusions,
            indexedContentHashes: cg.contentHashByDoc,
            readableDocumentIds,
            urlTraversalHubSources: [...getUrlTraversalHubSources()],
          }),
        );
      } else {
        // Pictures that read the same, such as ten photos of one email, show
        // different things, so a search for pictures lists each of them.
        const distinct =
          this.gatewayDb && this.imageUnderstanding()
            ? dropRepeatedPictures(
                readSamePictureLinks(
                  this.gatewayDb,
                  ctx.results.map((hit) => hit.documentId),
                ),
                ctx.results,
              )
            : ctx.results;
        ctx.results = query.imagesOnly
          ? distinct.slice(0, ctx.limit)
          : dedupeByContentHashWith(cg.contentHashByDoc, distinct, ctx.limit);
        if (
          options?.graphContext &&
          v2.enabled &&
          this.gatewayDb &&
          !scopePolicies.length &&
          (!authorization || authorization.graphContext === "unrestricted")
        ) {
          // Only the configured top results pay for graph traversal.
          const topN = Number.isFinite(v2.topN)
            ? Math.max(0, Math.min(10, Math.trunc(v2.topN)))
            : 0;
          const top = ctx.results.slice(0, topN);
          const enriched =
            top.length === 0
              ? []
              : await this.provenance(this.gatewayDb, (reads) =>
                  reads.graphContextProvenance(top, {
                    ...v2,
                    ...exclusions,
                    indexedContentHashes: cg.contentHashByDoc,
                    readableDocumentIds,
                    urlTraversalHubSources: [...getUrlTraversalHubSources()],
                  }),
                );
          ctx.results = [...enriched.flat(), ...ctx.results.slice(topN)];
        }
      }
    };
    await finalizeVisibleResults();
    if (query.includeBoundRow) {
      await this.hydrateBoundRows(
        ctx.results.filter(
          (result) => !scopePolicies.some((policy) => policy.sourceId === result.sourceId),
        ),
      );
      await finalizeVisibleResults();
    }
    // Links are read for the results being returned, once the pool is limited
    // and grouped: nothing before this point reads them.
    await this.hydrateMetadataFields(ctx.results);

    const facets = buildFacets(ctx.results);
    ctx.timing.totalMs = Date.now() - startMs;

    log.info(
      `Search ${describeQuery(query.text)}: ${ctx.results.length} results in ${ctx.timing.totalMs}ms`,
    );

    // Slow-search diagnostic. Phase-0 instrumentation: when a search
    // exceeds the soft threshold, dump per-stage timings (with the
    // vector stage's embed/sql split) and the scheduler's inflight
    // tasks at search start. The inflight summary is what tells us
    // whether the stall coincided with a writer-worker upsert, an
    // indexer batch, a backfill drip, etc.
    const SLOW_THRESHOLD_MS = 1000;
    if (ctx.timing.totalMs > SLOW_THRESHOLD_MS) {
      const stageSummary = Object.entries(ctx.stageReports)
        .map(([name, r]) => {
          if (!r) return `${name}=skip`;
          if (r.status === "skipped") return `${name}=skip`;
          if (name === "vector") {
            return `vector=${r.durationMs}ms[embed=${r.embedMs ?? "?"}ms,sql=${r.sqlMs ?? "?"}ms]`;
          }
          if (name === "bm25" && r.engine) return `bm25=${r.durationMs ?? "?"}ms[${r.engine}]`;
          return `${name}=${r.durationMs ?? "?"}ms`;
        })
        .join(" ");
      const inflightSummary =
        inflightAtStart.length === 0
          ? "idle"
          : inflightAtStart
              .map((r) => {
                const taskList = r.tasks
                  .map((t) => `${t.name}@${t.priority}/${t.ageMs}ms`)
                  .join(",");
                return `${r.runner}=[${taskList}]`;
              })
              .join(" ");
      log.warn(
        `Slow search ${describeQuery(query.text)} ${ctx.timing.totalMs}ms ` +
          `priority=${getActivePriority() ?? "none"} deferred=${deferredMs}ms ` +
          `prepare=${generationStartMs - startMs}ms event=${eventMs}ms ` +
          `queue=${ctx.timing.queueMs ?? 0}ms finish=${startMs + ctx.timing.totalMs - generatedMs}ms ` +
          `stages=${stageSummary} inflightAtStart=${inflightSummary}`,
      );
    }

    return {
      results: ctx.results,
      ...(matchedPictures !== undefined ? { imageMatches: matchedPictures } : {}),
      models: {
        embedding: this.embedder ? this.embeddingModelId : undefined,
      },
      query: {
        original: query.text,
        parsedFilters: Object.keys(parsed.filters).length > 0 ? parsed.filters : undefined,
        effectiveText: effectiveText !== query.text ? effectiveText : undefined,
        ...(temporalIntent && temporalWindows
          ? {
              temporal: {
                windows: temporalWindows,
                strippedText: temporalIntent.strippedText,
                timeZone: temporalIntent.timeZone,
              },
            }
          : {}),
      },
      timing: ctx.timing,
      stages: Object.keys(ctx.stageReports).length > 0 ? ctx.stageReports : undefined,
      facets,
      notices: notices.length > 0 ? notices : undefined,
      debug: query.verbose ? this.buildDebug(query) : undefined,
    };
  }

  /** Enables bounded graph enrichment for agent and opted-in client searches. */
  get agentSearchV2Enabled(): boolean {
    return resolveSearchV2Config(this.searchConfig).enabled;
  }

  private buildDebug(query: SearchQuery): import("./types.js").SearchDebug {
    return {
      modelState: {
        vector: this.embedder ? "ready" : "unavailable",
      },
      query: {
        inputLength: query.text.length,
      },
    };
  }

  /**
   * Resolve each PersonFilter to a concrete set of allowed
   * `document_id` values via `document_people`, then intersect across
   * filters. Two PersonFilters AND together (one bucket per filter
   * intent — `from:`/`to:`/`with:` — so the user can express
   * "alice sends AND bob receives" rather than collapsing both refs
   * into a single role bucket).
   *
   * Returns:
   *   - `undefined` when no person filter is active, so candidate
   *     stages skip the docId restriction entirely.
   *   - `[]` when any PersonFilter resolves to zero docs (or when no
   *     ref in a bucket found a canonical person) — every candidate
   *     stage short-circuits to no candidates, matching the documented
   *     contract that `from:nobody-real` returns zero results rather
   *     than silently widening to a plain-text search.
   *
   * A ref that resolves to nobody pushes a `person` notice either way,
   * at the level its consequence earns: `error` when it left its bucket
   * empty and the response therefore carries no results, `warning` when
   * a sibling ref in the same OR bucket still resolved.
   */
  private async resolveAllowedDocumentIds(
    filters: SearchFilters,
    notices: SearchNotice[],
  ): Promise<readonly string[] | undefined> {
    const personFilters = filters.personFilters;
    if (!personFilters || personFilters.length === 0) return undefined;
    if (!this.queryEnricher) return undefined;
    const enricher = this.queryEnricher;

    // Resolve every ref before short-circuiting. Running the enricher
    // for each ref (instead of returning early on the first
    // empty-resolve) lets test doubles and instrumentation pin the
    // parser-to-enricher contract: a query like `from:alice to:bob`
    // ALWAYS asks the enricher about both alice and bob, even if
    // alice is unknown. Refs that don't resolve push a `person`
    // notice so the caller learns what the filter did with them.
    const resolvedPerBucket: string[][] = personFilters.map((pf) => {
      const ids: string[] = [];
      // Held back rather than pushed where they are found. Refs inside one
      // bucket OR together (`from:maya from:jamie` means either), so whether
      // an unresolved ref killed the filter or merely narrowed it is not
      // knowable until every ref in the bucket has been tried — and an
      // `error` saying the filter resolves to zero docs, shipped in the same
      // body as the documents a sibling ref matched, contradicts itself.
      const unresolved: { token: string; reason: string }[] = [];
      for (const ref of pf.refs) {
        if (ref.toLowerCase() === "me") {
          const selfId = enricher.getSelfPersonId();
          if (selfId) ids.push(selfId);
          else {
            unresolved.push({
              token: `${pillTokenForRoles(pf.roles)}:me`,
              reason:
                "`me` resolves to the self-person, but no self-person is elected on this gateway.",
            });
          }
        } else {
          const matched = enricher.resolvePersonIds(ref);
          if (matched.length === 0) {
            unresolved.push({
              token: `${pillTokenForRoles(pf.roles)}:${ref}`,
              reason: `No person in the people graph matches "${ref}" (tried email, phone, name LIKE).`,
            });
          }
          ids.push(...matched);
        }
      }
      // Nothing in the bucket resolved, so this filter is what empties the
      // result set; anything else and the query still runs, restricted to
      // whichever refs did resolve.
      const emptiedTheFilter = ids.length === 0;
      for (const { token, reason } of unresolved) {
        notices.push({
          filter: "person",
          level: emptiedTheFilter ? "error" : "warning",
          token,
          message: emptiedTheFilter
            ? `${reason} Filter resolves to zero docs.`
            : `${reason} The filter still resolves through the other ref(s) it names.`,
        });
      }
      return ids;
    });

    // Any bucket whose refs resolve to no canonical person → the
    // AND intersection is empty, regardless of the other buckets.
    if (resolvedPerBucket.some((ids) => ids.length === 0)) return [];

    // Without a gateway DB we can't translate personIds → docIds.
    // Leave the candidate stages unrestricted so test paths that
    // skip the people-graph wiring still return results.
    if (!this.gatewayDb) return undefined;

    const buckets: PersonFilterBucket[] = personFilters.map((pf, i) => ({
      personIds: resolvedPerBucket[i],
      roles: pf.roles,
    }));
    const resolved = await this.filterRead(this.gatewayDb, (reads) =>
      reads.personFilterDocumentIds(buckets),
    );
    if (resolved.emptyBucket !== null) {
      // Person(s) resolved but have zero documents in the requested
      // role — push an info notice so the caller understands why the
      // result set is empty rather than guessing.
      const pf = personFilters[resolved.emptyBucket];
      const refStr = pf.refs.join(", ");
      const roleDesc = pf.roles ? pf.roles.join("/") : "any";
      notices.push({
        filter: "person",
        level: "info",
        token: `${pillTokenForRoles(pf.roles)}:${pf.refs[0]}`,
        message: `Person "${refStr}" was found but has no documents with role ${roleDesc}. Filter resolves to zero docs.`,
      });
    }
    return resolved.documentIds;
  }

  /**
   * Expand user-facing `source:<value>` filter tokens to the concrete
   * set of configured source IDs they cover. Routes through
   * `resolveSourcePatterns` from `@omnesis/core` so the CLI (`sync`,
   * `add`, …) and the search filter share one grammar: source ID,
   * source type, provider ID, and provider type all work, with or
   * without trailing colon / `*` wildcard. The mapping it matches
   * against is the (`provider_id`, `source_id`) pairs that appear in
   * the gateway's `documents` table — that's the authoritative source
   * of "which sources actually exist" — read by seeking the compound
   * `(provider_id, source_id)` index source by source
   * (`documentSourceEntries`), on the read worker when one is attached.
   *
   * Returns the unique-but-set-deduped expansion. A value that
   * resolves to no entries is preserved verbatim so the downstream
   * `source_id IN (?)` clause produces zero rows, matching the
   * `source:nope` contract.
   */
  private async expandSourcePatterns(
    filters: SearchFilters,
    notices: SearchNotice[],
  ): Promise<void> {
    if (!filters.sourceIds || filters.sourceIds.length === 0) return;
    if (!this.gatewayDb) return;
    const entries = await this.filterRead(this.gatewayDb, (reads) => reads.documentSourceEntries());

    const expanded: string[] = [];
    let anyExpansion = false;
    const seen = new Set<string>();
    for (const raw of filters.sourceIds) {
      const matches = resolveSourcePatterns([raw], entries);
      if (matches.length === 0) {
        notices.push({
          filter: "source",
          level: "error",
          token: `source:${raw}`,
          message: `No configured source matches "${raw}". Filter resolves to zero docs (accepted forms: full source ID like \`gmail:user@x.com\`, bare source type like \`gmail\`, provider ID like \`google:user@x.com\`, bare provider type like \`google\`).`,
        });
        if (!seen.has(raw)) {
          expanded.push(raw);
          seen.add(raw);
        }
        continue;
      }
      if (matches.length === 1 && matches[0] === raw) {
        if (!seen.has(raw)) {
          expanded.push(raw);
          seen.add(raw);
        }
        continue;
      }
      anyExpansion = true;
      notices.push({
        filter: "source",
        level: "info",
        token: `source:${raw}`,
        message: `Expanded "${raw}" to ${matches.length} source${matches.length === 1 ? "" : "s"}: ${matches.join(", ")}.`,
      });
      for (const m of matches) {
        if (!seen.has(m)) {
          expanded.push(m);
          seen.add(m);
        }
      }
    }
    if (anyExpansion) filters.sourceIds = expanded;
  }

  /**
   * Put each result's openable links and file type, read from its document,
   * onto it (see `readSearchResultLinks`). A failed read on the worker is
   * retried on this thread rather than failing the search.
   */
  private async hydrateMetadataFields(
    results: import("./types.js").SearchResultItem[],
  ): Promise<void> {
    const db = this.gatewayDb;
    if (!db || results.length === 0) return;
    const ids = [...new Set(results.map((r) => r.documentId))];
    let rows: SearchResultLinks[];
    try {
      rows = this.resultLinkReads
        ? await this.resultLinkReads.searchResultLinks(ids)
        : readSearchResultLinks(db, ids);
    } catch (err) {
      if (!this.resultLinkReads) throw err;
      log.warn(
        `Search result links read failed, reading on main: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      rows = readSearchResultLinks(db, ids);
    }
    const map = new Map(rows.map((r) => [r.id, r]));
    for (const result of results) {
      const row = map.get(result.documentId);
      if (!row) continue;
      result.sourceUrl = row.source_url ?? undefined;
      if (row.app_url) result.appUrl = row.app_url;
      if (row.mime_type) result.mimeType = row.mime_type;
    }
  }

  /**
   * Post-fusion cross-store hydration. For each result document whose
   * source declares a `boundDocument`, look up its co-described DuckDB row and
   * attach a bounded projection as `boundRow` — the structural answer to "BM25
   * can't reach analytics rows": a hit on the Strava/Notion/finance document
   * now carries its row. One batched DuckDB lookup per table over the final,
   * already-sliced result frame. A missing row attaches nothing (the binding
   * self-heals across the storage boundary); a lookup error is swallowed so a
   * cross-store hiccup never breaks search.
   */
  private async hydrateBoundRows(results: import("./types.js").SearchResultItem[]): Promise<void> {
    const resolver = this.boundRowResolver;
    if (!resolver || !this.gatewayDb || results.length === 0) return;

    const bindings = await resolver.getBoundDocumentBindings();
    if (bindings.size === 0) return;

    // external_id isn't denormalized into the chunk index — batch-fetch it.
    const ids = results.map((r) => r.documentId);
    const placeholders = ids.map(() => "?").join(",");
    const extRows = this.gatewayDb
      .prepare<string[], { id: string; external_id: string | null; stream_id: string }>(
        `SELECT id, external_id, stream_id FROM documents WHERE id IN (${placeholders})`,
      )
      .all(...ids);
    const externalById = new Map(
      extRows.map((r) => [r.id, { externalId: r.external_id, streamId: r.stream_id }]),
    );

    interface Cand {
      result: import("./types.js").SearchResultItem;
      binding: BoundDocumentBinding;
      key: BoundRowKey;
    }
    const byTable = new Map<string, Cand[]>();
    for (const result of results) {
      const ident = externalById.get(result.documentId);
      if (ident?.externalId == null) continue;
      const externalId = ident.externalId;
      const tableBindings = bindings.get(parseSourceKey(result.sourceId).sourceType);
      if (!tableBindings) continue;
      for (const binding of tableBindings) {
        const key = reconstructRowKey(
          { externalId, sourceId: result.sourceId, streamId: ident.streamId },
          binding,
        );
        if (!key) continue;
        const list = byTable.get(binding.tableName);
        if (list) list.push({ result, binding, key });
        else byTable.set(binding.tableName, [{ result, binding, key }]);
      }
    }
    if (byTable.size === 0) return;

    for (const [tableName, cands] of byTable) {
      const binding = cands[0].binding;
      const projection = binding.columns.slice(0, BOUND_ROW_COLUMNS);
      const tuples = cands.map((c) => c.key.keyValues);
      let rows: Map<string, Record<string, unknown>>;
      try {
        rows = await resolver.getRowsByKeys(tableName, cands[0].key.keyColumns, tuples, {
          projection,
        });
      } catch {
        continue; // best-effort — a cross-store lookup failure never breaks search
      }
      for (const c of cands) {
        const row = rows.get(canonicalRowKey(c.key.keyValues));
        if (!row) continue;
        c.result.boundRow = {
          tableName,
          tableDisplayName: binding.tableDisplayName,
          primaryKey: c.key.pkString,
          row,
        };
      }
    }
  }
}
