// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_TRANSCRIPTION_MS } from "@omnesis/core";
import { transcribeAudio } from "./transcribe-audio.js";

const producer = vi.hoisted(() => ({
  chunks: [] as Float32Array[],
  closed: false,
  cleanupFailure: undefined as Error | undefined,
}));
function finishDecoder(): void {
  producer.closed = true;
  if (producer.cleanupFailure) throw producer.cleanupFailure;
}
vi.mock("./pcm-stream.js", () => ({
  decodePcmChunks: async function* () {
    try {
      yield* producer.chunks;
    } finally {
      finishDecoder();
    }
  },
}));
beforeEach(() => {
  producer.chunks = [];
  producer.closed = false;
  producer.cleanupFailure = undefined;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("streaming preserves duration and transcript segment offsets", async () => {
  producer.chunks = [new Float32Array(400), new Float32Array(700)];
  const result = await transcribeAudio(new Uint8Array(), "audio/example", {}, async () => ({
    text: "part",
    segments: [{ startMs: 0, endMs: 10, text: "part" }],
  }));
  expect(result).toEqual({
    text: "part part",
    durationSec: 1100 / 16000,
    segments: [
      { startMs: 0, endMs: 10, text: "part" },
      { startMs: 25, endMs: 35, text: "part" },
    ],
  });
  expect(producer.closed).toBe(true);
});

test("cancellation never masks an unconfirmed decoder join after a backend failure", async () => {
  producer.chunks = [new Float32Array(16000)];
  producer.cleanupFailure = Object.assign(new Error("decoder did not join"), {
    cleanupFailure: "missing join",
  });
  const abort = new AbortController();
  await expect(
    transcribeAudio(new Uint8Array(), "audio/example", { signal: abort.signal }, () => {
      abort.abort(new Error("caller cancelled"));
      return Promise.reject(new Error("backend failed"));
    }),
  ).rejects.toBe(producer.cleanupFailure);
  expect(producer.closed).toBe(true);
});

test("the overall monotonic budget starts before decoding", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const timeouts: number[] = [];
  await transcribeAudio(
    new Uint8Array(),
    "audio/example",
    {
      decodeAudio: async () => {
        now = MAX_TRANSCRIPTION_MS - 50_000;
        return new Float32Array(16000);
      },
    },
    async (_pcm, timeout) => {
      timeouts.push(timeout);
      return { text: "part" };
    },
  );
  expect(timeouts).toEqual([50_000]);
});

test("an overall deadline reached during decode never starts inference", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const decoded = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transcribe = vi.fn(async () => ({ text: "unexpected" }));
  const work = transcribeAudio(
    new Uint8Array(),
    "audio/example",
    {
      decodeAudio: async () => {
        await decoded;
        return new Float32Array(16000);
      },
    },
    transcribe,
  );
  const rejected = expect(work).rejects.toThrow("six-hour processing budget");
  await vi.advanceTimersByTimeAsync(MAX_TRANSCRIPTION_MS);
  release();
  await rejected;
  expect(transcribe).not.toHaveBeenCalled();
});

test("the caller deadline remains active while a chunk consumer is blocked", async () => {
  vi.useFakeTimers();
  producer.chunks = [new Float32Array(16000), new Float32Array(16000)];
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const work = transcribeAudio(
    new Uint8Array(),
    "audio/example",
    {},
    async (_pcm, _timeout, signal) => {
      entered();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return { text: "unexpected" };
    },
  );
  const rejected = expect(work).rejects.toThrow("six-hour processing budget");
  await started;
  await vi.advanceTimersByTimeAsync(MAX_TRANSCRIPTION_MS);
  await rejected;
  expect(producer.closed).toBe(true);
});

test("a backend error closes the decoder iterator and returns no partial transcript", async () => {
  producer.chunks = [new Float32Array(16000), new Float32Array(16000)];
  await expect(
    transcribeAudio(new Uint8Array(), "audio/example", {}, async () => {
      throw new Error("backend refused");
    }),
  ).rejects.toThrow("backend refused");
  expect(producer.closed).toBe(true);
});
