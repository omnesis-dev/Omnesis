// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { collectorSourcesSnapshot, sourceRunBy } from "./collector-source-state.js";
import { getDevice } from "./data/repositories/DeviceRepository.js";
import type { WsCommandType, WsRequestPayload } from "@omnesis/core";
import type { DeviceId, SourceId } from "@omnesis/types";
import type Database from "better-sqlite3";

const log = createLogger("gateway:ws");

/**
 * Commands that tell a collector the gateway's current state. Every collector
 * is sent that state when it connects, so one of these held back while it is
 * away would arrive after newer state and undo it. One that a connected
 * collector does not accept is made good by `CollectorStateRedelivery`.
 */
export const STATE_PUSHES = [
  "sources.snapshot",
  "source.added",
  "source.updated",
  "source.removed",
] as const satisfies readonly WsCommandType[];

export type StatePush = (typeof STATE_PUSHES)[number];

export function isStatePush(type: WsCommandType): type is StatePush {
  return (STATE_PUSHES as readonly WsCommandType[]).includes(type);
}

/** Waits between attempts; the last one repeats. */
const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 60_000, 300_000];

interface Owed {
  /** The whole list is owed, which covers every single source. */
  snapshot: boolean;
  sources: Set<SourceId>;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | null;
  sending: boolean;
}

export interface CollectorStateRedeliveryDeps {
  db: Database.Database;
  isConnected(deviceId: DeviceId): boolean;
  send<K extends StatePush>(
    deviceId: DeviceId,
    type: K,
    payload: WsRequestPayload<K>,
  ): Promise<unknown>;
}

/**
 * Brings a connected collector up to date after it did not accept a state
 * push: it checks the gateway before acting on a command, and refuses the
 * command when that check fails, on a busy host for instance. Without another
 * attempt it would run on old settings until its next connection.
 *
 * What is sent again is read from the database at that moment, never the
 * payload that failed, so an attempt cannot bring back a superseded state. A
 * collector that disconnects is owed nothing: connecting sends it everything.
 */
export class CollectorStateRedelivery {
  private readonly owed = new Map<DeviceId, Owed>();
  private stopped = false;

  constructor(private readonly deps: CollectorStateRedeliveryDeps) {}

  /** Record a push this device did not accept, and plan to bring it up to date. */
  notAccepted(deviceId: DeviceId, type: StatePush, payload: unknown): void {
    if (this.stopped || !this.deps.isConnected(deviceId)) return;
    if (getDevice(this.deps.db, deviceId)?.kind !== "collector") return;
    let owed = this.owed.get(deviceId);
    if (!owed) {
      owed = { snapshot: false, sources: new Set(), attempts: 0, timer: null, sending: false };
      this.owed.set(deviceId, owed);
    }
    const source =
      type === "source.added" || type === "source.updated"
        ? (payload as WsRequestPayload<typeof type>).source
        : null;
    if (source) {
      owed.sources.add(source.id as SourceId);
    } else {
      // A removal is made good by the list without the source. Repeating
      // `source.removed` could delete credentials entered since to add it back.
      owed.snapshot = true;
    }
    this.schedule(deviceId, owed);
  }

  stop(): void {
    this.stopped = true;
    for (const owed of this.owed.values()) if (owed.timer) clearTimeout(owed.timer);
    this.owed.clear();
  }

  private schedule(deviceId: DeviceId, owed: Owed): void {
    if (owed.timer || owed.sending) return;
    const delay = RETRY_DELAYS_MS[Math.min(owed.attempts, RETRY_DELAYS_MS.length - 1)];
    if (owed.attempts === 0) {
      log.info(`Device ${deviceId} did not accept its source settings; sending them again`);
    }
    owed.timer = setTimeout(() => {
      owed.timer = null;
      void this.attempt(deviceId, owed).catch((err) => {
        log.warn(
          `Could not send device ${deviceId} its source settings again: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, delay);
    owed.timer.unref?.();
  }

  private async attempt(deviceId: DeviceId, owed: Owed): Promise<void> {
    if (!this.deps.isConnected(deviceId)) {
      this.owed.delete(deviceId);
      return;
    }
    const { snapshot, sources } = owed;
    owed.snapshot = false;
    owed.sources = new Set();
    owed.attempts += 1;
    owed.sending = true;
    try {
      // A push that fails again is recorded by `notAccepted` before it settles.
      await Promise.allSettled(this.pushes(deviceId, snapshot, sources));
    } finally {
      owed.sending = false;
      if (!this.stopped) this.settle(deviceId, owed);
    }
  }

  private pushes(
    deviceId: DeviceId,
    snapshot: boolean,
    sources: ReadonlySet<SourceId>,
  ): Promise<unknown>[] {
    const { db, send } = this.deps;
    if (snapshot) {
      const payload = collectorSourcesSnapshot(db, deviceId);
      return payload ? [send(deviceId, "sources.snapshot", payload)] : [];
    }
    return [...sources].flatMap((sourceId) => {
      // A source this device no longer runs had its own push saying so.
      const source = sourceRunBy(db, deviceId, sourceId);
      return source ? [send(deviceId, "source.updated", { source })] : [];
    });
  }

  private settle(deviceId: DeviceId, owed: Owed): void {
    if (owed.snapshot || owed.sources.size > 0) {
      this.schedule(deviceId, owed);
      return;
    }
    this.owed.delete(deviceId);
    if (this.deps.isConnected(deviceId)) {
      log.info(`Device ${deviceId} is up to date with its source settings again`);
    }
  }
}
