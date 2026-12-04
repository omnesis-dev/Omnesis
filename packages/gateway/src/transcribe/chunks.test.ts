// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { performance } from "node:perf_hooks";
import { describe, expect, test, vi } from "vitest";
import { MAX_TRANSCRIPTION_MS } from "@omnesis/core";
import { MAX_CHUNK_SAMPLES, splitPcm, transcribeInChunks } from "./chunks.js";
import { MAX_CHUNK_TIMEOUT_MS } from "./deadline.js";

describe("splitPcm", () => {
  test("keeps a recording within the limit whole", () => {
    const pcm = new Float32Array(MAX_CHUNK_SAMPLES);
    expect(splitPcm(pcm)).toHaveLength(1);
  });

  test("splits at the quietest moment near each limit, losing no samples", () => {
    const pcm = new Float32Array(MAX_CHUNK_SAMPLES + 32_000).fill(0.5);
    const silenceAt = MAX_CHUNK_SAMPLES - 5 * 16_000;
    pcm.fill(0, silenceAt, silenceAt + 640);
    const chunks = splitPcm(pcm);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.length).toBeGreaterThanOrEqual(silenceAt);
    expect(chunks[0]!.length).toBeLessThanOrEqual(silenceAt + 640);
    expect(chunks[0]!.length + chunks[1]!.length).toBe(pcm.length);
  });
});

describe("transcribeInChunks", () => {
  test("a failed decoder join takes precedence over a backend failure", async () => {
    const cleanupFailure = Object.assign(new Error("decoder ownership unconfirmed"), {
      cleanupFailure: "missing join",
    });
    const join = () => Promise.reject(cleanupFailure);
    async function* chunks() {
      try {
        yield new Float32Array(16000);
      } finally {
        await join();
      }
    }
    await expect(
      transcribeInChunks(chunks(), {}, () => Promise.reject(new Error("backend failed"))),
    ).rejects.toBe(cleanupFailure);
  });
  test("floors a fractional remaining budget for AbortSignal's integer deadline", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      await transcribeInChunks(new Float32Array(16000), { deadlineMs: 200.75 }, (_pcm, timeout) => {
        expect(timeout).toBe(100);
        expect(() => AbortSignal.timeout(timeout)).not.toThrow();
        return Promise.resolve({ text: "part" });
      });
    } finally {
      now.mockRestore();
    }
  });
  test("joins each chunk's text and keeps the first language reported", async () => {
    const pcm = new Float32Array(MAX_CHUNK_SAMPLES * 2 + 16_000);
    let n = 0;
    const result = await transcribeInChunks(pcm, {}, () => {
      n += 1;
      return Promise.resolve(
        n === 2 ? { text: "" } : { text: `part ${n}`, language: n === 1 ? undefined : "fr" },
      );
    });
    expect(result).toEqual({ text: "part 1 part 3", language: "fr" });
  });

  test("shifts each chunk's segments onto the recording's timeline", async () => {
    const pcm = new Float32Array(MAX_CHUNK_SAMPLES + 16_000);
    const firstMs = Math.round((splitPcm(pcm)[0]!.length / 16_000) * 1000);
    let n = 0;
    const result = await transcribeInChunks(pcm, {}, () => {
      n += 1;
      return Promise.resolve({
        text: `part ${n}`,
        segments: [{ startMs: 100, endMs: 900, text: `part ${n}` }],
      });
    });
    expect(result.segments).toEqual([
      { startMs: 100, endMs: 900, text: "part 1" },
      { startMs: firstMs + 100, endMs: firstMs + 900, text: "part 2" },
    ]);
  });

  test("keeps no segments when one chunk reported none", async () => {
    const pcm = new Float32Array(MAX_CHUNK_SAMPLES + 16_000);
    let n = 0;
    const result = await transcribeInChunks(pcm, {}, () => {
      n += 1;
      return Promise.resolve(
        n === 1 ? { text: "a", segments: [{ startMs: 0, endMs: 10, text: "a" }] } : { text: "b" },
      );
    });
    expect(result).toEqual({ text: "a b" });
  });

  test("raises every chunk's deadline to the caller's minimum", async () => {
    const pcm = new Float32Array(MAX_CHUNK_SAMPLES + 16_000 * 30);
    const timeouts: number[] = [];
    await transcribeInChunks(pcm, { minTimeoutMs: 25 * 60_000 }, (_chunk, timeoutMs) => {
      timeouts.push(timeoutMs);
      return Promise.resolve({ text: "" });
    });
    expect(timeouts).toEqual([MAX_CHUNK_TIMEOUT_MS, 25 * 60_000]);
  });

  test("holds a recording's chunks together within the overall ceiling", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    try {
      const pcm = new Float32Array(MAX_CHUNK_SAMPLES * 2 + 16_000);
      const elapsedPerChunk = [MAX_TRANSCRIPTION_MS - 60_000, 60_000];
      const timeouts: number[] = [];
      const pending = transcribeInChunks(pcm, {}, (_chunk, timeoutMs) => {
        timeouts.push(timeoutMs);
        vi.advanceTimersByTime(elapsedPerChunk[timeouts.length - 1]!);
        return Promise.resolve({ text: "part" });
      });
      await expect(pending).rejects.toThrow(/ran out of time/);
      expect(timeouts).toEqual([MAX_CHUNK_TIMEOUT_MS, 60_000]);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
