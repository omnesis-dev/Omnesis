// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import {
  processLauncher,
  setProcessLauncher,
  type ProcessResult,
} from "../process-launcher/index.js";
import { InferenceHealth } from "../inference/model-health.js";
import { TranscribeService, LOCAL_RUNTIME_RETRY_MS } from "./transcribe-service.js";
import type { ResolvedAssignment } from "@omnesis/core";
import type { WhisperWorkerProcess } from "./whisper-transcriber.js";
import type { WhisperWorkerMessage } from "./whisper-worker-protocol.js";

vi.mock("ffmpeg-static", () => ({ default: "fixture-ffmpeg" }));
const previousLauncher = processLauncher();
afterEach(() => {
  setProcessLauncher(previousLauncher);
  vi.restoreAllMocks();
});
const kinds = ["local", "http", "chat-audio"] as const;
type Kind = (typeof kinds)[number];
function fixture(kind: Kind) {
  const assignment: ResolvedAssignment =
    kind === "local"
      ? {
          kind: "local",
          role: "transcriber",
          catalogId: "fixture-voice",
          modelPath: "unused-fixture.bin",
          available: true,
        }
      : {
          kind: "http",
          role: "transcriber",
          backendKey: "fixture",
          model: "fixture-voice",
          url: "http://127.0.0.1:17843",
          available: true,
          allowRemoteInference: false,
          ...(kind === "chat-audio" ? { transcription: { protocol: "chat-audio" as const } } : {}),
        };
  const health = new InferenceHealth(() => ({
    identity: "fixture",
    fingerprint: "fixture",
    assignment: "fixture",
  }));
  let available = true,
    failure: ProcessResult | null = null;
  let onDecode: (() => void) | undefined;
  const checkAudioDecoder = vi.fn(() => Promise.resolve(available));
  const fetchFn = vi.fn(() =>
    Promise.resolve(
      Response.json(
        kind === "chat-audio"
          ? { choices: [{ message: { content: "next clip" } }] }
          : { text: "next clip" },
      ),
    ),
  );
  const nativeCalls = vi.fn();
  const spawnWorker = vi.fn((): WhisperWorkerProcess => {
    const closed = Promise.withResolvers<void>();
    let joined = false;
    let message!: (value: WhisperWorkerMessage) => void;
    let exit!: Parameters<WhisperWorkerProcess["onExit"]>[0];
    return {
      joined: closed.promise,
      get joinedConfirmed() {
        return joined;
      },
      onMessage(handler) {
        message = handler;
        queueMicrotask(() => message({ type: "ready" }));
      },
      onExit(handler) {
        exit = handler;
      },
      write(frame) {
        nativeCalls();
        const length = frame.readUInt32BE();
        const header = JSON.parse(frame.subarray(4, 4 + length).toString()) as { id: number };
        message({ type: "result", id: header.id, text: "next clip" });
      },
      kill() {
        joined = true;
        closed.resolve();
        exit({ code: null, signal: "SIGKILL" });
        return closed.promise;
      },
    };
  });
  setProcessLauncher({
    run: async (command, _args, opts) => {
      expect(command).toBe("fixture-ffmpeg");
      onDecode?.();
      if (failure) return failure;
      const pcm = new Uint8Array(16000 * 4);
      await opts.onStdout?.(pcm);
      return {
        exitCode: 0,
        signal: null,
        stdout: opts.onStdout ? new Uint8Array() : pcm,
        stderr: "",
      };
    },
  });
  const service = new TranscribeService({
    resolveAssignment: () => assignment,
    deps: {
      health,
      checkAudioDecoder,
      loadModule: () => Promise.resolve({ Whisper: class {} }),
      fetchFn: fetchFn as typeof fetch,
      spawnWorker,
    },
  });
  return {
    service,
    health,
    checkAudioDecoder,
    fetchFn,
    spawnWorker,
    nativeCalls,
    fail(value: ProcessResult | null) {
      failure = value;
    },
    availability(value: boolean) {
      available = value;
    },
    onDecode(hook: () => void) {
      onDecode = hook;
    },
  };
}
async function warm(f: ReturnType<typeof fixture>): Promise<void> {
  expect(await f.service.transcribeOutcome(new Uint8Array([0]), "audio/fixture")).toMatchObject({
    kind: "transcribed",
  });
  expect(f.service.readiness()).toEqual({ runnable: true });
  expect(f.checkAudioDecoder).toHaveBeenCalledOnce();
  f.fetchFn.mockClear();
  f.spawnWorker.mockClear();
  f.nativeCalls.mockClear();
}
const failureBase = { exitCode: null, signal: null, stdout: new Uint8Array(), stderr: "" };

