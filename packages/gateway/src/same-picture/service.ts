// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Links documents that keep the same picture: a photo in the phone's library,
 * the copy sent in a chat and the one attached to an email. A search then
 * shows the photo once, and whoever follows the links learns where it went.
 *
 * It needs no model: the small copies the gateway keeps are compared with one
 * another (`fingerprint.ts`) in the background, on a worker thread. It runs
 * while Image Understanding is on. Turned off, the links are removed; what was
 * read from each picture stays, so turning it on again is quick.
 */

import { createLogger } from "@omnesis/core";
import type { DocumentPreviewStore } from "../previews/store.js";
import type { WriteGate } from "../write-gate.js";
import type { SamePictureClient } from "./client.js";

const log = createLogger("gateway:same-picture");

const BATCH = 32;
/** Pictures arrive together; the first of them waits this long for the others. */
const SETTLE_MS = 2_000;
/** How long the worker is kept once there is nothing to compare. */
const IDLE_MS = 60_000;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;

export interface SamePictureDeps {
  client: SamePictureClient;
  store: DocumentPreviewStore;
  writeGate: Pick<WriteGate, "setSamePictureLinks">;
  /** Which of these documents are pictures, and not a page or a video with a preview. */
  picturesAmong: (documentIds: string[]) => Promise<string[]>;
  /** Whether Image Understanding is on. */
  enabled: () => boolean;
  /** Throws while the gateway is short of disk; the work then waits. */
  assertDiskSpace?: () => void;
  settleMs?: number;
}

export class SamePictureService {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private wakeRequested = false;
  private closed = false;
  private failures = 0;
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly deps: SamePictureDeps) {}

  /** Follow the preview store and compare whatever has not been. */
  start(): void {
    this.unsubscribe = this.deps.store.subscribe({
      stored: () => this.picturesArrived(),
      deleted: () => {},
    });
    this.wake(0);
  }

  /** Image Understanding was turned on or off. */
  configChanged(): void {
    this.wake(0);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribe?.();
    clearTimeout(this.timer);
    await this.running;
    await this.deps.client.close();
  }

  private picturesArrived(): void {
    // After a failure, new pictures wait with the others for the next attempt.
    if (this.failures === 0) this.wake(this.deps.settleMs ?? SETTLE_MS);
  }

  private wake(afterMs: number): void {
    if (this.closed) return;
    if (this.running) {
      this.wakeRequested = true;
      return;
    }
    this.schedule(afterMs, () => {
      this.running = this.run().finally(() => {
        this.running = null;
        if (this.wakeRequested) {
          this.wakeRequested = false;
          this.wake(0);
        }
      });
    });
  }

  private schedule(afterMs: number, work: () => void): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(work, afterMs);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    try {
      if (this.deps.enabled()) await this.compareWaiting();
      else if (this.deps.store.mayHaveSamePictureLinks()) await this.removeLinks();
      else return void (await this.deps.client.rest());
      this.failures = 0;
      this.schedule(IDLE_MS, () => void this.deps.client.rest());
    } catch (error) {
      if (this.closed) return;
      this.failures += 1;
      const delay = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (this.failures - 1));
      log.warn(
        `Comparing pictures stopped (${error instanceof Error ? error.message : String(error)}); trying again in ${Math.round(delay / 1000)}s`,
      );
      this.wakeRequested = false;
      this.running = null;
      this.wake(delay);
    }
  }

  private async compareWaiting(): Promise<void> {
    const { index } = this.deps.client;
    let compared = 0;
    while (!this.closed && this.deps.enabled()) {
      const waiting = await index.pending(BATCH);
      if (waiting === null) {
        log.warn("Pictures cannot be compared: the library that decodes them is not installed");
        return;
      }
      if (waiting.length === 0) break;
      this.deps.assertDiskSpace?.();
      const found = await index.compare(waiting, await this.deps.picturesAmong(waiting));
      await this.deps.writeGate.setSamePictureLinks(found.links);
      await index.settle(found.compared);
      compared += found.compared.length;
    }
    if (compared < BATCH) return;
    const { pictures, copies } = await index.counts();
    log.info(`Compared ${compared} pictures; ${copies} of ${pictures} are kept in several places`);
  }

  private async removeLinks(): Promise<void> {
    const { index } = this.deps.client;
    let after = "";
    for (;;) {
      // The next start takes up the rest.
      if (this.closed) return;
      if (this.deps.enabled()) {
        this.wakeRequested = true;
        break;
      }
      const documentIds = await index.linkedDocuments(after);
      if (documentIds.length === 0) break;
      await this.deps.writeGate.setSamePictureLinks(
        documentIds.map((documentId) => ({ documentId, others: [] })),
      );
      after = documentIds.at(-1)!;
    }
    // Whatever lost its links gets them back once this is on again.
    await index.unsettle();
  }
}
