// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * runCandidateGen — the synchronous candidate-generation core of the search
 * pipeline.
 *
 * This is the extraction seam for the search-worker relocation (Slice 3B): the
 * heavy, blocking part of a search — BM25 over FTS5, native usearch over the
 * HNSW index, the candidate fetch from `index.db`, and the pure-JS
 * fusion / boost / diversity that shapes the pool — is pulled into one pure
 * function so that both the main thread (today) and a worker thread (a later
 * slice) can call it over byte-identical inputs. Parity with the pre-extraction
 * pipeline is structural, not lucky: this function calls the very same
 * `bm25Search`, `hnswSearchCandidates`, `rrfFuse` / `singleStageFuse`,
 * `applyBoostPass`, and `diversityReorder` the stages called, in the same order.
 *
 * It touches only `index.db` (a read handle) and the usearch registry — never
 * the embedder (the query is embedded on the main thread and the vector is
 * passed in) and never `omnesis.db` (person-filter resolution and metadata
 * hydration stay on the main thread). It also hydrates the chunk text of the
 * ENTIRE returned pool and fetches the content-hash map, so the finalize path
 * on the main thread issues zero further `index.db` reads.
 *
 * Everything after the pool is produced — ref-count (`omnesis.db`), the
 * content-hash dedupe, metadata + bound-row hydration — stays on the caller's
 * thread, after this returns.
 */

import {
  withScopeSearchAuthorization,
  type ScopeSearchAuthorization,
} from "./scope-authorization.js";
import type Database from "better-sqlite3";
type Db = Database.Database;
import { createLogger } from "@omnesis/core";
import { bm25Search, type LexicalRanker } from "./bm25.js";
import { browseByRecency } from "./browse.js";
import { fetchContentHashByDoc } from "./dedupe.js";
import { rrfFuse, singleStageFuse } from "./fusion.js";
import { hydrateChunkText } from "./hydrate-chunks.js";
import { applyBoostPass } from "./stages/boost-stage.js";
import { diversityIsEnabled, diversityReorder } from "./stages/diversity-stage.js";
import { hnswSearchCandidates, type VectorSearchCost } from "./vector-hnsw.js";
import { boundedExactVectorCandidates } from "./vector-bounded-exact.js";
import { temporalLaneCandidates, type TemporalLaneRequest } from "./temporal-lane.js";
import { imageLaneCandidates, type ImageLaneRequest } from "./image-lane.js";
import type { RowReaders } from "./row-job.js";
import { unpackDocumentIds } from "../data/picture-documents.js";
import { LOW_SIGNAL_RELEVANCE } from "../indexer/db.js";
import type { VectorReadSource } from "../indexer/usearch-index.js";
import type { ResolvedDiversityConfig, ResolvedSearchSettings } from "./search-config.js";
import type {
  ResolvedSourcePriorsConfig,
  SearchCandidate,
  SearchFilters,
  SearchNotice,
  SearchResponse,
  SearchResultItem,
  SearchVectorConfig,
} from "./types.js";

const log = createLogger("gateway:search");

// Vector-stage skip reasons (relocated verbatim from the deleted VectorStage).
// The wording is surfaced on `stages.vector.reason`, so it is part of the
// response contract and must stay byte-identical.
const SKIP_REASON_NO_EMBEDDER =
  "No embedder attached — the indexer worker is still loading its embedding model, or failed to start. Results fall back to BM25-only.";
const SKIP_REASON_NO_INDEX =
  "HNSW index not available — the indexer is still building the initial index. Results fall back to BM25-only.";
const SKIP_REASON_DEGRADED_PREFIX =
  "Semantic search degraded — results are BM25-only until the gateway has the memory for the HNSW index: ";
const SKIP_REASON_QUERY_EMBED_PREFIX =
  "Semantic search skipped for this query — results are BM25-only: ";
const SKIP_REASON_REINDEXING =
  "HNSW index is being rebuilt (embedder swap in progress). Results fall back to BM25-only.";

/** Per-stage report bag — the same shape the pipeline maps onto the response. */
type StageReports = NonNullable<SearchResponse["stages"]>;

/**
 * Read-side substrate for candidate generation. Deliberately narrow: an
 * `index.db` read handle and the usearch read source. No embedder (the query is
 * embedded upstream) and no `omnesis.db` (pre-stage + metadata stay upstream).
 */
