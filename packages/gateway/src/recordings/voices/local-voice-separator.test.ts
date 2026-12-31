// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { MAX_TRANSCRIPTION_MS } from "@omnesis/core";
import { resolveFfmpegPath } from "@omnesis/attachments";
import { PCM_SAMPLE_RATE } from "../../transcribe/audio-decode.js";
import { MAX_CHUNK_SAMPLES } from "../../transcribe/chunks.js";
import { readEnrolmentClip } from "../enrolment.js";
import { LocalVoiceSeparator, type VoiceWorkerProcess } from "./local-voice-separator.js";
import type { VoiceRequestHeader, VoiceWorkerMessage } from "./voice-worker-protocol.js";

class VoiceFixture implements VoiceWorkerProcess {
  readonly requests: VoiceRequestHeader[] = [];
  killed = false;
  autoReady = true;
  autoExit = true;
  onRequest?: (header: VoiceRequestHeader, reply: () => void) => void;
  private message!: (value: VoiceWorkerMessage) => void;
  private exit!: Parameters<VoiceWorkerProcess["onExit"]>[0];
  private readonly exited = Promise.withResolvers<void>();
  readonly joined = this.exited.promise;
  onMessage(handler: (value: VoiceWorkerMessage) => void): void {
    this.message = handler;
    if (this.autoReady) queueMicrotask(() => handler({ type: "ready" }));
  }
  onExit(handler: Parameters<VoiceWorkerProcess["onExit"]>[0]): void {
    this.exit = handler;
  }
  write(frame: Buffer): void {
    const length = frame.readUInt32BE();
    const header = JSON.parse(frame.subarray(4, 4 + length).toString()) as VoiceRequestHeader;
    expect(frame.length).toBe(4 + length + header.pcmBytes);
    this.requests.push(header);
    const windows =
      header.pcmBytes / 4 / PCM_SAMPLE_RATE >= 1
        ? [{ startMs: 0, endMs: Math.min(8000, (header.pcmBytes / 4 / PCM_SAMPLE_RATE) * 1000) }]
        : [];
    const reply = () =>
      this.message(
        header.op === "group"
          ? { type: "result", id: header.id, labels: Array<number>(header.count!).fill(0) }
          : {
              type: "result",
              id: header.id,
              windows,
              vectors: windows.map(() => [this.requests.length, 0]),
            },
      );
    if (this.onRequest) this.onRequest(header, reply);
    else reply();
  }
  kill(): void {
    this.killed = true;
    if (this.autoExit) this.emitExit();
  }
  emitExit(): void {
    this.exit?.({ code: null, signal: "SIGKILL" });
    this.exited.resolve();
  }
  emitReady(): void {
    this.message({ type: "ready" });
  }
}

