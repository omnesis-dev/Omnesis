// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  AssemblyAiTranscriber,
  assemblyAiSegments,
  type AssemblyAiTranscriberOptions,
} from "./assemblyai-transcriber.js";

interface Captured {
  url: string;
  headers: Headers;
  config: unknown;
  configType?: string;
  audio: File;
}

/** A stand-in that parses each request the way the Sync API would. */
function api(reply: (n: number) => Response = () => Response.json({ text: "hello there" })) {
  const requests: Captured[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const raw = new TextDecoder("latin1").decode(init?.body as Uint8Array<ArrayBuffer>);
    const form = await new Request(String(input), {
      method: "POST",
      headers,
      body: init?.body as BodyInit,
    }).formData();
    const config = form.get("config");
    requests.push({
      url: String(input),
      headers,
      config: typeof config === "string" ? JSON.parse(config) : undefined,
      configType: /name="config"\r\nContent-Type: ([^\r]+)/.exec(raw)?.[1],
      audio: form.get("audio") as File,
    });
    return reply(requests.length);
  }) as typeof fetch;
  return { requests, fetchFn };
}

const audio = new TextEncoder().encode("opus bytes");
const samples = (count: number) => async () => new Float32Array(count).fill(0.1);

function transcriber(opts: Partial<AssemblyAiTranscriberOptions>) {
  return new AssemblyAiTranscriber({
    url: "http://127.0.0.1:9000/",
    model: "universal-3-6-pro",
    apiKey: "example-key",
    decodeAudio: samples(16_000),
    ...opts,
  });
}

describe("AssemblyAiTranscriber", () => {
  test("posts WAV with the model and the bare key in headers, and no config when none is needed", async () => {
    const { requests, fetchFn } = api();
    const result = await transcriber({ fetchFn }).transcribe(audio, "audio/ogg", {
      language: "auto",
      vocabulary: { entries: [{ text: "Northstar", score: 0.9 }] },
    });
    expect(result).toEqual({ text: "hello there", durationSec: 1 });
    const [request] = requests;
    expect(request!.url).toBe("http://127.0.0.1:9000/v1/transcribe");
    expect(request!.headers.get("authorization")).toBe("example-key");
    expect(request!.headers.get("x-aai-model")).toBe("universal-3-6-pro");
    expect(request!.config).toBeUndefined();
    expect(request!.audio.type).toBe("audio/wav");
    expect(request!.audio.size).toBe(44 + 16_000 * 2);
  });

  test("sends a language the API accepts, and leaves out one it would refuse", async () => {
    const { requests, fetchFn } = api();
    await transcriber({ fetchFn }).transcribe(audio, "audio/ogg", { language: "pt-BR" });
    await transcriber({ fetchFn }).transcribe(audio, "audio/ogg", { language: "uk" });
    expect(requests.map((r) => r.config)).toEqual([{ language_codes: "pt" }, undefined]);
    expect(requests[0]!.configType).toBe("application/json");
  });

  test("splits a long recording into two-minute requests and shifts their segments", async () => {
    const { requests, fetchFn } = api((n) =>
      Response.json({
        text: `Part ${n}.`,
        words: [
          { text: "Part", start: 0, end: 200 },
          { text: `${n}.`, start: 200, end: 400 },
        ],
      }),
    );
    const result = await transcriber({ fetchFn, decodeAudio: samples(16_000 * 200) }).transcribe(
      audio,
      "audio/ogg",
      { segments: true },
    );
    expect(requests.map((r) => r.config)).toEqual([{ timestamps: true }, { timestamps: true }]);
    expect(result.text).toBe("Part 1. Part 2.");
    expect(result.segments).toHaveLength(2);
    expect(result.segments![0]).toEqual({ startMs: 0, endMs: 400, text: "Part 1." });
    expect(result.segments![1]!.startMs).toBeGreaterThan(110_000);
  });

  test("pads a clip shorter than the API accepts", async () => {
    const { requests, fetchFn } = api();
    const result = await transcriber({ fetchFn, decodeAudio: samples(160) }).transcribe(
      audio,
      "audio/ogg",
    );
    expect(requests[0]!.audio.size).toBe(44 + 1_600 * 2);
    expect(result.durationSec).toBe(0.01);
  });

  test("retries a model that is starting, then gives its transcript", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { requests, fetchFn } = api((n) =>
      n === 1 ? new Response("starting", { status: 503 }) : Response.json({ text: "ready" }),
    );
    const pending = transcriber({ fetchFn }).transcribe(audio, "audio/ogg");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await pending).text).toBe("ready");
    expect(requests).toHaveLength(2);
  });

  test("reports a refusal without the body, and an answer without text", async () => {
    const refused = api(() => new Response("echo of private speech", { status: 400 }));
    const error = await transcriber({ fetchFn: refused.fetchFn })
      .transcribe(audio, "audio/ogg")
      .catch((err: Error) => err);
    expect((error as Error).message).toBe(
      "AssemblyAI universal-3-6-pro refused the audio (HTTP 400)",
    );
    const empty = api(() => Response.json({}));
    await expect(
      transcriber({ fetchFn: empty.fetchFn }).transcribe(audio, "audio/ogg"),
    ).rejects.toThrow(/returned no text/);
  });

  test("sends nothing off this machine unless remote inference is allowed", async () => {
    const { requests, fetchFn } = api();
    await expect(
      transcriber({ fetchFn, url: "https://sync.assemblyai.com" }).transcribe(audio, "audio/ogg"),
    ).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});

describe("assemblyAiSegments", () => {
  test("starts a segment after a sentence and after a long pause", () => {
    const text = "Hello there. See you later maybe";
    expect(
      assemblyAiSegments(text, [
        { text: "Hello", start: 0, end: 300 },
        { text: "there.", start: 300, end: 600 },
        { text: "See", start: 700, end: 800 },
        { text: "you", start: 800, end: 900 },
        { text: "later", start: 2_000, end: 2_300 },
        { text: "maybe", start: 2_300, end: 2_500 },
      ]),
    ).toEqual([
      { startMs: 0, endMs: 600, text: "Hello there." },
      { startMs: 700, endMs: 900, text: "See you" },
      { startMs: 2_000, endMs: 2_500, text: "later maybe" },
    ]);
  });

  test("keeps unaligned words and text written without spaces", () => {
    expect(
      assemblyAiSegments("um 你好世界。 bye", [
        { text: "um" },
        { text: "你好", start: 100, end: 300 },
        { text: "世界。", start: 300, end: 500 },
        { text: "bye" },
      ]),
    ).toEqual([{ startMs: 100, endMs: 500, text: "um 你好世界。 bye" }]);
  });

  test("gives no timings when there are none, and an empty list for silence", () => {
    expect(assemblyAiSegments("hello", [{ text: "hello" }])).toBeUndefined();
    expect(assemblyAiSegments("hello", undefined)).toBeUndefined();
    expect(assemblyAiSegments("hello", [{ text: "other", start: 0, end: 1 }])).toBeUndefined();
    expect(assemblyAiSegments("", [])).toEqual([]);
  });
});
