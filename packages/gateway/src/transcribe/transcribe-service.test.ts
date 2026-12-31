// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect, vi } from "vitest";
import {
  TranscribeService,
  VOCABULARY_LOOKUP_TIMEOUT_MS,
  LOCAL_RUNTIME_RETRY_MS,
  withTranscriberReadiness,
} from "./transcribe-service.js";
import {
  FrameDecoder,
  type WhisperRequestHeader,
  type WhisperWorkerMessage,
} from "./whisper-worker-protocol.js";
import { LOCAL_WHISPER_UNAVAILABLE } from "./whisper-transcriber.js";
import type { WhisperWorkerProcess, WhisperWorkerSpawner } from "./whisper-transcriber.js";
import type { ResolvedAssignment, TranscriptionVocabulary } from "@omnesis/core";

const enc = (s: string) => new TextEncoder().encode(s);

const disabled: ResolvedAssignment = { role: "transcriber", kind: "disabled" };
const replay: ResolvedAssignment = { role: "transcriber", kind: "replay" };
const httpAssignment: ResolvedAssignment = {
  role: "transcriber",
  kind: "http",
  backendKey: "whisper-gpu",
  model: "whisper-large-v3-turbo",
  url: "http://127.0.0.1:8003",
  allowRemoteInference: false,
  available: true,
};
const localUnavailable: ResolvedAssignment = {
  role: "transcriber",
  kind: "local",
  catalogId: "whisper-small",
  modelPath: "/models/ggml-small.bin",
  available: false,
  reason: "not installed",
};

/** In-memory worker stand-in: decodes requests, lets a test drive responses. */
class FakeWorker implements WhisperWorkerProcess {
  killed = false;
  private readonly closure = Promise.withResolvers<void>();
  readonly joined = this.closure.promise;
  joinedConfirmed = false;
  private msg: ((m: WhisperWorkerMessage) => void) | null = null;
  private exit:
    ((i: { code: number | null; signal: string | null; error?: Error }) => void) | null = null;
  private readonly decoder = new FrameDecoder((h) => this.onRequest?.(h as WhisperRequestHeader));
  onRequest?: (header: WhisperRequestHeader) => void;

  write(frame: Buffer): void {
    if (!this.killed) this.decoder.push(frame);
  }
  kill(): Promise<void> {
    this.killed = true;
    this.joinedConfirmed = true;
    this.closure.resolve();
    this.exit?.({ code: null, signal: "SIGKILL" });
    return this.joined;
  }
  onMessage(h: (m: WhisperWorkerMessage) => void): void {
    this.msg = h;
  }
  onExit(h: (i: { code: number | null; signal: string | null; error?: Error }) => void): void {
    this.exit = h;
  }
  emit(m: WhisperWorkerMessage): void {
    this.msg?.(m);
  }
  emitReady(): void {
    this.msg?.({ type: "ready" });
  }
}

