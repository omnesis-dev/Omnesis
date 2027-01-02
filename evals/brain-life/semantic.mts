// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Offline timeline diagnostic, separate from the gateway's chunk/ANN pipeline.
 * Exact cosine on bounded texts competes with the unchanged replay FTS lane.
 * A sampled run keeps all stories but fewer background competitors on the
 * semantic side. Compare like-for-like pool hashes and cache coverage only.
 * A cache entry is a representation of one text, never evidence of visibility.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { resolveEmbedderEncoding } from "@omnesis/gateway/src/indexer/embedder-prefixes.js";
import { MODEL } from "./gateway.mjs";
import { inventory, type Entry } from "./history.js";
import { lexical, originalRef, type OriginalHit } from "./recall.mjs";
import { streamDocuments } from "./stream/index.js";
import { callerOwns, modeLacks } from "./private-stat.mjs";
import type { SearchPort, SearchPortResult } from "@omnesis/agent";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const encoding = resolveEmbedderEncoding({ modelId: MODEL });
const dimension = 1024; // scripts/test-embedder.sh pins the 0.6B Qwen3 model.
const policy = {
  model: MODEL,
  encoding,
  dimension,
  documentChars: 384,
  queryChars: 640,
  version: 1,
};
const namespace = hash(JSON.stringify(policy));
const prefix = (kind: Kind) => (encoding.kind === "text-prefix" ? encoding[kind] : "");
type Kind = "document" | "query";
type Document = Pick<Entry, "id" | "title" | "body" | "channel">;
type Input = { key: string; text: string; bytes: number; chars: number };

// Blank snippets are less useful than a native row. Prefer its message text
// to serialized transport fields, leaving both the FTS and reader rows intact.
function passage(row: Document) {
  const body = row.body;
  if (!body.startsWith("{")) return body;
  try {
    const value = JSON.parse(body) as Record<string, unknown>;
    const lines: unknown[] = [value.chatTitle, value.body, value.transcript];
    for (const items of [value.messages, value.voicemails])
      if (Array.isArray(items)) for (const item of items) lines.push(item?.text, item?.transcript);
    return lines.filter((s) => typeof s === "string" && s.trim()).join("\n") || body;
  } catch {
    return body;
  }
}
function input(kind: Kind, raw: string): Input {
  const cap = kind === "document" ? policy.documentChars : policy.queryChars;
  const text = prefix(kind) + Array.from(raw.trim()).slice(0, cap).join("");
  return {
    key: hash(kind + "\n" + text),
    text,
    bytes: Buffer.byteLength(text),
    chars: Array.from(text).length,
  };
}
const documentInput = (row: Document) =>
  input("document", Array.from(row.title).slice(0, 96).join("") + "\n" + passage(row));

// Strictly ignore answer keys, reference spans, returned documents and ranks.
// Locations may contain duplicate plans or repeated lookups. Deduplicate by
// encoded text only at the cache boundary, not in the usage accounting.
const request = z.string().trim().min(1).max(4096);
const requests = z.array(request);
const run = z.object({
  packets: z.array(
    z.object({
      probe: z.object({ question: request }),
      lookups: requests,
    }),
  ),
});
export function searchRequests(value: unknown): string[] {
  if (value && typeof value === "object" && "packets" in value)
    return run.parse(value).packets.flatMap((p) => [p.probe.question, ...p.lookups]);
  return Object.values(z.record(z.string(), requests).parse(value)).flat();
}

