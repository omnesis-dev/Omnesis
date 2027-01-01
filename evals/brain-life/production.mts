// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Production keyword retrieval for a synthetic timeline. In-process only,
 * with no gateway, embedder, persistent files or access to the host corpus. */
import { createHash } from "node:crypto";
import { DocumentChunker } from "@omnesis/gateway/src/indexer/chunker.js";
import {
  createIndexDatabase,
  deleteChunksByDocuments,
  getChunkCount,
  getIndexedDocumentCount,
} from "@omnesis/gateway/src/indexer/db.js";
import { Indexer } from "@omnesis/gateway/src/indexer/indexer.js";
import { LexicalIndex } from "@omnesis/gateway/src/search/lexical-index.js";
import { lexicalIndexBytes } from "@omnesis/gateway/src/search/lexical-index-data.js";
import { SearchPipeline } from "@omnesis/gateway/src/search/pipeline.js";
import { documentUrl, literalReader, SOURCE } from "./gateway.mjs";
import type { DocumentSource } from "@omnesis/gateway/src/indexer/types.js";
import type { SearchPort, SearchPortResult } from "@omnesis/agent";
import type { StreamDocument } from "./stream/types.js";

// reindexMissing only needs these arrivals. Keep the native replay id through
// ranking so fetch_many can open the matching original and issue a receipt.
function arrivals(rows: ReadonlyMap<string, StreamDocument>): DocumentSource {
  const unsupported = () => {
    throw Error("Only the synthetic arrival batch is available");
  };
  return {
    listIndexableIds: () => Promise.resolve([...rows.keys()]),
    getByIds: (ids) =>
      Promise.resolve(
        ids.map((id) => {
          const d = rows.get(id);
          if (!d) throw Error("Unmapped synthetic arrival");
          return {
            id,
            sourceId: SOURCE,
            title: d.title,
            content: d.body,
            contentHash: createHash("sha256").update(d.body).digest("hex"),
            metadata: { sourceCreatedAt: d.at, sourceUrl: documentUrl(id) },
            updatedAt: d.arrived ?? d.at,
          };
        }),
      ),
    listUpdated: unsupported,
    listUpdatedLightweight: unsupported,
    getUpdatedAtBoundary: unsupported,
    listAllIds: unsupported,
    hasDocuments: unsupported,
    getSourceIdsByIds: unsupported,
  };
}

export type RankerProfile = "rebuilt" | "startup";
export function production(profile: RankerProfile = "rebuilt") {
  const indexDb = createIndexDatabase(":memory:");
  const closed = new AbortController();
  const pending = new Set<Promise<SearchPortResult>>();
  const expiry = new Map<string, number>();
  // peakRankerBytes counts the built lexical arrays. SQLite, the startup
  // delta and query scratch buffers are outside this measurement.
  const stats = { chunks: 0, searches: 0, builds: 0, indexMs: 0, buildMs: 0, peakRankerBytes: 0 };
  let until = -Infinity;
  let updating: Promise<void> | undefined;
  let find: SearchPort["search"] | undefined;

  async function update(
    now: number,
    incoming: readonly StreamDocument[],
    removed: readonly StreamDocument[],
  ) {
    if (!Number.isFinite(now) || now < until) throw Error("Timeline must advance forwards");
    const start = performance.now();
    const batch = new Map<string, StreamDocument>();
    for (const d of incoming) {
      const arrival = Date.parse(d.arrived ?? d.at);
      const end = d.deleted === undefined ? Infinity : Date.parse(d.deleted);
      if (
        !d.id ||
        !Number.isFinite(Date.parse(d.at)) ||
        expiry.has(d.id) ||
        !(until < arrival && arrival <= now && arrival <= end)
      )
        throw Error("Invalid or duplicate arrival");
      expiry.set(d.id, end);
      batch.set(d.id, d);
    }
    const purge: string[] = [];
    for (const d of removed) {
      const end = Date.parse(d.deleted ?? "");
      if (expiry.get(d.id) !== end || end > now) throw Error("Invalid deletion");
      expiry.delete(d.id);
      // If a record arrived and expired between two probes, skip it entirely.
      if (!batch.delete(d.id)) purge.push(d.id);
    }
    for (const end of expiry.values()) if (end <= now) throw Error("Missing deletion");
    until = now;
    if (find && !batch.size && !purge.length) return;

    // Dated cutoffs always rebuild so deleted evidence cannot influence
    // statistics. A fresh dialogue gateway can publish its first lexical
    // index before a single static ingestion. Refreshing the search snapshot
    // advances the postings in the existing ranker without rebuilding it.
    find = undefined;
    const initial = performance.now();
    if (profile === "startup" && (stats.builds || purge.length || !batch.size))
      throw Error("Startup replay needs one static ingestion");
    const bootstrap =
      profile === "startup" ? LexicalIndex.build(indexDb, { shared: true }) : undefined;
    const startupMs = bootstrap ? performance.now() - initial : 0;
    deleteChunksByDocuments(indexDb, purge);
    if (batch.size) {
      const writer = new Indexer(indexDb, arrivals(batch), new DocumentChunker(), null, {
        betweenPageSleepMs: 0,
      });
      const { indexed, errors } = await writer.reindexMissing();
      if (errors || indexed !== batch.size) throw Error("Incomplete synthetic arrival batch");
    }
    if (getIndexedDocumentCount(indexDb) !== expiry.size) throw Error("Unexpected timeline size");
    stats.chunks = getChunkCount(indexDb);
    const build = performance.now();
    stats.indexMs += build - start - startupMs;
    const lexical = bootstrap ?? LexicalIndex.build(indexDb, { shared: true });
    // Drain the fixed, in-memory change log before timing any search. A
    // wall-clock catch-up budget here would turn a slow run into FTS5.
    if (bootstrap) lexical.follow(indexDb, Infinity);
    const loaded = bootstrap ? lexical.stats(indexDb)?.chunkCount() : lexical.data.docCount;
    if (loaded !== stats.chunks) throw Error("Incomplete keyword index");
    const pipeline = new SearchPipeline({ indexDb });
    pipeline.setLexicalRanker(lexical);
    find = literalReader(pipeline, {
      closed: closed.signal,
      referenceTime: () => new Date(until).toISOString(),
      resolveId: (id) => (expiry.has(id) ? id : undefined),
      requireMemory: true,
    });
    stats.peakRankerBytes = Math.max(stats.peakRankerBytes, lexicalIndexBytes(lexical.data));
    stats.buildMs += performance.now() - build + startupMs;
    stats.builds++;
  }

  const port: SearchPort = {
    async search(input, signal) {
      closed.signal.throwIfAborted();
      if (updating || !find) throw Error("No settled timeline snapshot");
      const job = find(input, signal);
      pending.add(job);
      try {
        const result = await job;
        stats.searches++;
        return result;
      } finally {
        pending.delete(job);
      }
    },
  };

  return {
    port,
    stats: () => ({ ...stats, documents: expiry.size }),
    async advance(
      now: number,
      incoming: readonly StreamDocument[],
      removed: readonly StreamDocument[],
    ) {
      closed.signal.throwIfAborted();
      if (updating || pending.size) throw Error("Cannot change an active snapshot");
      updating = update(now, incoming, removed);
      try {
        await updating;
      } catch (error) {
        // A partial write must never be scored as a valid snapshot.
        closed.abort();
        throw error;
      } finally {
        updating = undefined;
      }
    },
    async close() {
      closed.abort();
      await Promise.allSettled([updating, ...pending]);
      find = undefined;
      if (indexDb.open) indexDb.close();
    },
  };
}
