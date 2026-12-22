// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import {
  AppleSpeechTranscriber,
  appleSpeechProblem,
  type SpeechHelperRunner,
} from "./apple-speech-transcriber.js";
import { MAX_CHUNK_SAMPLES } from "./chunks.js";
import { loadTranscriberFromResolved, transcriberRuntimeReadiness } from "./loader.js";
import { TranscribeService } from "./transcribe-service.js";
import type { ProcessResult } from "../process-launcher/index.js";
import type { ResolvedAssignment } from "@omnesis/core";

const ran = (over: Partial<ProcessResult> = {}): ProcessResult => ({
  exitCode: 0,
  signal: null,
  stdout: Buffer.alloc(0),
  stderr: "",
  ...over,
});
const heard = (text: string, language?: string): ProcessResult =>
  ran({
    stdout: Buffer.from(
      JSON.stringify({
        text,
        ...(language ? { language } : {}),
        segments: text ? [{ startMs: 0, endMs: 900, text }] : [],
      }),
    ),
  });
const audio = new Uint8Array([1]);
const decode = (samples: number) => async () => new Float32Array(samples);

const assigned: ResolvedAssignment = {
  role: "transcriber",
  kind: "local",
  catalogId: "apple-speech",
  modelPath: "",
  available: true,
  nativeRuntime: "apple-speech",
};

describe("AppleSpeechTranscriber", () => {
  test("pipes the samples in and returns text, language and timings", async () => {
    const runHelper = vi.fn<SpeechHelperRunner>(async () => heard("bonjour", "fr"));
    const speech = new AppleSpeechTranscriber({ runHelper, decodeAudio: decode(16_000) });
    expect(await speech.transcribe(audio, "audio/ogg")).toEqual({
      text: "bonjour",
      language: "fr",
      durationSec: 1,
      segments: [{ startMs: 0, endMs: 900, text: "bonjour" }],
    });
    expect(runHelper.mock.calls[0]![0]).toEqual([]);
    expect(runHelper.mock.calls[0]![1].input?.byteLength).toBe(64_000);
  });

  test("passes a language hint on, and treats auto as none", async () => {
    const runHelper = vi.fn<SpeechHelperRunner>(async () => heard("hola", "es"));
    const speech = new AppleSpeechTranscriber({ runHelper, decodeAudio: decode(16_000) });
    await speech.transcribe(audio, "audio/ogg", { language: "es" });
    await speech.transcribe(audio, "audio/ogg", { language: "auto" });
    expect(runHelper.mock.calls.map(([args]) => args)).toEqual([["es"], []]);
  });

  test("keeps the first language heard for the rest of a long recording", async () => {
    const answers = [heard(""), heard("un", "fr"), heard("deux", "fr")];
    const runHelper = vi.fn<SpeechHelperRunner>(async () => answers.shift()!);
    const speech = new AppleSpeechTranscriber({
      runHelper,
      decodeAudio: decode(MAX_CHUNK_SAMPLES * 2 + 160_000),
    });
    expect((await speech.transcribe(audio, "audio/ogg")).text).toBe("un deux");
    expect(runHelper.mock.calls.map(([args]) => args)).toEqual([[], [], ["fr"]]);
  });

  test("a helper failure is an error, never an empty transcript", async () => {
    const speech = new AppleSpeechTranscriber({
      runHelper: async () => ran({ exitCode: 4, stderr: "speech error: offline" }),
      decodeAudio: decode(16_000),
    });
    await expect(speech.transcribe(audio, "audio/ogg")).rejects.toThrow("speech error: offline");
  });

  test("dispose stops a transcription in progress", async () => {
    const speech = new AppleSpeechTranscriber({
      runHelper: (_args, { signal }) =>
        new Promise((resolve) =>
          signal!.addEventListener("abort", () =>
            resolve(ran({ exitCode: null, failure: "aborted" })),
          ),
        ),
      decodeAudio: decode(16_000),
    });
    const work = speech.transcribe(audio, "audio/ogg");
    const outcome = expect(work).rejects.toThrow("disposed");
    await new Promise((resolve) => setImmediate(resolve));
    await speech.dispose();
    await outcome;
  });
});

describe("the apple-speech assignment", () => {
  const checkAudioDecoder = async () => true;

  test("loads Apple Speech without needing the Whisper runtime", async () => {
    const loadModule = vi.fn(async () => {
      throw new Error("no whisper");
    });
    const capability = await loadTranscriberFromResolved(assigned, {
      runSpeechHelper: async () => ran(),
      checkAudioDecoder,
      loadModule,
    });
    expect(capability).toBeInstanceOf(AppleSpeechTranscriber);
    expect(loadModule).not.toHaveBeenCalled();
  });

  test("is not ready on a Mac without the speech models, and says why", async () => {
    const runSpeechHelper = async () => ran({ exitCode: 3, stderr: "no speech models" });
    expect(await appleSpeechProblem({ runHelper: runSpeechHelper })).toContain("no speech models");
    expect(
      await transcriberRuntimeReadiness(assigned, { runSpeechHelper, checkAudioDecoder }),
    ).toEqual({ runnable: false, reason: "Apple Speech cannot run: no speech models." });
  });

  test("switching from a Whisper model checks the new runtime instead of reusing its result", async () => {
    let current: ResolvedAssignment = {
      role: "transcriber",
      kind: "local",
      catalogId: "whisper-fixture",
      modelPath: "/models/fixture.bin",
      available: true,
    };
    const service = new TranscribeService({
      resolveAssignment: () => current,
      deps: {
        loadModule: async () => ({ Whisper: undefined }),
        runSpeechHelper: async () => ran(),
        checkAudioDecoder,
      },
    });
    expect((await service.settledReadiness()).runnable).toBe(false);
    current = assigned;
    expect((await service.settledReadiness()).runnable).toBe(true);
  });
});
