// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Search worker — read-only sibling of io-worker.ts, on index.db.
 *
 * Owns a READ-ONLY `better-sqlite3` handle on `index.db` plus its own
 * {@link UsearchReadRegistry}, and runs the synchronous candidate-generation
 * core (`runCandidateGen`) off the main event loop (Slice 3B). The heavy,
 * blocking part of a search — BM25 over the in-memory lexical index (or FTS5),
 * native usearch over the HNSW index, the candidate fetch, the pure-JS
 * fusion/boost/diversity, and the full-pool chunk-text + content-hash
 * hydration — executes here so the main thread stays free. Between calls a
 * {@link LexicalIndexFollower} keeps the lexical index current with the
 * chunk change log.
 *
 * Read profile — CRITICAL divergence from io-worker: it opens read-only but
 * MUST NOT set `PRAGMA query_only`. The candidate SQL's >10k-allowed-id path
 * (`withDocIdRestriction`) issues `CREATE TEMP TABLE docid_filter`, used by
 * both BM25 and browse; `query_only=ON` forbids temp tables. It sets the same
 * belt pragmas io-worker sets EXCEPT query_only: a generous page cache,
 * `temp_store=MEMORY` (the docid temp table lives in memory), and `mmap_size=0`.
 *
 * The worker opens ONLY index.db + usearch — NO gateway (omnesis.db) handle.
 * Under Scope X the person/source pre-stage and the metadata hydration stay on
 * the main thread, so nothing here reaches omnesis.db.
 *
 * usearch refresh: the registry's `maybeRefresh()` runs inside
 * `runCandidateGen`'s vector lane before each `usearch.search`, so an
 * embedder swap's `active_version` flip (committed by the writer) is observed
 * on this handle with no restart. better-sqlite3 autocommits per statement, so
 * no long-lived read transaction pins a stale generation across calls.
 *
 * Temporal intent: the pipeline also sends each query here to read the time it
 * names (`parseTemporalIntent`), so the date recognizer's models are built and
 * run on this thread rather than on the main one. When the pool asks, the worker
 * warms them one culture per turn of its event loop, so a call that arrives
 * meanwhile waits for at most one culture; a call before then builds whichever
 * model it needs that is not warm yet.
 *
 * Shutdown: once the pool raises its shared stopping flag, every call this
 * thread has not started is refused, so its `shutdown` is answered as soon as
 * the running call returns. The pool stops the thread only after that answer:
 * a thread terminated inside a usearch call aborts the process.
 *
 * Cancellation: a call carries a shared flag the pool raises once its caller
 * has given up. A call whose flag is up when it is taken off the queue is
 * answered at once without running, and candidate generation reads the flag
 * between its stages. A stage already running finishes: neither a SQLite
 * statement nor a usearch call can be interrupted, and the pool never
 * terminates a worker to stop one.
 *
 * The lexical rankers' alerts (a delta filling, a ranker giving up) are
 * forwarded to the pool, which hands them to the service that rebuilds the
 * index.
 *
 * Protocol: see `search-protocol.ts`. Transport is structured-clone
 * `postMessage`, never JSON — the request's `queryVector` (Float32Array) and
 * the result's `Infinity`/`NaN` scores + `bigint` usearch keys depend on it.
 */

import { parentPort } from "node:worker_threads";

import { assertNever, resolveWorkerEntry } from "@omnesis/core";
import { registerFilterSqlFunctions } from "../access/filter-people.js";
import { runCandidateGen } from "../search/candidate-gen.js";
import {
  parseTemporalIntent,
  TEMPORAL_INTENT_CULTURES,
  warmTemporalIntent,
} from "../search/temporal-intent.js";
import { LexicalIndexFollower } from "../search/lexical-index-follower.js";
import { openIndexDb } from "../indexer/db.js";
import { UsearchReadRegistry } from "../indexer/usearch-read-registry.js";
import { ThreadedRowReaders } from "./row-readers.js";
import { deprioritizeBackgroundWorker } from "./worker-priority.js";
import type { LexicalIndexData } from "../search/lexical-index-data.js";

import type Database from "better-sqlite3";
type Db = Database.Database;
import type { CandidateGenResult } from "../search/candidate-gen.js";
import type { TemporalIntent } from "../search/temporal-intent.js";
import type { LogLevel } from "./protocol.js";
import type { MainToSearch, SearchInit, SearchToMain } from "./search-protocol.js";

if (!parentPort) {
  throw new Error("search-worker must be run as a Node worker_thread");
}

function post(msg: SearchToMain): void {
  parentPort!.postMessage(msg);
}

function log(level: LogLevel, component: string, message: string): void {
  post({ type: "log", level, component, message });
}