// Draw in rounds across channels, then by stable hash within each channel.
// Every sample is a prefix of the next so a quick run warms a larger one.
// This selection has no access to questions, support IDs or survival dates.
export function semanticDocuments(documentLimit?: number, extension: Document[] = []): Document[] {
  const docs: Document[] = [...streamDocuments, ...extension];
  if (
    documentLimit !== undefined &&
    (!Number.isSafeInteger(documentLimit) || documentLimit < docs.length)
  )
    throw Error("Document sample must retain at least " + docs.length + " records");
  if (documentLimit === docs.length) return docs;
  const channels = new Map<string, { rank: string; row: Document }[]>();
  for (const row of inventory()) {
    if (!/^\d{4}-\d{2}-\d{2}/u.test(row.at) || !Number.isFinite(Date.parse(row.at))) continue;
    if (!channels.has(row.channel)) channels.set(row.channel, []);
    channels.get(row.channel)!.push({ rank: hash(row.id), row });
  }
  const groups = [...channels.keys()]
    .sort()
    .map((key) => channels.get(key)!.sort((a, b) => compare(a.rank, b.rank)));
  const total = docs.length + groups.reduce((n, g) => n + g.length, 0);
  const count = documentLimit ?? total;
  if (count > total) throw Error("Document sample exceeds " + total + " records");
  for (let i = 0; docs.length < count; i++)
    for (const group of groups) {
      if (group[i] && docs.length < count) docs.push(group[i].row);
    }
  return docs;
}

