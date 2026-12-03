// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  gmailCoverageDetail,
  type GmailBootstrapLiveState,
  type GmailPageCursor,
  type GmailSyncCursor,
} from "./gmail-sync-state.js";
import type { HistoryCoverage, SyncResult } from "@omnesis/source-sdk";

interface BootstrapPages {
  bootstrap(state: GmailPageCursor): Promise<SyncResult<GmailPageCursor>>;
  incremental(state: GmailPageCursor): Promise<SyncResult<GmailPageCursor>>;
  pinHistory(): Promise<{ historyId: string; startedAt: string }>;
  historicalCoverage(state: GmailPageCursor): HistoryCoverage;
  recoverHistory(state: GmailPageCursor): SyncResult<GmailPageCursor>;
}

function coverage(a?: HistoryCoverage, b?: HistoryCoverage): HistoryCoverage | undefined {
  if (a === "unknown" || b === "unknown") return "unknown";
  if (a === "partial" || b === "partial") return "partial";
  return a ?? b;
}

/**
 * Each call returns exactly one page to commit. History, historical listing,
 * and an optional missing-window recovery take turns, sharing the source's
 * quota and run budget. A recovery cannot nest another bootstrap state machine.
 */
export async function syncGmailBootstrap(
  state: GmailSyncCursor,
  pages: BootstrapPages,
): Promise<SyncResult<GmailSyncCursor>> {
  const live: GmailBootstrapLiveState | undefined =
    state.bootstrapLive ??
    (state.bootstrapHistoryId
      ? {
          history: {
            phase: "incremental",
            historyId: state.bootstrapHistoryId,
            lastSyncAt: state.bootstrapStartedAt ?? state.lastSyncAt,
            coverage: pages.historicalCoverage(state),
          },
          next: "history",
        }
      : undefined);

  if (!live) {
    const result = await pages.bootstrap(state);
    const cursor = result.cursor;
    const anchor = cursor.bootstrapHistoryId ?? cursor.historyId;
    if (!anchor) return result;
    if (cursor.phase === "incremental" && cursor.bootstrapStartedAt) {
      return {
        ...result,
        cursor: {
          ...cursor,
          bootstrapHistoryId: undefined,
          bootstrapStartedAt: undefined,
        },
      };
    }
    // A listing that acquired its first anchor after it started cannot
    // account for arrivals before that anchor without a recent-window read.
    const recovery = cursor.bootstrapStartedAt ? undefined : pages.recoverHistory(cursor);
    const seedCoverage = coverage(result.progress?.coverage, recovery?.progress?.coverage);
    return {
      ...result,
      hasMore: true,
      progress: result.progress && {
        ...result.progress,
        coverage: seedCoverage,
        detail: seedCoverage ? gmailCoverageDetail(seedCoverage) : undefined,
      },
      cursor: {
        ...cursor,
        phase: "bootstrap",
        processedDocs: result.progress?.processed,
        totalMessages: result.progress?.total,
        bootstrapLive: {
          history: {
            phase: "incremental",
            historyId: anchor,
            lastSyncAt: cursor.bootstrapStartedAt ?? cursor.lastSyncAt,
            coverage: seedCoverage,
          },
          recovery: recovery?.cursor,
          backfillComplete: cursor.phase === "incremental",
          next: "history",
        },
      },
    };
  }

  // Never mutate the installed checkpoint: a failed request must retry it.
  let next = { ...live };
  let walk = state;
  let result: SyncResult<GmailPageCursor>;
  if (live.next === "history") {
    result = await pages.incremental(live.history);
    if (result.cursor.phase === "bootstrap") {
      // An expired history needs two independent repairs: start watching a
      // fresh anchor now, and list the missed window without losing either
      // listing's position. A second expiry widens/restarts only this window.
      const pin = await pages.pinHistory();
      const recovery = result.cursor;
      const priorFloor = live.recovery?.recoverAfter;
      next = {
        ...next,
        history: {
          phase: "incremental",
          historyId: pin.historyId,
          lastSyncAt: pin.startedAt,
          coverage: coverage(live.history.coverage, result.progress?.coverage),
        },
        recovery: {
          ...recovery,
          recoverAfter:
            priorFloor && Date.parse(priorFloor) < Date.parse(recovery.recoverAfter!)
              ? priorFloor
              : recovery.recoverAfter,
          coverage: coverage(live.recovery?.coverage, next.history.coverage),
          recoveryVouched:
            recovery.recoveryVouched &&
            (live.recovery === undefined || live.recovery.recoveryVouched === true),
        },
      };
    } else {
      next.history = result.cursor;
    }
    next.next = next.recovery ? "recovery" : "backfill";
  } else if (live.next === "recovery" && live.recovery) {
    result = await pages.bootstrap(live.recovery);
    next.recovery = result.cursor.phase === "bootstrap" ? result.cursor : undefined;
    next.history = {
      ...live.history,
      coverage: coverage(live.history.coverage, result.cursor.coverage),
    };
    next.next = "backfill";
  } else {
    const { bootstrapLive: _live, ...historical } = state;
    result = await pages.bootstrap(historical);
    walk = {
      ...result.cursor,
      phase: "bootstrap",
      processedDocs: result.progress?.processed,
      totalMessages: result.progress?.total,
    };
    next.backfillComplete = result.cursor.phase === "incremental";
    next.history = {
      ...live.history,
      coverage: coverage(live.history.coverage, result.cursor.coverage),
    };
    next.next = "history";
  }

  if (next.backfillComplete && !next.recovery) {
    return {
      ...result,
      cursor: { ...next.history, coverage: coverage(walk.coverage, next.history.coverage) },
      // Finish any pending history pagination and check arrivals since the
      // last live page before ending this run.
      hasMore: true,
      progress: result.progress && {
        ...result.progress,
        coverage: next.history.coverage,
        detail: next.history.coverage ? gmailCoverageDetail(next.history.coverage) : undefined,
      },
    };
  }
  if (next.backfillComplete && next.next === "backfill") next.next = "history";
  return {
    ...result,
    cursor: { ...walk, bootstrapLive: next },
    hasMore: true,
    progress: {
      phase: "bootstrap",
      processed: walk.processedDocs ?? 0,
      total: walk.totalMessages,
      coverage: coverage(walk.coverage, next.history.coverage),
      detail: gmailCoverageDetail(coverage(walk.coverage, next.history.coverage) ?? "unknown"),
    },
  };
}