/**
 * Open the read-only index.db handle for candidate generation.
 *
 * Read-only on a WAL DB opens a snapshot — it never touches -shm writes. We
 * deliberately do NOT set `PRAGMA query_only` here (unlike io-worker): the
 * >10k-allowed-id path in `withDocIdRestriction` creates a TEMP TABLE, which
 * query_only forbids. `temp_store=MEMORY` keeps that temp table off disk;
 * `mmap_size=0` is the same belt-and-suspenders posture io-worker uses.
 * `openIndexDb(readonly:true)` already applies the cache-size + mmap pragmas
 * and, under encryption, opens the ciphered handle.
 */
function openSearchIndexConn(
  path: string,
  indexDbKeyHex: string | undefined,
  cacheSizeBytes: number | undefined,
): Db {
  const db = openIndexDb(path, {
    readonly: true,
    mmapBytes: 0,
    cacheSizeBytes: cacheSizeBytes ?? 64 * 1024 * 1024,
    ...(indexDbKeyHex ? { encryptionKey: Buffer.from(indexDbKeyHex, "hex") } : {}),
  });
  db.exec("PRAGMA temp_store = MEMORY");
  // A filtered search's candidate statements use the filter check's functions.
  registerFilterSqlFunctions(db);
  return db;
}

/** The lexical index sent before `init` finished, attached once the handle exists. */
let pendingLexical: LexicalIndexData | undefined;

/** The pool's shutdown flag (see `SearchInit.stopping`); set from `init`. */
let poolStopping: Int32Array | null = null;

function stopRequested(): boolean {
  return (
    state?.shuttingDown === true || (poolStopping !== null && Atomics.load(poolStopping, 0) !== 0)
  );
}

let state: {
  indexDb: Db;
  usearchRead: UsearchReadRegistry;
  /** The in-memory lexical ranker, kept current between calls. */
  lexical: LexicalIndexFollower;
  /** Helper threads for candidate rows, when `search.vector.compactRerank` is on. */
  rowReaders: ThreadedRowReaders | undefined;
  heartbeatInterval: ReturnType<typeof setInterval>;
  shuttingDown: boolean;
} | null = null;

