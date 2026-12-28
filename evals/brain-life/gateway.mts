// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual synthetic evaluation only. Both arms see the same immutable pool.
 * Ingest through the gateway. Read the finished index with its production
 * SearchPipeline because POST /search intentionally strips the agent's
 * literal flag and would reinterpret some of the questions as filters. */
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withoutCutInstantAtEnd, type SearchPort, type SearchPortResult } from "@omnesis/agent";
import type { SyntheticE2EHarness } from "../../packages/collector/src/e2e/synth-harness.js";
import type { SearchPipeline } from "@omnesis/gateway/src/search/pipeline.js";
import type { Database } from "better-sqlite3";

export const SOURCE = "synthetic:brain-life";
export const MODEL = "Qwen/Qwen3-Embedding-0.6B";
const REFERENCE = "2026-10-03T11:00:00.000Z";
const POOL_SIZE = 3000;
const progress = (message: string) => process.stderr.write(`[brain-life] ${message}\n`);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const documentUrl = (id: string) => "brain-life://row/" + hash(id);

type Mode = "gateway" | "hybrid";
type Row = { id: string; title: string; content: string; created: string; updated: string };
interface Stats {
  totalIndexed?: number;
  totalIndexErrors?: number;
  totalDegraded?: number;
  semanticSearch?: { state: string };
}

// Keep all narrative records, every channel with 50 or fewer records and
// the native universe's individually numbered cases. sb-bg-* and sb-extra-*
// denote repeating templates. Draw the remainder by stable row-key hash,
// independently of the queries and evidence. Quarter-hour wearable readings
// belong to the aggregate controls and never enter the document sample.
export function selectPool(db: Database) {
  if (!db.memory || db.name !== ":memory:") throw Error("Expected an in-memory fictional replay");
  const { last } = db.prepare<[], { last: string }>("SELECT max(date) last FROM days").get()!;
  if (last !== "2026-10-02") throw Error("Unexpected fictional calendar");
  const story: Row[] = [];
  const sample: Array<{ rank: string; row: Row }> = [];
  const candidates = db
    .prepare<[], Row & { channel: string; nativeId: string | number | null }>(
      `SELECT id,title,content,source_id AS channel,source_created_at AS created,source_updated_at AS updated,
           CASE WHEN json_valid(content) THEN coalesce(json_extract(content, '$.externalId'),
                json_extract(content, '$.id'), json_extract(content, '$.uid')) END AS nativeId
         FROM documents WHERE source_id!='wearable' ORDER BY id`,
    )
    .all();
  const counts = new Map<string, number>();
  for (const { channel } of candidates) counts.set(channel, (counts.get(channel) ?? 0) + 1);
  for (const row of candidates) {
    if (
      (counts.get(row.channel) ?? 0) <= 50 ||
      /^[a-f0-9]{12}$/.test(row.id) ||
      /^sb-(?!bg-|extra-)/.test(String(row.nativeId))
    )
      story.push(row);
    else sample.push({ rank: hash(row.id), row });
  }
  if (!story.length || story.length > POOL_SIZE || story.length + sample.length < POOL_SIZE)
    throw Error("Unexpected fictional pool");
  sample.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  const rows = story.concat(sample.slice(0, POOL_SIZE - story.length).map((d) => d.row));
  const stamp = hash(JSON.stringify(rows));
  progress(`pool=${rows.length} retained=${story.length} sha256=${stamp}`);
  return rows;
}