let folder: string, recording: Uint8Array, ffmpeg: string | null;
beforeAll(async () => {
  ffmpeg = await resolveFfmpegPath();
  if (!ffmpeg) return;
  folder = await mkdtemp(join(tmpdir(), "omnesis-voice-stream-"));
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
      "3600",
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

test("compressed audio under the recording and enrolment cap stays bounded through native requests", async (context) => {
  if (!ffmpeg) return context.skip();
  expect(recording.byteLength).toBeLessThan(10 * 1024 * 1024);
  const worker = new VoiceFixture();
  const separator = new LocalVoiceSeparator({
    models: { segmentation: "fixture-seg", embedding: "fixture-vector" },
    model: "fixture-voice",
    spawnWorker: () => worker,
  });
  try {
    const result = await separator.separate(recording, "audio/flac");
    expect(worker.requests.every((request) => request.pcmBytes <= MAX_CHUNK_SAMPLES * 4)).toBe(
      true,
    );
    expect(worker.requests.reduce((sum, request) => sum + request.pcmBytes / 4, 0)).toBe(
      3600 * PCM_SAMPLE_RATE,
    );
    const expected = [];
    let samples = 0;
    for (const request of worker.requests) {
      if (request.pcmBytes / 4 >= PCM_SAMPLE_RATE)
        expected.push(Math.round((samples / PCM_SAMPLE_RATE) * 1000));
      samples += request.pcmBytes / 4;
    }
    expect(result.windows.map((window) => window.startMs)).toEqual(expected);
    expect(result.windows.every((window) => window.endMs <= 3600 * 1000)).toBe(true);
    expect(result.vectors).toHaveLength(result.windows.length);
    expect(result.vectors.map((vector) => vector[0])).toEqual(
      worker.requests.flatMap((request, i) =>
        request.pcmBytes / 4 >= PCM_SAMPLE_RATE ? [i + 1] : [],
      ),
    );
  } finally {
    await separator.dispose();
  }
}, 30_000);

function fixtureSeparator(
  workers: VoiceFixture[],
  decodeAudio?: import("../../transcribe/audio-decode.js").AudioDecoder,
  requestTimeoutMs = 1000,
) {
  return new LocalVoiceSeparator({
    models: { segmentation: "fixture-seg", embedding: "fixture-vector" },
    model: "fixture-voice",
    spawnWorker: () => workers.shift()!,
    decodeAudio,
    requestTimeoutMs,
  });
}

test("enrolment groups all streamed windows once before computing the mean voice", async (context) => {
  if (!ffmpeg) return context.skip();
  const worker = new VoiceFixture(),
    separator = fixtureSeparator([worker]);
  try {
    const result = await readEnrolmentClip(separator, recording, "audio/flac");
    expect(result).toMatchObject({ kind: "voice", speechMs: 48000 });
    const grouping = worker.requests.filter((request) => request.op === "group");
    expect(grouping).toHaveLength(1);
    expect(grouping[0]).toMatchObject({
      count: 6,
      durationsMs: [8000, 8000, 8000, 8000, 8000, 8000],
    });
    if (result.kind === "voice") expect(result.vector).toEqual(Float32Array.from([1, 0]));
  } finally {
    await separator.dispose();
  }
}, 30_000);

test("cancellation during a native request closes the real decoder and allows the next clip", async (context) => {
  if (!ffmpeg) return context.skip();
  const abort = new AbortController(),
    first = new VoiceFixture(),
    next = new VoiceFixture();
  first.onRequest = () => abort.abort(new Error("fixture cancellation"));
  const separator = fixtureSeparator([first, next]);
  try {
    await expect(
      separator.separate(recording, "audio/flac", { signal: abort.signal }),
    ).rejects.toThrow("fixture cancellation");
    expect(first.killed).toBe(true);
    await expect(separator.separate(recording, "audio/flac")).resolves.toHaveProperty("windows");
    expect(next.requests.length).toBeGreaterThan(1);
  } finally {
    await separator.dispose();
  }
}, 30_000);

test("a worker that never becomes ready is bounded and the next worker can start", async () => {
  const first = new VoiceFixture(),
    next = new VoiceFixture();
  first.autoReady = false;
  const separator = fixtureSeparator(
    [first, next],
    () => Promise.resolve(new Float32Array(16000)),
    25,
  );
  try {
    await expect(separator.separate(new Uint8Array(), "audio/fixture")).rejects.toThrow(
      "timed out",
    );
    expect(first.killed).toBe(true);
    await expect(separator.separate(new Uint8Array(), "audio/fixture")).resolves.toHaveProperty(
      "windows",
    );
  } finally {
    await separator.dispose();
  }
});

test("dispose cancels a decoder before native startup and waits for its operation", async () => {
  const entered = Promise.withResolvers<void>();
  const decode = vi.fn(
    (_audio: Uint8Array, _mime: string, opts?: { signal?: AbortSignal }) =>
      new Promise<Float32Array>((_resolve, reject) => {
        entered.resolve();
        opts!.signal!.addEventListener("abort", () => reject(opts!.signal!.reason), { once: true });
      }),
  );
  const separator = fixtureSeparator([], decode);
  const work = separator.separate(new Uint8Array(), "audio/fixture");
  const refused = expect(work).rejects.toThrow("disposed");
  await entered.promise;
  await separator.dispose();
  await refused;
  await expect(separator.separate(new Uint8Array(), "audio/fixture")).rejects.toThrow("disposed");
});

test("a cancelled startup's late ready and exit cannot disturb a replacement request", async () => {
  const old = new VoiceFixture(),
    next = new VoiceFixture();
  old.autoReady = false;
  old.autoExit = false;
  const entered = Promise.withResolvers<void>();
  let reply!: () => void;
  next.onRequest = (_header, respond) => {
    reply = respond;
    entered.resolve();
  };
  const separator = fixtureSeparator(
    [old, next],
    () => Promise.resolve(new Float32Array(16000)),
    100,
  );
  try {
    await expect(separator.separate(new Uint8Array(), "audio/fixture")).rejects.toThrow(
      "timed out",
    );
    const pending = separator.separate(new Uint8Array(), "audio/fixture");
    await entered.promise;
    old.emitReady();
    old.emitExit();
    reply();
    await expect(pending).resolves.toHaveProperty("windows");
    expect(next.killed).toBe(false);
  } finally {
    await separator.dispose();
  }
});

test("an unconfirmed decoder join prevents reuse and remains visible on disposal", async () => {
  const failure = Object.assign(new Error("decoder join unconfirmed"), {
    cleanupFailure: "missing join",
  });
  const decode = vi.fn(() => Promise.reject(failure));
  const separator = fixtureSeparator([], decode);
  await expect(separator.separate(new Uint8Array(), "audio/fixture")).rejects.toBe(failure);
  await expect(separator.separate(new Uint8Array(), "audio/fixture")).rejects.toBe(failure);
  expect(decode).toHaveBeenCalledOnce();
  await expect(separator.dispose()).rejects.toBe(failure);
});

test("an old startup waiter's timeout cannot kill a replacement worker", async () => {
  const old = new VoiceFixture(),
    next = new VoiceFixture(),
    cancel = new AbortController();
  old.autoReady = false;
  old.autoExit = false;
  const entered = Promise.withResolvers<void>();
  let reply!: () => void;
  next.onRequest = (_header, respond) => {
    reply = respond;
    entered.resolve();
  };
  const separator = fixtureSeparator(
    [old, next],
    () => Promise.resolve(new Float32Array(16000)),
    100,
  );
  try {
    const first = separator.separate(new Uint8Array(), "audio/fixture", { signal: cancel.signal });
    const firstRefused = expect(first).rejects.toThrow("cancel first waiter");
    const second = separator.separate(new Uint8Array(), "audio/fixture");
    const secondRefused = expect(second).rejects.toThrow("timed out");
    await Promise.resolve();
    await Promise.resolve();
    cancel.abort(new Error("cancel first waiter"));
    await firstRefused;
    const replacement = separator.separate(new Uint8Array(), "audio/fixture");
    await entered.promise;
    await secondRefused;
    expect(next.killed).toBe(false);
    reply();
    await expect(replacement).resolves.toHaveProperty("windows");
    old.emitExit();
  } finally {
    await separator.dispose();
  }
});

test("the six-hour whole-call budget cancels decoding before native startup", async () => {
  vi.useFakeTimers();
  const entered = Promise.withResolvers<void>();
  const spawnWorker = vi.fn(() => new VoiceFixture());
  let stopped = false;
  const separator = new LocalVoiceSeparator({
    models: { segmentation: "fixture-seg", embedding: "fixture-vector" },
    model: "fixture-voice",
    spawnWorker,
    decodeAudio: (_audio, _mime, opts) =>
      new Promise<Float32Array>((_resolve, reject) => {
        entered.resolve();
        opts!.signal!.addEventListener(
          "abort",
          () => {
            stopped = true;
            reject(opts!.signal!.reason);
          },
          { once: true },
        );
      }),
  });
  try {
    const pending = separator.separate(new Uint8Array(), "audio/fixture");
    const refused = expect(pending).rejects.toThrow("six-hour processing budget");
    await entered.promise;
    await vi.advanceTimersByTimeAsync(MAX_TRANSCRIPTION_MS);
    await refused;
    expect(stopped).toBe(true);
    expect(spawnWorker).not.toHaveBeenCalled();
    await separator.dispose();
  } finally {
    vi.useRealTimers();
  }
});