export interface CandidateGenResources {
  indexDb: Db;
  usearchRead?: VectorReadSource;
  /** In-memory BM25 ranker; when absent (or unable to serve a query) FTS5 ranks. */
  lexicalRanker?: LexicalRanker;
  /** Shares row reads with the row reader threads; absent, this thread reads every row. */
  rowReaders?: RowReaders;
}

/**
 * Everything the candidate-generation block needs, all computed on the caller's
 * thread. Structured-clone-safe by construction, so a later slice can post it
 * to a worker unchanged.
 */
export interface CandidateGenRequest {
  /** The source filters of an external agent's search; see `scope-authorization.ts`. */
  scopeAuthorization?: ScopeSearchAuthorization;
  /** `browse` lists documents newest-first; `hybrid` runs bm25 + vector. */
  mode: "hybrid" | "browse";
  /**
   * The documents that are pictures, when the search is for pictures only
   * (`packedPictureDocumentIds`): every lane is limited to them.
   */
  pictureDocumentIds?: string;
  /** MATCH text for BM25. */
  bm25Text: string;
  /** Escape literal terms and prefix-match the last one for typed previews. */
  prefixLastToken?: boolean;
  /** The text is prose, not a typed query: the ranker scores it word by word, with no phrases. */
  wordsOnly?: boolean;
  /** Whether an embedder is attached; the vector lane runs only when it is. */
  embedderPresent: boolean;
  /** Query embedding at the current model's dim; null ⇒ vector is skipped. */
  queryVector: Float32Array | null;
  /**
   * Why the caller left `queryVector` null on purpose (semantic search
   * degraded); reported as the vector stage's skip reason instead of the
   * no-embedder one.
   */
  vectorUnavailableReason?: string;
  /**
   * Why this query could not be embedded although an embedder is attached;
   * reported as the vector stage's skip reason for this search alone.
   */
  queryEmbedFailure?: string;
  /** ms the caller spent in `embedder.embedQuery` — folded into the vector report. */
  embedMs: number;
  /**
   * Identifier of the model that embedded the query, or null when unknown. When
   * both this and the active generation's model are known and differ, the
   * vector lane degrades to BM25 even if the dims agree — a same-dimension swap
   * would otherwise rank against the wrong generation's vectors without
   * `usearch.search` ever throwing.
   */
  queryModelId: string | null;
  filters: SearchFilters;
  allowedDocumentIds: readonly string[] | undefined;
  candidateLimit: number;
  limit: number;
  settings: ResolvedSearchSettings;
  vectorConfig: Required<SearchVectorConfig>;
  sourcePriors: ResolvedSourcePriorsConfig;
  diversity: ResolvedDiversityConfig;
  commonTokenThreshold: number;
  /** The temporal lane, when the query named a time and the lane is enabled (hybrid only). */
  temporal?: TemporalLaneRequest;
  /**
   * Whether a document its source marked low-signal ranks below others, for
   * its text says too little: part of Image Understanding. Without it the mark
   * makes no difference.
   */
  demoteLowSignal?: boolean;
  /** The pictures the query describes, when image search is on and found any (hybrid only). */
  image?: ImageLaneRequest;
}

export interface CandidateGenResult {
  /**
   * The full candidate pool (capped at `candidateLimit`) in post-diversity
   * order — NOT sliced to `limit`. Every member carries its hydrated
   * `chunkText`, so the downstream dedupe needs no further `index.db` read.
   */
  results: SearchResultItem[];
  /**
   * `document_id → content_hash` for the whole pool, so the caller's dedupe
   * runs without touching `index.db`. Null-prototype object.
   */
  contentHashByDoc: Record<string, string>;
  /** What the image lane found, for the caller to tell how many are pictures. */
  imageDocumentIds?: string[];
  /** Reports for the stages this core ran (browse OR bm25/vector/fusion/boost/diversity). */
  stageReports: StageReports;
  /** Timings the caller merges into the response (SQL-only for vector). */
  timing: {
    /** Wait for a free search worker, when one ran this. */
    queueMs?: number;
    bm25Ms?: number;
    bm25Candidates?: number;
    vectorMs?: number;
    vectorCandidates?: number;
    temporalMs?: number;
    temporalCandidates?: number;
    imageMs?: number;
    imageCandidates?: number;
  };
  /** The vector lane degraded to BM25 via a dim/model mismatch. */
  vectorDegraded: boolean;
  /** Feedback lines produced here (v1: none — bm25 dropped tokens ride the stage report). */
  notices: SearchNotice[];
}

