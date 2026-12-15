// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ItemizedText, type DocumentInput } from "@omnesis/types";
import {
  prepareDocumentsForWrite,
  upsertDocuments,
} from "../data/repositories/DocumentRepository.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { DocumentChunker } from "./chunker.js";
import { createIndexDatabase, EMBEDDING_DIM } from "./db.js";
import { DirectDocumentSource } from "./direct-document-source.js";
import { Indexer } from "./indexer.js";
import type { Embedder } from "./types.js";

const SOURCE_ID = "chat:fictional@example.org";
const CHUNK_SIZE = 300;
const OVERLAP = 50;
const RUNNER = "Coach";

let directory: string;
let gatewayWriter: Database.Database;
let gatewayReader: Database.Database;
let indexDb: Database.Database;

beforeEach(() => {
  directory = mkdtempSync(join(process.env.OMNESIS_TEST_TMP ?? tmpdir(), "omnesis-item-layout-"));
  const path = join(directory, "gateway.db");
  gatewayWriter = createFreshTestDatabase(path);
  gatewayReader = new Database(path, { readonly: true });
  indexDb = createIndexDatabase(join(directory, "index.db"));
});

afterEach(() => {
  indexDb.close();
  gatewayReader.close();
  gatewayWriter.close();
  rmSync(directory, { recursive: true, force: true });
});

class CountingEmbedder implements Embedder {
  inputs = 0;
  async embed(texts: string[]): Promise<Float32Array[]> {
    this.inputs += texts.length;
    return texts.map(() => {
      const v = new Float32Array(EMBEDDING_DIM);
      v[0] = 1;
      return v;
    });
  }
  async embedQuery(): Promise<Float32Array> {
    return new Float32Array(EMBEDDING_DIM);
  }
  async dispose(): Promise<void> {}
}

/** A chat day whose messages are long enough that ordinary chunking cuts through them. */
function chatDay(withItems: boolean): DocumentInput {
  const out = new ItemizedText();
  out.append("# Training group — 4 March\n\n");
  for (let index = 0; index < 12; index++) {
    if (index > 0) out.append("\n");
    out.item(
      { id: `m${index}`, at: Date.UTC(2026, 2, 4, 9, index), author: { name: RUNNER } },
      (w) =>
        w
          .append(`**09:${String(index).padStart(2, "0")}** ${RUNNER}: `)
          .text(
            `Interval plan ${index}: warm up for ten minutes, then run hill repeats ` +
              `at an easy effort and finish with a slow jog home [end ${index}]`,
          ),
    );
  }
  const { content, items } = out.finish();
  return {
    providerId: "chat" as DocumentInput["providerId"],
    sourceId: SOURCE_ID as DocumentInput["sourceId"],
    externalId: "training/2026-03-04",
    title: "Training group — 4 March",
    content,
    contentHash: `hash:${content.length}`,
    metadata: { documentType: "chat" },
    sourceCreatedAt: "2026-03-04T09:00:00.000Z",
    sourceUpdatedAt: "2026-03-04T09:00:00.000Z",
    ...(withItems ? { items } : {}),
  };
}

function write(doc: DocumentInput): void {
  upsertDocuments(gatewayWriter, prepareDocumentsForWrite([doc]));
}

function documentRow(): { id: string; updated_at: string } {
  return gatewayReader
    .prepare<[], { id: string; updated_at: string }>("SELECT id, updated_at FROM documents")
    .get()!;
}

function chunkTexts(documentId: string): string[] {
  return indexDb
    .prepare<[string], { content: string }>(
      "SELECT content FROM chunks WHERE document_id = ? ORDER BY chunk_index",
    )
    .all(documentId)
    .map((row) => row.content);
}

function eventState(documentId: string): { source_event_at: string; event_indexed_at: string } {
  return indexDb
    .prepare<[string], { source_event_at: string; event_indexed_at: string }>(
      "SELECT source_event_at, event_indexed_at FROM indexed_documents WHERE document_id = ?",
    )
    .get(documentId)!;
}

/** Whether every message sits whole in some chunk that holds its start. */
function messagesWhole(chunks: readonly string[]): boolean {
  return chunks.every((chunk) =>
    chunk
      .split("\n")
      .filter((line) => line.startsWith("**09:"))
      .every((line) => /\[end \d+\]$/.test(line)),
  );
}

function indexerWith(embedder: Embedder): Indexer {
  return new Indexer(
    indexDb,
    new DirectDocumentSource(gatewayReader),
    new DocumentChunker(CHUNK_SIZE, OVERLAP),
    embedder,
    { pageSize: 20, betweenPageSleepMs: 0, progressWriteIntervalMs: 0 },
  );
}

describe("an item layout that arrives for a body already indexed", () => {
  test("re-cuts the chunks at the items without a new update event", async () => {
    write(chatDay(false));
    const embedder = new CountingEmbedder();
    const indexer = indexerWith(embedder);
    await indexer.indexUpdated();
    const { id, updated_at: updatedAt } = documentRow();
    const before = chunkTexts(id);
    const eventBefore = eventState(id);
    // The day as first indexed has a chunk that cuts through a message.
    expect(messagesWhole(before)).toBe(false);

    // The source starts declaring items and re-sends the identical body.
    write(chatDay(true));
    expect(documentRow().updated_at).toBe(updatedAt);

    const embeddedBefore = embedder.inputs;
    const result = await indexer.indexUpdated();
    const after = chunkTexts(id);
    expect(after).not.toEqual(before);
    expect(messagesWhole(after)).toBe(true);
    expect(result.updated).toBe(1);
    expect(embedder.inputs).toBeGreaterThan(embeddedBefore);
    // Nothing happened to the document, so it is not a corpus update.
    expect(eventState(id)).toEqual(eventBefore);

    // A later cycle has nothing left to re-cut.
    const embeddedAfter = embedder.inputs;
    const again = await indexer.indexUpdated();
    expect(again.updated).toBe(0);
    expect(embedder.inputs).toBe(embeddedAfter);
    expect(chunkTexts(id)).toEqual(after);
  });

  test("a document first indexed with its items is not embedded twice", async () => {
    write(chatDay(true));
    const embedder = new CountingEmbedder();
    const indexer = indexerWith(embedder);
    await indexer.indexUpdated();
    const { id } = documentRow();
    expect(messagesWhole(chunkTexts(id))).toBe(true);
    const embedded = embedder.inputs;
    const again = await indexer.indexUpdated();
    expect(again.updated).toBe(0);
    expect(embedder.inputs).toBe(embedded);
  });
});
