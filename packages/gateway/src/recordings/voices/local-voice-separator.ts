// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Supervises the voice worker subprocess (`voice-worker.ts`): spawns it on
 * first use, serialises requests to it, gives a request up (killing the
 * worker) at its deadline, respawns after a crash, and stops the worker
 * after a while without work so its models leave memory.
 */

import {
  createLogger,
  resolveSubprocessEntry,
  spawnOwnedChildProcess,
  MAX_TRANSCRIPTION_MS,
} from "@omnesis/core";

import { PCM_SAMPLE_RATE, type AudioDecoder } from "../../transcribe/audio-decode.js";
import { splitPcm } from "../../transcribe/chunks.js";
import { decodePcmChunks } from "../../transcribe/pcm-stream.js";
import { hasUnconfirmedProcessCleanup } from "../../process-launcher/index.js";
import {
  encodeFrame,
  FrameDecoder,
  type VoiceRequestHeader,
  type VoiceWorkerMessage,
} from "./voice-worker-protocol.js";
import {
  packVectors,
  SAME_SPEAKER_SIMILARITY,
  type SeparatedVoices,
  type VoiceSeparator,
} from "./voices.js";

const log = createLogger("gateway:recordings:voices");

/** Longest a request may take: a minute of audio takes a few seconds on a CPU. */
const REQUEST_TIMEOUT_MS = 5 * 60_000;
/** The worker is stopped after this long without a request. */
const IDLE_STOP_MS = 5 * 60_000;

export interface VoiceWorkerProcess {
  write(frame: Buffer): void;
  /** Begin stopping the worker; `joined` reports when it has actually exited. */
  kill(): void;
  /** Settles once the process has exited; rejects when its exit cannot be confirmed. */
  readonly joined: Promise<void>;
  onMessage(handler: (msg: VoiceWorkerMessage) => void): void;
  onExit(
    handler: (info: { code: number | null; signal: string | null; error?: Error }) => void,
  ): void;
}

export type VoiceWorkerSpawner = (models: VoiceModelPaths) => VoiceWorkerProcess;

export interface VoiceModelPaths {
  segmentation: string;
  embedding: string;
}

export const defaultVoiceWorkerSpawner: VoiceWorkerSpawner = (models) => {
  const entry = resolveSubprocessEntry("./voice-worker.ts", import.meta.url);
  // Owned rather than a bare spawn: a managed runtime starts Node only through
  // its launcher, and disposal must be able to wait for the process to exit.
  const owner = spawnOwnedChildProcess(
    entry.command,
    [...entry.args, models.segmentation, models.embedding],
    { cwd: import.meta.dirname, env: process.env, stopSignal: "SIGKILL" },
  );
  const proc = owner.child;
  void owner.ready.catch(() => undefined);
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (chunk: string) => {
    const trimmed = chunk.trimEnd();
    if (trimmed) log.debug(`worker: ${trimmed}`);
  });
  proc.stdin?.on("error", () => {});
  let handler: ((msg: VoiceWorkerMessage) => void) | null = null;
  const decoder = new FrameDecoder((header) => handler?.(header as VoiceWorkerMessage));
  proc.stdout?.on("data", (chunk: Buffer) => decoder.push(chunk));
  return {
    write: (frame) => proc.stdin?.write(frame),
    kill: () => void owner.stop().catch(() => undefined),
    joined: owner.joined,
    onMessage: (h) => {
      handler = h;
    },
    onExit: (h) => {
      proc.on("exit", (code: number | null, signal: NodeJS.Signals | null) => h({ code, signal }));
      proc.on("error", (error: Error) => h({ code: null, signal: null, error }));
    },
  };
};

type Result = VoiceWorkerMessage & { type: "result" };

