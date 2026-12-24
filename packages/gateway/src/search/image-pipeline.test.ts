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

  const pipeline = (search?: Search, searchConfig: SearchConfig = {}) => {
    const p = new SearchPipeline({ indexDb: db, searchConfig });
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

  it("returns only what the pictures matched when asked, and says how many did", async () => {
    const p = pipeline(found("photo", "scan"));
    const r = await p.search({ text: "kite", imagesOnly: true });
    expect(ids(r)).toEqual(["photo", "scan"]);
    expect(r.imageMatches).toBe(2);
    expect(ids(await p.search({ text: "source:gmail", imagesOnly: true }))).toEqual([]);
    expect(ids(await pipeline().search({ text: "kite", imagesOnly: true }))).toEqual([]);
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
    const semantic = (search?: Search) => {
      const p = new SearchPipeline({
        indexDb: db,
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
    const started = Date.now();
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
    expect(Date.now() - started).toBeLessThan(10_000);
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
