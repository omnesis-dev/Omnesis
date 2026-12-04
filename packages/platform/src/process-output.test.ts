// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessOutput, PROCESS_OUTPUT_CHUNK_BYTES } from "./process-output.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("bounded process output", () => {
  it("serializes the exit-time stdout flush and joins every acknowledgement", async () => {
    const held = deferred(),
      entered = deferred();
    let active = 0,
      peak = 0;
    const pieces: Uint8Array[] = [];
    const child = spawn(
      process.execPath,
      ["-e", "process.stdout.end(Buffer.alloc(128 * 1024, 23))"],
      {
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const exited = once(child, "exit");
    const closed = once(child, "close");
    const capture = new ProcessOutput({
      timeout: () => child.kill("SIGKILL"),
      consumerFailed: vi.fn(),
      consume: async (bytes) => {
        active++;
        peak = Math.max(peak, active);
        pieces.push(bytes);
        if (pieces.length === 1) {
          entered.resolve();
          await held.promise;
        }
        active--;
      },
    });
    capture.attach(child.stdout);
    try {
      await entered.promise;
      await exited;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(peak).toBe(1);
      expect(pieces).toHaveLength(1);
      expect(active).toBe(1);
      held.resolve();
      await closed;
      expect(await capture.finish(false)).toHaveLength(0);
      expect(active).toBe(0);
      expect(peak).toBe(1);
      expect(pieces.every((piece) => piece.length <= PROCESS_OUTPUT_CHUNK_BYTES)).toBe(true);
      expect(Buffer.concat(pieces)).toEqual(Buffer.alloc(128 * 1024, 23));
    } finally {
      held.resolve();
      capture.stop();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    }
  });
  it("waits for acknowledgement, bounds pieces and retains no streaming output", async () => {
    const first = deferred(),
      entered = deferred();
    const pieces: Uint8Array[] = [];
    const consume = vi.fn(async (bytes: Uint8Array) => {
      pieces.push(bytes);
      if (pieces.length === 1) {
        entered.resolve();
        await first.promise;
      }
    });
    const capture = new ProcessOutput({ consume, timeout: vi.fn(), consumerFailed: vi.fn() });
    const stream = new PassThrough();
    capture.attach(stream);
    const expected = Buffer.alloc(PROCESS_OUTPUT_CHUNK_BYTES * 3 + 7, 23);
    stream.end(expected);
    await entered.promise;
    const result = capture.finish(false);
    expect(consume).toHaveBeenCalledTimes(1);
    first.resolve();
    expect(await result).toHaveLength(0);
    expect(pieces.every((piece) => piece.length <= PROCESS_OUTPUT_CHUNK_BYTES)).toBe(true);
    expect(Buffer.concat(pieces)).toEqual(expected);
  });

  it("excludes consumer pauses from the cumulative active deadline", async () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const paused = deferred(),
      entered = deferred(),
      timeout = vi.fn();
    const capture = new ProcessOutput({
      timeoutMs: 1000,
      timeout,
      consumerFailed: vi.fn(),
      consume: async () => {
        entered.resolve();
        await paused.promise;
      },
    });
    const stream = new PassThrough();
    capture.attach(stream);
    now = 400;
    await vi.advanceTimersByTimeAsync(400);
    stream.write(Buffer.from([1]));
    await entered.promise;
    now = 5400;
    await vi.advanceTimersByTimeAsync(5000);
    expect(timeout).not.toHaveBeenCalled();
    paused.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(599);
    expect(timeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(timeout).toHaveBeenCalledOnce();
    capture.stop();
    stream.destroy();
  });

  it("allows killed processes to finish without an outstanding acknowledgement", async () => {
    const entered = deferred(),
      paused = deferred();
    const capture = new ProcessOutput({
      timeout: vi.fn(),
      consumerFailed: vi.fn(),
      consume: async () => {
        entered.resolve();
        await paused.promise;
      },
    });
    const stream = new PassThrough();
    capture.attach(stream);
    stream.write(Buffer.from([1]));
    await entered.promise;
    capture.stop();
    expect(await capture.finish(true)).toHaveLength(0);
    paused.resolve();
    stream.destroy();
  });

  it("interrupts an already exiting process that is waiting for its last callback", async () => {
    const entered = deferred(),
      paused = deferred();
    const capture = new ProcessOutput({
      timeout: vi.fn(),
      consumerFailed: vi.fn(),
      consume: async () => {
        entered.resolve();
        await paused.promise;
      },
    });
    const stream = new PassThrough();
    capture.attach(stream);
    stream.end(Buffer.from([1]));
    await entered.promise;
    const result = capture.finish(false);
    capture.stop();
    expect(await result).toHaveLength(0);
    paused.resolve();
    stream.destroy();
  });

  it("reports consumer rejection once without resuming the producer", async () => {
    const failed = deferred(),
      consumerFailed = vi.fn(() => failed.resolve());
    const capture = new ProcessOutput({
      timeout: vi.fn(),
      consumerFailed,
      consume: async () => {
        throw new Error("consumer refused");
      },
    });
    const stream = new PassThrough();
    capture.attach(stream);
    stream.write(Buffer.alloc(128 * 1024));
    await failed.promise;
    expect(consumerFailed).toHaveBeenCalledOnce();
    expect(stream.destroyed).toBe(true);
    await capture.finish(true);
    stream.destroy();
  });
});