/**
 * Run candidate generation. `checkpoint` is called between stages and throws
 * to abandon a search whose caller has given up. Filtered candidate work also
 * checks between bounded SQL/native batches; one individual SQLite statement
 * or usearch call cannot be interrupted.
 */
export function runCandidateGen(
  res: CandidateGenResources,
  req: CandidateGenRequest,
  checkpoint: () => void = () => {},
): CandidateGenResult {
  return withScopeSearchAuthorization(
    res.indexDb,
    req.scopeAuthorization,
    () => runScopedCandidateGen(res, withPicturesOnly(req), checkpoint),
    checkpoint,
  );
}

/** `req` with its picture restriction folded into the documents every lane may return. */
function withPicturesOnly(req: CandidateGenRequest): CandidateGenRequest {
  if (req.pictureDocumentIds === undefined) return req;
  const pictures = unpackDocumentIds(req.pictureDocumentIds);
  if (!req.allowedDocumentIds) return { ...req, allowedDocumentIds: pictures };
  const isPicture = new Set(pictures);
  return { ...req, allowedDocumentIds: req.allowedDocumentIds.filter((id) => isPicture.has(id)) };
}

/** `candidates` with the low-signal mark taken off, unless the search ranks by it. */
function withLowSignal(req: CandidateGenRequest, candidates: SearchCandidate[]): SearchCandidate[] {
  if (req.demoteLowSignal) return candidates;
  return candidates.map((candidate) =>
    candidate.relevanceScore === LOW_SIGNAL_RELEVANCE
      ? { ...candidate, relevanceScore: null }
      : candidate,
  );
}

function runScopedCandidateGen(
  res: CandidateGenResources,
  req: CandidateGenRequest,
  checkpoint: () => void,
): CandidateGenResult {
  checkpoint();
  const stageReports: StageReports = {};
  const notices: SearchNotice[] = [];
  const timing: CandidateGenResult["timing"] = {};
  let vectorDegraded = false;
  let imageDocumentIds: string[] | undefined;
  let results: SearchResultItem[];

  if (req.mode === "browse") {
    // Restrictor-only query (e.g. `with:Maya`, `source:whatsapp-messages`):
    // no MATCH terms and no meaningful embedding, so list the matching
    // documents newest-first. Recency order is the answer here, so boost /
    // diversity are skipped (they'd re-rank by priors) — the caller only
    // enriches ref counts afterward.
    const start = Date.now();
    const candidates = browseByRecency(
      res.indexDb,
      req.filters,
      req.allowedDocumentIds,
      req.candidateLimit,
    );
    results = singleStageFuse(withLowSignal(req, candidates), req.candidateLimit);
    stageReports.browse = {
      status: "ran",
      durationMs: Date.now() - start,
      resultCount: results.length,
    };
  } else {
    // BM25 lane — always runs.
    const start = Date.now();
    const { candidates, droppedTokens, ranker, lexicalVersion } = bm25Search(
      res.indexDb,
      req.bm25Text,
      req.filters,
      req.candidateLimit,
      {
        documentIds: req.allowedDocumentIds,
        commonTokenThreshold: req.commonTokenThreshold,
        prefixLastToken: req.prefixLastToken,
        wordsOnly: req.wordsOnly,
        ranker: res.lexicalRanker,
        readers: res.rowReaders,
      },
    );
    const bm25Candidates = candidates;
    const durationMs = Date.now() - start;
    timing.bm25Ms = durationMs;
    timing.bm25Candidates = candidates.length;
    stageReports.bm25 = {
      status: "ran",
      durationMs,
      candidates: candidates.length,
      engine: ranker,
      ...(lexicalVersion !== null ? { lexicalVersion } : {}),
      droppedTokens: droppedTokens.length > 0 ? droppedTokens : undefined,
    };
    checkpoint();

    // Vector lane. bm25 || usearch are both synchronous, so — inside one
    // thread — they run sequentially; there is no real parallelism to preserve.
    // Always call: with no embedder (or no index) `runVector` records why the
    // lane was skipped, which is what the pipeline debug panel surfaces.
    const vectorRun = runVector(res, req, stageReports, timing);
    const vectorCandidates = vectorRun.candidates;
    if (vectorRun.degraded) vectorDegraded = true;
    checkpoint();

    // The temporal lane ranks by meaning only where the vector lane could:
    // its query vector is compared with the same generation of stored
    // embeddings, which mid-swap may belong to another model.
    const vectorRan = stageReports.vector?.status === "ran" && !vectorRun.degraded;
    const temporalCandidates = req.temporal
      ? runTemporal(
          res,
          req,
          vectorRan ? req.temporal : { ...req.temporal, vector: null },
          stageReports,
          timing,
          vectorRun.modelId,
        )
      : [];

    checkpoint();
    const imageCandidates = req.image ? runImage(res, req, req.image, stageReports, timing) : [];
    if (req.image) imageDocumentIds = imageCandidates.map(({ documentId }) => documentId);

    // Fusion → Boost → Diversity, exactly as the post-fusion stages ran.
    // A low-signal document ("Photo IMG_2041") says too little for its meaning
    // to be near a query other than by chance; its words still find it.
    results = fuse(
      req,
      withLowSignal(req, bm25Candidates),
      withLowSignal(req, vectorCandidates).filter((c) => c.relevanceScore !== LOW_SIGNAL_RELEVANCE),
      withLowSignal(req, temporalCandidates),
      imageCandidates,
      stageReports,
    );

    // Boost always runs (its stage's `isEnabled` was unconditionally true): even
    // without settings boosts it applies source priors + the mirror down-weight and
    // performs the final score sort.
    const boostStart = Date.now();
    applyBoostPass(results, req.settings, req.sourcePriors);
    stageReports.boost = {
      status: "ran",
      durationMs: Date.now() - boostStart,
      resultCount: results.length,
    };

    if (diversityIsEnabled(req.diversity, results.length)) {
      const divStart = Date.now();
      results = diversityReorder(results, req.diversity, req.candidateLimit);
      stageReports.diversity = {
        status: "ran",
        durationMs: Date.now() - divStart,
        resultCount: results.length,
      };
    }
  }

  // Hydrate the chunk text of the WHOLE pool and fetch the content-hash map, so
  // the caller's dedupe and finalize need no further `index.db` read.
  // `hydrateChunkText` is idempotent, so a caller that re-hydrates is a no-op.
  checkpoint();
  hydrateChunkText(res.indexDb, results);
  const contentHashByDoc = fetchContentHashByDoc(
    res.indexDb,
    results.map((r) => r.documentId),
  );

  return {
    results,
    contentHashByDoc,
    ...(imageDocumentIds ? { imageDocumentIds } : {}),
    stageReports,
    timing,
    vectorDegraded,
    notices,
  };
}

