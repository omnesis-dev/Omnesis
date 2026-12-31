// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { MAX_TRANSCRIBE_AUDIO_BYTES } from "@omnesis/core";
import { resolveFfmpegPath } from "@omnesis/attachments";
import {
  directProcessLauncher,
  HostedProcessLauncher,
  processLauncher,
  setProcessLauncher,
} from "../process-launcher/index.js";
import { PCM_SAMPLE_RATE } from "./audio-decode.js";
import { decodePcmChunks } from "./pcm-stream.js";
import { MAX_CHUNK_SAMPLES } from "./chunks.js";
import { HttpTranscriber } from "./http-transcriber.js";
import { WhisperTranscriber, type WhisperWorkerProcess } from "./whisper-transcriber.js";
import {
  FrameDecoder,
  type WhisperRequestHeader,
  type WhisperWorkerMessage,
} from "./whisper-worker-protocol.js";

let ffmpeg: string | null, folder: string, recording: Uint8Array;
const seconds = 7200;
beforeAll(async () => {
  ffmpeg = await resolveFfmpegPath();
  if (!ffmpeg) return;
  folder = await mkdtemp(join(tmpdir(), "omnesis-stream-audio-"));
  const path = join(folder, "silence.flac");
  const generated = spawnSync(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=16000:cl=mono",
      "-t",
      String(seconds),
      "-c:a",
      "flac",
      path,
    ],
    { timeout: 30_000 },
  );
  expect(generated.status, generated.stderr?.toString()).toBe(0);
  recording = await readFile(path);
}, 35_000);
afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
});

test.for(["direct", "hosted"])(
  "%s short WAV completes below the chunk limit and across small chunks",
  { timeout: 20_000 },
  async (kind, context) => {
    if (!ffmpeg) return context.skip();
    const generated = spawnSync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=16000:cl=mono",
        "-t",
        "2",
        "-f",
        "wav",
        "pipe:1",
      ],
      { timeout: 5_000 },
    );
    expect(generated.status, generated.stderr?.toString()).toBe(0);
    const previous = processLauncher();
    const hosted = kind === "hosted" ? new HostedProcessLauncher() : undefined;
    setProcessLauncher(hosted ?? directProcessLauncher);
    try {
      if (hosted) expect(await hosted.start()).toBe(true);
      for (const maxChunkSamples of [undefined, 512]) {
        let samples = 0;
        for await (const chunk of decodePcmChunks(generated.stdout, {
          ffmpegPath: ffmpeg,
          maxChunkSamples,
          signal: AbortSignal.timeout(5_000),
        })) {
          expect(chunk.length).toBeLessThanOrEqual(maxChunkSamples ?? MAX_CHUNK_SAMPLES);
          samples += chunk.length;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        expect(samples).toBe(2 * PCM_SAMPLE_RATE);
      }
    } finally {
      setProcessLauncher(previous);
      hosted?.dispose();
    }
  },
);

