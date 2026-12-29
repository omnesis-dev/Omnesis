// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CAPTION_LABEL } from "@omnesis/types";
import { hideReplacedCaptions, setDocumentCaption } from "../data/document-captions.js";
import {
  prepareDocumentsForWrite,
  upsertDocuments,
} from "../data/repositories/DocumentRepository.js";
import { setLabFlag } from "../lab/store.js";
import { bm25Search } from "../search/bm25.js";
import { hydrateChunkText } from "../search/hydrate-chunks.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { DocumentChunker } from "./chunker.js";
import { LOW_SIGNAL_RELEVANCE, createIndexDatabase, EMBEDDING_DIM } from "./db.js";
import { DirectDocumentSource } from "./direct-document-source.js";
import { Indexer } from "./indexer.js";
import type { DocumentInput } from "@omnesis/types";
import type { Embedder } from "./types.js";

let directory: string;
let writer: Database.Database;
let reader: Database.Database;
let indexDb: Database.Database;
let indexer: Indexer;

const embedder: Embedder = {
  embed: async (texts) =>
    texts.map(() => {
      const vector = new Float32Array(EMBEDDING_DIM);
      vector[0] = 1;
      return vector;
    }),
  embedQuery: async () => new Float32Array(EMBEDDING_DIM),
  dispose: async () => {},
};

beforeEach(() => {
  directory = mkdtempSync(join(process.env.OMNESIS_TEST_TMP ?? tmpdir(), "omnesis-captions-"));
  const path = join(directory, "gateway.db");
  writer = createFreshTestDatabase(path);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(writer, "imageUnderstanding", true);
  reader = new Database(path, { readonly: true });
  indexDb = createIndexDatabase(join(directory, "index.db"));
  indexer = new Indexer(
    indexDb,
    new DirectDocumentSource(reader),
    new DocumentChunker(300, 50),
    embedder,
    { pageSize: 20, betweenPageSleepMs: 0, progressWriteIntervalMs: 0 },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  indexDb.close();
  reader.close();
  writer.close();
  rmSync(directory, { recursive: true, force: true });
});

function put(content: string, lowSignal?: true): string {
  upsertDocuments(
    writer,
    prepareDocumentsForWrite([
      {
        providerId: "files" as DocumentInput["providerId"],
        sourceId: "files:example" as DocumentInput["sourceId"],
        externalId: "kite.png",
        title: "kite.png",
        content,
        contentHash: `hash:${content}`,
        metadata: {
          documentType: "file",
          extra: { mimeType: "image/png" },
          ...(lowSignal ? { lowSignal } : {}),
        },
        sourceCreatedAt: "2026-03-04T09:00:00.000Z",
        sourceUpdatedAt: "2026-03-04T09:00:00.000Z",
      },
    ]),
  );
  return writer.prepare<[], { id: string }>("SELECT id FROM documents").get()!.id;
}

function describePicture(documentId: string, text: string, pictureEtag = '"a"'): void {
  setDocumentCaption(writer, {
    documentId,
    text,
    pictureEtag,
    model: "vision-1",
    promptVersion: 1,
    createdAt: "2026-03-05T10:00:00.000Z",
  });
}

const chunks = () =>
  indexDb
    .prepare<[], { content: string }>("SELECT content FROM chunks ORDER BY chunk_index")
    .all()
    .map((row) => row.content);

/** What tells the Brain and the watches that a document changed. */
const events = () =>
  indexDb.prepare("SELECT source_event_at, event_indexed_at FROM indexed_documents").all();

test("a description written later becomes the last chunk without a new update event", async () => {
  const id = put("kite.png");
  await indexer.indexUpdated();
  const body = chunks();
  const before = events();

  describePicture(id, "A red kite over a beach.");
  expect((await indexer.indexUpdated()).updated).toBe(1);
  expect(chunks()).toEqual([...body, "A red kite over a beach."]);
  expect(events()).toEqual(before);

  expect((await indexer.indexUpdated()).updated).toBe(0);
});

test("the label is shown with a description and never searched", async () => {
  const id = put("kite.png");
  const search = (query: string) =>
    bm25Search(indexDb, query, {}, 10).candidates.map((hit) => ({
      documentId: hit.documentId,
      chunkRowid: hit.chunkRowid,
      sourceId: hit.sourceId,
      documentType: hit.documentType,
      title: hit.title,
      sourceCreatedAt: hit.sourceCreatedAt,
      chunkText: "",
      score: 1,
    }));
  const embedded: string[] = [];
  const embed = embedder.embed.bind(embedder);
  const spy = vi.spyOn(embedder, "embed").mockImplementation((texts) => {
    embedded.push(...texts);
    return embed(texts);
  });
  describePicture(id, "A red kite over a beach.");
  await indexer.indexUpdated();
  spy.mockRestore();
  expect(embedded.join("\n")).toContain("A red kite over a beach.");
  expect(embedded.join("\n")).not.toMatch(/description|written/i);

  for (const word of ["image", "description", "written", "AI"]) {
    expect(search(word), word).toEqual([]);
  }
  const hits = search("beach");
  hydrateChunkText(indexDb, hits);
  expect(hits.map((hit) => hit.chunkText)).toEqual([`${CAPTION_LABEL} A red kite over a beach.`]);
  const [own] = search("png");
  hydrateChunkText(indexDb, [own!]);
  expect(own!.chunkText).not.toContain(CAPTION_LABEL);
});

test("a hidden description leaves the index, and the next one replaces it", async () => {
  const id = put("kite.png");
  describePicture(id, "A red kite over a beach.");
  await indexer.indexUpdated();
  expect(chunks().at(-1)).toContain("red kite");

  hideReplacedCaptions(writer, [{ documentId: id, etag: '"b"' }]);
  await indexer.indexUpdated();
  expect(chunks().join("\n")).not.toContain("red kite");

  describePicture(id, "A blue tent in a field.", '"b"');
  await indexer.indexUpdated();
  expect(chunks().at(-1)).toBe("A blue tent in a field.");
});

test("indexing the document again keeps the description in", async () => {
  const id = put("kite.png");
  describePicture(id, "A red kite over a beach.");
  await indexer.indexUpdated();
  put("kite.png\nMoved to the holiday folder");
  await indexer.indexUpdated();
  expect(chunks().join("\n")).toContain("holiday folder");
  expect(chunks().at(-1)).toContain("red kite");
});

test("a description written again replaces the one in the index", async () => {
  const id = put("kite.png");
  describePicture(id, "A red kite over a beach.");
  await indexer.indexUpdated();
  describePicture(id, "A crimson kite above sand.");
  await indexer.indexUpdated();
  expect(chunks().at(-1)).toBe("A crimson kite above sand.");
  expect(chunks().join("\n")).not.toContain("red kite");
});

test("a picture its source had nothing to say about counts in full while it is described", async () => {
  const marked = () =>
    indexDb
      .prepare<[], { relevance_score: number | null }>("SELECT relevance_score FROM chunks")
      .all()
      .every((row) => row.relevance_score === LOW_SIGNAL_RELEVANCE);
  const id = put("kite.png", true);
  await indexer.indexUpdated();
  expect(marked()).toBe(true);
  describePicture(id, "A red kite over a beach.");
  await indexer.indexUpdated();
  expect(marked()).toBe(false);
  hideReplacedCaptions(writer, [{ documentId: id, etag: '"b"' }]);
  await indexer.indexUpdated();
  expect(marked()).toBe(true);
});