describe("TranscribeService", () => {
  test("returns null when the transcriber is disabled", async () => {
    const svc = new TranscribeService({ resolveAssignment: () => disabled });
    expect(await svc.transcribe(enc("hi"), "audio/ogg")).toBeNull();
  });

  test("returns null when a local model is assigned but unavailable", async () => {
    const svc = new TranscribeService({ resolveAssignment: () => localUnavailable });
    expect(await svc.transcribe(enc("hi"), "audio/ogg")).toBeNull();
  });

  test("counts the clips of sources until each is answered, and nothing else", async () => {
    const svc = new TranscribeService({ resolveAssignment: () => disabled });
    const stopped = AbortSignal.abort();
    const work = [
      svc.transcribeOutcome(enc("a"), "audio/ogg", { fromSource: true }),
      svc.transcribeOutcome(enc("b"), "audio/ogg", { fromSource: true, signal: stopped }),
      svc.transcribeOutcome(enc("c"), "audio/ogg"),
    ];
    expect(svc.sourceClipsInHand()).toBe(2);
    await Promise.all(work);
    expect(svc.sourceClipsInHand()).toBe(0);
  });

  test("an http assignment transcribes through its backend", async () => {
    const svc = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        decodeAudio: async () => new Float32Array(16_000),
        fetchFn: (async () => Response.json({ text: " from the server " })) as typeof fetch,
      },
    });
    await expect(svc.transcribe(enc("hi"), "audio/ogg")).resolves.toEqual({
      text: "from the server",
      durationSec: 1,
    });
  });

  test("moving or re-keying the http backend reloads the transcriber", async () => {
    let assignment: ResolvedAssignment = httpAssignment;
    let apiKey = "first";
    const seen: Array<{ url: string; auth: string | null }> = [];
    const svc = new TranscribeService({
      resolveAssignment: () => assignment,
      deps: {
        getBackendApiKey: () => apiKey,
        decodeAudio: async () => new Float32Array(16_000),
        fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
          seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
          return Response.json({ text: "ok" });
        }) as typeof fetch,
      },
    });
    await svc.transcribe(enc("a"), "audio/ogg");
    apiKey = "second";
    await svc.transcribe(enc("b"), "audio/ogg");
    assignment = { ...httpAssignment, url: "http://127.0.0.1:9009" };
    await svc.transcribe(enc("c"), "audio/ogg");
    assignment = { ...assignment, transcription: { protocol: "assemblyai" } };
    await svc.transcribe(enc("d"), "audio/ogg");
    expect(seen).toEqual([
      { url: "http://127.0.0.1:8003/v1/audio/transcriptions", auth: "Bearer first" },
      { url: "http://127.0.0.1:8003/v1/audio/transcriptions", auth: "Bearer second" },
      { url: "http://127.0.0.1:9009/v1/audio/transcriptions", auth: "Bearer second" },
      { url: "http://127.0.0.1:9009/v1/transcribe", auth: "second" },
    ]);
  });

  test("a chat-agent backend assignment resolves to no transcriber", async () => {
    const anthropic: ResolvedAssignment = {
      role: "transcriber",
      kind: "anthropic",
      catalogId: "anthropic/x",
      apiModelId: "x",
      available: true,
    };
    expect(
      await new TranscribeService({ resolveAssignment: () => anthropic }).transcribe(
        enc("hi"),
        "audio/ogg",
      ),
    ).toBeNull();
  });

  test("skips a queued transcription whose caller stopped waiting", async () => {
    let calls = 0;
    let release!: () => void;
    const svc = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        decodeAudio: async () => new Float32Array(16_000),
        fetchFn: (async () => {
          calls += 1;
          if (calls === 1) await new Promise<void>((resolve) => (release = resolve));
          return Response.json({ text: "done" });
        }) as typeof fetch,
      },
    });
    const first = svc.transcribe(enc("one"), "audio/ogg");
    const abandoned = new AbortController();
    const second = svc.transcribe(enc("two"), "audio/ogg", { signal: abandoned.signal });
    await vi.waitFor(() => expect(calls).toBe(1));
    abandoned.abort();
    release();
    await expect(first).resolves.toMatchObject({ text: "done" });
    await expect(second).resolves.toBeNull();
    expect(calls).toBe(1);
  });

  test("transcribes through the synthetic (replay) capability", async () => {
    const svc = new TranscribeService({ resolveAssignment: () => replay });
    const result = await svc.transcribe(enc("a voice note"), "audio/ogg");
    expect(result?.text).toBe("a voice note");
  });

  test("a worker crash is swallowed into a null transcription — the gateway is not killed", async () => {
    // The whole point of the subprocess seam: a native segfault becomes a null
    // result the caller treats as "unavailable, retry later", never a throw that
    // would surface as a 5xx (and certainly never an in-process crash).
    const local: ResolvedAssignment = {
      role: "transcriber",
      kind: "local",
      catalogId: "whisper-small",
      modelPath: "/a.bin",
      available: true,
    };
    const worker = new FakeWorker();
    // Simulate a native segfault: the worker dies (signal exit) on the request.
    worker.onRequest = () => worker.kill();
    const svc = new TranscribeService({
      resolveAssignment: () => local,
      deps: {
        loadModule: async () => ({ Whisper: class {} as never }),
        spawnWorker: (() => {
          setTimeout(() => worker.emitReady(), 0);
          return worker;
        }) as WhisperWorkerSpawner,
        decodeAudio: async (b) => new Float32Array(b.length),
      },
    });
    // Crash maps to null, NOT a thrown error.
    expect(await svc.transcribe(enc("boom"), "audio/ogg")).toBeNull();
  });

  test("recovers after a crash: the next transcription spawns a fresh worker and succeeds", async () => {
    const local: ResolvedAssignment = {
      role: "transcriber",
      kind: "local",
      catalogId: "whisper-small",
      modelPath: "/a.bin",
      available: true,
    };
    const crashy = new FakeWorker();
    crashy.onRequest = () => crashy.kill();
    const healthy = new FakeWorker();
    healthy.onRequest = (req) => healthy.emit({ type: "result", id: req.id, text: "recovered" });
    const workers = [crashy, healthy];
    let i = 0;
    const svc = new TranscribeService({
      resolveAssignment: () => local,
      deps: {
        loadModule: async () => ({ Whisper: class {} as never }),
        spawnWorker: (() => {
          const w = workers[i++];
          setTimeout(() => w.emitReady(), 0);
          return w;
        }) as WhisperWorkerSpawner,
        decodeAudio: async (b) => new Float32Array(b.length),
      },
    });
    expect(await svc.transcribe(enc("boom"), "audio/ogg")).toBeNull();
    const ok = await svc.transcribe(enc("hello"), "audio/ogg");
    expect(ok?.text).toBe("recovered");
  });

  test("self-heals when the assignment changes: kills the old worker before loading the new", async () => {
    let resolved: ResolvedAssignment = {
      role: "transcriber",
      kind: "local",
      catalogId: "whisper-small",
      modelPath: "/a.bin",
      available: true,
    };
    const spawnedPaths: string[] = [];
    const workersByPath = new Map<string, FakeWorker>();
    const svc = new TranscribeService({
      resolveAssignment: () => resolved,
      deps: {
        loadModule: async () => ({ Whisper: class {} as never }),
        spawnWorker: ((args: { modelPath: string }) => {
          spawnedPaths.push(args.modelPath);
          const w = new FakeWorker();
          w.onRequest = (req) => w.emit({ type: "result", id: req.id, text: "ok" });
          workersByPath.set(args.modelPath, w);
          setTimeout(() => w.emitReady(), 0);
          return w;
        }) as WhisperWorkerSpawner,
        decodeAudio: async (b) => new Float32Array(b.length),
      },
    });
    await svc.transcribe(enc("one"), "audio/ogg");
    expect(spawnedPaths).toEqual(["/a.bin"]);
    expect(workersByPath.get("/a.bin")?.killed).toBe(false);

    // Switch models — the service disposes (kills) the old worker, then loads new.
    resolved = { ...resolved, catalogId: "whisper-medium", modelPath: "/b.bin" };
    await svc.transcribe(enc("two"), "audio/ogg");
    expect(spawnedPaths).toEqual(["/a.bin", "/b.bin"]);
    expect(workersByPath.get("/a.bin")?.killed).toBe(true);
  });

  test("never kills a worker while a transcription is still running on it (hot-swap safety)", async () => {
    let resolved: ResolvedAssignment = {
      role: "transcriber",
      kind: "local",
      catalogId: "whisper-small",
      modelPath: "/a.bin",
      available: true,
    };
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    let signalStarted!: () => void;
    const firstStarted = new Promise<void>((r) => (signalStarted = r));
    const byPath = new Map<string, FakeWorker>();
    let call = 0;
    const svc = new TranscribeService({
      resolveAssignment: () => resolved,
      deps: {
        loadModule: async () => ({ Whisper: class {} as never }),
        spawnWorker: ((args: { modelPath: string }) => {
          const w = new FakeWorker();
          const origKill = w.kill.bind(w);
          w.kill = () => {
            events.push(`kill:${args.modelPath}`);
            origKill();
          };
          w.onRequest = (req) => {
            const first = call++ === 0;
            if (first) {
              signalStarted();
              void firstGate.then(() => {
                events.push(`done:${args.modelPath}`);
                w.emit({ type: "result", id: req.id, text: "x" });
              });
            } else {
              events.push(`done:${args.modelPath}`);
              w.emit({ type: "result", id: req.id, text: "x" });
            }
          };
          byPath.set(args.modelPath, w);
          setTimeout(() => w.emitReady(), 0);
          return w;
        }) as WhisperWorkerSpawner,
        decodeAudio: async (b) => new Float32Array(b.length),
      },
    });

    const p1 = svc.transcribe(new Uint8Array(1), "audio/ogg");
    await firstStarted; // transcription A is mid-flight on /a.bin

    // Operator swaps the model while A is still running.
    resolved = { ...resolved, catalogId: "whisper-medium", modelPath: "/b.bin" };
    const p2 = svc.transcribe(new Uint8Array(2), "audio/ogg");
    await Promise.resolve();
    // /a.bin's worker must NOT be killed while A is still decoding on it.
    expect(events).not.toContain("kill:/a.bin");

    releaseFirst();
    await Promise.all([p1, p2]);
    expect(events).toContain("kill:/a.bin");
    expect(events.indexOf("kill:/a.bin")).toBeGreaterThan(events.indexOf("done:/a.bin"));
  });

  test("serializes concurrent transcriptions (one at a time)", async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const resolved: ResolvedAssignment = {
      role: "transcriber",
      kind: "local",
      catalogId: "whisper-small",
      modelPath: "/m.bin",
      available: true,
    };
    const w = new FakeWorker();
    w.onRequest = (req) => {
      active++;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        order.push(`done:${req.id}`);
        active--;
        w.emit({ type: "result", id: req.id, text: "x" });
      }, 15);
    };
    const svc = new TranscribeService({
      resolveAssignment: () => resolved,
      deps: {
        loadModule: async () => ({ Whisper: class {} as never }),
        spawnWorker: (() => {
          setTimeout(() => w.emitReady(), 0);
          return w;
        }) as WhisperWorkerSpawner,
        decodeAudio: async (bytes) => new Float32Array(bytes.length),
      },
    });
    await Promise.all([
      svc.transcribe(new Uint8Array(1), "audio/ogg"),
      svc.transcribe(new Uint8Array(2), "audio/ogg"),
      svc.transcribe(new Uint8Array(3), "audio/ogg"),
    ]);
    expect(maxActive).toBe(1);
    expect(order).toHaveLength(3);
  });

  test("readiness: a local model also needs the Whisper runtime, probed once", async () => {
    let probes = 0;
    const checkAudioDecoder = vi.fn(async () => true);
    const svc = new TranscribeService({
      resolveAssignment: () => ({
        role: "transcriber",
        kind: "local",
        catalogId: "whisper-small",
        modelPath: "/m.bin",
        available: true,
      }),
      deps: {
        checkAudioDecoder,
        loadModule: async () => {
          probes++;
          throw new Error("Cannot find module 'smart-whisper'");
        },
      },
    });
    expect(svc.readiness()).toEqual({
      runnable: false,
      reason: "Checking for the transcription runtime.",
    });
    await vi.waitFor(() => expect(svc.readiness().reason).toBe(LOCAL_WHISPER_UNAVAILABLE));
    expect(svc.readiness().runnable).toBe(false);
    svc.readiness();
    expect(probes).toBe(1);
    expect(checkAudioDecoder).not.toHaveBeenCalled();
  });

  test("settledReadiness waits for the Whisper runtime probe", async () => {
    let probes = 0;
    const checkAudioDecoder = vi.fn(async () => true);
    const svc = new TranscribeService({
      resolveAssignment: () => ({
        role: "transcriber",
        kind: "local",
        catalogId: "whisper-small",
        modelPath: "/m.bin",
        available: true,
      }),
      deps: {
        checkAudioDecoder,
        loadModule: async () => {
          probes++;
          return { Whisper: class {} };
        },
      },
    });
    await expect(svc.settledReadiness()).resolves.toEqual({ runnable: true });
    await expect(svc.settledReadiness()).resolves.toEqual({ runnable: true });
    expect(probes).toBe(1);
    expect(checkAudioDecoder).toHaveBeenCalledTimes(1);
  });

  test("a failed runtime probe retries and model status recovers without reassignment", async () => {
    const assignment: ResolvedAssignment = { ...localUnavailable, available: true };
    let available = false;
    const loadModule = vi.fn(async () => {
      if (!available) throw new Error("optional runtime unavailable");
      return { Whisper: class {} };
    });
    // Keep the synthetic TTL clock away from the OS decoder's real deadlines.
    const checkAudioDecoder = vi.fn(async () => true);
    const svc = new TranscribeService({
      resolveAssignment: () => assignment,
      deps: { loadModule, checkAudioDecoder },
    });
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const unavailable = await svc.settledReadiness();
      expect(withTranscriberReadiness(assignment, unavailable)).toMatchObject({
        kind: "local",
        available: false,
        reason: LOCAL_WHISPER_UNAVAILABLE,
      });
      expect(assignment.available).toBe(true);
      expect(checkAudioDecoder).not.toHaveBeenCalled();
      available = true;
      await svc.settledReadiness();
      expect(loadModule).toHaveBeenCalledTimes(1);
      expect(checkAudioDecoder).not.toHaveBeenCalled();
      now.mockReturnValue(100_000 + LOCAL_RUNTIME_RETRY_MS);
      const recovered = await svc.settledReadiness();
      expect(recovered).toEqual({ runnable: true });
      expect(withTranscriberReadiness(assignment, recovered)).toBe(assignment);
      expect(loadModule).toHaveBeenCalledTimes(2);
      expect(checkAudioDecoder).toHaveBeenCalledTimes(1);
      expect(checkAudioDecoder).toHaveBeenCalledWith(expect.any(AbortSignal));
    } finally {
      now.mockRestore();
      await svc.dispose();
    }
  });

  test("a null capability is retried and recovers after the optional loader recovers", async () => {
    const assignment: ResolvedAssignment = { ...localUnavailable, available: true };
    let available = false;
    const worker = new FakeWorker();
    worker.onRequest = (header) => {
      worker.emit({ type: "result", id: header.id, text: "recovered speech" });
    };
    const svc = new TranscribeService({
      resolveAssignment: () => assignment,
      deps: {
        loadModule: async () => {
          if (!available) throw new Error("optional runtime unavailable");
          return { Whisper: class {} };
        },
        spawnWorker: () => {
          queueMicrotask(() => worker.emitReady());
          return worker;
        },
        decodeAudio: async () => new Float32Array(1600),
      },
    });
    try {
      await expect(svc.transcribeOutcome(enc("synthetic audio"), "audio/ogg")).resolves.toEqual({
        kind: "unavailable",
        reason: LOCAL_WHISPER_UNAVAILABLE,
      });
      available = true;
      await expect(svc.transcribe(enc("synthetic audio"), "audio/ogg")).resolves.toMatchObject({
        text: "recovered speech",
      });
      expect(svc.readiness()).toEqual({ runnable: true });
    } finally {
      await svc.dispose();
    }
  });

  test("a delayed failed readiness probe cannot overwrite a recovered capability", async () => {
    const stale = Promise.withResolvers<{ Whisper: unknown }>();
    let first = true;
    const worker = new FakeWorker();
    worker.onRequest = (header) => worker.emit({ type: "result", id: header.id, text: "speech" });
    const svc = new TranscribeService({
      resolveAssignment: () => ({ ...localUnavailable, available: true }),
      deps: {
        loadModule: async () => {
          if (first) {
            first = false;
            return stale.promise;
          }
          return { Whisper: class {} };
        },
        spawnWorker: () => {
          queueMicrotask(() => worker.emitReady());
          return worker;
        },
        decodeAudio: async () => new Float32Array(1600),
      },
    });
    try {
      const readiness = svc.settledReadiness();
      await expect(svc.transcribe(enc("synthetic audio"), "audio/ogg")).resolves.toMatchObject({
        text: "speech",
      });
      stale.reject(new Error("old import failure"));
      await expect(readiness).resolves.toEqual({ runnable: true });
    } finally {
      stale.resolve({ Whisper: class {} });
      await svc.dispose();
    }
  });

  test("readiness mirrors the assignment for everything but a local model", () => {
    const readinessOf = (resolved: ResolvedAssignment) =>
      new TranscribeService({
        resolveAssignment: () => resolved,
        deps: { decodeAudio: async () => new Float32Array() },
      }).readiness();
    expect(readinessOf(replay)).toEqual({ runnable: true });
    expect(readinessOf(disabled)).toEqual({
      runnable: false,
      reason: "No transcriber model is assigned.",
    });
    expect(readinessOf(localUnavailable)).toEqual({ runnable: false, reason: "not installed" });
    const removed = { reason: 'Unknown backend "acme"', reasonCode: "service_removed" } as const;
    expect(readinessOf({ role: "transcriber", kind: "unresolved", ...removed })).toEqual({
      runnable: false,
      ...removed,
    });
    expect(readinessOf(httpAssignment)).toMatchObject({ runnable: false });
    expect(
      readinessOf({ ...httpAssignment, available: false, reason: "connect ECONNREFUSED" }),
    ).toEqual({ runnable: false, reason: "connect ECONNREFUSED" });
    expect(readinessOf({ ...httpAssignment, model: "" }).runnable).toBe(false);
    expect(
      readinessOf({
        role: "transcriber",
        kind: "anthropic",
        catalogId: "claude",
        apiModelId: "claude",
        allowRemoteInference: true,
        available: true,
      }).runnable,
    ).toBe(false);
  });

  test("dispose tears down the loaded capability", async () => {
    const svc = new TranscribeService({ resolveAssignment: () => replay });
    await svc.transcribe(enc("hi"), "audio/ogg");
    await expect(svc.dispose()).resolves.toBeUndefined();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/**
 * An http transcriber on loopback, so vocabulary reaches the request as its
 * `prompt`, with a dictionary whose every lookup the test settles by hand.
 */
function withHeldLookups() {
  const lookups: Array<ReturnType<typeof deferred<TranscriptionVocabulary>>> = [];
  let lookupStarted = deferred<void>();
  const prompts: Array<string | null> = [];
  const svc = new TranscribeService({
    resolveAssignment: () => httpAssignment,
    vocabulary: {
      enabled: () => true,
      getDictionary: () => {
        const lookup = deferred<TranscriptionVocabulary>();
        lookups.push(lookup);
        lookupStarted.resolve();
        return lookup.promise;
      },
      maxPromptTokens: () => 224,
    },
    deps: {
      decodeAudio: async () => new Float32Array(16_000),
      fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
        const form = await new Request(String(input), {
          method: "POST",
          headers: new Headers(init?.headers),
          body: init?.body as BodyInit,
        }).formData();
        prompts.push(form.get("prompt") as string | null);
        return Response.json({ text: `clip ${prompts.length}` });
      }) as typeof fetch,
    },
  });
  return {
    svc,
    lookups,
    prompts,
    /** Resolves once the next lookup has been asked for. */
    nextLookup: () => {
      const started = lookupStarted.promise;
      return started.then(() => {
        lookupStarted = deferred<void>();
      });
    },
  };
}

