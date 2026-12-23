// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Message types for the search worker (Slice 3B — search-worker relocation).
 *
 * The search worker is a read-only sibling of the io worker, but on a
 * different database and a different resource set: it owns a READ-ONLY
 * `index.db` handle plus its own {@link UsearchReadRegistry}, and runs the
 * synchronous candidate-generation core (`runCandidateGen`) off the main
 * event loop. Unlike the io worker it holds NO `omnesis.db` handle — the
 * pre-stage (person/source resolve) and the metadata hydration stay on main
 * (Scope X).
 *
 * Wire format mirrors the io/writer envelope (id-correlated call → result with
 * queueMs/execMs/cpu) so the pool's metrics + correlation code reads uniform
 * across workers. The one deliberate difference: each operation has its own
 * typed message (not a generic `op` + `args[]`) — `call` carries a
 * {@link CandidateGenRequest}, `temporalIntent` a query to read for the time
 * it names — and both answer with the same `result`.
 *
 * CRITICAL: the transport is the structured-clone `postMessage` algorithm,
 * NEVER JSON. The request's `queryVector` is a `Float32Array` and the result's
 * scores carry `Infinity`/`NaN` (min-max normalisation) while usearch keys are
 * `bigint`. `JSON.stringify` maps `Infinity`/`NaN`→`null` and throws on
 * `bigint`, so a JSON transport would silently corrupt rankings — the
 * transport-fidelity test guards this.
 */

import type { CandidateGenRequest, CandidateGenResult } from "../search/candidate-gen.js";
import type { LexicalIndexData } from "../search/lexical-index-data.js";
import type { LexicalIndexAlert } from "../search/lexical-index.js";
import type { TemporalIntent, TemporalIntentOptions } from "../search/temporal-intent.js";
import type { WorkerLogMessage } from "./protocol.js";
import type { RowReaderLink } from "./row-reader-protocol.js";

export type SearchInit = {
  type: "init";
  /** Path to the on-disk `index.db` the worker opens read-only. */
  indexDbPath: string;
  /** Hex encryption key for `index.db` under storage encryption (omitted when off). */
  indexDbKeyHex?: string;
  /** Page-cache budget in bytes for the read handle (defaults to 64 MiB). */
  cacheSizeBytes?: number;
  /** Config dir — the {@link UsearchReadRegistry} resolves usearch files under it. */
  configDir: string;
  heartbeatIntervalMs: number;
  /** OS nice for this compute thread (resolved on the main thread). */
  backgroundWorkerNice: number;
  /**
   * The lexical rankers' delta cap, `search.lexicalIndex.deltaMaxPostings`,
   * resolved on the main thread; a worker never reads config. Omitted, the
   * ranker's default.
   */
  lexicalDeltaMaxPostings?: number;
  /** The gateway's row readers; omitted, the worker reads every row itself. */
  rowReaders?: RowReaderLink;
  /**
   * One `Int32` the pool sets to 1 when it starts shutting down, shared by
   * every worker it spawns. A call the worker takes off its queue after that
   * is refused without running, so `shutdown` is answered as soon as the call
   * already running returns rather than after every call queued before it.
   */
  stopping: SharedArrayBuffer;
};

/**
 * Build the date recognizer's models now, so a later reading of a query's
 * temporal intent does not pay for them. Answered with `temporalIntentWarm`
 * once every culture is built, or once building one has failed.
 */
export type SearchWarmTemporalIntent = { type: "warmTemporalIntent" };

export type SearchCall = {
  type: "call";
  id: number;
  /** The fully structured-clone-safe candidate-gen request (never JSON-encoded). */
  request: CandidateGenRequest;
  /**
   * Wall-clock ms (Date.now()) when the pool called postMessage. The worker
   * subtracts its own dequeue time to compute the queue wait — the search
   * analogue of the io/writer fairness signal.
   */
  enqueueMs: number;
  /**
   * One `Int32` the pool sets to 1 once the caller has given up. The worker
   * reads it before the call starts and between its stages, and answers with
   * an error instead of finishing; a stage already running runs to its end.
   */
  cancelled?: SharedArrayBuffer;
};

/**
 * Read the time a query names (`parseTemporalIntent`). Everything the reading
 * depends on travels in `options`: the moment the query is asked, the asker's
 * zone, and how English numeric dates read.
 */
export type SearchTemporalIntentCall = {
  type: "temporalIntent";
  id: number;
  text: string;
  options: TemporalIntentOptions;
  enqueueMs: number;
  /** As {@link SearchCall.cancelled}. */
  cancelled?: SharedArrayBuffer;
};

/**
 * Attach the in-memory lexical index, replacing any earlier one. Its arrays live
 * on `SharedArrayBuffer`s, so every worker reads the one copy the builder made.
 */
export type SearchLexicalIndex = { type: "lexicalIndex"; data: LexicalIndexData };

export type MainToSearch =
  | SearchInit
  | SearchCall
  | SearchTemporalIntentCall
  | SearchLexicalIndex
  | SearchWarmTemporalIntent
  | { type: "shutdown" };

export type SearchResult =
  | {
      type: "result";
      id: number;
      ok: true;
      /** A `call`'s candidates, or a `temporalIntent`'s reading. */
      value: CandidateGenResult | TemporalIntent | null;
      /** Time (ms) the call sat in the worker's FIFO before running. */
      queueMs: number;
      /** Time (ms) the worker actually spent running the operation. */
      execMs: number;
      /** CPU time (µs) the op consumed in user-space JS. */
      cpuUserUs: number;
      /** CPU time (µs) the op consumed in kernel syscalls. */
      cpuSystemUs: number;
    }
  | {
      type: "result";
      id: number;
      ok: false;
      error: string;
      queueMs: number;
      execMs: number;
      cpuUserUs: number;
      cpuSystemUs: number;
    };

export type SearchToMain =
  | { type: "ready" }
  | { type: "initError"; error: string }
  | { type: "heartbeat"; ts: number }
  | { type: "temporalIntentWarm" }
  /** A lexical ranker on this worker wants a rebuild (see `LexicalIndexAlert`). */
  | { type: "lexicalIndexAlert"; alert: LexicalIndexAlert }
  | WorkerLogMessage
  | SearchResult
  | { type: "shutdownComplete" };
