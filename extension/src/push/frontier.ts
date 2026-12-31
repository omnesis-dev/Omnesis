// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { SourceFrontierReport } from "@omnesis/types";
import type { PushTransport } from "./transport.js";
import type { DurableStore, FrontierPass, QueueItem } from "./types.js";

/** When this browser last said how current it is, and whether its gateway listens. */
export const FRONTIER_STATE_KEY = "omnesis.push.frontier.v1";

/**
 * How often a browser with nothing new says so again, and how long a gateway
 * that does not take these reports is left alone before it is asked again.
 */
export const FRONTIER_INTERVAL_MS = 60 * 60 * 1000;

/** Named once, in the report after it happened: such a page cannot be sent again. */
const REFUSED_GAP = "Pages the gateway refused";

/** A browser is used when its owner uses it, so a day without a word is ordinary. */
const NORMAL_DELAY_MS = 24 * 60 * 60 * 1000;

interface FrontierState {
  attemptedAt: number;
  /** Whether the last report said captures were waiting. */
  backlog: boolean;
  /** Pages the gateway refused for good since the last report it took. */
  refused?: boolean;
  /** Absent until the gateway has said whether it takes reports. */
  support?: { offered: boolean; at: number };
}

/** One lane per store: reports that overlapped could arrive out of order. */
const lanes = new WeakMap<DurableStore, Promise<void>>();

/**
 * Tells the gateway how current this browser leaves the web source: when the
 * pass that emptied the queue began, or what is still waiting. It never fails
 * its caller, because a lost report only makes the source look older than it
 * is.
 */
export class FrontierReporter {
  constructor(
    private readonly store: DurableStore,
    private readonly transport: PushTransport,
    private readonly now: () => number,
  ) {}

  /**
   * What a drain pass has to report, or null when it has nothing to add: more
   * is about to be sent, or nothing changed since a recent report.
   */
  async passToReport(
    readStartedAt: number,
    before: readonly QueueItem[],
    after: readonly QueueItem[],
    refused = false,
  ): Promise<FrontierPass | null> {
    const waiting = after.filter(isCapture);
    let state = await this.read();
    if (refused && !state?.refused) {
      state = { attemptedAt: 0, backlog: false, ...state, refused: true };
      await this.write(state);
    }
    if (waiting.some((item) => item.notBefore <= readStartedAt)) return null;
    if (state?.support?.offered === false && this.recent(state.support.at)) return null;
    const emptied = waiting.length === 0 && before.some(isCapture);
    const backlog = waiting.length > 0;
    if (state && !emptied && state.backlog === backlog && this.recent(state.attemptedAt)) {
      return null;
    }
    return {
      readStartedAt,
      ...(state?.refused ? { refused: true as const } : {}),
      ...(backlog
        ? {
            queued: {
              count: waiting.length,
              oldestAt: Math.min(...waiting.map((item) => item.enqueuedAt)),
            },
          }
        : {}),
    };
  }

  send(pass: FrontierPass): Promise<void> {
    const run = (lanes.get(this.store) ?? Promise.resolve()).then(async () => {
      try {
        await this.attempt(pass);
      } catch {
        // Unreachable gateway or unwritable storage: a later pass reports again.
      }
    });
    lanes.set(this.store, run);
    return run;
  }

  private async attempt(pass: FrontierPass): Promise<void> {
    const state: FrontierState = {
      attemptedAt: this.now(),
      backlog: pass.queued !== undefined,
      ...(pass.refused ? { refused: true } : {}),
    };
    let support = (await this.read())?.support;
    // Recorded before the network, so a gateway that never answers is not
    // asked again on the next pass.
    await this.write({ ...state, ...(support ? { support } : {}) });
    if (!support?.offered) {
      const offered = await this.transport.takesFrontiers();
      if (offered === null) return;
      support = { offered, at: this.now() };
      await this.write({ ...state, support });
      if (!offered) return;
    }
    const report: SourceFrontierReport = {
      readStartedAt: new Date(pass.readStartedAt).toISOString(),
      sentAt: new Date(this.now()).toISOString(),
      normalDelayMs: NORMAL_DELAY_MS,
      ...(pass.refused ? { gaps: [REFUSED_GAP] } : {}),
      ...(pass.queued
        ? {
            queued: {
              count: pass.queued.count,
              oldestAt: new Date(pass.queued.oldestAt).toISOString(),
            },
          }
        : {}),
    };
    const { refused: _told, ...told } = state;
    const taken = await this.transport.reportFrontier(report);
    await this.write(
      taken ? { ...told, support } : { ...state, support: { offered: false, at: this.now() } },
    );
  }

  /** A clock moved back leaves dates in the future, which are not recent either. */
  private recent(at: number): boolean {
    return Math.abs(this.now() - at) < FRONTIER_INTERVAL_MS;
  }

  private async read(): Promise<FrontierState | null> {
    try {
      const raw = await this.store.get(FRONTIER_STATE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      return isFrontierState(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private write(state: FrontierState): Promise<void> {
    return this.store.set(FRONTIER_STATE_KEY, JSON.stringify(state));
  }
}

/** A screenshot illustrates a page that is already stored, so none counts as undelivered data. */
export function isCapture(item: QueueItem): boolean {
  return item.kind !== "preview";
}

function isFrontierState(value: unknown): value is FrontierState {
  if (typeof value !== "object" || value === null) return false;
  const { attemptedAt, backlog, support } = value as Partial<FrontierState>;
  return (
    Number.isFinite(attemptedAt) &&
    typeof backlog === "boolean" &&
    (support === undefined ||
      (typeof support === "object" &&
        support !== null &&
        typeof support.offered === "boolean" &&
        Number.isFinite(support.at)))
  );
}