test.each(kinds)(
  "%s input failures do not invalidate runtime evidence or stop the next clip",
  async (kind) => {
    for (const input of [
      { result: { ...failureBase, failure: "timeout" as const }, outcome: "failed" },
      {
        result: {
          ...failureBase,
          exitCode: 183,
          stderr: "Invalid data found when processing input",
        },
        outcome: "unreadable",
      },
      {
        result: {
          ...failureBase,
          exitCode: 234,
          stderr: "Decoding requested, but no decoder found for: none",
        },
        outcome: "unreadable",
      },
    ]) {
      const f = fixture(kind);
      try {
        await warm(f);
        f.fail(input.result);
        f.availability(false);
        expect(
          await f.service.transcribeOutcome(new Uint8Array([1]), "audio/fixture"),
        ).toMatchObject({ kind: input.outcome });
        expect(f.checkAudioDecoder).toHaveBeenCalledOnce();
        expect(f.service.readiness()).toEqual({ runnable: true });
        expect(f.health.snapshot().warnings).toEqual([]);
        expect(f.fetchFn).not.toHaveBeenCalled();
        expect(f.spawnWorker).not.toHaveBeenCalled();
        expect(f.nativeCalls).not.toHaveBeenCalled();
        f.fail(null);
        expect(
          await f.service.transcribeOutcome(new Uint8Array([2]), "audio/fixture"),
        ).toMatchObject({ kind: "transcribed", result: { text: "next clip" } });
        expect(f.checkAudioDecoder).toHaveBeenCalledOnce();
      } finally {
        await f.service.dispose();
      }
    }
  },
);

test.each(kinds)(
  "%s genuine decoder failure invalidates evidence and recovers after repair",
  async (kind) => {
    const f = fixture(kind);
    try {
      await warm(f);
      f.fail({ ...failureBase, failure: "spawn", failureMessage: "ENOENT" });
      f.availability(false);
      expect(await f.service.transcribeOutcome(new Uint8Array([1]), "audio/fixture")).toMatchObject(
        { kind: "failed" },
      );
      expect((await f.service.settledReadiness()).runnable).toBe(false);
      expect(f.checkAudioDecoder).toHaveBeenCalledTimes(2);
      f.fail(null);
      f.availability(true);
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + LOCAL_RUNTIME_RETRY_MS + 1);
      expect(await f.service.settledReadiness()).toEqual({ runnable: true });
      expect(await f.service.transcribeOutcome(new Uint8Array([2]), "audio/fixture")).toMatchObject(
        { kind: "transcribed" },
      );
    } finally {
      await f.service.dispose();
    }
  },
);

test.each(kinds)("%s caller cancellation never hides an unconfirmed decoder join", async (kind) => {
  const f = fixture(kind),
    abort = new AbortController(),
    cleanupFailure = new Error("fixture missing join");
  try {
    await warm(f);
    f.fail({ ...failureBase, failure: "aborted", cleanupFailure });
    f.onDecode(() => abort.abort(new Error("fixture caller cancellation")));
    await expect(
      f.service.transcribeOutcome(new Uint8Array([1]), "audio/fixture", { signal: abort.signal }),
    ).rejects.toMatchObject({ cleanupFailure });
    expect(f.service.readiness().runnable).toBe(false);
    expect(f.fetchFn).not.toHaveBeenCalled();
    expect(f.spawnWorker).not.toHaveBeenCalled();
    expect(f.nativeCalls).not.toHaveBeenCalled();
    await expect(
      f.service.transcribeOutcome(new Uint8Array([2]), "audio/fixture"),
    ).rejects.toMatchObject({ cleanupFailure });
    await expect(f.service.dispose()).rejects.toMatchObject({ cleanupFailure });
  } finally {
    await f.service.dispose().catch(() => {});
  }
});
