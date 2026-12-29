// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";

const log = createLogger("gateway:storage:resume");

/** Lets refusals still on their way land, and a device that just connected settle. */
const START_DELAY_MS = 3_000;
/** Syncs waited on at once. Each one writes through the gateway's single writer. */
const CONCURRENCY = 3;
/** How long one sync holds its place; a longer one continues while the next starts. */
const SYNC_WAIT_MS = 10_000;

export interface StorageResumePorts {
  canGrow(): boolean;
  /** Enabled sources on online devices whose latest sync was refused for storage. */
  refusedSources(): string[];
  /** Ask for a sync of one source and wait at most `timeoutMs` for its end. */
  syncNow(sourceId: string, timeoutMs: number): Promise<unknown>;
}

/**
 * Syncs the sources that were refused while growth was paused, a few at a
 * time, instead of leaving each one failed until its own next interval.
 *
 * `kick` asks for a pass: when growth resumes, and when a device connects,
 * since a collector that was away does not sync by itself on reconnecting.
 * Each source is tried once between two pauses, whatever comes of it.
 */
export class StorageResumeSync {
  private readonly attempted = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active = 0;
  private disposed = false;

  constructor(private readonly ports: StorageResumePorts) {}

  /** Growth paused: every source may be tried again after the next recovery. */
  growthPaused(): void {
    this.attempted.clear();
  }

  kick(): void {
    if (this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      while (this.active < CONCURRENCY) void this.work();
    }, START_DELAY_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }

  /** One lane. It reads the list again before each sync, so it skips what has synced meanwhile. */
  private async work(): Promise<void> {
    this.active++;
    // A lane with nothing to do must not end while `kick` is still starting lanes.
    await Promise.resolve();
    try {
      while (!this.disposed && this.ports.canGrow()) {
        const sourceId = this.ports.refusedSources().find((id) => !this.attempted.has(id));
        if (sourceId === undefined) return;
        this.attempted.add(sourceId);
        log.info(`Storage is available again: syncing ${sourceId}, which was refused`);
        await this.ports.syncNow(sourceId, SYNC_WAIT_MS).catch((error: unknown) => {
          log.warn(`Could not sync ${sourceId} after the pause: ${toErrorMessage(error)}`);
        });
      }
    } catch (error) {
      log.warn(`Syncing refused sources stopped: ${toErrorMessage(error)}`);
    } finally {
      this.active--;
    }
  }
}
