// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * SearchWorkerPool — pool of N search workers, each owning its own read-only
 * `index.db` handle + {@link UsearchReadRegistry}, driving the synchronous
 * candidate-generation core off the main event loop (Slice 3B).
 *
 * Unlike the io/writer/cpu pools, this pool is NOT a Scheduler `TaskRunner`:
 * the search hot path calls it DIRECTLY from `SearchPipeline`, bypassing
 * admission control and reserved slots. Search must be
 * a direct, low-latency call with a synchronous saturation gate — the
 * scheduler's queueing machinery is the wrong shape for it. So the pool lives
 * here next to its worker + protocol, exposes `isReady`/`isDisposed`/
 * `inflightCount`/`maxInflightBeforeFallback` for the pipeline's delegate-or-
 * fallback gate, and the pipeline holds it directly.
 *
 * Calls beyond the workers' capacity queue here, on the main thread, and each
 * goes to the first worker that is free: candidate generation holds its thread
 * for the whole query, so a worker runs one call at a time, and running it on
 * the main thread instead would stall every request and WebSocket the gateway
 * serves.
 *
 * A call made for background work (`workIsBackground`) waits behind every other
 * call, reads its rows without the row readers, and gives its worker up: when
 * another call finds no worker free, the background one stops at its next
 * checkpoint and runs again later. That happens a few times at most, so a
 * background call always ends.
 *
 * A call whose caller's `AbortSignal` fires while it waits is taken off the
 * queue and rejected with the signal's reason, never sent. One already running
 * cannot be stopped — neither a SQLite statement nor a usearch call can be
 * interrupted, and a worker is never terminated to stop one — so the caller is
 * rejected at once, the worker is told through a shared flag (it checks it
 * between stages and bounded filtered-search batches), and the answer, when it
 * comes, is discarded. Filtered candidate calls have a wall-clock budget that
 * includes waiting for initial worker capacity and queue admission.
 *
 * On a worker problem (init failure, crash, exit, rejected call) the pipeline
 * degrades to running the IDENTICAL `runCandidateGen` inline on the main
 * thread — search is never failed by a worker fault; it just loses the
 * event-loop de-blocking for that query. An operator can also opt into a
 * saturation fallback with `maxInflightBeforeFallback`.
 *
 * A slot whose worker has reported ready at least once is respawned whenever
 * that worker dies — by exit or by error, and whether or not `start()` has
 * settled yet. Calls route only to slots whose current worker is ready, so
 * the surviving workers keep serving while the replacement boots. The respawn
 * is bounded: a slot whose worker keeps dying without `respawnStableMs` of
 * service in between waits out an exponential backoff between attempts and is
 * abandoned after `maxRespawnStreak` of them, so a worker that crashes on
 * start cannot spin. `start()` resolves once every slot has reported ready at
 * least once, and rejects when a slot fails — exits, errors or reports
 * `initError` — before it ever reported ready: such a slot is not respawned,
 * and what becomes of the pool is the caller's to decide.
 *
 * `dispose()` never terminates a worker that may be inside a native call. A
 * thread terminated inside a usearch call aborts the whole process: the
 * addon's next Node-API call fails, and node-addon-api's C++ exception for
 * that failure cannot be handed to JavaScript, so `std::terminate` runs. The
 * pool raises a shared flag that makes every worker refuse the calls it has
 * not started, asks each worker to shut down, and stops a thread only after it
 * has acknowledged, which it does as soon as the call it is running returns.
 * There is no deadline after which the pool terminates anyway; the caller
 * bounds how long it waits (the gateway, by its shutdown budget).
 *
 * The pool also reads each query's temporal intent (`temporalIntent`), so the
 * date recognizer runs on the workers. A reading asked for while the pool is
 * still starting waits (for a bounded time) for its first worker instead of
 * being refused: the caller's fallback would run the recognizer on the main
 * thread, and building its models there is the stall the workers exist to
 * avoid. Each worker holds its own models, a few tens of megabytes.
 */

