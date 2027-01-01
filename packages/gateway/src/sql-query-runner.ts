// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever, createLogger, parseDuration, resolveWorkerEntry } from "@omnesis/core";
import { AddonSafeWorker } from "@omnesis/core/addon-safe-worker";
import type { SqliteQueryRead, SqliteQueryRequest } from "./sqlite-catalog.js";
import type {
  MainToSqlQuery,
  SqlQueryToMain,
  SqlQueryWorkerData,
} from "./workers/sql-query-protocol.js";
import type { Worker } from "node:worker_threads";

const log = createLogger("gateway:sql");

export const SQL_TIMEOUT_DEFAULT_MS = 15_000;
export const SQL_TIMEOUT_MIN_MS = 1_000;
export const SQL_TIMEOUT_MAX_MS = 60_000;
/** Environment override of `gateway.sql.timeout`, in milliseconds. */
export const SQL_TIMEOUT_ENV = "OMNESIS_SQL_TIMEOUT_MS";

/** Worker threads running queries at once. Each holds its own connection and page cache. */
export const SQL_WORKER_LIMIT = 2;
/** Queries waiting for a worker beyond those running. Past it, a query is refused at once. */
export const SQL_QUEUE_LIMIT = 32;
/**
 * A worker stopped at its deadline exits only once SQLite's current native call
 * returns: a thread cannot be interrupted inside it. Past this many such
 * threads still winding down, new queries are refused rather than piling more
 * threads onto a store they are each scanning.
 */
export const SQL_ABANDONED_LIMIT = 2;
/** A worker idle this long is retired; the next query starts a new one. */
const IDLE_RETIRE_MS = 60_000;

function clampTimeout(ms: number): number {
  return Math.min(SQL_TIMEOUT_MAX_MS, Math.max(SQL_TIMEOUT_MIN_MS, Math.trunc(ms)));
}

/**
 * How long a `POST /sql` query (`omnesis sql --db sqlite`) may take, in ms.
 * `OMNESIS_SQL_TIMEOUT_MS` (milliseconds) wins over `gateway.sql.timeout` (a
 * duration), which wins over 15 s. Either is clamped to 1 s .. 60 s. An empty
 * or non-numeric environment value is ignored, and so is a configured value
 * `parseDuration` refuses.
 */
export function resolveSqlTimeoutMs(
  configValue?: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[SQL_TIMEOUT_ENV]?.trim();
  if (raw) {
    const ms = Number(raw);
    if (Number.isFinite(ms)) return clampTimeout(ms);
  }
  if (configValue !== undefined) {
    try {
      return clampTimeout(parseDuration(configValue));
    } catch {
      // The schema's duration pattern admits bare numbers below 1000, which
      // `parseDuration` refuses as ambiguous; the default stands.
    }
  }
  return SQL_TIMEOUT_DEFAULT_MS;
}

/** The query did not answer within its time limit. */
export class SqlQueryTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    /** Whether it was still waiting for a worker when the time ran out. */
    readonly queued: boolean,
  ) {
    super(
      queued
        ? `SQL query waited for earlier queries and reached the ${timeoutMs} ms limit before it started`
        : `SQL query stopped at the ${timeoutMs} ms limit`,
    );
    this.name = "SqlQueryTimeoutError";
  }
}

/** Too many queries are running, waiting, or winding down; retry shortly. */
export class SqlQueryBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlQueryBusyError";
  }
}

/** The gateway is shutting down. */
export class SqlQueryRunnerClosedError extends Error {
  constructor() {
    super("SQL queries are closed: the gateway is shutting down");
    this.name = "SqlQueryRunnerClosedError";
  }
}

export interface SqlQueryRunnerOptions {
  /** Path of `omnesis.db`. */
  dbPath: string;
  /** SQLCipher key of `omnesis.db` as hex, absent when it is not encrypted. */
  keyHex?: string;
  /** Page-cache budget of each worker's connection (`gateway.readHandle.ioCacheSizeBytes`). */
  cacheSizeBytes?: number;
  /** OS nice value of the worker threads (`gateway.backgroundWorkerNice`). */
  backgroundWorkerNice: number;
  /** The time limit, read for each query so a configuration change applies to the next one. */
  timeoutMs: () => number;
}

