// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * BM25 search over the `chunks_fts` full-text index: ranked by the in-memory
 * lexical index when one is attached, by FTS5 otherwise.
 *
 * Each ranker was built by one lexical version (see lexical-versions.ts), and a
 * query is cut by the version of the ranker that answers it: the in-memory
 * index's own, or the active index's for FTS5, read in the same snapshot as
 * the match. While a rebuild switches versions, an in-memory index of the old
 * version keeps answering by its own rules until its successor is current.
 */

import { scopedRowidAuthorizer } from "./scope-membership.js";
import { scopeSearchActive, scopeSearchCheckpoint } from "./scope-authorization.js";
import type Database from "better-sqlite3";
type Db = Database.Database;
import { buildLexicalFilter, buildMetadataFilter } from "./metadata.js";
import { withDocIdRestriction } from "./docid-filter.js";
import { visibleChunkClause } from "./visible-chunks.js";
import { createLogger } from "@omnesis/core";
import type { SearchCandidate, SearchFilters } from "./types.js";
import type { RowReaders } from "./row-job.js";
import { analyze, type LexicalVersion } from "./lexical-versions.js";
import { activeLexicalRules } from "../indexer/lexical-index-store.js";

const log = createLogger("gateway:search");

interface Bm25Row {
  rowid: number;
  document_id: string;
  source_id: string;
  document_type: string | null;
  title: string;
  source_url: string | null;
  source_created_at: string;
  author: string | null;
  tags: string | null;
  relevance_score: number | null;
  bm25_score: number;
}

/**
 * Convert a search query to FTS5 MATCH syntax.
 *
 * Semantics:
 * - Terms are joined with OR — multi-word natural-language queries (e.g. "the
 *   best man speech wrote for my wedding") only need a few terms to match for
 *   bm25() to rank a doc well; requiring AND across every token
 *   intersects to zero candidates on real corpora.
 * - Terms are emitted bare (no per-term double-quotes). FTS5 with a
 *   stemming/diacritic-folding tokenizer matches tokens after the
 *   tokenizer applies, so a bare term like `recipe` still matches
 *   `recipes` in the index. Wrapping each term in `"..."` would force
 *   exact-phrase match and defeat the tokenizer.
 * - Already-quoted full phrases (`"foo bar"`) pass through unchanged so
 *   callers can opt into phrase semantics explicitly.
 * - Strips FTS5 syntax characters from each term and drops bare
 *   operator tokens (`AND`, `OR`, `NOT`, `NEAR`). Without this, a
 *   query like `hello OR meeting` reaches FTS5 with a standalone
 *   `OR` and `bm25_search` 500s with `fts5: syntax error near "OR"`.
 *   The user-visible behavior is conjunctive plain text — boolean
 *   operators aren't a documented part of the query language, so
 *   treating them as noise rather than syntax is the safer default.
 */
export function toFts5Query(query: string, prefixLastToken = false): string {
  const trimmed = query.trim();
  if (!trimmed) return "";

  if (prefixLastToken) {
    // Suggestions never accept raw FTS syntax. Quote generated literal terms,
    // and append the only wildcard outside the final term's quoted boundary.
    const terms = queryWords(trimmed, true);
    return terms
      .map((term, index) => `"${term}"${index === terms.length - 1 ? "*" : ""}`)
      .join(" OR ");
  }

  // Already-quoted phrase passes through verbatim (length > 1 so a lone `"`
  // doesn't qualify and slip an unbalanced quote into MATCH).
  if (trimmed.length > 1 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed;
  }

  return queryWords(trimmed).join(" OR ");
}

/**
 * The words of a query as BM25 searches them, in order.
 *
 * Every FTS5-significant / punctuation character becomes a space before the
 * split. Arbitrary user text ("c++", "example.com", a stray quote) otherwise
 * reaches FTS5 as invalid MATCH syntax and throws `fts5: syntax error`, 500ing
 * the search. Spaces rather than deletion keep the tokenizer splitting
 * "example.com" into example/com instead of concatenating to "examplecom".
 * `\p{L}\p{N}\p{M}_` keeps letters (incl. non-Latin scripts), digits,
 * underscores and the combining marks that Indic and Thai words are written
 * with; the `u` flag makes the Unicode property escapes work. Bare
 * operator words (`AND`, `OR`, `NOT`, `NEAR`) are dropped, except a type-ahead
 * prefix: "or" is the start of "order", and the caller quotes it.
 */