import { assertNever, createLogger } from "@omnesis/core";
import { AddonSafeWorker } from "@omnesis/core/addon-safe-worker";
import { ambientAnswerProfiler, type AnswerProfiler } from "../privacy/answer-profile.js";
import { workIsBackground } from "../priority.js";
import { shutdownWorker } from "./shutdown-worker.js";
import type { LexicalIndexData } from "../search/lexical-index-data.js";
import type { LexicalIndexAlert } from "../search/lexical-index.js";
import type { CandidateGenRequest, CandidateGenResult } from "../search/candidate-gen.js";
import type { TemporalIntent, TemporalIntentOptions } from "../search/temporal-intent.js";
import type { RowReaderPool } from "./row-reader-pool.js";
import type { MainToSearch, SearchInit, SearchToMain } from "./search-protocol.js";
import type { Worker } from "node:worker_threads";

const log = createLogger("gateway:search-pool");

export interface SearchWorkerPoolOptions {
  indexDbPath: string;
  indexDbKeyHex?: string;
  configDir: string;
  /** Page-cache budget in bytes for each worker's read handle. */
  cacheSizeBytes?: number;
  /** Number of worker threads. Must be >= 1 (0 disables the pool at the call site). */
  concurrency: number;
  /**
   * When set and the inflight call count reaches it, the pipeline runs inline
   * on main instead of queueing on the workers. Unset, calls always queue.
   */
  maxInflightBeforeFallback?: number;
  heartbeatIntervalMs?: number;
  heartbeatWarnGapMs?: number;
  workerUrl: URL;
  workerExecArgv?: string[];
  /** Delay before the first respawn of a slot; doubles per consecutive crash. */
  respawnBaseDelayMs?: number;
  /** Ceiling on the respawn delay. */
  respawnMaxDelayMs?: number;
  /** Service time after which a worker's next crash starts a fresh streak. */
  respawnStableMs?: number;
  /** Respawns allowed in one streak before the slot is abandoned. */
  maxRespawnStreak?: number;
  /**
   * Whether `warmDateRecognizers()` builds the date recognizer's models on the
   * workers. Off when the temporal lane is.
   */
  warmTemporalIntent?: boolean;
  /** How long a temporal-intent reading waits for a starting pool's first worker. */
  startWaitMs?: number;
  /** Wall-clock budget, including queue wait, for filtered candidate generation. */
  filteredTimeoutMs?: number;
  /**
   * A worker's lexical ranker wants a rebuild (see `LexicalIndexAlert`);
   * `worker` is its slot. Called only once a lexical index has been set.
   */
  onLexicalIndexAlert?: (alert: LexicalIndexAlert, worker: number) => void;
  /** Each worker's lexical delta cap (see `SearchInit.lexicalDeltaMaxPostings`). */
  lexicalDeltaMaxPostings?: number;
  /** Threads that share the workers' row reads. The pool tells them of searches and closes them. */
  rowReaders?: RowReaderPool;
}

/** Times a background call gives its worker up before it is left to finish. */
const MAX_PREEMPTIONS = 3;

interface Pending {
  readonly id: number;
  /** Nobody waits for the answer; see the module comment. */
  readonly background: boolean;
  /** How often this call has given its worker up. */
  preemptions: number;
  /** Told to give up the worker it is on; back in the queue once the worker answers. */
  preempting: boolean;
  /** The worker running the call; null while it waits in the queue. */
  slot: WorkerSlot | null;
  readonly message: MainToSearch;
  resolve: (value: CandidateGenResult | TemporalIntent | null) => void;
  reject: (err: unknown) => void;
  /** The caller has been answered: by the worker, by a failure, or by its abort. */
  settled: boolean;
  /** Raised for the worker when the caller gives up; see `SearchCall.cancelled`. */
  readonly cancelled: Int32Array;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: () => void;
  /**
   * Profiler captured at enqueue time. The reply lands in a `message`
   * handler outside any request's async context, so the ambient lookup
   * would always miss — the reference travels with the pending entry.
   */
  profiler: AnswerProfiler | undefined;
  /** The queue name the call's span is recorded under. */
  span: string;
}

