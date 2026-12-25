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
  private stream: Readable | undefined;
  private timer: NodeJS.Timeout | undefined;
  private remainingMs: number;
  private startedAt = 0;
  private stopped = false;
  private complete = false;
  private delivering = false;
  private seen = 0;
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
    if (!stream) return;
    this.stream = stream;
    this.delivery = this.drain(stream).catch((error: unknown) => {
      if (this.stopped || this.complete) return;
      this.stop();
      this.opts.consumerFailed(error);
    });
  }

  private async drain(stream: Readable): Promise<void> {
    // ChildProcess resumes its stdio when it exits. Readable-mode iteration
    // keeps that flush from starting a second consumer before the first ACK.
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (this.stopped) break;
      this.seen += chunk.length;
      if (!this.opts.consume) {
        this.captured.push(chunk);
        continue;
      }
      this.pauseBudget();
      this.delivering = true;
      await this.deliver(chunk);
      this.delivering = false;
      this.resumeBudget();
    }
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

  /** Bytes read so far, and whether a consumer is still handling one of them. */
  progress(): { bytes: number; delivering: boolean } {
    return { bytes: this.seen, delivering: this.delivering };
  }

  /**
   * Every byte the writer produced has been read and delivered: end here even
   * though the pipe has not ended, because another process may still hold it.
   */
  markComplete(): void {
    this.complete = true;
    this.stream?.destroy();
  }

  /** Kill/join must never wait for an unresponsive output consumer. */
  stop(): void {
    this.stopped = true;
    this.pauseBudget();
    this.resolveStopped();
    this.stream?.destroy();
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
