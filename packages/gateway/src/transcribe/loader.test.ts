// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { InferenceHealth } from "../inference/model-health.js";
import { loadTranscriberFromResolved } from "./loader.js";
import { HttpTranscriber } from "./http-transcriber.js";
import { ChatAudioTranscriber } from "./chat-audio-transcriber.js";
import { AssemblyAiTranscriber } from "./assemblyai-transcriber.js";
import { AudioDecodeError } from "./audio-decode.js";
import type { ResolvedAssignment } from "@omnesis/core";

const http: ResolvedAssignment = {
  role: "transcriber",
  kind: "http",
  backendKey: "gpu",
  url: "http://127.0.0.1:8080",
  apiPathPrefix: "/openai/v1",
  model: "whisper-large-v3-turbo",
  allowRemoteInference: false,
  available: true,
};

describe("loadTranscriberFromResolved", () => {
  test("an http assignment builds a transcriber for that backend, with its key", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const capability = await loadTranscriberFromResolved(http, {
      getBackendApiKey: (key) => (key === "gpu" ? "backend-key" : undefined),
      decodeAudio: async () => new Float32Array(16_000),
      fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
        return Response.json({ text: "ok" });
      }) as typeof fetch,
    });
    expect(capability).toBeInstanceOf(HttpTranscriber);
    expect(capability!.modelId).toBe("whisper-large-v3-turbo");
    await capability!.transcribe(new Uint8Array([1]), "audio/ogg");
    expect(seen).toEqual([
      { url: "http://127.0.0.1:8080/openai/v1/audio/transcriptions", auth: "Bearer backend-key" },
    ]);
  });

  test("an http assignment without a model loads nothing", async () => {
    await expect(loadTranscriberFromResolved({ ...http, model: "" })).resolves.toBeNull();
  });

  test("an http assignment the registry marked unavailable loads nothing", async () => {
    // The registry's reason may be a down backend or a transcription probe
    // that found the backend cannot transcribe (a chat-only server); either
    // way a transcriber built for it would fail every voice note.
    const fetchFn = vi.fn();
    await expect(
      loadTranscriberFromResolved(
        {
          ...http,
          available: false,
          reason:
            'Backend "gpu" cannot transcribe with whisper-large-v3-turbo: no transcription endpoint',
        },
        { fetchFn: fetchFn as unknown as typeof fetch },
      ),
    ).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test("chat-agent backends offer no transcriber", async () => {
    const assignments: ResolvedAssignment[] = [
      {
        role: "transcriber",
        kind: "anthropic",
        catalogId: "anthropic/x",
        apiModelId: "x",
        allowRemoteInference: true,
        available: true,
      },
      {
        role: "transcriber",
        kind: "codex",
        model: "m",
        allowRemoteInference: true,
        available: true,
      },
      {
        role: "transcriber",
        kind: "claude-code",
        model: "m",
        allowRemoteInference: true,
        available: true,
      },
    ];
    for (const assignment of assignments) {
      await expect(loadTranscriberFromResolved(assignment)).resolves.toBeNull();
    }
  });
});

describe("loadTranscriberFromResolved protocols", () => {
  test("a chat-audio protocol builds a chat transcriber with the window the resolution carries", async () => {
    const seen: string[] = [];
    const capability = await loadTranscriberFromResolved(
      { ...http, transcription: { protocol: "chat-audio", maxChunkSeconds: 60 } },
      {
        decodeAudio: async () => new Float32Array(16_000 * 130),
        fetchFn: (async (input: string | URL | Request) => {
          seen.push(String(input));
          return Response.json({ choices: [{ message: { content: "words" } }] });
        }) as typeof fetch,
      },
    );
    expect(capability).toBeInstanceOf(ChatAudioTranscriber);
    await capability!.transcribe(new Uint8Array([1]), "audio/ogg");
    // 130 s in one-minute chunks: three requests to the chat endpoint.
    expect(seen).toEqual(Array(3).fill("http://127.0.0.1:8080/openai/v1/chat/completions"));
  });

  test("AssemblyAI's protocol builds its transcriber", async () => {
    const capability = await loadTranscriberFromResolved(
      { ...http, transcription: { protocol: "assemblyai" } },
      { decodeAudio: async () => new Float32Array(16_000) },
    );
    expect(capability).toBeInstanceOf(AssemblyAiTranscriber);
  });

  test("the transcription API protocol keeps the HTTP transcriber, with a shorter window when given one", async () => {
    const seen: string[] = [];
    const capability = await loadTranscriberFromResolved(
      { ...http, transcription: { protocol: "audio", maxChunkSeconds: 60 } },
      {
        decodeAudio: async () => new Float32Array(16_000 * 130),
        fetchFn: (async (input: string | URL | Request) => {
          seen.push(String(input));
          return Response.json({ text: "words" });
        }) as typeof fetch,
      },
    );
    expect(capability).toBeInstanceOf(HttpTranscriber);
    await capability!.transcribe(new Uint8Array([1]), "audio/ogg");
    expect(seen).toEqual(Array(3).fill("http://127.0.0.1:8080/openai/v1/audio/transcriptions"));
  });
  test("a provider whose async load overlaps reassignment cannot report against the new model", async () => {
    let identity = "old";
    const health = new InferenceHealth(() => ({
      identity,
      fingerprint: identity,
      assignment: "gpu/example",
    }));
    const loading = loadTranscriberFromResolved(http, {
      health,
      decodeAudio: async () => new Float32Array(16_000),
      fetchFn: async () => new Response("quota exhausted", { status: 402 }),
    });
    identity = "new";
    const provider = await loading;
    expect(provider).not.toBeNull();
    for (let i = 0; i < 3; i++)
      await expect(provider!.transcribe(new Uint8Array([1]), "audio/ogg")).rejects.toThrow();
    expect(health.snapshot().warnings).toEqual([]);
  });
});