interface WorkerSlot {
  readonly index: number;
  /** Null while the slot waits out a respawn delay or has been abandoned. */
  worker: Worker | null;
  /** The current worker has reported `ready` and may take calls. */
  ready: boolean;
  /**
   * Some worker in this slot has reported `ready` — kept across respawns.
   * Such a slot is respawned when its worker dies; one that never came up
   * fails `start()` instead.
   */
  everReady: boolean;
  /** When the current worker reported ready; null until it does. */
  readySince: number | null;
  /** The call the current worker is running; a worker runs one at a time. */
  call: Pending | null;
  /** Consecutive crashes not separated by `respawnStableMs` of service. */
  crashStreak: number;
  respawnTimer: ReturnType<typeof setTimeout> | null;
  lastHeartbeat: number;
  heartbeatCheck: ReturnType<typeof setInterval> | null;
  unresponsiveSince: number | null;
  /** Where the current worker's date recognizer models stand; a new worker starts cold. */
  temporal: "cold" | "warming" | "warm";
}

/**
 * The candidate with the fewest calls in flight. Ties rotate with `turn`, so an
 * idle pool spreads calls across workers as round-robin would.
 */
export function leastLoaded<T>(candidates: readonly T[], inflight: readonly T[], turn: number): T {
  const load = new Map<T, number>();
  for (const s of inflight) load.set(s, (load.get(s) ?? 0) + 1);
  let best = candidates[turn % candidates.length];
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[(turn + i) % candidates.length];
    if ((load.get(c) ?? 0) < (load.get(best) ?? 0)) best = c;
  }
  return best;
}

export class SearchWorkerPool {
  readonly concurrency: number;
  readonly maxInflightBeforeFallback: number;

  private slots: WorkerSlot[] = [];
  private ready = false;
  /** `start()`'s promise has resolved or rejected; it settles once. */
  private readySettled = false;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private rejectReady!: (err: Error) => void;
  /** Settles when the first worker reports ready, or when `start()` fails first. */
  private firstReadyPromise: Promise<void>;
  private resolveFirstReady!: () => void;
  private rejectFirstReady!: (err: Error) => void;
  private nextId = 1;
  /** Calls a worker is running, by id. */
  private inflight = new Map<number, Pending>();
  /** Calls waiting for a free worker, oldest first. */
  private queue: Pending[] = [];
  /** The lexical index every worker ranks with; re-sent to respawned workers. */
  private lexicalIndex: LexicalIndexData | undefined;
  /** `warmDateRecognizers()` was called: every worker, respawned ones too, is to be warmed. */
  private temporalWarmRequested = false;
  /** Set to 1 by `dispose()`; every worker shares it (see `SearchInit.stopping`). */
  private readonly stopping = new Int32Array(new SharedArrayBuffer(4));
  private readonly opts: Required<
    Omit<
      SearchWorkerPoolOptions,
      | "indexDbKeyHex"
      | "cacheSizeBytes"
      | "onLexicalIndexAlert"
      | "lexicalDeltaMaxPostings"
      | "rowReaders"
    >
  > & {
    indexDbKeyHex: string | undefined;
    cacheSizeBytes: number | undefined;
    onLexicalIndexAlert: SearchWorkerPoolOptions["onLexicalIndexAlert"];
    lexicalDeltaMaxPostings: number | undefined;
    rowReaders: RowReaderPool | undefined;
  };