const hints = (...words: string[]): TranscriptionVocabulary => ({
  entries: words.map((text) => ({ text, score: 0.9 })),
});

describe("TranscribeService vocabulary lookup", () => {
  test("a caller that stops waiting during the lookup gets null without waiting for it", async () => {
    const { svc, lookups, prompts, nextLookup } = withHeldLookups();
    const caller = new AbortController();
    const pending = svc.transcribe(enc("one"), "audio/ogg", { signal: caller.signal });
    await nextLookup();
    caller.abort();
    await expect(pending).resolves.toBeNull();
    expect(prompts).toEqual([]);
    // The abandoned lookup failing later is nobody's error.
    lookups[0]!.reject(new Error("io worker gone"));
  });

  test("a lookup that overruns its bound transcribes without hints and frees the queue", async () => {
    vi.useFakeTimers();
    try {
      const { svc, lookups, prompts, nextLookup } = withHeldLookups();
      const first = svc.transcribe(enc("one"), "audio/ogg");
      const second = svc.transcribe(enc("two"), "audio/ogg");
      await nextLookup();
      await vi.advanceTimersByTimeAsync(VOCABULARY_LOOKUP_TIMEOUT_MS - 1);
      expect(prompts).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await expect(first).resolves.toMatchObject({ text: "clip 1" });

      await nextLookup();
      // The first clip's lookup answering late must not reach the second clip.
      lookups[0]!.resolve(hints("Stalename"));
      lookups[1]!.resolve(hints("Northstar"));
      await expect(second).resolves.toMatchObject({ text: "clip 2" });
      expect(prompts).toEqual([null, "Northstar"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("transcription order", () => {
  test("runs one at a time, and a queued interactive transcription before queued background ones", async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const svc = new TranscribeService({ resolveAssignment: () => replay });
    // Each transcription records its label and holds the transcriber until released.
    vi.spyOn(svc as never, "ensureCapability").mockResolvedValue({
      transcribe: async (audio: Uint8Array) => {
        const label = new TextDecoder().decode(audio);
        order.push(label);
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active--;
        return { text: label, language: "en", durationSeconds: 1 };
      },
    } as never);
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const runs = [
      svc.transcribe(enc("source-1"), "audio/ogg", { priority: "background" }),
      svc.transcribe(enc("source-2"), "audio/ogg", { priority: "background" }),
      svc.transcribe(enc("source-3"), "audio/ogg", { priority: "background" }),
    ];
    await flush();
    runs.push(svc.transcribe(enc("dictation"), "audio/ogg"));
    for (let i = 0; i < 4; i++) {
      while (releases.length === 0) await flush();
      releases.shift()!();
      await flush();
    }
    await Promise.all(runs);
    expect(order).toEqual(["source-1", "dictation", "source-2", "source-3"]);
    expect(maxActive).toBe(1);
  });
});

describe("transcription decoder readiness", () => {
  test.each(["local", "http", "chat-audio"] as const)(
    "%s refuses missing decoder before inference",
    async (kind) => {
      const assignment: ResolvedAssignment =
        kind === "local"
          ? { ...localUnavailable, available: true }
          : {
              ...httpAssignment,
              ...(kind === "chat-audio"
                ? { transcription: { protocol: "chat-audio" as const } }
                : {}),
            };
      const spawnWorker = vi.fn();
      const fetchFn = vi.fn();
      const checkAudioDecoder = vi.fn(async () => false);
      const service = new TranscribeService({
        resolveAssignment: () => assignment,
        deps: {
          loadModule: async () => ({ Whisper: class {} }),
          checkAudioDecoder,
          spawnWorker,
          fetchFn,
        },
      });
      try {
        const readiness = await service.settledReadiness();
        expect(readiness).toMatchObject({
          runnable: false,
          reason: expect.stringContaining("ffmpeg-static"),
        });
        expect(withTranscriberReadiness(assignment, readiness)).toMatchObject({ available: false });
        await expect(
          service.transcribeOutcome(enc("invented audio"), "audio/ogg"),
        ).resolves.toMatchObject({ kind: "unavailable", reason: readiness.reason });
        expect(spawnWorker).not.toHaveBeenCalled();
        expect(fetchFn).not.toHaveBeenCalled();
      } finally {
        await service.dispose();
      }
    },
  );

  test.each(["local", "http"] as const)(
    "%s status recovers after decoder repair without reassignment",
    async (kind) => {
      const assignment: ResolvedAssignment =
        kind === "local" ? { ...localUnavailable, available: true } : httpAssignment;
      let available = false;
      const checkAudioDecoder = vi.fn(async () => available);
      const service = new TranscribeService({
        resolveAssignment: () => assignment,
        deps: {
          loadModule: async () => ({ Whisper: class {} }),
          checkAudioDecoder,
        },
      });
      const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
      try {
        expect((await service.settledReadiness()).runnable).toBe(false);
        available = true;
        expect((await service.settledReadiness()).runnable).toBe(false);
        expect(checkAudioDecoder).toHaveBeenCalledTimes(1);
        now.mockReturnValue(100_000 + LOCAL_RUNTIME_RETRY_MS);
        expect(await service.settledReadiness()).toEqual({ runnable: true });
        expect(withTranscriberReadiness(assignment, service.readiness())).toBe(assignment);
      } finally {
        now.mockRestore();
        await service.dispose();
      }
    },
  );

  test("injected decoders and replay need no bundled decoder", async () => {
    for (const assignment of [httpAssignment, replay]) {
      const checkAudioDecoder = vi.fn(async () => false);
      const service = new TranscribeService({
        resolveAssignment: () => assignment,
        deps: {
          decodeAudio: async () => new Float32Array(),
          checkAudioDecoder,
        },
      });
      try {
        expect(await service.settledReadiness()).toEqual({ runnable: true });
        expect(checkAudioDecoder).not.toHaveBeenCalled();
      } finally {
        await service.dispose();
      }
    }
  });
});

describe("decoder probe ownership and fencing", () => {
  test("an older successful decoder probe cannot overwrite a newer failed load", async () => {
    const stale = Promise.withResolvers<boolean>();
    let first = true;
    const service = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        checkAudioDecoder: () => {
          if (first) {
            first = false;
            return stale.promise;
          }
          return Promise.resolve(false);
        },
        fetchFn: vi.fn(),
      },
    });
    try {
      const readiness = service.settledReadiness();
      expect(await service.transcribeOutcome(enc("invented"), "audio/ogg")).toMatchObject({
        kind: "unavailable",
      });
      stale.resolve(true);
      expect(await readiness).toMatchObject({
        runnable: false,
        reason: expect.stringContaining("ffmpeg-static"),
      });
    } finally {
      stale.resolve(true);
      await service.dispose();
    }
  });

  test("changing from local to HTTP fences a delayed native-runtime failure", async () => {
    const stale = Promise.withResolvers<{ Whisper: unknown }>();
    let assignment: ResolvedAssignment = { ...localUnavailable, available: true };
    const service = new TranscribeService({
      resolveAssignment: () => assignment,
      deps: {
        loadModule: () => stale.promise,
        checkAudioDecoder: async () => true,
      },
    });
    try {
      const readiness = service.settledReadiness();
      assignment = httpAssignment;
      expect(service.readiness().runnable).toBe(false);
      stale.reject(new Error("invented native failure"));
      expect(await readiness).toEqual({ runnable: true });
    } finally {
      stale.resolve({ Whisper: class {} });
      await service.dispose();
    }
  });

  test("disposal cancels and joins an active decoder probe", async () => {
    let cancelled = false;
    const started = Promise.withResolvers<void>();
    const service = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        checkAudioDecoder: (signal) =>
          new Promise((resolve) => {
            signal!.addEventListener(
              "abort",
              () => {
                cancelled = true;
                resolve(false);
              },
              { once: true },
            );
            started.resolve();
          }),
      },
    });
    const readiness = service.settledReadiness();
    await started.promise;
    await service.dispose();
    expect(cancelled).toBe(true);
    expect(await readiness).toMatchObject({
      runnable: false,
      reason: expect.stringContaining("shutting down"),
    });
  });
});

