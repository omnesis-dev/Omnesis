// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The lexical delta cap is resolved once on the main thread and handed to each
 * search worker in its init message; a worker never reads config. These run a
 * real worker against a real index and read the cap back off the alerts its
 * ranker raises: past half of the cap it asks for a rebuild, past the cap it
 * declines until the next build.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveWorkerEntry } from "@omnesis/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { EMBEDDING_DIM, createIndexDatabase, openIndexDb, upsertChunks } from "../indexer/db.js";
import { LexicalIndex, type LexicalIndexAlert } from "../search/lexical-index.js";
import {
  resolveDiversityConfig,
  resolveSearchSettings,
  resolveSourcePriorsConfig,
  resolveVectorConfig,
} from "../search/search-config.js";
import { SearchWorkerPool } from "./search-pool.js";
import type { CandidateGenRequest } from "../search/candidate-gen.js";

const SEARCH_WORKER = resolveWorkerEntry(
  "./search-worker.ts",
  import.meta.url,
  "./register-tsx.mjs",
);

/** Each chunk below carries this many distinct terms, so this many postings. */
const TERMS_PER_CHUNK = 4;

function chunk(n: number) {
  return {
    id: `chunk-${n}`,
    documentId: `doc-${n}`,
    chunkIndex: 0,
    content: `harbour${n} dredging${n} marina${n} refit${n}`,
    embedding: new Float32Array(EMBEDDING_DIM),
    sourceId: "synthetic:test@example.com",
    documentType: "note",
    title: "",
    sourceCreatedAt: "2026-02-11T09:00:00Z",
  };
}

/** BM25 only — no embedder, so the request needs no model. */
function request(text: string): CandidateGenRequest {
  const settings = resolveSearchSettings(undefined);
  return {
    mode: "hybrid",
    bm25Text: text,
    embedderPresent: false,
    queryVector: null,
    embedMs: 0,
    queryModelId: null,
    filters: {},
    allowedDocumentIds: undefined,
    candidateLimit: settings.params.candidateLimit,
    limit: settings.params.resultLimit,
    settings,
    vectorConfig: resolveVectorConfig(undefined),
    sourcePriors: resolveSourcePriorsConfig(
      undefined,
      {},
      { docCounts: [], rrfK: settings.params.rrfK },
    ),
    diversity: resolveDiversityConfig(undefined),
    commonTokenThreshold: 0.1,
  };
}

async function waitFor(what: string, cond: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("the lexical delta cap on a search worker", () => {
  let dir: string;
  let dbPath: string;
  let pool: SearchWorkerPool | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-swcap-"));
    dbPath = join(dir, "index.db");
    const db = createIndexDatabase(dbPath);
    upsertChunks(db, [chunk(0)]);
    db.close();
  });

  afterEach(async () => {
    await pool?.dispose();
    pool = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  /** A started pool with a lexical index, and the alerts its worker raises. */
  async function startPool(lexicalDeltaMaxPostings?: number): Promise<LexicalIndexAlert[]> {
    const alerts: LexicalIndexAlert[] = [];
    const reader = openIndexDb(dbPath, { readonly: true, mmapBytes: 0 });
    const { data } = LexicalIndex.build(reader, { shared: true });
    reader.close();
    pool = new SearchWorkerPool({
      indexDbPath: dbPath,
      configDir: dir,
      concurrency: 1,
      workerUrl: SEARCH_WORKER.url,
      workerExecArgv: SEARCH_WORKER.execArgv,
      onLexicalIndexAlert: (alert) => alerts.push(alert),
      ...(lexicalDeltaMaxPostings !== undefined ? { lexicalDeltaMaxPostings } : {}),
    });
    pool.setLexicalIndex(data);
    await pool.start();
    return alerts;
  }

  /** Change `count` chunks after the build, for the worker's ranker to follow. */
  function change(count: number): void {
    const db = openIndexDb(dbPath, {});
    upsertChunks(
      db,
      Array.from({ length: count }, (_, i) => chunk(i + 1)),
    );
    db.close();
  }

  test("a configured cap asks for a rebuild past half of it and declines past it", async () => {
    const alerts = await startPool(5 * TERMS_PER_CHUNK);
    change(3);
    await waitFor("a rebuild request", () => alerts.length >= 1);
    expect(alerts[0]).toMatchObject({
      reason: "delta-filling",
      maxDeltaPostings: 5 * TERMS_PER_CHUNK,
      livePostings: 3 * TERMS_PER_CHUNK,
    });

    change(6);
    await waitFor("the ranker to decline", () => alerts.length >= 2);
    expect(alerts[1]).toMatchObject({
      reason: "delta-full",
      maxDeltaPostings: 5 * TERMS_PER_CHUNK,
    });
  });

  test("without one, the default cap leaves the same changes unremarked", async () => {
    const alerts = await startPool();
    change(6);
    // The changed chunks are ranked from memory, so the ranker followed them,
    // and stayed well under its cap doing so.
    const found = await pool!.candidateGen(request("refit6"));
    expect(found.stageReports.bm25?.engine).toBe("memory");
    expect(found.results.length).toBe(1);
    expect(alerts).toEqual([]);
  });
});