function cache(root: string, write: boolean) {
  if (!isAbsolute(root)) throw Error("Expected an absolute private scratch directory");
  if (write) mkdirSync(root, { recursive: true, mode: 0o700 });
  const check = (path: string, directory: boolean) => {
    const info = lstatSync(path);
    if (
      !(directory ? info.isDirectory() : info.isFile()) ||
      !modeLacks(info, 0o077) ||
      !callerOwns(info)
    )
      throw Error("Expected private cache owned by this user");
  };
  check(root, true);
  const path = join(root, "embeddings-" + namespace + ".sqlite");
  if (write && !existsSync(path)) closeSync(openSync(path, "wx", 0o600));
  check(path, false);
  const db = new Database(path, { readonly: !write, fileMustExist: true });
  try {
    if (write)
      db.exec(`CREATE TABLE IF NOT EXISTS vectors(
      key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('document','query')),
      vector BLOB NOT NULL CHECK(length(vector)=${dimension * 4})) WITHOUT ROWID`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
function norm(values: readonly number[] | Float32Array) {
  if (values.length !== dimension) throw Error("Unexpected embedding dimensions");
  let sum = 0;
  for (const n of values) {
    if (!Number.isFinite(n)) throw Error("Invalid embedding");
    sum += n * n;
  }
  if (!Number.isFinite(sum) || sum <= 0) throw Error("Empty or invalid embedding");
  return Math.sqrt(sum);
}
function normalized(values: readonly number[]) {
  const length = norm(values);
  return Float32Array.from(values, (n) => n / length);
}
function decode(blob: Buffer) {
  if (!Buffer.isBuffer(blob) || blob.length !== dimension * 4) throw Error("Invalid cached vector");
  const vector = new Float32Array(dimension);
  new Uint8Array(vector.buffer).set(blob);
  if (Math.abs(norm(vector) - 1) > 0.0001) throw Error("Unnormalized cached vector");
  return vector;
}

/** Read-only exact vector views for experiments which need pair scores,
 * e.g. to contrast two different suggested uses of a single source. A
 * missing vector is a failed experiment, never a lexical fallback. */
export function readSemanticVectors(root: string, documents: Document[], queries: string[]) {
  const db = cache(root, false);
  try {
    const lookup = db.prepare<[string], { vector: Buffer }>(
      "SELECT vector FROM vectors WHERE key=?",
    );
    const vectors = new Map<string, Float32Array>();
    const h = createHash("sha256");
    const get = (row: Input) => {
      let vector = vectors.get(row.key);
      if (!vector) {
        const record = lookup.get(row.key);
        if (!record) throw Error("Missing semantic input");
        vector = decode(record.vector);
        vectors.set(row.key, vector);
        h.update(row.key).update(record.vector);
      }
      return vector;
    };
    const docs = new Map(documents.map((row) => [row.id, get(documentInput(row))] as const));
    if (docs.size !== documents.length) throw Error("Conflicting semantic inputs");
    const requests = new Map(queries.map((q) => [q, get(input("query", q))] as const));
    return { docs, requests, stamp: h.digest("hex") };
  } finally {
    db.close();
  }
}

type Encode = (texts: string[]) => Promise<number[][]>;
type Progress = (kind: Kind, complete: number, total: number) => void;
const batchMax = 16;
const batchBytes = 7500; // Reserve space in the pinned 8192-token micro-batch even for non-ASCII input.
const usage = () => ({
  rows: 0,
  unique: 0,
  hits: 0,
  embedded: 0,
  batches: 0,
  chars: 0,
  bytes: 0,
  embeddedChars: 0,
  embeddedBytes: 0,
  elapsedMs: 0,
});

/** The sole network capability belongs to the manual CLI. Inputs here are
 * encoded for the pinned model. Only keys and normalized vectors reach disk.
 * Commit one validated batch at a time so interrupted work can be resumed. */
export async function prepareSemanticCache(
  root: string,
  documents: Document[],
  queries: string[],
  encode: Encode,
  progress?: Progress,
) {
  const started = performance.now();
  const db = cache(root, true);
  const counters = { query: usage(), document: usage() };
  try {
    const lookup = db.prepare<[string], { vector: Buffer }>(
      "SELECT vector FROM vectors WHERE key=?",
    );
    const put = db.prepare("INSERT OR IGNORE INTO vectors(key,kind,vector) VALUES(?,?,?)");
    const commit = db.transaction((kind: Kind, rows: Input[], vectors: Float32Array[]) => {
      for (const [i, row] of rows.entries()) put.run(row.key, kind, Buffer.from(vectors[i].buffer));
    });
    for (const kind of ["query", "document"] as const) {
      const start = performance.now();
      const counter = counters[kind];
      const inputs =
        kind === "query" ? queries.map((q) => input("query", q)) : documents.map(documentInput);
      counter.rows = inputs.length;
      const unique = new Map<string, Input>();
      for (const row of inputs) {
        counter.chars += row.chars;
        counter.bytes += row.bytes;
        unique.set(row.key, row);
      }
      counter.unique = unique.size;
      const pending: Input[] = [];
      for (const item of unique.values()) {
        const cached = lookup.get(item.key);
        if (cached) {
          decode(cached.vector);
          counter.hits++;
        } else pending.push(item);
      }
      progress?.(kind, counter.hits, unique.size);
      for (let i = 0; i < pending.length;) {
        let bytes = 0;
        const batch: Input[] = [];
        while (
          i < pending.length &&
          batch.length < batchMax &&
          bytes + pending[i].bytes <= batchBytes
        ) {
          bytes += pending[i].bytes;
          batch.push(pending[i++]);
        }
        if (!batch.length) throw Error("Input exceeds CPU batch budget");
        const raw = await encode(batch.map((item) => item.text));
        if (raw.length !== batch.length) throw Error("Unexpected embedding response count");
        commit(kind, batch, raw.map(normalized));
        counter.batches++;
        counter.embedded += batch.length;
        counter.embeddedBytes += bytes;
        counter.embeddedChars += batch.reduce((n, row) => n + row.chars, 0);
        progress?.(kind, counter.hits + counter.embedded, unique.size);
      }
      counter.elapsedMs = performance.now() - start;
    }
    return { policy, batchMax, batchBytes, ...counters, elapsedMs: performance.now() - started };
  } finally {
    db.close();
  }
}

interface CachedDocument {
  version: string;
  title: string;
  vector?: Float32Array;
}
const rankOffset = 10;
const vote = (index: number) => 1 / (rankOffset + index + 1);
function cosine(a: Float32Array, b: Float32Array) {
  // Unit vectors are checked once when the cache is opened.
  let dot = 0;
  for (let i = 0; i < dimension; i++) dot += a[i] * b[i];
  return dot;
}
type Ref = SearchPortResult["results"][number];

/** Load once, without a network client or an open cache handle during replay.
 * Tests can supply a tiny invented pool and scripted vectors via this seam. */
export function cachedSemanticPort(
  db: Database.Database,
  root: string,
  docs: Document[],
  start = performance.now(),
) {
  if (!db.memory || db.name !== ":memory:") throw Error("Expected in-memory fictional timeline");
  const vectors = cache(root, false);
  const documents = new Map<string, CachedDocument>();
  const queries = new Map<string, Float32Array>();
  const stamp = createHash("sha256");
  const coverage = createHash("sha256");
  const channels = new Map<string, number>();
  let cached = 0;
  try {
    const lookup = vectors.prepare<[string], { vector: Buffer }>(
      "SELECT vector FROM vectors WHERE key=?",
    );
    const byKey = new Map<string, Float32Array>();
    for (const doc of docs) {
      if (documents.has(doc.id)) throw Error("Duplicate document in semantic pool");
      const key = documentInput(doc).key;
      const version = hash(doc.body);
      let vector = byKey.get(key);
      if (!vector) {
        const row = lookup.get(key);
        if (row) {
          vector = decode(row.vector);
          byKey.set(key, vector);
        }
      }
      stamp.update(JSON.stringify([doc.id, doc.channel, version, key]));
      channels.set(doc.channel, (channels.get(doc.channel) ?? 0) + 1);
      if (vector) {
        cached++;
        coverage.update(key).update(vector);
      }
      documents.set(doc.id, { version, title: doc.title, vector });
    }
    const select = vectors.prepare<[], { key: string; vector: Buffer }>(
      "SELECT key,vector FROM vectors WHERE kind='query'",
    );
    for (const row of select.iterate()) queries.set(row.key, decode(row.vector));
  } finally {
    vectors.close();
  }
  const pool = {
    sha256: stamp.digest("hex"),
    vectorsSha256: coverage.digest("hex"),
    channels: Object.fromEntries(channels),
    documents: documents.size,
    cached,
    missing: documents.size - cached,
    cachedQueries: queries.size,
    loadMs: performance.now() - start,
  };
  const fullText = lexical(db);
  const live = db.prepare<[], { id: string; title: string; version: string }>(
    "SELECT id,title,content_hash AS version FROM documents",
  );
  const excerpt = db.prepare<[string], OriginalHit>(
    "SELECT id,title,substr(content,1,384) AS snippet,source_created_at created FROM documents WHERE id=?",
  );
  // This connection owns a private in-memory replay. Multiple searches at
  // one cutoff can share the live set, and every write changes total_changes().
  // A rollback need not change it: never snapshot or serve a pending transaction.
  const changes = db.prepare<[], { revision: number }>("SELECT total_changes() AS revision");
  const revision = () => {
    if (db.inTransaction) throw Error("Search requires a committed timeline");
    return changes.get()!.revision;
  };
  function membership(revision: number) {
    const rows: { id: string; vector: Float32Array }[] = [];
    let visible = 0,
      outsideSample = 0,
      stale = 0,
      cacheMiss = 0;
    for (const row of live.iterate()) {
      visible++;
      const item = documents.get(row.id);
      if (!item) outsideSample++;
      else if (item.version !== row.version || item.title !== row.title) stale++;
      else if (!item.vector) cacheMiss++;
      else rows.push({ id: row.id, vector: item.vector });
    }
    return { revision, visible, outsideSample, stale, cacheMiss, rows };
  }
  let current: ReturnType<typeof membership> | undefined;
  const asked = new Set<string>();
  const queryMisses = new Set<string>();
  const fallback = { queryMissing: 0, noVectors: 0, noPositiveCosine: 0 };
  // Counts below are per (search, live document), never totals inferred
  // from the precomputed pool. 'outsideSample' still gets full FTS access.
  const livePairs = {
    visible: 0,
    outsideSample: 0,
    stale: 0,
    cacheMiss: 0,
    available: 0,
    compared: 0,
  };
  const counts = {
    searches: 0,
    membershipScans: 0,
    hybrid: 0,
    queryHits: 0,
    queryMisses: 0,
    keywordResults: 0,
    results: 0,
    semanticOnly: 0,
    searchMs: 0,
  };
  const port: SearchPort = {
    async search(request, signal) {
      const started = performance.now();
      signal?.throwIfAborted();
      const limit = request.limit ?? 16;
      if (request.filters || !Number.isInteger(limit) || limit < 1 || limit > 100)
        throw Error("Expected a bounded unfiltered timeline search");
      const stamp = revision();
      if (current?.revision !== stamp) {
        current = membership(stamp);
        counts.membershipScans++;
      }
      const liveSet = current;
      const key = input("query", request.query).key;
      const query = queries.get(key);
      const scores: { id: string; score: number }[] = [];
      if (query)
        for (const item of liveSet.rows) {
          const score = cosine(item.vector, query);
          if (score > 0) scores.push({ id: item.id, score });
        }
      const base = await fullText.search(request, signal);
      signal?.throwIfAborted();
      if (revision() !== stamp) throw Error("Timeline changed during search");
      asked.add(key);
      counts.searches++;
      const available = liveSet.rows.length;
      livePairs.visible += liveSet.visible;
      livePairs.outsideSample += liveSet.outsideSample;
      livePairs.stale += liveSet.stale;
      livePairs.cacheMiss += liveSet.cacheMiss;
      livePairs.available += available;
      if (query) {
        counts.queryHits++;
        livePairs.compared += available;
      } else {
        counts.queryMisses++;
        queryMisses.add(key);
      }
      counts.keywordResults += base.results.length;
      let results = base.results;
      if (!query) fallback.queryMissing++;
      else if (!available) fallback.noVectors++;
      else if (!scores.length) fallback.noPositiveCosine++;
      else {
        counts.hybrid++;
        // Equal-weight reciprocal rank fusion of two equally deep lists.
        // Prefer lexical hits on a tie, then choose a stable document id.
        const ranked = new Map<string, { ref: Ref; score: number; keyword: number }>();
        base.results.forEach((ref, i) =>
          ranked.set(ref.documentId, { ref, score: vote(i), keyword: i }),
        );
        scores
          .sort((a, b) => b.score - a.score || compare(a.id, b.id))
          .slice(0, limit)
          .forEach(({ id }, i) => {
            const prior = ranked.get(id);
            if (prior) {
              prior.score += vote(i);
              return;
            }
            const visible = excerpt.get(id);
            if (!visible) throw Error("Timeline changed during search");
            ranked.set(id, {
              ref: originalRef(visible),
              score: vote(i),
              keyword: Infinity,
            });
          });
        const selected = [...ranked.values()]
          .sort(
            (a, b) =>
              b.score - a.score ||
              a.keyword - b.keyword ||
              compare(a.ref.documentId, b.ref.documentId),
          )
          .slice(0, limit);
        counts.semanticOnly += selected.filter((item) => item.keyword === Infinity).length;
        results = selected.map((item) => item.ref);
      }
      const durationMs = performance.now() - started;
      // Sum of per-request latencies. Concurrent subject lookups overlap.
      counts.searchMs += durationMs;
      counts.results += results.length;
      return { ...base, results, durationMs };
    },
  };
  const stats = () => ({
    policy,
    rankOffset,
    pool,
    ...counts,
    uniqueQueries: asked.size,
    uniqueQueryMisses: queryMisses.size,
    fallback: { ...fallback },
    livePairs: { ...livePairs },
  });
  return { port, stats };
}

export type SemanticStats = ReturnType<ReturnType<typeof cachedSemanticPort>["stats"]>;
export function semantic(
  db: Database.Database,
  cacheRoot: string,
  documentLimit?: number,
  extension: Document[] = [],
) {
  const start = performance.now();
  return cachedSemanticPort(db, cacheRoot, semanticDocuments(documentLimit, extension), start);
}