export async function localEmbedder() {
  const port = process.env.OMNESIS_TEST_EMBEDDER_PORT;
  if (
    !port ||
    !/^\d{4,5}$/.test(port) ||
    (port !== "8001" && Number(port) < 17601) ||
    Number(port) > 65535
  )
    throw Error("Set OMNESIS_TEST_EMBEDDER_PORT to the isolated scripts/test-embedder.sh port");
  const baseUrl = "http://127.0.0.1:" + port;
  const res = await fetch(baseUrl + "/v1/models", {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!res.ok) throw Error("Local test embedder is unavailable");
  const { data } = (await res.json()) as { data?: Array<{ id: string }> };
  if (!Array.isArray(data) || !data.some((m) => m.id === MODEL))
    throw Error("Pinned test embedder model is unavailable");
  return baseUrl;
}

// The harness reads its environment at import and changes the worker's TLS
// policy when constructed. This adapter runs in one standalone CLI process
// and restores the previous settings even on a failed boot or teardown.
export function isolate() {
  const managed = (k: string) =>
    (k.startsWith("OMNESIS_") &&
      k !== "OMNESIS_CHECK_PRIORITY" &&
      !k.startsWith("OMNESIS_TEST_SCHEDULER")) ||
    k === "NODE_TLS_REJECT_UNAUTHORIZED";
  const saved = Object.entries(process.env).filter(([k]) => managed(k));
  const clear = () => {
    for (const k of Object.keys(process.env)) if (managed(k)) delete process.env[k];
  };
  clear();
  Object.assign(process.env, {
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    OMNESIS_LOG_LEVEL: "warn",
    OMNESIS_SYNTHETIC: "1",
    OMNESIS_SYNTH_UNIVERSE: "e2e-minimal",
    OMNESIS_SYNTH_PRE_DISCOVERED: "1",
    OMNESIS_SYNTH_AUTH_DELAY_MS: "50",
  });
  return () => {
    clear();
    Object.assign(process.env, Object.fromEntries(saved));
  };
}

let active = false;
export async function withGateway<T>(
  db: Database,
  mode: Mode,
  run: (port: SearchPort) => Promise<T>,
): Promise<T> {
  if (active || (mode !== "gateway" && mode !== "hybrid"))
    throw Error("Invalid or concurrent gateway evaluation");
  active = true;
  try {
    const rows = selectPool(db);
    const baseUrl = mode === "hybrid" ? await localEmbedder() : undefined;
    const restore = isolate();
    try {
      return await runGateway(rows, baseUrl, run);
    } finally {
      restore();
    }
  } finally {
    active = false;
  }
}

async function runGateway<T>(
  rows: Row[],
  baseUrl: string | undefined,
  run: (port: SearchPort) => Promise<T>,
): Promise<T> {
  const tls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  const { SyntheticE2EHarness } = await import("../../packages/collector/src/e2e/synth-harness.js");
  const h = new SyntheticE2EHarness({
    gatewayMode: "stable",
    universe: "e2e-minimal",
    extraGatewayConfig: { search: { embedderPrefixes: { enabled: true } } },
    ...(baseUrl
      ? {
          extraInference: {
            backends: { localembed: { type: "http", url: baseUrl } },
            assignments: { embedder: `localembed/${MODEL}` },
            allowRemoteInference: false,
          },
        }
      : {}),
  });
  try {
    progress(`starting isolated ${baseUrl ? "hybrid" : "lexical"} gateway`);
    await h.start();
    if ((await h.stopSyncLoopsAndDrain()).timedOut) throw Error("Collectors did not drain");
    const byUrl = await pushRows(h, rows);
    // CPU-only embedding can make steady progress for more than an hour.
    // Distinguish a stalled index from a slow one, while bounding both.
    const limit = AbortSignal.timeout((baseUrl ? 120 : 10) * 60_000);
    let next = 0;
    let lastProgress = performance.now();
    let highWater = 0;
    for (;;) {
      const stats = await h.gatewayJson<Stats>("/index/stats", {
        signal: AbortSignal.any([limit, AbortSignal.timeout(15000)]),
      });
      if (stats.totalIndexErrors || stats.totalDegraded)
        throw Error("Incomplete or degraded indexing");
      const n = stats.totalIndexed ?? 0;
      if (n > highWater) {
        highWater = n;
        lastProgress = performance.now();
      } else if (performance.now() - lastProgress > 10 * 60_000)
        throw Error(`Index stalled at ${highWater}/${rows.length}`);
      if (n > rows.length) throw Error("Unexpected documents in the isolated index");
      if (n === rows.length && (!baseUrl || stats.semanticSearch?.state === "ready")) break;
      if (Date.now() >= next) {
        progress(`indexed ${n}/${rows.length}`);
        next = Date.now() + 15000;
      }
      await delay(1000, undefined, { signal: limit });
    }
    if (tls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = tls;
    return await fromIndex(h.indexDbPath, byUrl, baseUrl, run);
  } finally {
    await h.destroy();
  }
}

/** Both synthetic indexes must use the same literal query, source scope,
 * cancellation and hit projection. Only the clock and id mapping differ. */
export function literalReader(
  pipeline: SearchPipeline,
  options: {
    closed: AbortSignal;
    referenceTime: () => string;
    resolveId: (id: string) => string | undefined;
    requireVectors?: boolean;
    requireMemory?: boolean;
  },
): SearchPort["search"] {
  return async ({ query, limit = 16, timeZone, filters, originalsOnly }, signal) => {
    const stop = AbortSignal.any([
      options.closed,
      AbortSignal.timeout(60_000),
      ...(signal ? [signal] : []),
    ]);
    stop.throwIfAborted();
    if (filters) throw Error("This benchmark supports unfiltered questions only");
    const response = await pipeline.search(
      {
        text: query,
        literal: true,
        limit,
        timeZone: timeZone ?? "Europe/London",
        temporal: { referenceTime: options.referenceTime() },
      },
      originalsOnly ? { sourceIds: [SOURCE] } : undefined,
      { signal: stop, agentContext: !originalsOnly },
    );
    stop.throwIfAborted();
    if (response.stages?.bm25?.status !== "ran") throw Error("Keyword lane did not run");
    if (options.requireMemory && response.stages.bm25.engine !== "memory")
      throw Error("Expected the in-memory keyword ranker");
    if (
      options.requireVectors &&
      (response.stages?.vector?.status !== "ran" || !response.stages.vector.candidates)
    )
      throw Error("Vector lane did not supply candidates");

    return {
      query,
      durationMs: response.timing.totalMs,
      results: response.results.map((row) => {
        const documentId = options.resolveId(row.documentId);
        if (!documentId) throw Error("Unmapped hit outside the fictional pool");
        return {
          documentId,
          sourceId: row.sourceId,
          sourceType: "synthetic",
          documentType: row.documentType,
          title: row.title,
          ...(row.sourceCreatedAt && Number.isFinite(Date.parse(row.sourceCreatedAt))
            ? { ts: Date.parse(row.sourceCreatedAt) }
            : {}),
          snippet: withoutCutInstantAtEnd(row.chunkText),
        };
      }),
    };
  };
}

async function fromIndex<T>(
  path: string,
  byUrl: ReadonlyMap<string, string>,
  baseUrl: string | undefined,
  run: (port: SearchPort) => Promise<T>,
): Promise<T> {
  const { openIndexDb } = await import("../../packages/gateway/src/indexer/db.js");
  const { UsearchReadRegistry, resolveActiveUsearchTarget } =
    await import("../../packages/gateway/src/indexer/usearch-read-registry.js");
  const { HttpEmbedder } = await import("../../packages/gateway/src/indexer/http-embedder.js");
  const { resolveEmbedderEncoding } =
    await import("../../packages/gateway/src/indexer/embedder-prefixes.js");
  const { LexicalIndex } = await import("../../packages/gateway/src/search/lexical-index.js");
  const { SearchPipeline } = await import("../../packages/gateway/src/search/pipeline.js");
  const indexDb = openIndexDb(path, { readonly: true });
  const pending = new Set<Promise<SearchPortResult>>();
  const close = new AbortController();
  let graph: InstanceType<typeof UsearchReadRegistry> | undefined;
  let embedder: InstanceType<typeof HttpEmbedder> | undefined;
  try {
    if (baseUrl) {
      // The gateway publishes the vector sidecar separately from its SQLite
      // commits. Keep the read transaction open only after both have caught
      // up so a last-generation flip stays visible while polling.
      graph = new UsearchReadRegistry(indexDb, dirname(path));
      const coverage = indexDb.prepare<[], { chunks: number; embedded: number }>(
        "SELECT count(*) chunks, count(embedding) embedded FROM chunks",
      );
      const deadline = AbortSignal.timeout(5 * 60_000);
      let next = 0;
      for (;;) {
        const { chunks, embedded } = coverage.get()!;
        graph.maybeRefresh();
        if (embedded === chunks && graph.size() === chunks && chunks > 0) break;
        if (Date.now() >= next) {
          progress(`vectors ${graph.size()}/${chunks}, embedded ${embedded}`);
          next = Date.now() + 15000;
        }
        await delay(1000, undefined, { signal: deadline });
      }
    }
    indexDb.exec("BEGIN");
    const ids = new Map<string, string>();
    const chunks = indexDb
      .prepare<[], { id: string; url: string; source: string; embedded: number }>(
        "SELECT document_id id, source_url url, source_id source, embedding IS NOT NULL embedded FROM chunks",
      )
      .all();
    for (const row of chunks) {
      const id = byUrl.get(row.url);
      if (!id || row.source !== SOURCE || (baseUrl && !row.embedded))
        throw Error("Unexpected source or missing vector in the synthetic index");
      ids.set(row.id, id);
    }
    if (ids.size !== byUrl.size || new Set(ids.values()).size !== byUrl.size)
      throw Error("Missing or duplicate documents in the synthetic index");
    if (baseUrl && graph) {
      graph.maybeRefresh();
      if (graph.size() !== chunks.length) throw Error("Vector graph size does not match the index");
      embedder = new HttpEmbedder({
        baseUrl,
        model: MODEL,
        outputDim: resolveActiveUsearchTarget(indexDb, dirname(path)).dim,
        timeoutMs: 30_000,
        allowRemoteInference: false,
        encoding: resolveEmbedderEncoding({ modelId: MODEL }),
      });
    }
    const pipeline = new SearchPipeline({
      indexDb,
      ...(embedder ? { embedder, embeddingModelId: MODEL, usearchRead: graph } : {}),
    });
    const lexical = LexicalIndex.build(indexDb);
    if (lexical.data.docCount !== chunks.length) throw Error("Incomplete keyword index");
    pipeline.setLexicalRanker(lexical);
    progress(
      `ready: ${ids.size} documents, ${chunks.length} chunks, ${graph?.size() ?? 0} vectors`,
    );
    let calls = 0;
    const find = literalReader(pipeline, {
      closed: close.signal,
      referenceTime: () => REFERENCE,
      resolveId: (id) => ids.get(id),
      requireVectors: !!baseUrl,
    });
    const port: SearchPort = {
      async search(input, signal) {
        const job = find(input, signal);
        pending.add(job);
        try {
          const result = await job;
          if (++calls % 100 === 0) progress(`completed ${calls} searches`);
          return result;
        } finally {
          pending.delete(job);
        }
      },
    };
    return await run(port);
  } finally {
    // Promise.all can fail before a sibling has finished embedding.
    close.abort();
    await Promise.allSettled(pending);
    graph?.close();
    indexDb.close();
    await embedder?.dispose();
  }
}

export async function pushRows(h: SyntheticE2EHarness, rows: Row[]) {
  const byUrl = new Map<string, string>();
  for (let first = 0; first < rows.length; first += 200) {
    const docs = rows.slice(first, first + 200).map(({ id, title, content, created, updated }) => {
      const sourceUrl = documentUrl(id);
      byUrl.set(sourceUrl, id);
      return {
        externalId: id,
        title,
        content,
        providerId: SOURCE,
        sourceId: SOURCE,
        metadata: { sourceUrl },
        sourceCreatedAt: created || REFERENCE,
        sourceUpdatedAt: updated || REFERENCE,
      };
    });
    const cancel = new AbortController();
    try {
      await Promise.race([
        h.pushDocuments(docs),
        delay(90_000, undefined, { signal: cancel.signal }).then(() => {
          throw Error("Synthetic ingestion timed out");
        }),
      ]);
    } finally {
      cancel.abort();
    }
    if (byUrl.size % 1000 === 0) progress(`pushed ${byUrl.size}/${rows.length}`);
  }
  return byUrl;
}
