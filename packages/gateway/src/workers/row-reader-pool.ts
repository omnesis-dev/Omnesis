// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The row reader threads every search worker shares, and how many there are.
 *
 * Readers make a search faster and never change its answer, so their number
 * may change at any moment. It follows the memory the gateway has to spare:
 * none run until a search arrives, a quiet spell stops them all, and in between
 * the pool re-reads the headroom at an interval. It gives readers up as soon as
 * memory is short, and adds them only when there is room beyond what keeps the
 * ones it has, so a headroom near a step does not start and stop threads.
 */

import { randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { createLogger, type WorkerEntry } from "@omnesis/core";
import { formatMemory } from "../memory-budget.js";
import type {
  MainToRowReader,
  RowReaderInit,
  RowReaderLink,
  RowReaderToMain,
} from "./row-reader-protocol.js";

const log = createLogger("gateway:row-readers");

const MIB = 1024 * 1024;

/** What one reader holds: its V8 isolate, SQLite handle and page cache. */
export const READER_BYTES = 24 * MIB;
/** Headroom each reader needs beyond the reserve: several times what it holds. */
const HEADROOM_PER_READER = 128 * MIB;
/** Extra headroom asked for before adding a reader. */
const GROW_MARGIN = 256 * MIB;

export interface RowReaderPoolOptions {
  entry: WorkerEntry;
  indexDbPath: string;
  indexDbKeyHex?: string;
  backgroundWorkerNice: number;
  /** Most readers to run (`search.parallelReads.maxThreads`). */
  maxThreads: number;
  /** Memory the gateway may still take, in bytes; read at every adjustment. */
  headroom: () => number;
  /** Headroom to leave to the rest of the gateway; below it no reader runs. */
  reserveBytes: number;
  /** Cores to assume; the host's when omitted. */
  cores?: number;
  /** How often the count is reconsidered while searches arrive. */
  adjustIntervalMs?: number;
  /** Time without a search after which every reader stops. */
  idleMs?: number;
  /** Failures without a reader coming up between them after which the pool gives up. */
  maxFailures?: number;
}

/** Readers a given headroom allows. */
export function readersFor(headroom: number, reserve: number, most: number): number {
  return Math.max(0, Math.min(most, Math.floor((headroom - reserve) / HEADROOM_PER_READER)));
}

interface Reader {
  worker: Worker;
  ready: boolean;
  stopping: boolean;
}

export class RowReaderPool {
  /** What a search worker is given to reach the readers. */
  readonly link: RowReaderLink;

  private readonly live: Int32Array;
  private readonly most: number;
  private readonly readers = new Set<Reader>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSearch = 0;
  private failures = 0;
  private closed = false;

  constructor(private readonly opts: RowReaderPoolOptions) {
    const live = new SharedArrayBuffer(4);
    this.live = new Int32Array(live);
    this.link = { channel: `omnesis-row-readers-${randomUUID()}`, live };
    this.most = Math.min(opts.maxThreads, opts.cores ?? availableParallelism());
  }

  /** Readers up or starting. */
  get size(): number {
    let n = 0;
    for (const reader of this.readers) if (!reader.stopping) n++;
    return n;
  }

  /** A search is coming. Starts the readers when none run; cheap otherwise. */
  touch(): void {
    if (this.closed || this.most === 0) return;
    this.lastSearch = Date.now();
    if (this.timer) return;
    this.timer = setInterval(() => this.adjust(), this.opts.adjustIntervalMs ?? 10_000);
    this.timer.unref();
    this.adjust();
  }

  /** Bring the count in line with the headroom, or to zero after a quiet spell. */
  adjust(): void {
    if (this.closed) return;
    const idle = Date.now() - this.lastSearch >= (this.opts.idleMs ?? 5 * 60_000);
    if (idle && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const size = this.size;
    // What the readers hold themselves is not a reason to stop them.
    const headroom = this.opts.headroom() + size * READER_BYTES;
    const keep = idle ? 0 : readersFor(headroom, this.opts.reserveBytes, this.most);
    const grow = idle ? 0 : readersFor(headroom - GROW_MARGIN, this.opts.reserveBytes, this.most);
    const target = keep < size ? keep : Math.max(size, grow);
    if (target === size) return;
    log.info(
      `row readers ${size} -> ${target} (${idle ? "no recent search" : `${formatMemory(Math.max(0, headroom))} headroom`})`,
    );
    for (let n = size; n < target; n++) this.start();
    let surplus = size - target;
    for (const reader of this.readers) {
      if (surplus <= 0) break;
      if (reader.stopping) continue;
      this.stop(reader);
      surplus--;
    }
  }

  /** Stop every reader; resolves once their threads have ended. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all(
      [...this.readers].map(
        (reader) =>
          new Promise<void>((resolve) => {
            reader.worker.once("exit", () => resolve());
            this.stop(reader);
          }),
      ),
    );
  }

  private start(): void {
    const { entry, indexDbPath, indexDbKeyHex, backgroundWorkerNice } = this.opts;
    const worker = new Worker(entry.url, {
      execArgv: entry.execArgv,
      workerData: {
        channel: this.link.channel,
        indexDbPath,
        backgroundWorkerNice,
        ...(indexDbKeyHex ? { indexDbKeyHex } : {}),
      } satisfies RowReaderInit,
    });
    worker.unref();
    const reader: Reader = { worker, ready: false, stopping: false };
    this.readers.add(reader);
    let reason: string | undefined;
    worker.on("message", (msg: RowReaderToMain) => {
      if (msg !== "ready" || reader.stopping) return;
      reader.ready = true;
      this.failures = 0;
      Atomics.add(this.live, 0, 1);
    });
    worker.on("error", (err) => {
      reason = err instanceof Error ? err.message : String(err);
    });
    worker.on("exit", (code) => {
      this.readers.delete(reader);
      this.discount(reader);
      if (reader.stopping) return;
      this.failures++;
      log.warn(`row reader stopped: ${reason ?? `exit code ${code}`}`);
      if (this.failures < (this.opts.maxFailures ?? 16) || this.closed) return;
      log.error("row readers keep failing; searches read their rows alone until the next restart");
      void this.close();
    });
  }

  private stop(reader: Reader): void {
    if (reader.stopping) return;
    this.discount(reader);
    reader.stopping = true;
    reader.worker.postMessage("stop" satisfies MainToRowReader);
  }

  /** Stop counting a reader, so searches no longer expect it. */
  private discount(reader: Reader): void {
    if (!reader.ready) return;
    reader.ready = false;
    Atomics.sub(this.live, 0, 1);
  }
}
