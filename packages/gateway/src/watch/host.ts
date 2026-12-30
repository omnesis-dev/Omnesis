// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The journal half of the watch runtime, hosted inside the gateway.
 *
 * The package it hosts is standalone by design — `@omnesis/watch` imports
 * nothing from here, so the language and the engine can be proven against a
 * fixture universe rather than against a running install. Everything the
 * gateway knows enters that package as data. This module is the adapter that
 * turns one into the other: it subscribes to the bus, owns the journal, and
 * registers the drain as a scheduler task.
 *
 * It only writes. Nothing here decides anything or reaches anyone: the drain
 * turns bus traffic into journal events, and `engine-task.ts` — a separate
 * task on a separate connection to the same file — is what reads them,
 * evaluates watches and delivers what fires. The split is why this one can be
 * described as ingestion and mean it.
 *
 * Gated on `experimentalEnabled` rather than `experimentalVisible`: the latter
 * also lights up under synthetic mode, which is for surfaces a demo should
 * show, and switching it on for every synthetic gateway would put a two-second
 * main-thread task into timing-sensitive test lanes for no observable gain.
 */

import { createLogger, experimentalEnabled, type Logger } from "@omnesis/core";
import { getSourceDocumentProfile } from "../data/repositories/SourceDocumentProfileRepository.js";
import { indexPublishedThrough } from "../search/retrieval-coverage.js";
import { Materializer, type DrainResult, type JournalTableSchema } from "./materializer.js";
import { capture, captureDeclaration, MaterializerQueue } from "./queue.js";
import { isReplayingHistory, type SyncPhaseSignals } from "./replaying-history.js";
import { WatchJournalStore } from "./store.js";
import { WriteLease } from "./write-lease.js";
import type { AnalyticsDb } from "../analytics-db.js";
import type { WatchOutboxStats } from "../analytics/watch-outbox-store.js";
import type { Db } from "../data/types.js";
import type { EventBus } from "../events.js";
import type { PeriodicTask, TaskOutcome } from "../scheduler/types.js";

const log: Logger = createLogger("gateway").child("watch-v2");
const OUTBOX_RETENTION_MS = 48 * 60 * 60 * 1_000;
const OUTBOX_PRUNE_INTERVAL_MS = 60 * 60 * 1_000;

export interface WatchV2Tunables {
  /** Drain cadence while events are arriving. */
  readonly drainIntervalMs?: number;
  /** Drain cadence when there is nothing to do. */
  readonly idleIntervalMs?: number;
  /** Journal events written, and queue entries examined, per drain. */
  readonly batchSize?: number;
  /** How many captured document events may wait in memory for the drain. */
  readonly queueCapacity?: number;
}

export interface WatchV2HostOptions {
  readonly replayNow?: () => number;
  /**
   * The journal, already settled on its path.
   *
   * Passed in rather than derived here so exactly one place decides where the
   * file is — and so the boot that decides has already dealt with an install
   * whose journal is still under the old name.
   */
  readonly journalPath: string;
  readonly db: Db;
  readonly indexDb: Db | null;
  readonly analyticsDb: AnalyticsDb | null;
  readonly bus: EventBus;
  readonly signals: SyncPhaseSignals;
  /** The journal's own storage key, or null on a plaintext install. */
  readonly storageKey: Buffer | null;
  readonly wakeDrain?: () => void;
  readonly wakeEvaluation?: () => void;
  readonly tunables?: WatchV2Tunables;
  /**
   * Told what each drain left behind it, for whoever has to know that data
   * stored earlier is in the journal by now.
   */
  readonly onDrained?: (pass: DrainPass) => void;
  /** Overridable so a test can drive the gate without setting an env var. */
  readonly enabled?: () => boolean;
  /** Live Lab admission; the environment gate still constructs a host for hot opt-in. */
  readonly active?: () => boolean;
}

export interface DrainPass {
  /** Everything captured before this instant is in the journal. */
  readonly journaledThrough: number;
  /** Every index publication there was when the drain ran is in the journal. */
  readonly indexSwept: boolean;
  /** How far the index had published before the drain read it. */
  readonly indexPublished: string | null;
}

export interface WatchV2Host {
  readonly store: WatchJournalStore;
  readonly queue: MaterializerQueue;
  readonly task: PeriodicTask<unknown, DrainResult>;
  /**
   * Whose turn it is to write the journal. Handed to the runtime that reads
   * this journal, which writes the same file from its own task.
   */
  readonly writes: WriteLease;
  outboxStats(): Promise<WatchOutboxStats | null>;
  stop(): void;
}