interface Pending {
  worker: VoiceWorkerProcess;
  resolve: (r: Result) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface LocalVoiceSeparatorOptions {
  models: VoiceModelPaths;
  /** Identifies the embedding model, for the owner's voice profile. */
  model: string;
  spawnWorker?: VoiceWorkerSpawner;
  decodeAudio?: AudioDecoder;
  requestTimeoutMs?: number;
  idleStopMs?: number;
}

export class LocalVoiceSeparator implements VoiceSeparator {
  readonly name = "sherpa-onnx";
  readonly model: string;
  private readonly models: VoiceModelPaths;
  private readonly spawnWorker: VoiceWorkerSpawner;
  private readonly decodeAudio?: AudioDecoder;
  private readonly requestTimeoutMs: number;
  private readonly idleStopMs: number;
  private worker: VoiceWorkerProcess | null = null;
  private starting: Promise<VoiceWorkerProcess> | null = null;
  private startingWorker: VoiceWorkerProcess | null = null;
  private readonly shutdown = new AbortController();
  private readonly active = new Set<Promise<SeparatedVoices>>();
  private stopping: Promise<void> | null = null;
  private failedCleanup: unknown;
  /** Every spawned worker until it has exited, so disposal can wait for all of them. */
  private readonly live = new Set<VoiceWorkerProcess>();
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: LocalVoiceSeparatorOptions) {
    this.models = opts.models;
    this.model = opts.model;
    this.spawnWorker = opts.spawnWorker ?? defaultVoiceWorkerSpawner;
    this.decodeAudio = opts.decodeAudio;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.idleStopMs = opts.idleStopMs ?? IDLE_STOP_MS;
  }

  separate(
    audio: Uint8Array,
    mimeType: string,
    opts?: { signal?: AbortSignal },
  ): Promise<SeparatedVoices> {
    if (this.failedCleanup !== undefined) return Promise.reject(this.failedCleanup);
    if (this.shutdown.signal.aborted) return Promise.reject(this.shutdown.signal.reason);
    const budget = new AbortController();
    const timer = setTimeout(
      () => budget.abort(new Error("Voice separation exceeded its six-hour processing budget")),
      MAX_TRANSCRIPTION_MS,
    );
    timer.unref();
    const signal = AbortSignal.any([
      this.shutdown.signal,
      budget.signal,
      ...(opts?.signal ? [opts.signal] : []),
    ]);
    const work = this.separateChunks(audio, mimeType, signal)
      .catch((error: unknown) => {
        if (hasUnconfirmedProcessCleanup(error)) this.failedCleanup ??= error;
        throw error;
      })
      .finally(() => clearTimeout(timer));
    this.active.add(work);
    void work.then(
      () => this.active.delete(work),
      () => this.active.delete(work),
    );
    return work;
  }

  private async separateChunks(
    audio: Uint8Array,
    mimeType: string,
    signal: AbortSignal,
  ): Promise<SeparatedVoices> {
    signal.throwIfAborted();
    const pcm = this.decodeAudio
      ? await this.decodeAudio(audio, mimeType, { signal })
      : decodePcmChunks(audio, { signal });
    const iterator =
      pcm instanceof Float32Array ? splitPcm(pcm)[Symbol.iterator]() : pcm[Symbol.asyncIterator]();
    const windows: SeparatedVoices["windows"] = [],
      vectors: Float32Array[] = [];
    let samples = 0,
      complete = false;
    try {
      while (true) {
        signal.throwIfAborted();
        const next = await iterator.next();
        if (next.done) {
          complete = true;
          break;
        }
        const chunk = next.value;
        if (!chunk.length) continue;
        const result = await this.request({ op: "separate" }, chunk, signal);
        signal.throwIfAborted();
        const localWindows = result.windows ?? [],
          localVectors = result.vectors ?? [];
        if (localVectors.length !== localWindows.length)
          throw new Error("voice worker sent mismatched vectors");
        const offsetMs = Math.round((samples / PCM_SAMPLE_RATE) * 1000);
        for (let i = 0; i < localWindows.length; i++) {
          const window = localWindows[i]!;
          windows.push({
            ...window,
            startMs: window.startMs + offsetMs,
            endMs: window.endMs + offsetMs,
          });
          vectors.push(Float32Array.from(localVectors[i]!));
        }
        samples += chunk.length;
      }
      return { windows, vectors };
    } finally {
      // Explicit close preserves an unconfirmed decoder join over a model error.
      if (!complete) await iterator.return?.(undefined);
    }
  }

  async group(vectors: readonly Float32Array[], durationsMs: readonly number[]): Promise<number[]> {
    const packed = packVectors(vectors);
    if (!packed) return [];
    const result = await this.request(
      {
        op: "group",
        count: vectors.length,
        threshold: SAME_SPEAKER_SIMILARITY,
        durationsMs: [...durationsMs],
      },
      packed,
    );
    const labels = result.labels ?? [];
    if (labels.length !== vectors.length) throw new Error("voice worker sent mismatched labels");
    return labels;
  }