  constructor(opts: SearchWorkerPoolOptions) {
    this.concurrency = Math.max(1, opts.concurrency);
    this.maxInflightBeforeFallback =
      opts.maxInflightBeforeFallback === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(1, opts.maxInflightBeforeFallback);
    this.opts = {
      indexDbPath: opts.indexDbPath,
      indexDbKeyHex: opts.indexDbKeyHex,
      configDir: opts.configDir,
      cacheSizeBytes: opts.cacheSizeBytes,
      concurrency: this.concurrency,
      maxInflightBeforeFallback: this.maxInflightBeforeFallback,
      heartbeatIntervalMs: opts.heartbeatIntervalMs ?? 5_000,
      heartbeatWarnGapMs: opts.heartbeatWarnGapMs ?? 30_000,
      workerUrl: opts.workerUrl,
      workerExecArgv: opts.workerExecArgv ?? [],
      respawnBaseDelayMs: opts.respawnBaseDelayMs ?? 1_000,
      respawnMaxDelayMs: opts.respawnMaxDelayMs ?? 30_000,
      respawnStableMs: opts.respawnStableMs ?? 60_000,
      maxRespawnStreak: opts.maxRespawnStreak ?? 5,
      warmTemporalIntent: opts.warmTemporalIntent ?? false,
      startWaitMs: opts.startWaitMs ?? 5_000,
      filteredTimeoutMs: opts.filteredTimeoutMs ?? 30_000,
      onLexicalIndexAlert: opts.onLexicalIndexAlert,
      lexicalDeltaMaxPostings: opts.lexicalDeltaMaxPostings,
      rowReaders: opts.rowReaders,
    };
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.firstReadyPromise = new Promise<void>((resolve, reject) => {
      this.resolveFirstReady = resolve;
      this.rejectFirstReady = reject;
    });
    // Awaited only by readings asked for during start; a failed start is
    // reported through `start()` itself.
    this.firstReadyPromise.catch(() => {});
  }