function indexPublishedBoundary(indexDb: Db | null): string | null {
  return indexDb ? indexPublishedThrough(indexDb) : null;
}

/**
 * Wire the subsystem, or don't.
 *
 * `null` when the gate is off, and the Watch host creates no file, bus
 * subscription, or task. AnalyticsDb reserves its empty internal outbox table
 * independently so consumed retention can still be cleaned while Watch is off.
 */
export function startWatchV2(options: WatchV2HostOptions): WatchV2Host | null {
  const enabled = options.enabled ?? experimentalEnabled;
  if (!enabled()) return null;

  const active = options.active ?? (() => true);
  const tunables = options.tunables ?? {};
  const store = WatchJournalStore.open(options.journalPath, options.storageKey);
  const queue = new MaterializerQueue(tunables.queueCapacity);
  const writes = new WriteLease();
  const schemas = new Map<string, JournalTableSchema | null>();

  const materializer = new Materializer({
    ...(options.replayNow ? { replayNow: options.replayNow } : {}),
    db: options.db,
    indexDb: options.indexDb,
    store,
    queue,
    analyticsOutbox: options.analyticsDb ?? undefined,
    batchSize: tunables.batchSize,
    tableSchema: async (table) => {
      // Cached: the catalog is a DuckDB read and the drain asks once per table
      // per tick, while a table's declared columns change only when a provider
      // ships a new schema — which restarts the gateway.
      //
      // Only a real answer is cached. A table the catalog does not know yet is
      // not a fact about the table, it is a fact about the moment; caching it
      // would drop every later row of that table, un-deduplicated, for the
      // lifetime of the process.
      const cached = schemas.get(table);
      if (cached !== undefined) return cached;
      const entry = (await options.analyticsDb?.getRecordTableSchema(table)) ?? null;
      if (!entry) return null;
      const schema: JournalTableSchema = {
        columns: entry.columns,
        primaryKey: entry.primaryKey,
        semanticTimeColumn: entry.semanticTimeColumn,
      };
      schemas.set(table, schema);
      return schema;
    },
    documentProfile: (sourceType) => getSourceDocumentProfile(options.db, sourceType),
  });

  // Only interrupt idle backoff. Once busy, keep batching at the configured
  // cadence even under continuous ingest. No reads or writes on the bus.
  let idle = true;
  let receivedInput = false;
  const notifyInput = () => {
    receivedInput = true;
    if (!idle) return;
    idle = false;
    options.wakeDrain?.();
  };
  const unsubscribeDocuments = options.bus.on("document.upserted", (event) => {
    if (!active()) {
      queue.take();
      return;
    }
    queue.pushDocument(
      capture(
        event,
        options.replayNow?.() ?? Date.now(),
        isReplayingHistory(options.signals, event.after.sourceId),
      ),
    );
    notifyInput();
  });
  const unsubscribeDeclarations = options.bus.on("document.items_declared", (event) => {
    if (!active()) {
      queue.take();
      return;
    }
    queue.pushDocument(
      captureDeclaration(
        event,
        options.replayNow?.() ?? Date.now(),
        isReplayingHistory(options.signals, event.document.sourceId),
      ),
    );
    notifyInput();
  });
  options.analyticsDb?.enableWatchOutbox(
    (sourceId) => isReplayingHistory(options.signals, sourceId),
    active,
    notifyInput,
  );

  let reportedDrops = 0;
  let lastOutboxPrune = 0;
  const idleResult = (): DrainResult => ({
    documents: 0,
    items: 0,
    rows: 0,
    indexed: 0,
    deleted: 0,
    recovered: 0,
    deferred: 0,
    pending: 0,
    degraded: 0,
    droppedRedeliveries: 0,
    indexSwept: false,
    idle: true,
  });
  const pruneOutbox = async (): Promise<void> => {
    if (options.analyticsDb && Date.now() - lastOutboxPrune >= OUTBOX_PRUNE_INTERVAL_MS) {
      const cursor = materializer.outboxCursor();
      await options.analyticsDb.pruneWatchOutbox(cursor.pageSeq, Date.now() - OUTBOX_RETENTION_MS);
      lastOutboxPrune = Date.now();
    }
  };
  const task: PeriodicTask<unknown, DrainResult> = {
    name: "watchV2.materialize.tick",
    runner: "main",
    priority: "background",
    periodMs: tunables.drainIntervalMs ?? 2_000,
    idlePeriodMs: tunables.idleIntervalMs ?? 15_000,
    startDelayMs: tunables.drainIntervalMs ?? 2_000,
    initialArgs: undefined,
    isIdle: (result) => result.idle,
    async run(): Promise<TaskOutcome<unknown, DrainResult>> {
      const started = Date.now();
      idle = false;

      try {
        if (!active()) {
          queue.take();
          receivedInput = false;
          idle = true;
          await pruneOutbox();
          return { kind: "done", value: idleResult() };
        }
        // DuckDB reads and JSON decoding do not need the Watch writer. Doing
        // them first keeps the single SQLite write turn short.
        const indexPublished = options.onDrained ? indexPublishedBoundary(options.indexDb) : null;
        const drainFrom = Date.now();
        const beforeOutboxCursor = materializer.outboxCursor();
        const analyticsBatch = await materializer.loadAnalyticsBatch();
        // The runtime writes this file from its own task on the same thread.
        // Taking a turn means the one that arrives second awaits rather than
        // blocking the event loop inside SQLite's busy handler.
        const result = await writes.run(() => {
          if (!active()) {
            queue.take();
            return Promise.resolve(idleResult());
          }
          return materializer.drain(analyticsBatch);
        });
        if (
          result.documents ||
          result.items ||
          result.rows ||
          result.indexed ||
          result.deleted ||
          result.recovered
        ) {
          options.wakeEvaluation?.();
        }
        const afterOutboxCursor = materializer.outboxCursor();
        if (
          options.analyticsDb &&
          (afterOutboxCursor.pageSeq !== beforeOutboxCursor.pageSeq ||
            afterOutboxCursor.rowOffset !== beforeOutboxCursor.rowOffset)
        ) {
          await options.analyticsDb.acknowledgeWatchOutbox(afterOutboxCursor.pageSeq);
        }
        await pruneOutbox();
        if (!result.idle) {
          log.debug(
            `materialized ${result.documents} doc, ${result.items} item, ${result.rows} row, ${result.indexed} indexed, ${result.deleted} deleted ` +
              `(${result.deferred} deferred, ${result.pending} queued, ${result.degraded} degraded, ` +
              `${result.droppedRedeliveries} redelivered) in ${Date.now() - started}ms`,
          );
        }
        // Overflow is the one loss nothing downstream repairs for analytics
        // rows, so it is said out loud the moment it happens rather than left
        // in a counter nobody reads.
        const dropped = queue.dropped.documents;
        if (dropped > reportedDrops) {
          log.warn(
            `journal queue overflowed: ${queue.dropped.documents} document(s) dropped since boot — ` +
              `the drain is behind`,
          );
          reportedDrops = dropped;
        }
        // A drain that left analytics unread, or that is still finding what an
        // earlier process missed, says nothing about what came before it.
        if (result.pending === 0 && !materializer.catchingUp && active()) {
          options.onDrained?.({
            journaledThrough: Math.min(drainFrom, queue.oldestAt ?? drainFrom),
            indexSwept: result.indexSwept,
            indexPublished,
          });
        }
        // Even a duplicate-only burst should stay on the active cadence.
        // Include arrivals during the drain, after either input snapshot.
        result.idle &&= !receivedInput;
        receivedInput = false;
        idle = result.idle;
        return { kind: "done", value: result };
      } catch (err) {
        if (options.replayNow) throw err;
        log.warn(`materializer drain failed: ${err instanceof Error ? err.message : String(err)}`);
        // Idle on failure so a persistent fault backs off instead of spinning
        // the main thread every two seconds, rather than because there is
        // nothing to do — the batch went back to the queue and the next tick
        // will find it. The counts are zero because this drain accomplished
        // nothing, not because nothing was pending.
        return { kind: "done", value: idleResult() };
      }
    },
  };

  log.info("watch journal ready — recording while Watches is enabled in Omnesis Lab");

  return {
    store,
    queue,
    task,
    writes,
    outboxStats: () =>
      options.analyticsDb
        ? options.analyticsDb.watchOutboxStats(materializer.outboxCursor())
        : Promise.resolve(null),
    stop: () => {
      unsubscribeDocuments();
      unsubscribeDeclarations();
      options.analyticsDb?.disableWatchOutbox();
      store.close();
    },
  };
}