  dispose(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.clearIdle();
    this.shutdown.abort(new Error("voice separator disposed"));
    for (const worker of this.live) worker.kill();
    this.worker = null;
    this.stopping = Promise.allSettled([...this.active]).then(async (results) => {
      for (const result of results) {
        if (result.status === "rejected" && hasUnconfirmedProcessCleanup(result.reason))
          throw result.reason;
      }
      await Promise.allSettled([...this.live].map((worker) => worker.joined));
      if (this.failedCleanup !== undefined) throw this.failedCleanup;
    });
    return this.stopping;
  }

  private async request(
    fields: Pick<VoiceRequestHeader, "op" | "count" | "threshold" | "durationsMs">,
    tail: ArrayBufferView,
    caller?: AbortSignal,
  ): Promise<Result> {
    if (this.failedCleanup !== undefined) throw this.failedCleanup;
    this.clearIdle();
    const budget = new AbortController();
    const timer = setTimeout(
      () => budget.abort(new Error(`voice ${fields.op} timed out`)),
      this.requestTimeoutMs,
    );
    const signal = AbortSignal.any([
      this.shutdown.signal,
      budget.signal,
      ...(caller ? [caller] : []),
    ]);
    let worker: VoiceWorkerProcess | undefined;
    let startupOwner: VoiceWorkerProcess | undefined;
    const id = this.nextId++;
    let rejectAborted!: (error: unknown) => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAborted = reject;
    });
    const onAbort = (): void => {
      const target = worker ?? startupOwner;
      const pending = this.pending.get(id);
      if (pending) {
        this.pending.delete(id);
        pending.reject(signal.reason);
      }
      if (target) {
        if (this.worker === target) this.worker = null;
        if (this.startingWorker === target) {
          this.startingWorker = null;
          this.starting = null;
        }
        target.kill();
      }
      rejectAborted(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      signal.throwIfAborted();
      const starting = this.ensureWorker();
      startupOwner = this.startingWorker ?? this.worker ?? undefined;
      if (signal.aborted) onAbort();
      worker = await Promise.race([starting, aborted]);
      signal.throwIfAborted();
      const header: VoiceRequestHeader = {
        type: "request",
        id,
        pcmBytes: tail.byteLength,
        ...fields,
      };
      return await Promise.race([
        new Promise<Result>((resolve, reject) => {
          this.pending.set(id, { worker: worker!, resolve, reject, timer });
          try {
            worker!.write(encodeFrame(header, tail));
          } catch (error) {
            if (this.worker === worker) this.worker = null;
            worker!.kill();
            reject(error);
          }
        }),
        aborted,
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      this.pending.delete(id);
      if (this.pending.size === 0 && !this.shutdown.signal.aborted) this.armIdle();
    }
  }

  private async ensureWorker(): Promise<VoiceWorkerProcess> {
    this.shutdown.signal.throwIfAborted();
    if (this.worker) return this.worker;
    if (this.starting) return this.starting;
    const starting = new Promise<VoiceWorkerProcess>((resolve, reject) => {
      const proc = this.spawnWorker(this.models);
      this.track(proc);
      this.startingWorker = proc;
      let ready = false;
      proc.onMessage((msg) => {
        if (this.shutdown.signal.aborted || (this.startingWorker !== proc && this.worker !== proc))
          return;
        if (msg.type === "ready") {
          ready = true;
          this.worker = proc;
          this.startingWorker = null;
          resolve(proc);
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p || p.worker !== proc) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.type === "result") p.resolve(msg);
        else p.reject(new Error(msg.error));
      });
      proc.onExit((info) => {
        if (this.worker === proc) this.worker = null;
        if (this.startingWorker === proc) this.startingWorker = null;
        const why =
          info.error?.message ?? (info.signal ? `signal ${info.signal}` : `code ${info.code}`);
        for (const [id, p] of this.pending) {
          if (p.worker !== proc) continue;
          clearTimeout(p.timer);
          this.pending.delete(id);
          p.reject(new Error(`voice worker died: ${why}`));
        }
        if (!ready) reject(new Error(`voice worker failed to start: ${why}`));
      });
    });
    this.starting = starting;
    try {
      return await starting;
    } finally {
      if (this.starting === starting) this.starting = null;
    }
  }

  private track(proc: VoiceWorkerProcess): void {
    this.live.add(proc);
    void proc.joined.then(
      () => this.live.delete(proc),
      (error: unknown) => {
        this.live.delete(proc);
        this.failedCleanup ??= error;
      },
    );
  }

  private armIdle(): void {
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size > 0 || !this.worker) return;
      this.worker.kill();
      this.worker = null;
    }, this.idleStopMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