export function queryWords(query: string, prefixLastToken = false): string[] {
  const words = query
    .replace(/[^\p{L}\p{N}\p{M}_\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  return words
    .map((word, i) => sanitizeFts5Term(word, prefixLastToken && i === words.length - 1))
    .filter(Boolean);
}

/**
 * Per-term sanitizer for FTS5 MATCH input. Strips characters that
 * FTS5 treats as syntax (`* " ( ) : ^ -`) and discards tokens that
 * are nothing but punctuation or, unless `keepOperator`, that name an
 * FTS5 operator (`AND` / `OR` / `NOT` / `NEAR`). Returns `""` to signal
 * "drop this term"; callers filter empty terms out before joining.
 */
function sanitizeFts5Term(term: string, keepOperator = false): string {
  // Strip FTS5 syntax punctuation. `toFts5Query` already replaces all
  // non-word characters with spaces, so by the time terms reach here
  // they're word-only; this strip stays as defence-in-depth for the other
  // caller (`filterCommonTokens`), which sanitizes terms without that pass.
  const stripped = term.replace(/[*"():^\-]/g, "");
  if (!stripped || keepOperator) return stripped;
  // Bare operator tokens trigger FTS5 errors when surrounded by
  // implicit OR/AND joins. Drop them silently — phrase-quoted
  // queries can still use these words as literals.
  const upper = stripped.toUpperCase();
  if (upper === "AND" || upper === "OR" || upper === "NOT" || upper === "NEAR") {
    return "";
  }
  return stripped;
}

/**
 * How long corpus statistics stay cached. They steer a heuristic, so minutes of
 * staleness are harmless, while recomputing them costs a full `chunks` count
 * and one posting-list decode per query word on every search.
 */
const CORPUS_STATS_TTL_MS = 5 * 60 * 1000;
/** Bound on cached per-term frequencies, so arbitrary query text cannot grow it without limit. */
const CORPUS_STATS_MAX_TERMS = 50_000;

/** Corpus statistics the common-token filter reads. */
export interface CorpusStats {
  /** Chunks in the index. */
  chunkCount(): number;
  /** Chunks containing `term`, an index term (lowercase, as FTS5 stores it). */
  documentFrequency(term: string): number;
}

const corpusStatsByDb = new WeakMap<Db, { version: number; stats: CorpusStats }>();

/** FTS5's corpus statistics for the active index of `version`; cached per connection and version. */
function corpusStats(db: Db, version: number): CorpusStats {
  const cached = corpusStatsByDb.get(db);
  if (cached?.version === version) return cached.stats;
  let count: { at: number; value: number } | undefined;
  const frequencies = new Map<string, { at: number; value: number }>();
  const countChunks = db.prepare<[], { cnt: number }>("SELECT count(*) as cnt FROM chunks");
  const termDocs = db.prepare<[string], { doc: number }>(
    "SELECT doc FROM chunks_fts_vocab WHERE term = ?",
  );
  const stats: CorpusStats = {
    chunkCount() {
      if (count && Date.now() - count.at < CORPUS_STATS_TTL_MS) return count.value;
      count = { at: Date.now(), value: countChunks.get()?.cnt ?? 0 };
      return count.value;
    },
    documentFrequency(term) {
      const hit = frequencies.get(term);
      if (hit && Date.now() - hit.at < CORPUS_STATS_TTL_MS) return hit.value;
      const row = termDocs.get(term);
      if (frequencies.size >= CORPUS_STATS_MAX_TERMS) frequencies.clear();
      frequencies.set(term, { at: Date.now(), value: row?.doc ?? 0 });
      return row?.doc ?? 0;
    },
  };
  corpusStatsByDb.set(db, { version, stats });
  return stats;
}

/**
 * Filter high-frequency tokens from a query to avoid slow BM25 scans.
 * Tokens appearing in more than `threshold` fraction of all chunks are
 * dropped. If ALL tokens are common, returns the original query
 * unchanged (something is better than nothing). Single-token queries
 * are never filtered (nothing to fall back to).
 *
 * Limitation: the fts5vocab table stores Porter-stemmed tokens. This
 * lookup uses the unstemmed query term. For most high-frequency tokens
 * this doesn't matter (common words like "about", "new", "email",
 * "the", "from" are unchanged by Porter stemming), but inflected forms
 * like "recipes" (stemmed to "recip") won't match their vocab entry.
 *
 * `stats` stands in for FTS5's vocabulary; with `prefixLastToken` the last
 * word is a type-ahead prefix and is kept even when it spells an operator.
 *
 * Returns `{ filtered, dropped }` — the filtered query string and
 * the list of dropped tokens (for diagnostics).
 */
export function filterCommonTokens(
  db: Db,
  query: string,
  threshold: number,
  opts: { stats?: CorpusStats; prefixLastToken?: boolean; version?: number } = {},
): { filtered: string; dropped: string[] } {
  if (threshold <= 0 || threshold >= 1) return { filtered: query, dropped: [] };

  const trimmed = query.trim();
  if (!trimmed || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return { filtered: query, dropped: [] };
  }

  const words = trimmed.split(/\s+/);
  const tokens = words
    .map((t, i) => sanitizeFts5Term(t, opts.prefixLastToken && i === words.length - 1))
    .filter(Boolean);
  if (tokens.length <= 1) return { filtered: query, dropped: [] };

  let stats: CorpusStats;
  let totalChunks: number;
  try {
    stats = opts.stats ?? corpusStats(db, opts.version ?? activeLexicalRules(db)?.version ?? 0);
    totalChunks = stats.chunkCount();
  } catch {
    return { filtered: query, dropped: [] };
  }
  if (totalChunks === 0) return { filtered: query, dropped: [] };

  const cutoff = Math.floor(totalChunks * threshold);
  const dropped: string[] = [];
  const kept: string[] = [];

  for (const token of tokens) {
    try {
      if (stats.documentFrequency(token.toLowerCase()) > cutoff) {
        dropped.push(token);
      } else {
        kept.push(token);
      }
    } catch {
      kept.push(token);
    }
  }

  if (kept.length === 0) return { filtered: query, dropped: [] };
  return { filtered: kept.join(" "), dropped };
}

/**
 * The BM25 lane's metadata filter in a form a ranker can apply while it scores,
 * so a filtered query ranks only the chunks it could return. Mirrors
 * `buildMetadataFilter`; a ranker may also ignore it, since the SQL join still
 * filters every row it returns.
 */
export interface LexicalFilter {
  /** Resolve permission for the matching posting head before any BM25 scores are accumulated. */
  authorizeRowids?: (rowids: readonly number[]) => ReadonlySet<number>;
  /** The only chunks that may rank: those of a person filter's documents. */
  rowids?: ReadonlySet<number>;
  sourceIds?: readonly string[];
  excludeSourceIds?: readonly string[];
  documentTypes?: readonly string[];
  /** Inclusive lower bound, compared as SQLite compares TEXT. */
  dateFrom?: string;
  /** Inclusive upper bound, already widened to the end of a bare date. */
  dateTo?: string;
}

/**
 * Ranks the chunks matching a query by BM25 without touching `chunks`. The
 * in-memory lexical index implements this; FTS5 itself is the fallback.
 * Queries reach it already cut by its {@link rules}.
 */
export interface LexicalRanker {
  /** The lexical version the ranker's index was built with. */
  readonly rules: LexicalVersion;
  /**
   * Best-first `{ rowid, score }` pairs (higher score = better), at most `k`.
   * Returns `null` when the ranker cannot serve the query — it needs positions
   * (a quoted phrase, or a word FTS5 reads as a phrase), or it cannot follow
   * the change log just now — and the caller ranks with FTS5 instead. With
   * `wordsOnly` nothing in the query is a phrase: a word that tokenizes into
   * several tokens is scored as those tokens, so the ranker serves it.
   */
  rank(
    db: Db,
    query: string,
    k: number,
    opts?: { prefixLastToken?: boolean; wordsOnly?: boolean; filter?: LexicalFilter },
  ): RankedChunk[] | null;
  /**
   * The ranker's corpus statistics, read without touching FTS5, once it has
   * caught up on the change log as `rank` would. Null when it cannot follow
   * the log just now; the caller then filters and ranks with FTS5.
   */
  stats?(db: Db): CorpusStats | null;
}

export interface RankedChunk {
  rowid: number;
  score: number;
}

/** First rank-first window: generous enough that unfiltered queries rarely widen. */
const RANK_FIRST_MIN_K = 200;
/** Widening factor when filters reject too many of the in-memory ranker's rows. */
const RANK_FIRST_GROWTH = 8;
/**
 * The widest window the in-memory ranker is asked for. Past it, a filter is
 * selective enough that joining every match (the filter-first plan) is cheaper.
 */
const RANK_FIRST_MAX_K = 25_000;

const CHUNK_COLUMNS = `c.rowid, c.document_id, c.source_id, c.document_type,
           c.title, c.source_url, c.source_created_at, c.author, c.tags,
           c.relevance_score`;

/** Which ranker ordered the BM25 candidates. */
export type Bm25Ranker = "memory" | "fts5";

export interface Bm25SearchResult {
  candidates: SearchCandidate[];
  droppedTokens: string[];
  ranker: Bm25Ranker;
  /** The lexical version of the index that ranked; null when none could answer. */
  lexicalVersion: number | null;
}

/**
 * Search using BM25.
 *
 * Ranking happens before any `chunks` row is read: the top K chunk rowids
 * come from the in-memory lexical ranker or, when none is attached or it
 * declines the query, from FTS5's own `bm25()`; only those K rows are then
 * joined to `chunks` for metadata, visibility and filters. Joining every match
 * before sorting costs one random, overflow-chasing, decrypted row read per
 * match — seconds for queries containing common words.
 *
 * When filters reject so many ranked rows that fewer than `limit` survive, the
 * in-memory ranker re-ranks a wider window (it is cheap to ask again), up to
 * {@link RANK_FIRST_MAX_K}; FTS5 scores every match on each call, so after one
 * window it goes straight to the widest. Only past that are all the matches
 * joined before sorting. A person filter's documents restrict the ranking
 * itself, by their chunks' rowids, which the `document_id` index gives alone.
 *
 * Both rankers see the query after the common-token filter, so they rank the
 * same words; with the in-memory ranker attached, the filter reads its corpus
 * statistics from the ranker instead of from FTS5's vocabulary, after the
 * ranker has caught up on the change log, so the filter counts the chunks the
 * ranking scores.
 *
 * @param db Index database (has chunks + chunks_fts tables)
 * @param query Search query text
 * @param filters Optional metadata filters
 * @param limit Maximum results to return
 * @returns Ranked candidates with BM25 scores
 */
export function bm25Search(
  db: Db,
  query: string,
  filters: SearchFilters,
  limit: number,
  opts?: {
    /**
     * When provided, restrict candidates to chunks whose `document_id`
     * is in this list. Used by the person-filter pushdown
     * — `from:jamesbond` resolves to a docId set in the
     * gateway DB, then BM25 only ranks chunks belonging to those docs.
     * Empty array means "no allowed docs" → empty result.
     */
    documentIds?: readonly string[];
    commonTokenThreshold?: number;
    prefixLastToken?: boolean;
    /**
     * The query is prose, not a typed query: the in-memory ranker scores a word
     * that tokenizes into several tokens (`foo_bar`) as those tokens instead of
     * declining it as a phrase. FTS5, when it ranks, still reads it as one.
     */
    wordsOnly?: boolean;
    /** In-memory ranker used in place of FTS5 ranking when it can serve the query. */
    ranker?: LexicalRanker;
    /** Reads ahead of the ranked rows' join on several threads. */
    readers?: RowReaders;
  },
): Bm25SearchResult {
  const docIds = opts?.documentIds;
  if (limit <= 0 || (docIds && docIds.length === 0)) {
    return { candidates: [], droppedTokens: [], ranker: "fts5", lexicalVersion: null };
  }
  const filter = buildMetadataFilter(filters, "c");
  const prefixLastToken = opts?.prefixLastToken;
  const threshold = opts?.commonTokenThreshold ?? 0;

  const scoped = scopeSearchActive(db);
  const ranker = opts?.ranker;
  if (ranker) {
    const stats = threshold > 0 ? ranker.stats?.(db) : undefined;
    // A ranker that cannot follow the change log just now declines; FTS5 ranks.
    if (stats !== null) {
      const { query: cut, droppedTokens } = cutQuery(db, ranker.rules, query, threshold, {
        stats,
        prefixLastToken,
      });
      const rank = (lexicalFilter: LexicalFilter | null) =>
        rankWithRanker(
          db,
          ranker,
          cut,
          filter,
          docIds,
          limit,
          prefixLastToken,
          lexicalFilter,
          opts?.wordsOnly,
          opts?.readers,
        );
      const lexicalFilter = buildLexicalFilter(filters);
      const rows = scoped
        ? rank({
            ...lexicalFilter,
            authorizeRowids: scopedRowidAuthorizer(db, filters, docIds),
          })
        : docIds
          ? // The documents' rowids and the rows read by them come from one snapshot.
            withReadSnapshot(db, () => rank({ ...lexicalFilter, rowids: chunksOf(db, docIds) }))
          : rank(lexicalFilter);
      if (rows) {
        return {
          candidates: rows.map(toCandidate),
          droppedTokens,
          ranker: "memory",
          lexicalVersion: ranker.rules.version,
        };
      }
    }
  }

  // The active version and the index it describes are read in one snapshot.
  return withReadSnapshot(db, (): Bm25SearchResult => {
    const rules = activeLexicalRules(db);
    if (!rules) return { candidates: [], droppedTokens: [], ranker: "fts5", lexicalVersion: null };
    const { query: cut, droppedTokens } = cutQuery(db, rules, query, threshold, {
      prefixLastToken,
    });
    const answer = (candidates: SearchCandidate[]): Bm25SearchResult => ({
      candidates,
      droppedTokens,
      ranker: "fts5",
      lexicalVersion: rules.version,
    });
    const ftsQuery = toFts5Query(cut, prefixLastToken);
    if (!ftsQuery) return answer([]);
    try {
      const rows = scoped
        ? filterFirst(db, ftsQuery, filter, docIds, limit)
        : rankWithFts(db, ftsQuery, filter, docIds, limit, opts?.readers);
      return answer(rows.map(toCandidate));
    } catch (err) {
      // `toFts5Query` should prevent malformed MATCH input, but the
      // phrase-passthrough path (or an unforeseen edge) could still produce
      // `fts5: syntax error`. Degrade to no BM25 results rather than 500 the
      // whole search — vector search still answers.
      if (err instanceof Error && /fts5: syntax error/i.test(err.message)) return answer([]);
      throw err;
    }
  });
}

/**
 * `query` cut by `rules`, then without its common words when `threshold` is
 * set. Statistics come from `opts.stats` (an in-memory ranker's), else from
 * the active FTS5 index, which must then be `rules`' index.
 */
export function cutQuery(
  db: Db,
  rules: LexicalVersion,
  query: string,
  threshold: number,
  opts: { stats?: CorpusStats; prefixLastToken?: boolean } = {},
): { query: string; droppedTokens: string[] } {
  const cut = analyze(rules, query, { prefixLastToken: opts.prefixLastToken });
  if (threshold <= 0) return { query: cut, droppedTokens: [] };
  const result = filterCommonTokens(db, cut, threshold, {
    stats: opts.stats,
    version: rules.version,
    prefixLastToken: opts.prefixLastToken,
  });
  return { query: result.filtered, droppedTokens: result.dropped };
}

/**
 * Run `body` inside a read transaction, so every statement in it sees one
 * snapshot of the database; inside an open transaction it simply runs.
 */
export function withReadSnapshot<T>(db: Db, body: () => T): T {
  if (db.inTransaction) return body();
  db.exec("BEGIN");
  try {
    return body();
  } finally {
    // An error can make SQLite roll back on its own; committing then would
    // replace the original error.
    if (db.inTransaction) db.exec("COMMIT");
  }
}

type ScoredRow = Omit<Bm25Row, "bm25_score"> & { score: number };
type MetadataFilter = { clause: string; params: (string | number)[] };

/**
 * Rank with the in-memory ranker, widening while filters leave fewer than
 * `limit` rows. Null when the ranker declines or fails, so FTS5 ranks instead.
 */
function rankWithRanker(
  db: Db,
  ranker: LexicalRanker,
  query: string,
  filter: MetadataFilter,
  docIds: readonly string[] | undefined,
  limit: number,
  prefixLastToken: boolean | undefined,
  lexicalFilter: LexicalFilter | null,
  wordsOnly?: boolean,
  readers?: RowReaders,
): ScoredRow[] | null {
  for (let k = Math.max(RANK_FIRST_MIN_K, limit * 4); ; k *= RANK_FIRST_GROWTH) {
    const window = Math.min(k, RANK_FIRST_MAX_K);
    let ranked: RankedChunk[] | null;
    try {
      ranked = ranker.rank(db, query, window, {
        prefixLastToken,
        ...(wordsOnly ? { wordsOnly } : {}),
        ...(lexicalFilter ? { filter: lexicalFilter } : {}),
      });
    } catch (err) {
      scopeSearchCheckpoint(db);
      log.warn(
        `in-memory BM25 ranking failed; FTS5 ranks instead: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
    if (!ranked) return null;
    const rows = joinRanked(db, ranked, filter, limit, readers);
    // Enough rows survived, or the ranking was exhaustive (fewer than `window`
    // chunks match at all), so a wider window cannot add anything.
    if (rows.length === limit || ranked.length < window) return rows;
    if (window === RANK_FIRST_MAX_K) {
      // The filter-first plan matches through FTS5, which takes this query only
      // when the active index was cut by the ranker's version; otherwise the
      // caller re-cuts it for FTS5.
      return withReadSnapshot(db, () =>
        activeLexicalRules(db)?.version === ranker.rules.version
          ? filterFirst(db, toFts5Query(query, prefixLastToken), filter, docIds, limit)
          : null,
      );
    }
  }
}

/** The rowids of these documents' chunks, read from the `document_id` index alone. */
const CHUNKS_OF_DOCUMENTS =
  "SELECT rowid FROM chunks WHERE document_id IN (SELECT value FROM json_each(?))";

function chunksOf(db: Db, documentIds: readonly string[]): Set<number> {
  return new Set(
    db.prepare<[string], number>(CHUNKS_OF_DOCUMENTS).pluck().all(JSON.stringify(documentIds)),
  );
}

/**
 * Rank with FTS5, then read the best rows until `limit` pass the filters: from
 * a narrow window first, then from the widest. The unary `+` keeps SQLite from
 * handing the documents' rowids to FTS5 as an index constraint, which would
 * rerun the MATCH once per rowid.
 */
function rankWithFts(
  db: Db,
  ftsQuery: string,
  filter: MetadataFilter,
  docIds: readonly string[] | undefined,
  limit: number,
  readers: RowReaders | undefined,
): ScoredRow[] {
  // bm25() returns negative scores (lower = better match).
  // Weight: content=1.0, title=2.0 (title matches worth 2x).
  const rank = db.prepare<(string | number)[], { rowid: number; s: number }>(
    `SELECT rowid, bm25(chunks_fts, 1.0, 2.0) AS s
       FROM chunks_fts
      WHERE chunks_fts MATCH ?${docIds ? ` AND +rowid IN (${CHUNKS_OF_DOCUMENTS})` : ""}
      ORDER BY s, rowid LIMIT ?`,
  );
  const restriction = docIds ? [JSON.stringify(docIds)] : [];
  for (const k of [Math.max(RANK_FIRST_MIN_K, limit * 4), RANK_FIRST_MAX_K]) {
    const window = Math.min(k, RANK_FIRST_MAX_K);
    const ranked = rank
      .all(ftsQuery, ...restriction, window)
      .map((r) => ({ rowid: r.rowid, score: -r.s }));
    const rows = joinRanked(db, ranked, filter, limit, readers);
    if (rows.length === limit || ranked.length < window) return rows;
  }
  return filterFirst(db, ftsQuery, filter, docIds, limit);
}

/**
 * The ranked rowids as candidates — visible chunks that pass `filters`, best
 * first, ranked from 1, at most `limit`. For lanes that rank chunk rowids
 * themselves and need the same metadata join the BM25 lane uses.
 */
export function joinRankedCandidates(
  db: Db,
  ranked: readonly RankedChunk[],
  filters: SearchFilters,
  limit: number,
  readers?: RowReaders,
): SearchCandidate[] {
  return joinRanked(db, ranked, buildMetadataFilter(filters, "c"), limit, readers).map(toCandidate);
}

/** Ranked rows read first: more than most searches keep, so one read is usually enough. */
const JOIN_BATCH = 64;

/**
 * The ranked rowids' `chunks` rows that are visible and pass `filter`, best
 * first, at most `limit`. Rows are read in rank order, in batches that double,
 * so most of those ranked after the last one kept are not read, and a filter
 * that rejects nearly every row costs few statements.
 */
function joinRanked(
  db: Db,
  ranked: readonly RankedChunk[],
  filter: MetadataFilter,
  limit: number,
  readers?: RowReaders,
): ScoredRow[] {
  if (ranked.length === 0) return [];
  return withDocIdRestriction(db, "c.document_id", undefined, ({ clause, params }) => {
    const read = db.prepare<(string | number)[], Omit<Bm25Row, "bm25_score">>(
      `SELECT ${CHUNK_COLUMNS}
         FROM chunks c
         WHERE c.rowid IN (SELECT value FROM json_each(?))
           AND ${visibleChunkClause("c")}
           AND ${filter.clause}${clause}`,
    );
    const rows: ScoredRow[] = [];
    let size = Math.max(limit, JOIN_BATCH);
    for (let from = 0; from < ranked.length;) {
      const batch = ranked.slice(from, from + size);
      from += size;
      size *= 2;
      const rowids = batch.map((r) => r.rowid);
      readers?.warm(db, rowids);
      const byRowid = new Map(
        read
          .all(JSON.stringify(rowids), ...filter.params, ...params)
          .map((row) => [row.rowid, row]),
      );
      for (const r of batch) {
        const row = byRowid.get(r.rowid);
        if (row) rows.push({ ...row, score: r.score });
        if (rows.length === limit) return rows;
      }
    }
    return rows;
  });
}

/**
 * Filter-first plan: every match is joined to `chunks` before sorting. Right
 * when the filter (or a person-filter document set) admits few chunks.
 */
function filterFirst(
  db: Db,
  ftsQuery: string,
  filter: MetadataFilter,
  docIds: readonly string[] | undefined,
  limit: number,
): ScoredRow[] {
  // The `docIds` set is unbounded; a large set is staged into a temp table so
  // it never overflows SQLite's bound-variable limit.
  return withDocIdRestriction<ScoredRow[]>(
    db,
    "c.document_id",
    docIds,
    ({ clause: docIdClause, params: docIdParams }) =>
      db
        .prepare<(string | number)[], Bm25Row>(
          `SELECT ${CHUNK_COLUMNS},
                  bm25(chunks_fts, 1.0, 2.0) as bm25_score
           ${
             scopeSearchActive(db)
               ? "FROM chunks c CROSS JOIN chunks_fts ON chunks_fts.rowid = c.rowid"
               : "FROM chunks_fts JOIN chunks c ON chunks_fts.rowid = c.rowid"
           }
           WHERE chunks_fts MATCH ?
             AND ${visibleChunkClause("c")}
             AND ${filter.clause}${docIdClause}
           ORDER BY bm25_score
           LIMIT ?`,
        )
        .all(ftsQuery, ...filter.params, ...docIdParams, limit)
        .map(({ bm25_score, ...row }) => ({ ...row, score: -bm25_score })),
  );
}

function toCandidate(row: ScoredRow, i: number): SearchCandidate {
  return {
    documentId: row.document_id,
    chunkRowid: row.rowid,
    sourceId: row.source_id,
    documentType: row.document_type ?? "unknown",
    title: row.title,
    sourceUrl: row.source_url,
    sourceCreatedAt: row.source_created_at,
    author: row.author,
    tags: row.tags,
    chunkText: "",
    score: row.score,
    rank: i + 1,
    relevanceScore: row.relevance_score,
  };
}
