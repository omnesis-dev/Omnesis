// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProviderId, SourceId } from "@omnesis/types";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import {
  upsertDocuments,
  deleteDocumentForUser,
} from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { markSourceRemoved } from "@omnesis/gateway/src/data/repositories/SourceRepository.js";
import { DocumentChunker } from "@omnesis/gateway/src/indexer/chunker.js";
import {
  createIndexDatabase,
  setWatermark,
  upsertChunksAndMarkIndexedBatch,
} from "@omnesis/gateway/src/indexer/db.js";
import {
  UsearchWriteHandle,
  UsearchReadHandle,
} from "@omnesis/gateway/src/indexer/usearch-index.js";
import { LexicalIndex } from "@omnesis/gateway/src/search/lexical-index.js";
import { SearchPipeline } from "@omnesis/gateway/src/search/pipeline.js";
import {
  createGatewayDocumentPort,
  createGatewaySearchPort,
} from "@omnesis/gateway/src/agent/ports.js";
import { originalSnapshot } from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { digest, type Original } from "./schema.mjs";
import { VectorBank, DIM, MODEL } from "./vectors.mjs";

export interface Hybrid {
  cache: string;
  graph: string;
  server?: string;
}

class ObservedPipeline extends SearchPipeline {
  readonly engines: Record<string, number> = {};
  override async search(...args: Parameters<SearchPipeline["search"]>) {
    const response = await super.search(...args);
    for (const lane of ["bm25", "vector"] as const) {
      const stage = response.stages?.[lane];
      const engine = stage?.status === "ran" ? (stage.engine ?? "ran") : "skipped";
      const key = lane + "." + engine;
      this.engines[key] = (this.engines[key] ?? 0) + 1;
    }
    return response;
  }
}

type Store = ReturnType<typeof createFreshTestMemoryDatabase>;
function ingest(db: Store, originals: Original[]) {
  // Reserve deterministic opaque IDs before the real repository upsert.
  // Both arms see exactly the same tie breaks and chronology.
  const reserve = db.prepare(`INSERT INTO documents
 (id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
 VALUES (?, 'archive', ?, ?, '', '', '', ?, ?, ?, ?)`);
  const rows = originals.map((o) => ({
    providerId: ProviderId("archive"),
    sourceId: SourceId(o.source),
    externalId: o.id,
    title: o.title,
    content: o.body,
    contentHash: digest(o.body),
    sourceCreatedAt: o.at,
    sourceUpdatedAt: o.at,
    metadata: { documentType: o.medium },
  }));
  db.transaction(() => {
    for (const o of originals) reserve.run(o.id, o.source, o.id, o.at, o.at, o.at, o.at);
    for (let offset = 0; offset < rows.length; offset += 64)
      upsertDocuments(db, rows.slice(offset, offset + 64));
    const edge = db.prepare(`INSERT INTO document_links
   (source_doc_id,link_type,target_doc_id,raw_target,normalized_target,resolved_at,created_at)
   VALUES (?,?,?,?,?,?,?)`);
    for (const row of originals)
      if (row.edge) {
        const [relation, target] = row.edge;
        edge.run(row.id, relation, target, target, target, row.at, row.at);
      }
  })();
  const count = db
    .prepare<[], { n: number }>("SELECT count(*) AS n FROM documents WHERE content_hash<>''")
    .get();
  if (count?.n !== rows.length) throw Error("Incomplete document ingestion");
  const chunker = new DocumentChunker();
  return rows.map(
    ({ externalId: id, title, content, sourceId, sourceCreatedAt: at, metadata, contentHash }) => ({
      documentId: id,
      contentHash,
      chunks: chunker
        .chunk({
          id,
          title,
          content,
          contentHash,
          sourceId,
          metadata: { ...metadata, sourceCreatedAt: at },
          updatedAt: at,
        })
        .map(({ text, index, embeddingInput }) => ({
          id: id + "." + index,
          documentId: id,
          chunkIndex: index,
          content: text,
          sourceId,
          sourceCreatedAt: at,
          title,
          documentType: metadata.documentType,
          embeddingInput,
        })),
    }),
  );
}

