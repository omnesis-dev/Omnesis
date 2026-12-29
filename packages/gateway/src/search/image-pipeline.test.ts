// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createIndexDatabase,
  EMBEDDING_DIM,
  indexedRelevance,
  upsertChunks,
  setIndexedDocument,
} from "../indexer/db.js";
import { SearchPipeline } from "./pipeline.js";
import { closeTempDb } from "./test-utils.js";
import type Database from "better-sqlite3";
import type { Embedder } from "../indexer/types.js";
import type { VectorReadSource } from "../indexer/usearch-index.js";
import type { ImageSearchService } from "../image-search/service.js";
import type { SearchConfig } from "./search-config.js";

type Search = ImageSearchService["search"];

const PHOTOS = "phone-photos:local";
const found =
  (...documentIds: string[]): Search =>
  async () => ({
    matches: documentIds.map((documentId) => ({ documentId, strength: 1, etag: documentId })),
    compared: 40,
    embedMs: 1,
    searchMs: 1,
  });

describe("SearchPipeline image lane", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createIndexDatabase(join(tmpdir(), `omnesis-image-pipeline-${randomUUID()}.db`));
    const chunk = (
      documentId: string,
      sourceId: string,
      documentType: string,
      content: string,
    ) => ({
      id: `${documentId}-0`,
      documentId,
      chunkIndex: 0,
      content,
      embedding: new Float32Array(EMBEDDING_DIM),
      sourceId,
      documentType,
      title: content,
      sourceCreatedAt: "2026-06-02T10:00:00Z",
    });
    upsertChunks(db, [
      chunk("email", "gmail:maya@example.com", "email", "kite order from Northstar"),
      chunk("photo", PHOTOS, "image", "IMG_0412"),
      chunk("scan", "drive:maya@example.com", "file", "scan0003"),
    ]);
  });
  afterEach(() => closeTempDb(db));

  const pictures = (packed: string) => ({
    packedPictureDocumentIds: async () => packed,
    countPictureDocuments: async (ids: string[]) =>
      ids.filter((id) => packed.split("\n").includes(id)).length,
  });
  const pipeline = (search?: Search, searchConfig: SearchConfig = {}) => {
    const p = new SearchPipeline({ indexDb: db, searchConfig, imageUnderstanding: () => true });
    if (search) p.setImageSearch({ search });
    return p;
  };
  const ids = (response: Awaited<ReturnType<SearchPipeline["search"]>>) =>
    response.results.map((r) => r.documentId).sort();

  it("returns a picture whose text says nothing about it, marked, among the text results", async () => {
    const r = await pipeline(found("photo")).search({ text: "kite" });
    expect(ids(r)).toEqual(["email", "photo"]);
    expect(r.results.find((x) => x.documentId === "photo")).toMatchObject({
      imageMatch: true,
      scoreBreakdown: { imageRank: 1 },
    });
    expect(r.results.find((x) => x.documentId === "email")).not.toHaveProperty("imageMatch");
    expect(r.stages?.image).toMatchObject({ status: "ran", candidates: 1, compared: 40 });
  });

  it("returns only pictures when asked, found by their words or their looks", async () => {
    const chunk = (documentId: string, content: string) => ({
      id: `${documentId}-0`,
      documentId,
      chunkIndex: 0,
      content,
      embedding: new Float32Array(EMBEDDING_DIM),
      sourceId: PHOTOS,
      documentType: "photo",
      title: documentId,
      sourceCreatedAt: "2026-06-03T10:00:00Z",
    });
    upsertChunks(db, [chunk("named", "kite festival poster"), chunk("other", "IMG_0413")]);
    const only = (search?: Search) => {
      const p = pipeline(search);
      // The scan's document is not a picture, though its picture matches.
      p.setPictureDocumentReads(pictures("photo\nnamed\nother"));
      return p;
    };
    const both = await only(found("photo", "scan")).search({ text: "kite", imagesOnly: true });
    expect(ids(both)).toEqual(["named", "photo"]);
    expect(both.imageMatches).toBe(1);
    // The offer to show only pictures counts what that search would keep.
    expect((await only(found("photo", "scan")).search({ text: "kite" })).imageMatches).toBe(1);
    // Without an image model the words still find one.
    expect(ids(await only().search({ text: "kite", imagesOnly: true }))).toEqual(["named"]);
    expect(ids(await only().search({ text: "kite" }))).toEqual(["email", "named"]);
  });

  it("lists the newest pictures when there are no words, within the other filters", async () => {
    const p = pipeline(found("photo"));
    p.setPictureDocumentReads(pictures("photo\nscan"));
    expect(ids(await p.search({ text: "", imagesOnly: true }))).toEqual(["photo", "scan"]);
    const from = async (sourceId: string) =>
      ids(await p.search({ text: "", imagesOnly: true, filters: { sourceIds: [sourceId] } }));
    expect(await from("drive:maya@example.com")).toEqual(["scan"]);
    expect(await from("gmail:maya@example.com")).toEqual([]);
    p.setPictureDocumentReads(pictures(""));
    expect(ids(await p.search({ text: "kite", imagesOnly: true }))).toEqual([]);
  });

  it("lists pictures that read the same each on their own, up to the limit", async () => {
    for (const id of ["photo", "scan"]) setIndexedDocument(db, id, "same-words", 1);
    const p = pipeline();
    p.setPictureDocumentReads(pictures("photo\nscan"));
    expect(ids(await p.search({ text: "", imagesOnly: true }))).toEqual(["photo", "scan"]);
    expect((await p.search({ text: "", imagesOnly: true, limit: 1 })).results).toHaveLength(1);
  });

  it("finds a low-signal photo by its words or its picture, never by its meaning", async () => {
    const vector = new Float32Array(EMBEDDING_DIM);
    vector[0] = 1;
    const photo = (documentId: string, relevanceScore: number | undefined) => ({
      id: `${documentId}-0`,
      documentId,
      chunkIndex: 0,
      content: `Snapshot ${documentId}`,
      embedding: vector,
      sourceId: PHOTOS,
      documentType: "image",
      title: documentId,
      sourceCreatedAt: "2026-06-02T10:00:00Z",
      relevanceScore,
    });
    upsertChunks(db, [
      photo("quiet", indexedRelevance({ lowSignal: true })),
      photo("described", indexedRelevance({})),
    ]);
    const semantic = (search?: Search, on = true) => {
      const p = new SearchPipeline({
        indexDb: db,
        imageUnderstanding: () => on,
        embedder: { embedQuery: async () => vector } as unknown as Embedder,
        usearchRead: {
          maybeRefresh: () => {},
          size: () => 2,
          search: () =>
            db
              .prepare<[string], { rowid: number }>("SELECT rowid FROM chunks WHERE source_id = ?")
              .all(PHOTOS)
              .map(({ rowid }) => ({ key: BigInt(rowid), distance: 0 })),
        } as VectorReadSource,
      });
      if (search) p.setImageSearch({ search });
      return p;
    };
    const withoutPictures = semantic();
    // With Image Understanding off the mark makes no difference.
    const off = (await semantic(undefined, false).search({ text: "umbrella" })).results;
    const [marked, plain] = ["quiet", "described"].map((id) =>
      off.find((r) => r.documentId === id),
    );
    expect(marked?.relevanceScore).toBeUndefined();
    expect(marked?.scoreBreakdown?.relevanceBoost).toBe(plain?.scoreBreakdown?.relevanceBoost);
    expect(marked?.scoreBreakdown?.vectorRank).toBeDefined();
    const words = async (text: string, search = semantic(found("quiet"))) =>
      (await search.search({ text })).results.filter((r) => r.sourceId === PHOTOS);
    expect((await words("umbrella", withoutPictures)).map((r) => r.documentId)).not.toContain(
      "quiet",
    );
    expect((await words("umbrella", withoutPictures)).map((r) => r.documentId)).toContain(
      "described",
    );
    expect((await words("quiet", withoutPictures)).map((r) => r.documentId)).toContain("quiet");
    const quiet = (await words("umbrella")).find((r) => r.documentId === "quiet");
    expect(quiet).toMatchObject({ imageMatch: true, relevanceScore: 0 });
  });

  it("finds pictures by meaning in a large library where other text is nearer", async () => {
    const vector = (angle: number) => {
      const v = new Float32Array(EMBEDDING_DIM);
      v[0] = Math.cos(angle);
      v[1] = Math.sin(angle);
      return v;
    };
    const doc = (documentId: string, angle: number, relevanceScore?: number) => ({
      id: `${documentId}-0`,
      documentId,
      chunkIndex: 0,
      content: `about ${documentId}`,
      embedding: vector(angle),
      sourceId: PHOTOS,
      documentType: "photo",
      title: documentId,
      sourceCreatedAt: "2026-06-02T10:00:00Z",
      relevanceScore,
    });
    const lowSignal = indexedRelevance({ lowSignal: true });
    const unnamed = Array.from({ length: 600 }, (_, i) => `unnamed${i}`);
    upsertChunks(db, [
      doc("sunset", 0.5),
      // Nearer to the words, and without a meaning of their own.
      ...unnamed.map((id) => doc(id, 0.2, lowSignal)),
    ]);
    const p = new SearchPipeline({
      indexDb: db,
      imageUnderstanding: () => true,
      embedder: { embedQuery: async () => vector(0) } as unknown as Embedder,
      usearchRead: {
        maybeRefresh: () => {},
        size: () => 1_000_000,
        // The graph's nearest chunks hold no picture at all.
        search: () => [],
      } as VectorReadSource,
    });
    p.setPictureDocumentReads(pictures(["sunset", ...unnamed].join("\n")));
    const r = await p.search({ text: "evening sky over water", imagesOnly: true });
    expect(ids(r)).toEqual(["sunset"]);
  });

  it("applies the search's filters to pictures", async () => {
    const r = await pipeline(found("photo", "scan")).search({
      text: "kite",
      filters: { sourceIds: ["drive:maya@example.com"] },
    });
    expect(ids(r)).toEqual(["scan"]);
  });

  it("answers from text alone when the image model fails", async () => {
    const r = await pipeline(async () => {
      throw new Error("refused");
    }).search({ text: "kite" });
    expect(ids(r)).toEqual(["email"]);
    expect(r.stages?.image).toBeUndefined();
  });

  it("gives up on a slow image model and still answers", async () => {
    const abort = vi.fn();
    const r = await pipeline(
      (_query, _limit, signal) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener("abort", () => {
            abort();
            reject(signal!.reason as Error);
          }),
        ),
    ).search({ text: "kite" });
    expect(abort).toHaveBeenCalledOnce();
    expect(ids(r)).toEqual(["email"]);
  });

  it("does not ask when the lane weighs nothing", async () => {
    const search = vi.fn(found("photo"));
    const off = await pipeline(search, { image: { weight: 0 } }).search({ text: "kite" });
    expect(ids(off)).toEqual(["email"]);
    expect(search).not.toHaveBeenCalled();
  });

  it("asks for what the picture shows, without the words naming a time", async () => {
    const search = vi.fn(found("photo"));
    const p = pipeline(search);
    p.setTemporalIndex({ anchoredItems: async () => [] }, "day-first");
    await p.search({ text: "kite last summer", timeZone: "Europe/London" });
    expect(search.mock.calls[0]![0]).toBe("kite");
  });
});