describe("runtime probe rejection recovery", () => {
  test("an ordinary stale rejection cannot poison a newer loaded capability", async () => {
    const stale = Promise.withResolvers<boolean>();
    const controller = new AbortController();
    let first = true;
    const fetchFn = vi.fn();
    const service = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        checkAudioDecoder: () => {
          if (first) {
            first = false;
            return stale.promise;
          }
          controller.abort();
          return Promise.resolve(true);
        },
        fetchFn,
      },
    });
    try {
      const readiness = service.settledReadiness();
      expect(
        await service.transcribeOutcome(enc("invented"), "audio/ogg", {
          signal: controller.signal,
        }),
      ).toEqual({ kind: "cancelled" });
      stale.reject(new Error("invented stale launcher rejection"));
      expect(await readiness).toEqual({ runnable: true });
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      stale.resolve(true);
      await service.dispose();
    }
  });

  test("current ordinary probe failures remain retryable after a clock rollback", async () => {
    let available = false;
    const service = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        checkAudioDecoder: async () => {
          if (!available) throw new Error("invented startup failure");
          return true;
        },
      },
    });
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      expect(await service.settledReadiness()).toMatchObject({
        runnable: false,
        reason: expect.stringContaining("could not be checked"),
      });
      available = true;
      now.mockReturnValue(90_000);
      expect(await service.settledReadiness()).toEqual({ runnable: true });
    } finally {
      now.mockRestore();
      await service.dispose();
    }
  });

  test("stale cleanup uncertainty remains authoritative after capability recovery", async () => {
    const stale = Promise.withResolvers<boolean>();
    const controller = new AbortController();
    const cleanupFailure = new Error("invented owned decoder cleanup uncertainty");
    let first = true;
    const service = new TranscribeService({
      resolveAssignment: () => httpAssignment,
      deps: {
        checkAudioDecoder: () => {
          if (first) {
            first = false;
            return stale.promise;
          }
          controller.abort();
          return Promise.resolve(true);
        },
      },
    });
    const readiness = service.settledReadiness();
    await service.transcribeOutcome(enc("invented"), "audio/ogg", { signal: controller.signal });
    stale.reject(Object.assign(new Error("probe cleanup uncertain"), { cleanupFailure }));
    await expect(readiness).rejects.toMatchObject({ cleanupFailure });
    expect(service.readiness()).toMatchObject({
      runnable: false,
      reason: expect.stringContaining("cleanup"),
    });
    await expect(service.dispose()).rejects.toMatchObject({ cleanupFailure });
  });
});

test("shutdown between cached readiness and its continuation never reuses the disposed capability", async () => {
  const fetchFn = vi.fn(async () => Response.json({ text: "invented speech" }));
  const service = new TranscribeService({
    resolveAssignment: () => httpAssignment,
    deps: {
      decodeAudio: async () => new Float32Array(1600),
      fetchFn,
    },
  });
  await expect(service.transcribeOutcome(enc("invented"), "audio/ogg")).resolves.toMatchObject({
    kind: "transcribed",
  });
  let closing: Promise<void> | undefined;
  const readiness = vi.spyOn(service, "settledReadiness").mockImplementationOnce(() => {
    queueMicrotask(() => {
      closing = service.dispose();
    });
    return Promise.resolve({ runnable: true });
  });
  try {
    await expect(service.transcribeOutcome(enc("invented"), "audio/ogg")).resolves.toEqual({
      kind: "cancelled",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await closing;
  } finally {
    readiness.mockRestore();
    await service.dispose();
  }
});