interface Job {
  id: number;
  request: SqliteQueryRequest;
  resolve: (read: SqliteQueryRead) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  timeoutMs: number;
  slot: Slot | null;
}

interface Slot {
  worker: Worker;
  ready: boolean;
  job: Job | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Runs the operator's read-only SQL (`POST /sql`) on worker threads of its
 * own, under a time limit that covers the whole request: waiting for a worker,
 * starting one, and the query itself. better-sqlite3 cannot interrupt a running
 * statement, so a query past its limit is stopped by terminating its thread;
 * that is why these queries do not share the io workers, where a terminated
 * thread would take other reads with it. Each query here has a thread to
 * itself, and stopping one never touches another.
 *
 * The main thread only moves messages: the query runs and its answer is
 * serialized on the worker.
 */
export class SqlQueryRunner {
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private readonly abandoned = new Set<Worker>();
  private nextId = 1;
  private closed = false;

  constructor(private readonly options: SqlQueryRunnerOptions) {}

  run(request: SqliteQueryRequest): Promise<SqliteQueryRead> {
    if (this.closed) return Promise.reject(new SqlQueryRunnerClosedError());
    if (this.abandoned.size >= SQL_ABANDONED_LIMIT) {
      return Promise.reject(
        new SqlQueryBusyError(
          "Earlier SQL queries that ran out of time are still winding down; retry shortly",
        ),
      );
    }
    if (this.queue.length >= SQL_QUEUE_LIMIT) {
      return Promise.reject(
        new SqlQueryBusyError("Too many SQL queries are waiting; retry shortly"),
      );
    }
    const timeoutMs = this.options.timeoutMs();
    return new Promise<SqliteQueryRead>((resolve, reject) => {
      const job: Job = {
        id: this.nextId++,
        request,
        resolve,
        reject,
        timeoutMs,
        slot: null,
        timer: setTimeout(() => this.expire(job), timeoutMs),
      };
      this.queue.push(job);
      this.pump();
    });
  }

  /**
   * Threads running or starting (`live`), those of them that have opened the
   * store (`ready`), and threads stopped at a deadline that have not exited yet.
   */
  get threadCounts(): { live: number; ready: number; windingDown: number } {
    return {
      live: this.slots.length,
      ready: this.slots.filter((slot) => slot.ready).length,
      windingDown: this.abandoned.size,
    };
  }

  /**
   * Refuse every query still waiting or running and stop every thread. An idle
   * thread exits at once; one inside a native SQLite call exits when that call
   * returns, so its termination is not awaited, and the threads never hold
   * the process open.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const job of this.queue.splice(0)) this.settle(job, new SqlQueryRunnerClosedError());
    const idle: Promise<unknown>[] = [];
    for (const slot of this.slots.splice(0)) {
      this.clearIdle(slot);
      if (slot.job) {
        this.settle(slot.job, new SqlQueryRunnerClosedError());
        void slot.worker.terminate().catch(() => undefined);
      } else {
        idle.push(slot.worker.terminate().catch(() => undefined));
      }
    }
    for (const worker of this.abandoned) void worker.terminate().catch(() => undefined);
    await Promise.all(idle);
  }

  /** Hand waiting queries to idle threads, starting threads up to the limit. */
  private pump(): void {
    if (this.closed) return;
    while (this.queue.length > 0) {
      const slot = this.slots.find((s) => s.ready && !s.job);
      if (!slot) {
        const starting = this.slots.filter((s) => !s.ready).length;
        if (this.slots.length < SQL_WORKER_LIMIT && starting < this.queue.length) {
          this.spawn();
          continue;
        }
        return;
      }
      const job = this.queue.shift()!;
      this.clearIdle(slot);
      job.slot = slot;
      slot.job = job;
      const message: MainToSqlQuery = { id: job.id, sql: job.request.sql };
      if (job.request.limit !== undefined) message.limit = job.request.limit;
      slot.worker.postMessage(message);
    }
  }