  /** True while at least one worker has reported `ready`. Read by the pipeline's gate. */
  get isReady(): boolean {
    return this.ready && !this.disposed;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** True from `start()` until it settles: no worker has reported ready yet, and none has failed. */
  get isStarting(): boolean {
    return this.slots.length > 0 && !this.readySettled && !this.ready && !this.disposed;
  }

  /**
   * Calls of either operation not yet answered, queued or running — the
   * synchronous saturation signal. A running call whose caller gave up counts
   * until its worker is free again.
   */
  get inflightCount(): number {
    return this.inflight.size + this.queue.length;
  }

  async start(): Promise<void> {
    if (this.disposed) throw new Error("search worker pool disposed");
    if (this.slots.length > 0) return this.readyPromise;

    for (let i = 0; i < this.concurrency; i++) {
      const slot: WorkerSlot = {
        index: i,
        worker: null,
        ready: false,
        everReady: false,
        readySince: null,
        call: null,
        crashStreak: 0,
        respawnTimer: null,
        lastHeartbeat: 0,
        heartbeatCheck: null,
        unresponsiveSince: null,
        temporal: "cold",
      };
      this.slots.push(slot);
      this.spawn(slot);

      slot.heartbeatCheck = setInterval(() => {
        if (!slot.lastHeartbeat) return;
        const gap = Date.now() - slot.lastHeartbeat;
        if (gap > this.opts.heartbeatWarnGapMs && slot.unresponsiveSince === null) {
          slot.unresponsiveSince = Date.now();
          log.warn(
            `search worker ${i} unresponsive (last heartbeat ${Math.round(gap / 1000)}s ago)`,
          );
        }
      }, this.opts.heartbeatIntervalMs);
      slot.heartbeatCheck.unref?.();
    }

    log.info(`starting ${this.concurrency} search worker(s)`);
    await this.readyPromise;
  }

  /**
   * A search has begun and will call {@link candidateGen} once its query is
   * embedded, which is time enough for row readers to start. A background
   * search uses none, so it starts none.
   */
  expectSearch(): void {
    if (!this.disposed && !workIsBackground()) this.opts.rowReaders?.touch();
  }

  /**
   * Run candidate generation on the first worker that is free, so a fast query
   * never waits behind a slow one while another worker sits idle, and
   * correlate the reply by id. A starting pool waits for its first ready
   * worker. Rejects if the pool is disposed, no worker is ready, or the worker
   * fails, and with `signal`'s reason once it aborts. Unfiltered callers
   * (`SearchPipeline.candidateGen`) fall back to the identical
   * `runCandidateGen` on main; filtered callers require worker execution.
   */
  async candidateGen(
    request: CandidateGenRequest,
    signal?: AbortSignal,
  ): Promise<CandidateGenResult> {
    const background = workIsBackground();
    if (request.scopeAuthorization?.filters.length) {
      const deadline = AbortSignal.timeout(this.opts.filteredTimeoutMs);
      signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    }
    if (this.isStarting)
      await this.firstReady(request.scopeAuthorization?.filters.length ? signal : undefined);
    return (await this.dispatch(
      "search-worker",
      (id, enqueueMs, cancelled) => ({
        type: "call",
        id,
        request,
        background,
        enqueueMs,
        cancelled,
      }),
      signal,
    )) as CandidateGenResult;
  }

  /**
   * Read the time a query names on a worker — the same `parseTemporalIntent`
   * the caller would run, over the same text and options. While `start()` has
   * not settled it waits up to `startWaitMs` for the first worker to report
   * ready. Rejects like
   * {@link candidateGen}, and when the pool fails to start.
   */
  async temporalIntent(
    text: string,
    options: TemporalIntentOptions,
    signal?: AbortSignal,
  ): Promise<TemporalIntent | null> {
    if (this.isStarting) await this.firstReady();
    return (await this.dispatch(
      "search-worker:temporal-intent",
      (id, enqueueMs, cancelled) => ({
        type: "temporalIntent",
        id,
        text,
        options,
        enqueueMs,
        cancelled,
      }),
      signal,
    )) as TemporalIntent | null;
  }

  /**
   * Build the date recognizer's models on every worker, one worker at a time,
   * and on each worker that replaces a dead one. Building them takes a second
   * or more of CPU per worker, so all workers at once would occupy as many
   * cores just as the gateway starts serving; one at a time occupies one.
   * Readings are dispatched as always meanwhile, and one that reaches a worker
   * that is not warm yet builds the models it needs there.
   */
  warmDateRecognizers(): void {
    if (!this.opts.warmTemporalIntent || this.disposed) return;
    this.temporalWarmRequested = true;
    this.warmNextWorker();
  }

  /** Ask the next ready, cold worker to warm, unless one is warming already. */
  private warmNextWorker(): void {
    if (!this.temporalWarmRequested || this.disposed) return;
    if (this.slots.some((s) => s.temporal === "warming")) return;
    const next = this.slots.find((s) => s.ready && s.worker !== null && s.temporal === "cold");
    if (!next) return;
    next.temporal = "warming";
    next.worker!.postMessage({ type: "warmTemporalIntent" } satisfies MainToSearch);
  }

  /**
   * The first worker's `ready`, waited for at most `startWaitMs`: a worker that
   * never answers its `init` must not hold every search that names a time.
   */
  private async firstReady(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const aborted = signal
      ? new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
        })
      : new Promise<never>(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`no search worker reported ready within ${this.opts.startWaitMs}ms`)),
        this.opts.startWaitMs,
      );
      timer.unref?.();
    });
    try {
      await Promise.race([this.firstReadyPromise, timeout, aborted]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Queue one operation for the first free worker and correlate its reply by
   * id. `enqueueMs` is stamped now, so the worker's `queueMs` counts the wait
   * here as well as on its own port.
   */
  private dispatch(
    span: string,
    message: (id: number, enqueueMs: number, cancelled: SharedArrayBuffer) => MainToSearch,
    signal: AbortSignal | undefined,
  ): Promise<CandidateGenResult | TemporalIntent | null> {
    if (this.disposed) return Promise.reject(new Error("search worker pool disposed"));
    if (this.slots.length === 0) return Promise.reject(new Error("search worker pool not started"));
    if (!this.slots.some((s) => s.ready && s.worker !== null)) {
      return Promise.reject(new Error("no search worker is ready"));
    }
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = this.nextId++;
    const cancelled = new SharedArrayBuffer(4);
    // Captured here, in the caller's async chain: the reply handler cannot
    // see the ambient profiler (cross-thread event), so the reference
    // travels with the pending entry.
    const profiler = ambientAnswerProfiler();
    return new Promise((resolve, reject) => {
      const call: Pending = {
        id,
        background: workIsBackground(),
        preemptions: 0,
        preempting: false,
        slot: null,
        message: message(id, Date.now(), cancelled),
        resolve,
        reject,
        settled: false,
        cancelled: new Int32Array(cancelled),
        signal,
        onAbort: () => this.abandon(call),
        profiler,
        span,
      };
      signal?.addEventListener("abort", call.onAbort, { once: true });
      this.queue.push(call);
      this.pump();
      this.preemptBackground();
    });
  }

  /** The next call to run: the oldest somebody waits for, else the oldest. */
  private takeNext(): Pending {
    const waitedFor = this.queue.findIndex((call) => !call.background);
    return this.queue.splice(Math.max(0, waitedFor), 1)[0];
  }

  /** Have background calls give up a worker for each call somebody waits for that found none. */
  private preemptBackground(): void {
    const running = [...this.inflight.values()];
    let wanted =
      this.queue.filter((call) => !call.background).length -
      running.filter((call) => call.preempting).length;
    for (const call of running) {
      if (wanted <= 0) return;
      if (!call.background || call.settled || call.preempting) continue;
      if (call.preemptions >= MAX_PREEMPTIONS) continue;
      call.preempting = true;
      call.preemptions++;
      Atomics.store(call.cancelled, 0, 1);
      wanted--;
    }
  }

  /**
   * Hand queued calls to free workers, rotating among free workers: calls
   * somebody waits for first, each kind oldest first.
   */
  private pump(): void {
    while (!this.disposed && this.queue.length > 0) {
      const free = this.slots.filter((s) => s.ready && s.worker !== null && s.call === null);
      if (free.length === 0) return;
      const call = this.takeNext();
      const slot = leastLoaded(free, [], call.id);
      call.slot = slot;
      slot.call = call;
      this.inflight.set(call.id, call);
      slot.worker!.postMessage(call.message);
    }
  }

  /** The caller's signal fired: withdraw a queued call, or let a running one finish unheard. */
  private abandon(call: Pending): void {
    if (call.settled) return;
    Atomics.store(call.cancelled, 0, 1);
    const queued = this.queue.indexOf(call);
    if (queued >= 0) this.queue.splice(queued, 1);
    this.settle(call, () => call.reject(call.signal!.reason));
  }

  /** Answer the caller once, and stop listening to its signal. */
  private settle(call: Pending, answer: () => void): void {
    if (call.settled) return;
    call.settled = true;
    call.signal?.removeEventListener("abort", call.onAbort);
    answer();
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    Atomics.store(this.stopping, 0, 1);
    this.rejectFirstReady(new Error("search worker pool disposed"));
    this.rejectQueued(new Error("search worker pool shut down"));
    this.disposePromise = this.shutdownWorkers();
    return this.disposePromise;
  }

  private async shutdownWorkers(): Promise<void> {
    try {
      const outcomes = await Promise.allSettled(
        this.slots.map((slot) => {
          if (slot.heartbeatCheck) clearInterval(slot.heartbeatCheck);
          if (slot.respawnTimer) clearTimeout(slot.respawnTimer);
          slot.respawnTimer = null;
          const worker = slot.worker;
          if (!worker) return Promise.resolve();
          return shutdownWorker(
            worker,
            () => worker.postMessage({ type: "shutdown" } satisfies MainToSearch),
            () =>
              log.warn(
                `search worker ${slot.index} shutdown is waiting for the call it is running to return`,
              ),
            { waitForNativeDrain: true },
          );
        }),
      );
      await this.opts.rowReaders?.close();
      const failure = outcomes.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    } finally {
      this.rejectAllInflight(new Error("search worker pool shut down"));
    }
  }

  /**
   * Hand every worker the lexical index, replacing any earlier one. The arrays
   * are shared memory, so this costs no copy; a worker spawned later receives
   * the same index right after its `init`.
   */
  setLexicalIndex(data: LexicalIndexData): void {
    this.lexicalIndex = data;
    for (const slot of this.slots) {
      slot.worker?.postMessage({ type: "lexicalIndex", data } satisfies MainToSearch);
    }
  }

  // ────────────────────────────────────────────────────────────────────

  /** Boot a worker into `slot` — at start and again after a crash. */
  private spawn(slot: WorkerSlot): void {
    const worker = new AddonSafeWorker(this.opts.workerUrl, { execArgv: this.opts.workerExecArgv });
    slot.worker = worker;
    slot.ready = false;
    slot.readySince = null;
    slot.lastHeartbeat = 0;
    slot.unresponsiveSince = null;
    slot.temporal = "cold";

    // A worker that has been replaced may still have messages queued; only the
    // slot's current worker speaks for it.
    worker.on("message", (msg: SearchToMain) => {
      if (slot.worker === worker) this.handleMessage(slot, msg);
    });
    worker.on("error", (err) => {
      log.error(`search worker ${slot.index} error: ${err.message ?? err}`);
      // Fail safe: a faulted worker stops taking calls at once so the
      // pipeline's gate runs candidate-gen on main rather than posting to a
      // thread that is about to exit. The exit that follows decides the
      // slot's fate; the error is only recorded here so that a slot which
      // never came up fails `start()` with the fault rather than the exit code.
      this.markDown(slot, new Error(`search worker error: ${err.message ?? err}`));
      if (!slot.everReady) this.rejectStart(err);
    });
    worker.on("exit", (code) => {
      if (slot.worker !== worker) return;
      if (!this.disposed) {
        log.error(`search worker ${slot.index} exited unexpectedly with code=${code}`);
      }
      this.markDown(slot, new Error(`search worker exited code=${code}`));
      if (this.disposed) return;
      if (slot.everReady) {
        this.scheduleRespawn(slot);
      } else {
        this.rejectStart(
          new Error(`search worker ${slot.index} exited code=${code} before reporting ready`),
        );
      }
    });

    const init: SearchInit = {
      type: "init",
      indexDbPath: this.opts.indexDbPath,
      configDir: this.opts.configDir,
      heartbeatIntervalMs: this.opts.heartbeatIntervalMs,
      stopping: this.stopping.buffer,
      ...(this.opts.indexDbKeyHex ? { indexDbKeyHex: this.opts.indexDbKeyHex } : {}),
      ...(this.opts.cacheSizeBytes != null ? { cacheSizeBytes: this.opts.cacheSizeBytes } : {}),
      ...(this.opts.lexicalDeltaMaxPostings !== undefined
        ? { lexicalDeltaMaxPostings: this.opts.lexicalDeltaMaxPostings }
        : {}),
      ...(this.opts.rowReaders ? { rowReaders: this.opts.rowReaders.link } : {}),
    };
    worker.postMessage(init);
    if (this.lexicalIndex) {
      worker.postMessage({ type: "lexicalIndex", data: this.lexicalIndex } satisfies MainToSearch);
    }
  }

  /**
   * Take a slot out of rotation and fail the call it was serving. Queued calls
   * wait for the workers still up; with none left they fail too, and the
   * pipeline runs them on the main thread.
   */
  private markDown(slot: WorkerSlot, err: Error): void {
    slot.ready = false;
    slot.lastHeartbeat = 0;
    slot.unresponsiveSince = null;
    // Its replacement starts cold; meanwhile another worker may take the turn.
    slot.temporal = "cold";
    this.warmNextWorker();
    this.ready = this.slots.some((s) => s.ready);
    const call = slot.call;
    slot.call = null;
    if (call) {
      this.inflight.delete(call.id);
      this.settle(call, () => call.reject(err));
    }
    if (!this.ready) this.rejectQueued(err);
  }

  /**
   * Queue a replacement for a dead worker, or abandon the slot when the
   * streak says the replacement would die the same way.
   */
  private scheduleRespawn(slot: WorkerSlot): void {
    const servedMs = slot.readySince === null ? 0 : Date.now() - slot.readySince;
    slot.crashStreak = servedMs >= this.opts.respawnStableMs ? 1 : slot.crashStreak + 1;
    slot.worker = null;
    slot.readySince = null;

    const { maxRespawnStreak, respawnBaseDelayMs, respawnMaxDelayMs, respawnStableMs } = this.opts;
    if (slot.crashStreak > maxRespawnStreak) {
      log.error(
        `search worker ${slot.index} crashed ${slot.crashStreak} times without ${respawnStableMs}ms of service between — ` +
          `not respawning it again; its share of candidate generation runs on the main thread until the gateway restarts`,
      );
      return;
    }
    const delayMs = Math.min(respawnBaseDelayMs * 2 ** (slot.crashStreak - 1), respawnMaxDelayMs);
    log.info(
      `search worker ${slot.index} respawning in ${delayMs}ms (crash ${slot.crashStreak}/${maxRespawnStreak})`,
    );
    slot.respawnTimer = setTimeout(() => {
      slot.respawnTimer = null;
      if (this.disposed) return;
      this.spawn(slot);
    }, delayMs);
    slot.respawnTimer.unref?.();
  }

  private resolveStart(): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.resolveReady();
  }

  private rejectStart(err: Error): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.rejectReady(err);
    this.rejectFirstReady(err);
  }

  private handleMessage(slot: WorkerSlot, msg: SearchToMain): void {
    switch (msg.type) {
      case "ready":
        slot.ready = true;
        slot.everReady = true;
        slot.readySince = Date.now();
        slot.lastHeartbeat = slot.readySince;
        this.ready = true;
        this.resolveFirstReady();
        if (slot.crashStreak > 0) log.info(`search worker ${slot.index} respawned and ready`);
        if (this.slots.every((s) => s.everReady)) this.resolveStart();
        this.warmNextWorker();
        this.pump();
        break;
      case "temporalIntentWarm":
        slot.temporal = "warm";
        this.warmNextWorker();
        break;
      case "initError":
        if (slot.everReady) {
          // A replacement that cannot open its handle: end it so the exit
          // handler counts the attempt against the streak.
          void slot.worker?.terminate().catch(() => {});
        } else {
          this.rejectStart(new Error(msg.error));
        }
        break;
      case "heartbeat":
        if (slot.unresponsiveSince !== null) {
          const blockedMs = Date.now() - slot.unresponsiveSince;
          log.info(`search worker ${slot.index} recovered after ${Math.round(blockedMs / 1000)}s`);
          slot.unresponsiveSince = null;
        }
        slot.lastHeartbeat = msg.ts;
        break;
      case "log":
        log.child(msg.component)[msg.level](msg.message);
        break;
      case "lexicalIndexAlert":
        this.opts.onLexicalIndexAlert?.(msg.alert, slot.index);
        break;
      case "result": {
        const pending = this.inflight.get(msg.id);
        if (!pending) {
          log.warn(`unexpected search result for id=${msg.id} (no pending entry)`);
          return;
        }
        this.inflight.delete(msg.id);
        if (slot.call === pending) slot.call = null;
        const preempted = pending.preempting;
        pending.preempting = false;
        if (preempted && !msg.ok && !pending.settled && !this.disposed) {
          // It stopped for a call somebody waits for. The worker is done with
          // it, so its flag can be lowered for the next run.
          Atomics.store(pending.cancelled, 0, 0);
          pending.slot = null;
          this.queue.unshift(pending);
        } else if (pending.settled) {
          // Its caller gave up while it ran; the answer has nobody to go to.
          log.info(
            `search worker ${slot.index} finished a call its caller had given up on ` +
              `(${msg.execMs}ms running, ${msg.queueMs}ms waiting); its answer is discarded`,
          );
        } else {
          // The profiler rode in on the pending entry (see dispatch): the
          // ambient store is unreachable from this handler.
          pending.profiler?.recordQueueSpan(pending.span, msg.queueMs, msg.execMs);
          this.settle(pending, () =>
            msg.ok ? pending.resolve(msg.value) : pending.reject(new Error(msg.error)),
          );
        }
        this.pump();
        break;
      }
      case "shutdownComplete":
        break;
      default:
        assertNever(msg);
    }
  }

  private rejectQueued(err: Error): void {
    const queued = this.queue;
    this.queue = [];
    for (const call of queued) this.settle(call, () => call.reject(err));
  }

  private rejectAllInflight(err: Error): void {
    this.rejectQueued(err);
    for (const [, p] of this.inflight) this.settle(p, () => p.reject(err));
    this.inflight.clear();
    for (const slot of this.slots) slot.call = null;
  }
}