async function handleInit(init: SearchInit): Promise<void> {
  if (state) {
    log("warn", "search-worker", "init received twice — ignoring");
    return;
  }
  poolStopping = new Int32Array(init.stopping);
  try {
    const indexDb = openSearchIndexConn(init.indexDbPath, init.indexDbKeyHex, init.cacheSizeBytes);
    // Its own versioned read router — follows `active_version` on `maybeRefresh`
    // (called inside runCandidateGen before each usearch.search), so an embedder
    // swap is picked up on this handle with no worker restart.
    const usearchRead = new UsearchReadRegistry(indexDb, init.configDir);

    const heartbeatInterval = setInterval(() => {
      post({ type: "heartbeat", ts: Date.now() });
    }, init.heartbeatIntervalMs);

    const lexical = new LexicalIndexFollower(indexDb, {
      onError: (err) =>
        log(
          "warn",
          "search-worker",
          `lexical index catch-up failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      onAlert: (alert) => post({ type: "lexicalIndexAlert", alert }),
      ...(init.lexicalDeltaMaxPostings !== undefined
        ? { maxDeltaPostings: init.lexicalDeltaMaxPostings }
        : {}),
    });
    const rowReaders =
      init.rowReaders === undefined
        ? undefined
        : new ThreadedRowReaders(
            init.rowReaders,
            resolveWorkerEntry("./row-reader-worker.ts", import.meta.url, "./register-tsx.mjs"),
            {
              indexDbPath: init.indexDbPath,
              backgroundWorkerNice: init.backgroundWorkerNice,
              ...(init.indexDbKeyHex ? { indexDbKeyHex: init.indexDbKeyHex } : {}),
            },
            (reason) => log("warn", "search-worker", `row reader stopped: ${reason}`),
          );
    state = { indexDb, usearchRead, lexical, rowReaders, heartbeatInterval, shuttingDown: false };
    if (pendingLexical) attachLexicalIndex(pendingLexical);

    // Yield CPU to real-time work under contention. Search candidate-gen is
    // user-facing, but it runs at the same OS priority as the main loop and the
    // embedder unless reniced; renicing DOWN lets the kernel prefer main-thread
    // work when cores are contended.
    const nice = deprioritizeBackgroundWorker(init.backgroundWorkerNice, "search", (m) =>
      log("warn", "search-worker", m),
    );
    log(
      "info",
      "search-worker",
      `ready — read-only index.db handle on ${init.indexDbPath} (${usearchRead.size()} vectors)` +
        (nice !== null ? ` (background nice ${nice})` : ""),
    );
    post({ type: "ready" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log("error", "search-worker", `init failed: ${msg}`);
    post({ type: "initError", error: msg });
  }
}

/** The warm-up, once the pool has asked for it; the pool asks each worker once. */
let temporalWarmUp: Promise<void> | null = null;

/**
 * Build the date recognizer's models one culture per event-loop turn, so a
 * search arriving meanwhile runs between two cultures rather than after all,
 * then tell the pool, which warms its workers one at a time.
 */
async function warmTemporalModels(): Promise<void> {
  const started = Date.now();
  try {
    for (const culture of TEMPORAL_INTENT_CULTURES) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!state || stopRequested()) return;
      warmTemporalIntent(culture);
    }
    log("info", "search-worker", `date recognizer ready in ${Date.now() - started}ms`);
  } catch (err) {
    log(
      "warn",
      "search-worker",
      `date recognizer warm-up failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    // Every way out ends this worker's turn, so the pool moves on to the next.
    post({ type: "temporalIntentWarm" });
  }
}

const CANCELLED = "search call cancelled: its caller gave up";

/** A checkpoint that throws once the pool has raised a call's cancel flag. */
function cancelCheck(cancelled: SharedArrayBuffer | undefined): () => void {
  if (!cancelled) return () => {};
  const flag = new Int32Array(cancelled);
  return () => {
    if (Atomics.load(flag, 0) !== 0) throw new Error(CANCELLED);
  };
}

/** Why a call taken off the queue is answered without running, or null when it runs. */
function refusal(checkpoint: () => void): string | null {
  if (!state) return "search-worker not initialized";
  if (stopRequested()) return "search-worker shutting down";
  try {
    checkpoint();
    return null;
  } catch {
    return CANCELLED;
  }
}

/**
 * Run one operation and post its result, timed the same way for every
 * operation: the FIFO wait since the pool posted it, then the run itself.
 */
function answer(
  id: number,
  enqueueMs: number,
  checkpoint: () => void,
  run: (live: NonNullable<typeof state>) => CandidateGenResult | TemporalIntent | null,
): void {
  // Stamp dequeue immediately so queueMs reflects the FIFO wait, computed even
  // on early-return failure paths. Mirrors io-worker.handleCall.
  const dequeueMs = Date.now();
  const queueMs = Math.max(0, dequeueMs - enqueueMs);

  const refused = refusal(checkpoint);
  if (refused !== null || !state) {
    post({
      type: "result",
      id,
      ok: false,
      error: refused ?? "search-worker not initialized",
      queueMs,
      execMs: 0,
      cpuUserUs: 0,
      cpuSystemUs: 0,
    });
    return;
  }
  const cpuBefore = process.threadCpuUsage();
  try {
    const value = run(state);
    const execMs = Date.now() - dequeueMs;
    const cpuDelta = process.threadCpuUsage(cpuBefore);
    post({
      type: "result",
      id,
      ok: true,
      value,
      queueMs,
      execMs,
      cpuUserUs: cpuDelta.user,
      cpuSystemUs: cpuDelta.system,
    });
  } catch (err) {
    const error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    const execMs = Date.now() - dequeueMs;
    const cpuDelta = process.threadCpuUsage(cpuBefore);
    post({
      type: "result",
      id,
      ok: false,
      error,
      queueMs,
      execMs,
      cpuUserUs: cpuDelta.user,
      cpuSystemUs: cpuDelta.system,
    });
  }
}

function attachLexicalIndex(data: LexicalIndexData): void {
  if (!state) {
    pendingLexical = data;
    return;
  }
  pendingLexical = undefined;
  state.lexical.attach(data);
  log("info", "search-worker", `lexical index attached (${data.docCount} chunks)`);
}

async function handleShutdown(): Promise<void> {
  if (!state) {
    post({ type: "shutdownComplete" });
    parentPort!.close();
    return;
  }
  if (state.shuttingDown) return;
  state.shuttingDown = true;

  clearInterval(state.heartbeatInterval);
  state.lexical.stop();
  await state.rowReaders?.close();
  try {
    state.usearchRead.close();
  } catch {
    /* best-effort */
  }
  try {
    state.indexDb.close();
  } catch {
    /* best-effort */
  }

  post({ type: "shutdownComplete" });
  parentPort!.close();
}

parentPort.on("message", (msg: MainToSearch) => {
  switch (msg.type) {
    case "init":
      void handleInit(msg);
      break;
    case "call": {
      const { request } = msg;
      const checkpoint = cancelCheck(msg.cancelled);
      answer(msg.id, msg.enqueueMs, checkpoint, (live) =>
        runCandidateGen(
          {
            indexDb: live.indexDb,
            usearchRead: live.usearchRead,
            lexicalRanker: live.lexical.ranker,
            rowReaders: live.rowReaders,
          },
          request,
          checkpoint,
        ),
      );
      break;
    }
    case "temporalIntent": {
      const { text, options } = msg;
      answer(msg.id, msg.enqueueMs, cancelCheck(msg.cancelled), () =>
        parseTemporalIntent(text, options),
      );
      break;
    }
    case "lexicalIndex":
      attachLexicalIndex(msg.data);
      break;
    case "warmTemporalIntent":
      temporalWarmUp ??= warmTemporalModels();
      break;
    case "shutdown":
      void handleShutdown();
      break;
    default:
      // Internal protocol — adding a new MainToSearch variant should
      // fail the build at this site.
      assertNever(msg);
  }
});