  private spawn(): void {
    const entry = resolveWorkerEntry(
      "./workers/sql-query-worker.ts",
      import.meta.url,
      "./workers/register-tsx.mjs",
    );
    const data: SqlQueryWorkerData = {
      path: this.options.dbPath,
      backgroundWorkerNice: this.options.backgroundWorkerNice,
      ...(this.options.keyHex ? { keyHex: this.options.keyHex } : {}),
      ...(this.options.cacheSizeBytes !== undefined
        ? { cacheSizeBytes: this.options.cacheSizeBytes }
        : {}),
    };
    const worker = new AddonSafeWorker(entry.url, { execArgv: entry.execArgv, workerData: data });
    // An idle or abandoned thread must never hold the gateway process open.
    worker.unref();
    const slot: Slot = { worker, ready: false, job: null, idleTimer: null };
    this.slots.push(slot);

    worker.on("message", (message: SqlQueryToMain) => this.onMessage(slot, message));
    worker.on("error", (error) => log.warn(`SQL worker failed: ${error.message}`));
    worker.on("exit", () => this.onExit(slot));
  }

  private onMessage(slot: Slot, message: SqlQueryToMain): void {
    switch (message.type) {
      case "ready":
        if (!this.slots.includes(slot)) return;
        slot.ready = true;
        this.armIdle(slot);
        this.pump();
        return;
      case "initError":
        log.warn(`SQL worker could not open the store: ${message.message}`);
        this.dropSlot(slot);
        this.failQueuedIfNoneCanStart(`SQL worker could not open the store: ${message.message}`);
        return;
      case "log":
        log.warn(message.message);
        return;
      case "result": {
        const job = slot.job;
        if (!job || job.id !== message.id) return;
        slot.job = null;
        this.settle(job, null, message.read);
        this.armIdle(slot);
        this.pump();
        return;
      }
      default:
        assertNever(message);
    }
  }

  private onExit(slot: Slot): void {
    this.abandoned.delete(slot.worker);
    if (!this.slots.includes(slot)) return;
    // A thread the runner did not stop: it crashed, or failed while starting.
    const job = slot.job;
    const wasReady = slot.ready;
    this.dropSlot(slot);
    if (job) this.settle(job, new Error("SQL worker exited while running a query"));
    if (!wasReady) this.failQueuedIfNoneCanStart("SQL worker exited while starting");
    else this.pump();
  }

  /** The time limit ran out: drop a waiting query, or stop the thread running it. */
  private expire(job: Job): void {
    const error = new SqlQueryTimeoutError(job.timeoutMs, job.slot === null);
    if (job.slot === null) {
      const index = this.queue.indexOf(job);
      if (index !== -1) this.queue.splice(index, 1);
      this.settle(job, error);
      return;
    }
    const slot = job.slot;
    slot.job = null;
    this.abandoned.add(slot.worker);
    this.dropSlot(slot);
    log.warn(`SQL query stopped at the ${job.timeoutMs} ms limit; terminating its worker thread`);
    this.settle(job, error);
    this.pump();
  }

  /**
   * A thread failed before it could take a query. No thread is started in its
   * place: a store that cannot be opened would fail every replacement too. The
   * waiting queries stay for a thread that is ready or still starting; with
   * none left they fail at once rather than at their deadline. The next query
   * starts a thread again.
   */
  private failQueuedIfNoneCanStart(reason: string): void {
    if (this.slots.length > 0) return;
    for (const job of this.queue.splice(0)) this.settle(job, new Error(reason));
  }

  /** Forget a thread and stop it. */
  private dropSlot(slot: Slot): void {
    this.clearIdle(slot);
    const index = this.slots.indexOf(slot);
    if (index !== -1) this.slots.splice(index, 1);
    void slot.worker.terminate().catch(() => undefined);
  }

  private settle(job: Job, error: Error | null, read?: SqliteQueryRead): void {
    clearTimeout(job.timer);
    job.slot = null;
    if (error) job.reject(error);
    else job.resolve(read!);
  }

  private armIdle(slot: Slot): void {
    this.clearIdle(slot);
    slot.idleTimer = setTimeout(() => {
      slot.idleTimer = null;
      if (!slot.job && this.slots.includes(slot)) this.dropSlot(slot);
    }, IDLE_RETIRE_MS);
    slot.idleTimer.unref();
  }

  private clearIdle(slot: Slot): void {
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
  }
}
