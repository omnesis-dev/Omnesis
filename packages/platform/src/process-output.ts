// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { performance } from "node:perf_hooks";
import type { Readable } from "node:stream";

/** Maximum payload delivered before the consumer must acknowledge it. */
export const PROCESS_OUTPUT_CHUNK_BYTES = 64 * 1024;

/** Acknowledgement applies backpressure; rejecting asks the owner to stop and join. */
export type ProcessOutputConsumer = (bytes: Uint8Array) => Promise<void>;

interface ProcessOutputOptions {
  timeoutMs?: number;
  consume?: ProcessOutputConsumer;
  timeout: () => void;
  consumerFailed: (error: unknown) => void;
}

/**
 * Capture ordinary process output, or deliver bounded pieces without retaining
 * the recording. The active process budget excludes time deliberately blocked
 * on its consumer. Cancellation and the caller's overall deadline remain live.
 */
export class ProcessOutput {
  private readonly opts: ProcessOutputOptions;
  private readonly captured: Buffer[] = [];
  private delivery: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private remainingMs: number;
  private startedAt = 0;
  private stopped = false;
  private resolveStopped!: () => void;
  private readonly stoppedSignal = new Promise<void>((resolve) => {
    this.resolveStopped = resolve;
  });

  constructor(opts: ProcessOutputOptions) {
    this.opts = opts;
    this.remainingMs = opts.timeoutMs ?? Infinity;
    this.resumeBudget();
  }

  attach(stream: Readable | null | undefined): void {
    stream?.on("data", (chunk: Buffer) => {
      if (this.stopped) return;
      if (!this.opts.consume) {
        this.captured.push(chunk);
        return;
      }
      stream.pause();
      this.pauseBudget();
      this.delivery = this.deliver(chunk).then(
        () => {
          if (this.stopped) return;
          this.resumeBudget();
          stream.resume();
        },
        (error: unknown) => {
          this.stop();
          this.opts.consumerFailed(error);
        },
      );
    });
  }

  private async deliver(chunk: Buffer): Promise<void> {
    for (
      let start = 0;
      start < chunk.length && !this.stopped;
      start += PROCESS_OUTPUT_CHUNK_BYTES
    ) {
      await this.opts.consume!(chunk.subarray(start, start + PROCESS_OUTPUT_CHUNK_BYTES));
    }
  }

  /** Kill/join must never wait for an unresponsive output consumer. */
  stop(): void {
    this.stopped = true;
    this.pauseBudget();
    this.resolveStopped();
  }

  /** A successful exit cannot outrun delivery of the final output bytes. */
  async finish(interrupted: boolean): Promise<Buffer> {
    this.pauseBudget();
    if (!interrupted) await Promise.race([this.delivery, this.stoppedSignal]);
    this.stop();
    return this.opts.consume ? Buffer.alloc(0) : Buffer.concat(this.captured);
  }

  private pauseBudget(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.remainingMs -= performance.now() - this.startedAt;
    }
  }

  private resumeBudget(): void {
    if (this.stopped || !Number.isFinite(this.remainingMs)) return;
    this.startedAt = performance.now();
    this.timer = setTimeout(this.opts.timeout, Math.max(0, this.remainingMs));
  }
}