describe("transcriber model health", () => {
  const backend: ResolvedAssignment = {
    role: "transcriber",
    kind: "http",
    backendKey: "gpu",
    model: "example-speech",
    url: "http://127.0.0.1:8080",
    available: true,
    allowRemoteInference: false,
  };
  const healthFor = () =>
    new InferenceHealth(() => ({ identity: "1", fingerprint: "1", assignment: "gpu/example" }));
  const audio = new Uint8Array([1]);

  test("recordings that do not decode are not model failures", async () => {
    const health = healthFor();
    let backendCalls = 0;
    const provider = await loadTranscriberFromResolved(backend, {
      health,
      decodeAudio: async () => {
        throw new AudioDecodeError("ffmpeg produced no audio samples", { unreadable: true });
      },
      fetchFn: (async () => {
        backendCalls++;
        return Response.json({ text: "words" });
      }) as typeof fetch,
    });
    for (let i = 0; i < 5; i++)
      await expect(provider!.transcribe(audio, "audio/ogg")).rejects.toThrow(AudioDecodeError);
    expect(backendCalls).toBe(0);
    expect(health.snapshot().warnings).toEqual([]);
  });

  test("per-recording decode timeouts do not disable a healthy model and the next clip progresses", async () => {
    const health = healthFor();
    let timedOut = true;
    const fetchFn = vi.fn(async () => Response.json({ text: "next clip" }));
    const provider = await loadTranscriberFromResolved(backend, {
      health,
      decodeAudio: async () => {
        if (timedOut)
          throw new AudioDecodeError("active decode budget exhausted", { runtimeFailure: false });
        return new Float32Array(16000);
      },
      fetchFn: fetchFn as typeof fetch,
    });
    for (let i = 0; i < 5; i++)
      await expect(provider!.transcribe(audio, "audio/ogg")).rejects.toMatchObject({
        unreadable: false,
        runtimeFailure: false,
      });
    expect(health.snapshot().warnings).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    timedOut = false;
    await expect(provider!.transcribe(audio, "audio/ogg")).resolves.toMatchObject({
      text: "next clip",
    });
    expect(health.snapshot().warnings).toEqual([]);
  });

  test("a decoder that cannot run still counts toward the warning", async () => {
    const health = healthFor();
    const provider = await loadTranscriberFromResolved(backend, {
      health,
      decodeAudio: async () => {
        throw new AudioDecodeError("ffmpeg could not start: ENOENT");
      },
      fetchFn: (async () => Response.json({ text: "words" })) as typeof fetch,
    });
    for (let i = 0; i < 3; i++)
      await expect(provider!.transcribe(audio, "audio/ogg")).rejects.toThrow(AudioDecodeError);
    expect(health.snapshot().warnings).toEqual([
      expect.objectContaining({ role: "transcriber", consecutiveFailures: 3 }),
    ]);
  });

  test("a failing backend raises the warning, and unreadable audio does not clear it", async () => {
    const health = healthFor();
    let unreadable = false;
    let backendUp = false;
    const provider = await loadTranscriberFromResolved(backend, {
      health,
      decodeAudio: async () => {
        if (unreadable) throw new AudioDecodeError("ffmpeg exited 183", { unreadable: true });
        return new Float32Array(16_000);
      },
      fetchFn: (async () =>
        backendUp
          ? Response.json({ text: "words" })
          : new Response("overloaded", { status: 500 })) as typeof fetch,
    });
    for (let i = 0; i < 3; i++)
      await expect(provider!.transcribe(audio, "audio/ogg")).rejects.toThrow();
    expect(health.snapshot().warnings).toEqual([
      expect.objectContaining({ role: "transcriber", consecutiveFailures: 3 }),
    ]);
    unreadable = true;
    await expect(provider!.transcribe(audio, "audio/ogg")).rejects.toThrow(AudioDecodeError);
    expect(health.snapshot().warnings).toHaveLength(1);
    unreadable = false;
    backendUp = true;
    await expect(provider!.transcribe(audio, "audio/ogg")).resolves.toMatchObject({
      text: "words",
    });
    expect(health.snapshot().warnings).toEqual([]);
  });
});