/**
 * The vector lane: skip-report assembly + the dim/model degrade guard + the
 * usearch search. Relocated wholesale from the deleted `VectorStage` (only the
 * embed call left, now done upstream), so the skip reasons, the try/catch
 * degrade, and the report shape are byte-identical.
 */
function runVector(
  res: CandidateGenResources,
  req: CandidateGenRequest,
  stageReports: StageReports,
  timing: CandidateGenResult["timing"],
): { candidates: SearchCandidate[]; degraded: boolean; modelId?: string | null } {
  if (req.queryVector === null && req.vectorUnavailableReason) {
    stageReports.vector = {
      status: "skipped",
      reason: `${SKIP_REASON_DEGRADED_PREFIX}${req.vectorUnavailableReason}`,
    };
    log.debug("Vector: skipped (semantic search degraded)");
    return { candidates: [], degraded: true };
  }
  if (req.queryVector === null && req.queryEmbedFailure) {
    stageReports.vector = {
      status: "skipped",
      reason: `${SKIP_REASON_QUERY_EMBED_PREFIX}${req.queryEmbedFailure}`,
    };
    log.debug("Vector: skipped (query not embedded)");
    return { candidates: [], degraded: true };
  }
  if (req.queryVector === null) {
    // The caller has no embedder attached (so it could not embed the query).
    const reason = SKIP_REASON_NO_EMBEDDER;
    stageReports.vector = { status: "skipped", reason };
    log.debug("Vector: skipped (no embedder)");
    return { candidates: [], degraded: false };
  }

  if (!res.usearchRead) {
    const reason = SKIP_REASON_NO_INDEX;
    stageReports.vector = { status: "skipped", reason };
    log.debug("Vector: skipped (HNSW index not available)");
    return { candidates: [], degraded: false };
  }

  const { hnswOverFetch, alwaysOverFetch } = req.vectorConfig;
  const sqlStart = Date.now();
  let candidates: SearchCandidate[];
  let engine = "hnsw";
  let activeModelId: string | null;
  const cost: VectorSearchCost = { graphMs: 0, rowsMs: 0, rowReaders: 0 };
  try {
    // Follow the active generation BEFORE comparing model identities. If the
    // pointer just flipped, checking the old handle first would report a model
    // mismatch and return without ever giving the registry a chance to adopt
    // the completed generation. Refresh is inside this degradation boundary
    // because an in-place native re-view can throw on a bad replacement; that
    // request falls back to BM25 and the next one retries.
    res.usearchRead.maybeRefresh();

    // Same-dimension embedder-swap guard. Two models sharing a dimension do NOT
    // make `usearch.search` throw, so a query embedded by the new model while
    // the active generation is still the old one would otherwise rank against
    // incompatible vectors.
    activeModelId = res.usearchRead.activeModelId?.() ?? null;
    if (req.queryModelId != null && activeModelId != null && req.queryModelId !== activeModelId) {
      const reason = SKIP_REASON_REINDEXING;
      stageReports.vector = { status: "skipped", reason };
      log.warn(
        `Vector: skipped (query model "${req.queryModelId}" != active generation "${activeModelId}", mid-embedder-swap)`,
      );
      return { candidates: [], degraded: true };
    }

    const exact = boundedExactVectorCandidates(
      res.indexDb,
      req.queryVector,
      req.filters,
      req.candidateLimit,
      req.candidateLimit * hnswOverFetch,
      req.allowedDocumentIds,
      req.queryModelId ?? activeModelId,
    );
    if (exact !== null) engine = "exact";
    candidates =
      exact ??
      hnswSearchCandidates(
        res.usearchRead,
        res.indexDb,
        req.queryVector,
        req.filters,
        req.candidateLimit,
        {
          documentIds: req.allowedDocumentIds,
          hnswOverFetch,
          alwaysOverFetch,
          readers: res.rowReaders,
          cost,
          sparseDocuments: req.pictureDocumentIds !== undefined,
          ...(req.scopeAuthorization || req.pictureDocumentIds !== undefined
            ? {
                expectedModelId: req.queryModelId ?? activeModelId,
                filteredAnnMaxCandidates: req.vectorConfig.filteredAnnMaxCandidates,
              }
            : {}),
        },
      );
  } catch (err) {
    // A refresh failure or query/index dimension mismatch during an embedder
    // swap degrades to BM25 rather than failing the request. The registry does
    // not stamp a failed target/signature, so the next search retries it.
    const reason = SKIP_REASON_REINDEXING;
    stageReports.vector = { status: "skipped", reason };
    log.warn(
      `Vector: skipped (Vector index refresh/search failed, likely mid-embedder-swap): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return { candidates: [], degraded: true };
  }

  if (req.scopeAuthorization?.filters.length) {
    candidates = candidates.filter(
      (candidate) => candidate.score >= req.vectorConfig.filteredMinSimilarity,
    );
  }
  const sqlMs = Date.now() - sqlStart;
  // The embed happens upstream; the reported `durationMs` recombines the
  // caller's embed time with this SQL time, so the vector report matches the
  // pre-extraction single-stage measurement.
  const durationMs = req.embedMs + sqlMs;
  timing.vectorMs = durationMs;
  timing.vectorCandidates = candidates.length;
  stageReports.vector = {
    status: "ran",
    durationMs,
    candidates: candidates.length,
    effectiveK: req.candidateLimit * hnswOverFetch,
    embedMs: req.embedMs,
    sqlMs,
    engine,
    // An exact search reads outside the path these describe.
    ...(cost.graphMs > 0
      ? {
          graphMs: Math.round(cost.graphMs),
          rowsMs: Math.round(cost.rowsMs),
          rowReaders: cost.rowReaders,
        }
      : {}),
  };
  log.info(
    `Vector: ${candidates.length} candidates in ${durationMs}ms ` +
      `(embed=${req.embedMs}ms sql=${sqlMs}ms engine=${engine})`,
  );
  return { candidates, degraded: false, modelId: req.queryModelId ?? activeModelId };
}

/** The temporal lane: candidates from the query's time windows, with its stage report. */
function runTemporal(
  res: CandidateGenResources,
  req: CandidateGenRequest,
  lane: TemporalLaneRequest,
  stageReports: StageReports,
  timing: CandidateGenResult["timing"],
  expectedModelId?: string | null,
): SearchCandidate[] {
  const { candidates, report } = temporalLaneCandidates(
    res.indexDb,
    res.usearchRead,
    lane,
    req.filters,
    req.allowedDocumentIds,
    req.candidateLimit,
    {
      commonTokenThreshold: req.commonTokenThreshold,
      ranker: res.lexicalRanker,
      readers: res.rowReaders,
      ...(req.scopeAuthorization
        ? {
            expectedModelId,
            filteredAnnMaxCandidates: req.vectorConfig.filteredAnnMaxCandidates,
            filteredMinSimilarity: req.vectorConfig.filteredMinSimilarity,
          }
        : {}),
    },
  );
  timing.temporalMs = report.durationMs;
  timing.temporalCandidates = candidates.length;
  stageReports.temporal = {
    status: "ran",
    durationMs: report.durationMs,
    candidates: candidates.length,
    eventDocuments: report.eventDocuments,
    ranking: report.timeOrdered ? "time" : "relevance",
  };
  log.info(
    `Temporal: ${candidates.length} candidates in ${report.durationMs}ms ` +
      `(eventDocs=${report.eventDocuments} bm25=${report.bm25Candidates} ` +
      `vector=${report.vectorCandidates} timeOrdered=${report.timeOrdered})`,
  );
  return candidates;
}

/** Most pictures one search may add: enough to fill several pages without burying the text. */
const MAX_IMAGE_CANDIDATES = 50;

function runImage(
  res: CandidateGenResources,
  req: CandidateGenRequest,
  image: ImageLaneRequest,
  stageReports: StageReports,
  timing: CandidateGenResult["timing"],
): SearchCandidate[] {
  const start = Date.now();
  const candidates = imageLaneCandidates(
    res.indexDb,
    image.matches,
    req.filters,
    req.allowedDocumentIds,
    Math.min(req.candidateLimit, MAX_IMAGE_CANDIDATES),
  );
  const sqlMs = Date.now() - start;
  const durationMs = image.embedMs + image.searchMs + sqlMs;
  timing.imageMs = durationMs;
  timing.imageCandidates = candidates.length;
  stageReports.image = {
    status: "ran",
    durationMs,
    candidates: candidates.length,
    embedMs: image.embedMs,
    // The size of the whole library is not a restricted caller's to know.
    ...(req.scopeAuthorization ? {} : { compared: image.compared }),
  };
  log.info(
    `Image: ${candidates.length} candidates in ${durationMs}ms ` +
      `(embed=${image.embedMs}ms compare=${image.searchMs}ms sql=${sqlMs}ms of ${image.compared} pictures)`,
  );
  return candidates;
}

/**
 * Fusion: relocated verbatim from the deleted `FusionStage`. Fuses up to
 * `candidateLimit` rows (headroom for the later content-hash dedupe), branching
 * on whether an embedder is attached to serve the vector lane.
 */
function fuse(
  req: CandidateGenRequest,
  bm25Candidates: SearchCandidate[],
  vectorCandidates: SearchCandidate[],
  temporalCandidates: SearchCandidate[],
  imageCandidates: SearchCandidate[],
  stageReports: StageReports,
): SearchResultItem[] {
  const poolLimit = req.candidateLimit;

  // Always fuse through RRF, even when the vector lane contributed nothing.
  // The fused score family is what the rest of the pipeline is calibrated to:
  // source priors are additive at the RRF scale, and the rank bonuses only
  // mean anything against RRF-shaped scores. Falling back to raw BM25 scores
  // here would silently neutralise both. Only the reported method reflects
  // whether the vector lane actually ran.
  const fused = rrfFuse(
    bm25Candidates,
    vectorCandidates,
    {
      k: req.settings.params.rrfK,
      bm25Weight: req.settings.params.bm25Weight,
      vectorWeight: req.settings.params.vectorWeight,
      limit: poolLimit,
      topRankBonus: req.settings.params.topRankBonus,
      nearTopRankBonus: req.settings.params.nearTopRankBonus,
      temporalWeight: req.temporal?.weight,
      imageWeight: req.image?.weight,
    },
    temporalCandidates,
    imageCandidates,
  );
  stageReports.fusion = req.embedderPresent
    ? {
        status: "ran",
        method: "rrf",
        rrfK: req.settings.params.rrfK,
        bm25Weight: req.settings.params.bm25Weight,
        vectorWeight: req.settings.params.vectorWeight,
        ...(req.temporal ? { temporalWeight: req.temporal.weight } : {}),
        ...(req.image ? { imageWeight: req.image.weight } : {}),
        resultCount: fused.length,
      }
    : {
        status: "ran",
        method: "bm25-only",
        ...(req.temporal ? { temporalWeight: req.temporal.weight } : {}),
        ...(req.image ? { imageWeight: req.image.weight } : {}),
        resultCount: fused.length,
      };
  return fused;
}
