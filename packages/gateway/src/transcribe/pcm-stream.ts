// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hasUnconfirmedProcessCleanup } from "../process-launcher/index.js";
import { AudioDecodeError, runAudioDecoder, type AudioDecodeOptions } from "./audio-decode.js";
import { MAX_CHUNK_SAMPLES, splitPcm } from "./chunks.js";

/**
 * One aligned PCM chunk plus one bounded pipe payload, with no whole-recording
 * buffer. A single sample of lookahead preserves the same quiet split and final
 * partial chunk as splitting a complete recording. Yielding holds the producer's
 * acknowledgement until the caller finishes using the chunk.
 */
export async function* decodePcmChunks(
  bytes: Uint8Array,
  opts: AudioDecodeOptions & { maxChunkSamples?: number } = {},
): AsyncGenerator<Float32Array> {
  opts.signal?.throwIfAborted();
  const maxSamples = opts.maxChunkSamples ?? MAX_CHUNK_SAMPLES;
  if (!Number.isSafeInteger(maxSamples) || maxSamples < 1 || maxSamples > MAX_CHUNK_SAMPLES)
    throw new Error("Invalid PCM chunk size");
  // Allocate before starting an owned process so allocation failure cannot
  // leave a decoder running without a consumer.
  let buffer = new Uint8Array((maxSamples + 1) * 4);
  const owner = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, owner.signal]) : owner.signal;
  let slot:
    { bytes: Uint8Array; resolve: () => void; reject: (error: unknown) => void } | undefined;
  let wake: (() => void) | undefined;
  let complete = false;
  let failed = false;
  let failure: unknown;
  const onAbort = (): void => {
    slot?.reject(signal.reason);
    wake?.();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const work = runAudioDecoder(bytes, {
    ...opts,
    signal,
    onStdout: (payload) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        slot = { bytes: payload, resolve, reject };
        wake?.();
      }),
  }).then(
    () => {
      complete = true;
      wake?.();
    },
    (error: unknown) => {
      complete = true;
      failed = true;
      failure = error;
      wake?.();
    },
  );
  let filled = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      if (!slot) {
        if (complete) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
        continue;
      }
      const current = slot;
      for (let start = 0; start < current.bytes.length;) {
        const size = Math.min(buffer.length - filled, current.bytes.length - start);
        buffer.set(current.bytes.subarray(start, start + size), filled);
        filled += size;
        start += size;
        if (filled === buffer.length) {
          const chunk = splitPcm(new Float32Array(buffer.buffer), maxSamples)[0]!;
          yield chunk;
          signal.throwIfAborted();
          const tail = buffer.subarray(chunk.byteLength);
          buffer = new Uint8Array((maxSamples + 1) * 4);
          buffer.set(tail);
          filled = tail.length;
        }
      }
      slot = undefined;
      current.resolve();
    }
    if (failed) throw failure;
    if (filled % 4 !== 0)
      throw new AudioDecodeError("ffmpeg produced an incomplete audio sample", {
        unreadable: true,
      });
    if (filled) yield new Float32Array(buffer.buffer, 0, filled / 4);
  } finally {
    owner.abort();
    await work;
    signal.removeEventListener("abort", onAbort);
    // A backend error or iterator return must not hide an unjoined decoder.
    assertDecoderCleanupConfirmed(failed ? failure : undefined);
  }
}

function assertDecoderCleanupConfirmed(error: unknown): void {
  if (hasUnconfirmedProcessCleanup(error)) throw error;
}
