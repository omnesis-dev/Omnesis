// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { performance } from "node:perf_hooks";
import { MAX_TRANSCRIPTION_MS } from "@omnesis/core";
import { hasUnconfirmedProcessCleanup } from "../process-launcher/index.js";
import { PCM_SAMPLE_RATE, type AudioDecoder } from "./audio-decode.js";
import { transcribeInChunks, type ChunkTranscript } from "./chunks.js";
import { decodePcmChunks } from "./pcm-stream.js";

/** The caller's monotonic budget covers decode, consumer pauses and every model request. */
export async function transcribeAudio(
  audio: Uint8Array,
  mimeType: string,
  opts: {
    decodeAudio?: AudioDecoder;
    maxChunkSamples?: number;
    minTimeoutMs?: number;
    signal?: AbortSignal;
  },
  transcribeChunk: (
    pcm: Float32Array,
    timeoutMs: number,
    signal: AbortSignal,
  ) => Promise<ChunkTranscript>,
): Promise<ChunkTranscript & { durationSec: number }> {
  const deadlineMs = performance.now() + MAX_TRANSCRIPTION_MS;
  const owner = new AbortController();
  const timer = setTimeout(
    () => owner.abort(new Error("Transcription exceeded its six-hour processing budget")),
    MAX_TRANSCRIPTION_MS,
  );
  timer.unref();
  const signal = opts.signal ? AbortSignal.any([opts.signal, owner.signal]) : owner.signal;
  let samples = 0;
  try {
    signal.throwIfAborted();
    const pcm = opts.decodeAudio
      ? await opts.decodeAudio(audio, mimeType, { signal })
      : decodePcmChunks(audio, { signal, maxChunkSamples: opts.maxChunkSamples });
    signal.throwIfAborted();
    const result = await transcribeInChunks(
      pcm,
      { ...opts, deadlineMs },
      async (chunk, timeoutMs) => {
        signal.throwIfAborted();
        const result = await transcribeChunk(chunk, timeoutMs, signal);
        signal.throwIfAborted();
        samples += chunk.length;
        return result;
      },
    );
    return { ...result, durationSec: samples / PCM_SAMPLE_RATE };
  } catch (error) {
    if (hasUnconfirmedProcessCleanup(error)) throw error;
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    owner.abort();
  }
}