function withdraw(db: Store, originals: Original[]) {
  // Simulate the window between a real user deletion or source revocation
  // and background index cleanup. The old index still offers those hits.
  const gone = new Set(originals.filter((o) => o.loss === "removed").map((o) => o.source));
  for (const id of gone) markSourceRemoved(db, SourceId(id), { cleanupPending: true });
  for (const row of originals)
    if (row.loss === "deleted") {
      if (!deleteDocumentForUser(db, "archive", row.source, row.id).includes(row.id))
        throw Error("Deletion failed");
    }
  for (const row of originals)
    if (row.loss && originalSnapshot(db, [row.id]) !== null)
      throw Error("Visible unavailable record");
}

export async function loadArchive(originals: Original[], queries: string[], hybrid?: Hybrid) {
  if (process.env.NODE_ENV !== "test") throw Error("Use NODE_ENV=test");
  const db = createFreshTestMemoryDatabase();
  const indexDb = createIndexDatabase(":memory:");
  let writer: UsearchWriteHandle | undefined;
  let reader: UsearchReadHandle | undefined;
  let bank: VectorBank | undefined;
  const close = async () => {
    reader?.close();
    writer?.close();
    await bank?.dispose();
    indexDb.close();
    db.close();
  };
  try {
    const prepared = ingest(db, originals);
    const chunks = prepared.flatMap((d) => d.chunks);
    const inputs = chunks.map((c) => c.embeddingInput);
    if (!chunks.length || prepared.some((d) => !d.chunks.length)) throw Error("Empty document");
    let file: string | undefined;
    const fingerprint = createHash("sha256");
    let vectors: Float32Array[] = [];
    if (hybrid) {
      bank = new VectorBank(hybrid.cache, hybrid.server);
      vectors = await bank.embed(inputs);
      const questionVectors = await bank.warm(queries);
      for (const value of [...vectors, ...questionVectors]) fingerprint.update(value);
      file = join(hybrid.graph, "archive.usearch");
      if (!existsSync(file)) writer = new UsearchWriteHandle(file, DIM);
    }
    let position = 0;
    const indexed = prepared.map((row) => ({
      ...row,
      chunks: row.chunks.map(({ embeddingInput, ...chunk }) => {
        fingerprint.update(JSON.stringify([chunk, embeddingInput]));
        return { ...chunk, embedding: vectors[position++] ?? null };
      }),
    }));
    upsertChunksAndMarkIndexedBatch(indexDb, indexed, { usearch: writer });
    if (file) {
      writer?.save();
      writer?.close();
      writer = undefined;
      fingerprint.update(readFileSync(file));
      reader = UsearchReadHandle.open(file, DIM);
      if (reader.size() !== chunks.length) throw Error("Incomplete vector graph");
    }
    const boundary = db
      .prepare<[], { at: string }>("SELECT max(updated_at) AS at FROM documents")
      .get()!.at;
    setWatermark(indexDb, "published_scan_boundary", boundary);
    withdraw(db, originals);
    const pipeline = new ObservedPipeline({
      indexDb,
      embedder: bank,
      usearchRead: reader,
      embeddingModelId: bank ? MODEL : undefined,
    });
    pipeline.setGatewayDb(db);
    pipeline.setLexicalRanker(LexicalIndex.build(indexDb));
    const search = createGatewaySearchPort(pipeline, undefined, db);
    const documents = createGatewayDocumentPort(db);
    const fingerprintHex = fingerprint.digest("hex");
    return {
      db,
      documents,
      search,
      close,
      stats: () => {
        if (
          bank &&
          (bank.failed ||
            pipeline.engines["vector.skipped"] ||
            !Object.keys(pipeline.engines).some((k) => k.startsWith("vector.")))
        )
          throw Error("Hybrid search failed or fell back");
        return {
          fingerprint: fingerprintHex,
          records: originals.length,
          chunks: chunks.length,
          engines: { ...pipeline.engines },
          cacheFills: bank?.misses ?? 0,
        };
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}
export type Loaded = Awaited<ReturnType<typeof loadArchive>>;
