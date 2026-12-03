// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, it, vi } from "vitest";
import { splitPcm } from "./chunks.js";
import { AudioDecodeError } from "./audio-decode.js";
import { decodePcmChunks } from "./pcm-stream.js";

const producer = vi.hoisted(() => ({
  pieces: [] as Uint8Array[],
  completed: false,
  signal: undefined as AbortSignal | undefined,
  delivered: 0,
  failure: undefined as Error | undefined,
  cleanupFailure: undefined as Error | undefined,
}));

function finishProducer(): void {
  if (producer.cleanupFailure) throw producer.cleanupFailure;
}

vi.mock("./audio-decode.js", async (original) => {
  const actual = await original<typeof import("./audio-decode.js")>();
  return {
    ...actual,
    runAudioDecoder: async (
      _bytes: Uint8Array,
      opts: Parameters<typeof actual.runAudioDecoder>[1],
    ) => {
      producer.signal = opts?.signal;
      try {
        for (const piece of producer.pieces) {
          opts?.signal?.throwIfAborted();
          producer.delivered++;
          await opts?.onStdout?.(piece);
        }
        if (producer.failure) throw producer.failure;
        return new Uint8Array();
      } finally {
        producer.completed = true;
        finishProducer();
      }
    },
  };
});

beforeEach(() => {
  producer.pieces = [];
  producer.completed = false;
  producer.signal = undefined;
  producer.delivered = 0;
  producer.failure = undefined;
  producer.cleanupFailure = undefined;
});

describe("streamed PCM chunks", () => {
  it("does not start a decoder for an already cancelled request", async () => {
    const cancelled = new Error("cancelled before decoding");
    const iterator = decodePcmChunks(new Uint8Array(), { signal: AbortSignal.abort(cancelled) });
    await expect(iterator.next()).rejects.toBe(cancelled);
    expect(producer.signal).toBeUndefined();
    expect(producer.completed).toBe(false);
  });
  it("retains unconfirmed decoder cleanup when the chunk consumer stops", async () => {
    producer.pieces = Array.from({ length: 10 }, () => new Uint8Array(4096));
    producer.cleanupFailure = Object.assign(new Error("decoder did not join"), {
      cleanupFailure: "missing join",
    });
    const iterator = decodePcmChunks(new Uint8Array(), { maxChunkSamples: 1024 });
    expect((await iterator.next()).done).toBe(false);
    await expect(iterator.return(undefined)).rejects.toBe(producer.cleanupFailure);
    expect(producer.completed).toBe(true);
  });
  it("preserves quiet splits, sample alignment and every final sample across odd pipe boundaries", async () => {
    const pcm = Float32Array.from({ length: 4307 }, (_, i) => Math.sin(i / 17));
    const bytes = new Uint8Array(pcm.buffer);
    for (let start = 0; start < bytes.length;) {
      const size = [1, 2, 17, 4097, 3][producer.pieces.length % 5]!;
      producer.pieces.push(bytes.subarray(start, start + size));
      start += size;
    }
    const actual: Float32Array[] = [];
    for await (const chunk of decodePcmChunks(new Uint8Array(), { maxChunkSamples: 1024 })) {
      expect(chunk.buffer.byteLength).toBeLessThanOrEqual((1024 + 1) * 4);
      actual.push(chunk.slice());
    }
    expect(actual).toEqual(splitPcm(pcm, 1024));
    expect(actual.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(pcm.length);
    expect(producer.completed).toBe(true);
  });

  it("holds backpressure across a yielded chunk and joins when the consumer stops", async () => {
    producer.pieces = Array.from({ length: 10 }, () => new Uint8Array(1024 * 4));
    const iterator = decodePcmChunks(new Uint8Array(), { maxChunkSamples: 1024 });
    const first = await iterator.next();
    expect(first.done).toBe(false);
    const delivered = producer.delivered;
    await Promise.resolve();
    expect(producer.delivered).toBe(delivered);
    await iterator.return(undefined);
    expect(producer.signal?.aborted).toBe(true);
    expect(producer.completed).toBe(true);
    expect(producer.delivered).toBe(delivered);
  });

  it("rejects a truncated final sample instead of silently truncating it", async () => {
    producer.pieces = [new Uint8Array(7)];
    await expect(
      (async () => {
        for await (const _chunk of decodePcmChunks(new Uint8Array())) {
          /* consume */
        }
      })(),
    ).rejects.toMatchObject({ unreadable: true });
    expect(producer.completed).toBe(true);
  });

  it("keeps an input error after prior chunks and does not return a partial success", async () => {
    producer.pieces = [new Uint8Array(8192)];
    producer.failure = new AudioDecodeError("invalid recording", { unreadable: true });
    let chunks = 0;
    await expect(
      (async () => {
        for await (const _chunk of decodePcmChunks(new Uint8Array(), { maxChunkSamples: 1024 }))
          chunks++;
      })(),
    ).rejects.toBe(producer.failure);
    expect(chunks).toBeGreaterThan(0);
    expect(producer.completed).toBe(true);
  });
});