test.for(["direct", "hosted"])(
  "%s real decode preserves two hours within chunk-sized buffers",
  { timeout: 30_000 },
  async (kind, context) => {
    if (!ffmpeg) return context.skip();
    const previous = processLauncher(),
      hosted = kind === "hosted" ? new HostedProcessLauncher() : undefined;
    setProcessLauncher(hosted ?? directProcessLauncher);
    try {
      if (hosted) expect(await hosted.start()).toBe(true);
      expect(recording.byteLength).toBeLessThan(MAX_TRANSCRIBE_AUDIO_BYTES);
      let samples = 0,
        chunks = 0;
      for await (const chunk of decodePcmChunks(recording, { ffmpegPath: ffmpeg })) {
        expect(chunk.length).toBeLessThanOrEqual(MAX_CHUNK_SAMPLES);
        expect(chunk.buffer.byteLength).toBeLessThanOrEqual((MAX_CHUNK_SAMPLES + 1) * 4);
        expect(chunk[0]).toBe(0);
        expect(chunk[chunk.length - 1]).toBe(0);
        samples += chunk.length;
        chunks++;
        // Exercise real backpressure without a model or an inference endpoint.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(samples).toBe(seconds * PCM_SAMPLE_RATE);
      expect(chunks).toBeGreaterThan(1);
    } finally {
      setProcessLauncher(previous);
      hosted?.dispose();
    }
  },
);

test("real decoding through the HTTP backend uploads chunks and preserves a final partial part", async (context) => {
  if (!ffmpeg) return context.skip();
  const wavSizes: number[] = [];
  const transcriber = new HttpTranscriber({
    url: "http://127.0.0.1:17842",
    model: "fixture-speech",
    fetchFn: (async (_url, init) => {
      const body = Buffer.from(init?.body as Uint8Array);
      const start = body.indexOf("RIFF");
      expect(start).toBeGreaterThan(0);
      const size = body.readUInt32LE(start + 4) + 8;
      wavSizes.push(size);
      expect(size).toBeLessThanOrEqual(44 + MAX_CHUNK_SAMPLES * 2);
      return Response.json({ text: "part" });
    }) as typeof fetch,
  });
  const result = await transcriber.transcribe(recording, "audio/flac");
  expect(result.durationSec).toBe(seconds);
  expect(wavSizes.length).toBeGreaterThan(1);
  expect(wavSizes.reduce((sum, size) => sum + (size - 44) / 2, 0)).toBe(seconds * PCM_SAMPLE_RATE);
  expect(result.text.split(" ")).toHaveLength(wavSizes.length);
}, 30_000);

test("cancelling a real decoder while its consumer is paused joins it and the next recording works", async (context) => {
  if (!ffmpeg) return context.skip();
  const abort = new AbortController();
  const iterator = decodePcmChunks(recording, { ffmpegPath: ffmpeg, signal: abort.signal });
  expect((await iterator.next()).done).toBe(false);
  abort.abort(new Error("fixture cancellation"));
  await expect(iterator.next()).rejects.toThrow("fixture cancellation");
  let samples = 0;
  for await (const chunk of decodePcmChunks(recording, { ffmpegPath: ffmpeg }))
    samples += chunk.length;
  expect(samples).toBe(seconds * PCM_SAMPLE_RATE);
}, 30_000);

test("an unsupported input codec is a recording failure without disabling the decoder", async (context) => {
  if (!ffmpeg) return context.skip();
  const wav = Buffer.alloc(48);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(40, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(0x7fff, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(4, 40);
  await expect(
    (async () => {
      for await (const _chunk of decodePcmChunks(wav, { ffmpegPath: ffmpeg! })) {
        /* consume */
      }
    })(),
  ).rejects.toMatchObject({ unreadable: true, runtimeFailure: false });
  let samples = 0;
  for await (const chunk of decodePcmChunks(recording, { ffmpegPath: ffmpeg }))
    samples += chunk.length;
  expect(samples).toBe(seconds * PCM_SAMPLE_RATE);
}, 30_000);

test("local worker failure closes the real decoder and the next long recording progresses", async (context) => {
  if (!ffmpeg) return context.skip();
  const joined = Promise.withResolvers<void>();
  let closed = false,
    fail = true;
  let message!: (value: WhisperWorkerMessage) => void;
  let exited!: Parameters<WhisperWorkerProcess["onExit"]>[0];
  const pcmSizes: number[] = [];
  const worker: WhisperWorkerProcess = {
    joined: joined.promise,
    get joinedConfirmed() {
      return closed;
    },
    onMessage(handler) {
      message = handler;
      queueMicrotask(() => message({ type: "ready" }));
    },
    onExit(handler) {
      exited = handler;
    },
    write(frame) {
      const decoder = new FrameDecoder((raw) => {
        const request = raw as WhisperRequestHeader;
        expect(request.pcmBytes).toBeLessThanOrEqual(MAX_CHUNK_SAMPLES * 4);
        pcmSizes.push(request.pcmBytes);
        if (fail) message({ type: "error", id: request.id, error: "fixture backend refusal" });
        else message({ type: "result", id: request.id, text: "part" });
      });
      decoder.push(frame);
    },
    kill() {
      closed = true;
      joined.resolve();
      exited({ code: null, signal: "SIGKILL" });
      return joined.promise;
    },
  };
  const transcriber = new WhisperTranscriber({
    modelPath: "unused-fixture-model.bin",
    modelId: "fixture-whisper",
    spawnWorker: () => worker,
  });
  try {
    await expect(transcriber.transcribe(recording, "audio/flac")).rejects.toThrow(
      "fixture backend refusal",
    );
    fail = false;
    pcmSizes.length = 0;
    const result = await transcriber.transcribe(recording, "audio/flac");
    expect(result.durationSec).toBe(seconds);
    expect(pcmSizes.length).toBeGreaterThan(1);
    expect(pcmSizes.reduce((sum, size) => sum + size / 4, 0)).toBe(seconds * PCM_SAMPLE_RATE);
  } finally {
    await transcriber.dispose();
  }
  expect(closed).toBe(true);
}, 30_000);
