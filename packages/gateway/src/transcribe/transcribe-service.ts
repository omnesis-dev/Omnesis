// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Owns the transcriber capability lifecycle for the gateway.
 *
 * - Resolves the `transcriber` assignment lazily and caches the loaded
 *   capability, reloading (and disposing the old one) when the assignment
 *   changes — so switching the transcriber from the portal takes effect on
 *   the next transcription without a gateway restart.
 * - Serializes transcriptions: speech recognition is CPU/GPU-heavy, so running
 *   one at a time avoids thrashing the model runner under concurrent voice
 *   notes. Interactive transcriptions run before queued background ones, so a
 *   backlog of source audio never delays what someone is waiting for. A queued
 *   transcription whose caller stopped waiting is skipped.
 *
 * Callers are the `/inference/transcribe` route (source audio from the
 * collector) and the voice-note queue (Tell Omnesis recordings); each owns its
 * own gate and request-size limit. This service is pure capability+lifecycle
 * infra.
 */

import { createHash } from "node:crypto";
import {
  MAX_TRANSCRIBE_AUDIO_BYTES,
  createLogger,
  assertNever,
  ownedProcessCleanupReceipt,
  confidentialSignature,
} from "@omnesis/core";
import { AudioDecodeError } from "./audio-decode.js";
import {
  loadTranscriberWithReadiness,
  transcriberRuntimeReadiness,
  type LoadTranscriberDeps,
} from "./loader.js";
import type {
  CapabilityVerdict,
  ModelReasonCode,
  ResolvedAssignment,
  TranscribeCapability,
  TranscriptionResult,
  TranscriptionContext,
  TranscriptionVocabulary,
} from "@omnesis/core";

const log = createLogger("gateway:transcribe");

/**
 * Reject audio larger than this. Voice notes are tiny; this guards against
 * abuse. Shared with the sources, which skip a larger recording before
 * uploading it.
 */
export const MAX_AUDIO_BYTES = MAX_TRANSCRIBE_AUDIO_BYTES;

/**
 * An unavailable capability is distinct from a failed recording or cancelled
 * caller. `unreadable` is a recording whose bytes decode to no audio, which no
 * retry can change; `failed` is every other failure, which a retry may clear.
 */
export type TranscriptionOutcome =
  | { kind: "transcribed"; result: TranscriptionResult }
  | { kind: "unavailable"; reason?: string }
  | { kind: "unreadable" }
  | { kind: "failed" }
  | { kind: "cancelled" };

export interface TranscribeOptions {
  language?: string;
  minTimeoutMs?: number;
  context?: TranscriptionContext;
  allowVocabulary?: boolean;
  /** Aborted when the caller stops waiting; queued work it covers is skipped. */
  signal?: AbortSignal;
  /**
   * `"background"` for audio no one is waiting on, such as a source's voice
   * clips; every queued interactive transcription (a note being dictated, a
   * spoken question) runs before any queued background one. Default
   * `"interactive"`.
   */
  priority?: TranscriptionPriority;
  /** Ask the backend for timed segments (see `TranscribeCapability`). */
  segments?: boolean;
  /** A clip a source sent, whose own queue only its collector knows. */
  fromSource?: boolean;
}

export type TranscriptionPriority = "interactive" | "background";

/**
 * How long a transcription waits for its vocabulary hints. The lookup is a
 * bounded indexed read at user priority on the io worker (a 200 ms latency
 * budget), which may first wait for a running background read (up to 2 s).
 * Past this, the clip is transcribed without hints rather than holding the
 * queue behind a slow or stuck io worker.
 */
export const VOCABULARY_LOOKUP_TIMEOUT_MS = 3_000;

/**
 * Stable signature for a resolved assignment, to detect config changes. The
 * http arm folds in everything a backend edit can change under the same
 * backendKey — url, path prefix, the egress flag, the transcription protocol
 * and chunk length, and an API-key fingerprint —
 * so moving or re-keying a transcription server reloads the transcriber.
 */
function signatureOf(resolved: ResolvedAssignment, apiKey: string | undefined): string {
  switch (resolved.kind) {
    case "local":
      return `local:${resolved.catalogId}:${resolved.modelPath}:${resolved.available}`;
    case "replay":
      return `replay:${resolved.fixture ?? ""}`;
    case "http": {
      const keyPrint = createHash("sha256")
        .update(apiKey ?? "")
        .digest("hex")
        .slice(0, 8);
      return `http:${resolved.backendKey}:${resolved.url}:${resolved.apiPathPrefix ?? ""}:${resolved.model}:${resolved.available}:${resolved.allowRemoteInference}:${resolved.transcription?.protocol ?? ""}:${resolved.transcription?.maxChunkSeconds ?? ""}:${keyPrint}:${confidentialSignature(resolved.confidential)}`;
    }
    case "anthropic":
      return `anthropic:${resolved.catalogId}:${resolved.available}`;
    case "codex":
      return `codex:${resolved.model}:${resolved.available}`;
    case "claude-code":
      return `claude-code:${resolved.model}:${resolved.available}`;
    case "typesafe":
      return `typesafe:${resolved.model}:${resolved.available}`;
    case "decision":
      return `decision:${resolved.backendKey}:${resolved.model}:${resolved.available}`;
    case "disabled":
      return "disabled";
    case "unresolved":
      return "unresolved";
    default:
      return assertNever(resolved);
  }
}

/**
 * Verify the assigned transcriber's HTTP backend by transcribing one second of
 * audio, and say in one log line what the operator should do about a backend
 * that cannot. Runs after the boot probe and after a config change touching
 * the assignment or a backend; a local or unset assignment verifies nothing.
 */
export async function verifyTranscriberAssignment(registry: {
  verifyAssignedTranscriber(): Promise<CapabilityVerdict | null>;
}): Promise<void> {
  const verdict = await registry.verifyAssignedTranscriber();
  if (!verdict) return;
  if (verdict.supported) {
    log.info(`Transcriber backend verified for ${verdict.model}: ${verdict.detail}`);
  } else if (verdict.inconclusive) {
    log.warn(
      `Could not confirm the transcriber backend for ${verdict.model} yet: ${verdict.detail}. Voice notes wait until it answers.`,
    );
  } else {
    log.warn(
      `The assigned transcriber cannot transcribe: ${verdict.detail}. Voice notes are not transcribed until the transcriber role is assigned a local Whisper model or a backend that serves the OpenAI audio transcription API (see docs/transcription.md).`,
    );
  }
}

/** Whether the assigned transcriber can run, and why not when it cannot. */
export interface TranscriberReadiness {
  runnable: boolean;
  reason?: string;
  /** Set beside `reason` when it is one that clients say in their own words. */
  reasonCode?: ModelReasonCode;
}

/** The runtime a readiness probe checks; each has its own prerequisites. */
function runtimeKindOf(resolved: ResolvedAssignment): string {
  return resolved.kind === "local" && resolved.nativeRuntime
    ? resolved.nativeRuntime
    : resolved.kind;
}

const LOCAL_RUNTIME_CHECKING = "Checking for the transcription runtime.";
/** Failed optional-runtime probes retry without making each status poll import it. */
export const LOCAL_RUNTIME_RETRY_MS = 60_000;

/** Include the service's runtime checks in the model status shown to clients. */
export function withTranscriberReadiness(
  assignment: ResolvedAssignment,
  readiness: TranscriberReadiness,
): ResolvedAssignment {
  return !readiness.runnable && "available" in assignment && assignment.available
    ? { ...assignment, available: false, reason: readiness.reason }
    : assignment;
}

/** A transcriber that cannot run, for the assignment's own reason if it gives one. */
function unrunnable(
  { reason, reasonCode }: { reason?: string; reasonCode?: ModelReasonCode },
  fallback: string,
): TranscriberReadiness {
  return {
    runnable: false,
    reason: reason ?? fallback,
    ...(reasonCode ? { reasonCode } : {}),
  };
}

/**
 * Readiness of a resolved assignment by what `loadTranscriberFromResolved`
 * accepts, before the local runtime is considered. An HTTP backend is ready
 * when its probe found it reachable; the inference URL policy has already
 * refused one the operator has not allowed.
 */
export function assignmentReadiness(resolved: ResolvedAssignment): TranscriberReadiness {
  switch (resolved.kind) {
    case "local":
      return resolved.available
        ? { runnable: true }
        : unrunnable(resolved, "The transcriber model is not installed.");
    case "replay":
      return { runnable: true };
    case "http":
      if (!resolved.model) {
        return { runnable: false, reason: "The transcription backend assignment has no model." };
      }
      return resolved.available
        ? { runnable: true }
        : unrunnable(resolved, "The transcription backend is not reachable.");
    case "anthropic":
    case "codex":
    case "claude-code":
    case "decision":
    case "typesafe":
      return {
        runnable: false,
        reason:
          "This backend offers no transcription model. Assign a local Whisper model or an HTTP transcription backend.",
      };
    case "disabled":
      return { runnable: false, reason: "No transcriber model is assigned." };
    case "unresolved":
      return unrunnable(resolved, resolved.reason);
    default:
      return assertNever(resolved);
  }
}

export class TranscribeService {
  private readonly resolveAssignment: () => ResolvedAssignment;
  private readonly deps: LoadTranscriberDeps;
  private current: { signature: string; capability: TranscribeCapability | null } | null = null;
  private loading: Promise<TranscribeCapability | null> | null = null;
  private readonly capabilities = new Set<TranscribeCapability>();
  private readonly retiring = new Map<TranscribeCapability, Promise<void>>();
  private readonly accepted = new Set<Promise<unknown>>();
  private readonly shutdown = new AbortController();
  private closed = false;
  private closing: Promise<void> | undefined;
  private terminalFailure: unknown;
  private readonly pendingCleanup = Object.assign(new Error("Transcriber work remains owned"), {
    cleanupFailure: undefined,
    cleanupPending: true as const,
  });

  /** Transcriptions waiting their turn, by priority; one runs at a time. */
  private readonly queued: Record<TranscriptionPriority, Array<() => Promise<void>>> = {
    interactive: [],
    background: [],
  };
  private running = false;
  private sourceClips = 0;
  /** Result of probing the assigned transcription runtime; null until the probe settles. */
  private runtime: TranscriberReadiness | null = null;
  /** Which runtime `runtime` describes: Whisper, a native runtime, or the HTTP decoder. */
  private runtimeKind: string | null = null;
  private runtimeCheckedAt = 0;
  private runtimeGeneration = 0;
  private probing: Promise<void> | null = null;
  private readonly vocabulary?: {
    enabled(): boolean;
    getDictionary(context: TranscriptionContext): Promise<TranscriptionVocabulary>;
    maxPromptTokens(): number;
  };

  constructor(opts: {
    resolveAssignment: () => ResolvedAssignment;
    deps?: LoadTranscriberDeps;
    vocabulary?: TranscribeService["vocabulary"];
  }) {
    this.resolveAssignment = opts.resolveAssignment;
    this.deps = opts.deps ?? {};
    this.vocabulary = opts.vocabulary;
  }

  private async ensureCapability(): Promise<TranscribeCapability | null> {
    this.assertAdmitting();
    const resolved = this.resolveAssignment();
    const signature = signatureOf(
      resolved,
      resolved.kind === "http" ? this.deps.getBackendApiKey?.(resolved.backendKey) : undefined,
    );
    const current = this.current;
    if (current?.capability && current.signature === signature) {
      const readiness = await this.settledReadiness();
      if (this.closed) return null;
      this.assertAdmitting();
      if (!readiness.runnable) return null;
      const latest = this.resolveAssignment();
      const latestSignature = signatureOf(
        latest,
        latest.kind === "http" ? this.deps.getBackendApiKey?.(latest.backendKey) : undefined,
      );
      if (latestSignature !== signature) return this.ensureCapability();
      return current.capability;
    }
    if (this.loading) return this.loading;

    // Assignment changed (or first use) — dispose the old capability and load anew.
    const previous = this.current?.capability ?? null;
    this.current = null;
    this.loading = (async () => {
      if (previous) await this.retire(previous);
      if (this.closed) return null;
      const { capability, runtime } = await loadTranscriberWithReadiness(resolved, {
        ...this.deps,
        signal: this.shutdown.signal,
      });
      if (runtime && (resolved.kind === "local" || resolved.kind === "http")) {
        this.runtimeGeneration++;
        this.runtimeKind = runtimeKindOf(resolved);
        this.runtime = runtime;
        this.runtimeCheckedAt = Date.now();
      }
      if (capability) this.capabilities.add(capability);
      if (this.closed) {
        if (capability) await this.retire(capability);
        return null;
      }
      this.current = { signature, capability };
      return capability;
    })();
    try {
      return await this.loading;
    } finally {
      this.loading = null;
    }
  }

  /**
   * Whether a transcription could run now, without blocking the caller. Local
   * and HTTP assignments need the decoder; local assignments also need Whisper.
   * The first call starts a probe and reports not runnable until it settles.
   */
  readiness(): TranscriberReadiness {
    if (this.closed)
      return { runnable: false, reason: "The transcriber service is shutting down." };
    const receipt = ownedProcessCleanupReceipt(this.cleanupFailure());
    if (receipt && !receipt.pending)
      return { runnable: false, reason: "Transcriber process cleanup is unconfirmed." };
    const resolved = this.resolveAssignment();
    const readiness = assignmentReadiness(resolved);
    if (!readiness.runnable || (resolved.kind !== "local" && resolved.kind !== "http"))
      return readiness;
    if (this.runtimeKind !== runtimeKindOf(resolved)) {
      this.runtimeKind = runtimeKindOf(resolved);
      this.runtime = null;
      this.runtimeGeneration++;
    }
    if (this.runtime === null) {
      this.probeRuntime(resolved);
      return { runnable: false, reason: LOCAL_RUNTIME_CHECKING };
    }
    if (
      !this.runtime.runnable &&
      (Date.now() < this.runtimeCheckedAt ||
        Date.now() - this.runtimeCheckedAt >= LOCAL_RUNTIME_RETRY_MS)
    ) {
      this.probeRuntime(resolved);
    }
    return this.runtime.runnable ? readiness : this.runtime;
  }

  /**
   * The readiness once the transcription runtime probe, if one is needed, has
   * settled. For callers that are already waiting on a request or a queue
   * pass, where a few milliseconds beat a wrong "not yet".
   */
  async settledReadiness(): Promise<TranscriberReadiness> {
    for (;;) {
      const readiness = this.readiness();
      const probe = this.probing;
      if (!probe) return readiness;
      await probe;
    }
  }

  private probeRuntime(resolved: ResolvedAssignment): void {
    if (this.probing) return;
    const generation = this.runtimeGeneration;
    this.probing = transcriberRuntimeReadiness(resolved, {
      ...this.deps,
      signal: this.shutdown.signal,
    })
      .then(
        (available) => {
          // A capability load that finished after this probe began has newer
          // evidence, so a delayed probe cannot undo its recovery.
          if (generation !== this.runtimeGeneration) return;
          this.runtime = available;
          this.runtimeCheckedAt = Date.now();
        },
        (error: unknown) => {
          // Cleanup ownership outlives assignments; ordinary stale failures do not.
          if (ownedProcessCleanupReceipt(error)) {
            this.retainFailure(error);
            throw error;
          }
          if (generation !== this.runtimeGeneration) return;
          this.runtime = {
            runnable: false,
            reason:
              "The transcription runtime could not be checked. Check the gateway installation and retry.",
          };
          this.runtimeCheckedAt = Date.now();
        },
      )
      .finally(() => {
        this.probing = null;
      });
    void this.probing.catch(() => {});
  }

  /** Clips sources have sent and are waiting for, the one being transcribed included. */
  sourceClipsInHand(): number {
    return this.sourceClips;
  }

  /** Best-effort transcription for callers that own their retry policy. */
  async transcribe(
    audio: Uint8Array,
    mimeType: string,
    opts?: TranscribeOptions,
  ): Promise<TranscriptionResult | null> {
    const outcome = await this.transcribeOutcome(audio, mimeType, opts);
    return outcome.kind === "transcribed" ? outcome.result : null;
  }

  /** Preserve failure classification for source audio and its backlog notices. */
  async transcribeOutcome(
    audio: Uint8Array,
    mimeType: string,
    opts?: TranscribeOptions,
  ): Promise<TranscriptionOutcome> {
    const signal = opts?.signal
      ? AbortSignal.any([opts.signal, this.shutdown.signal])
      : this.shutdown.signal;
    const requestOpts: TranscribeOptions = { ...opts, signal };
    // Resolve/load the capability AND run the transcription inside the same
    // serialization fence. A model reassignment disposes the previous
    // capability (kills its worker subprocess); doing that resolution inside the
    // fence guarantees no earlier-queued transcription is still running on the
    // old worker when it's torn down.
    const fromSource = opts?.fromSource ? 1 : 0;
    this.sourceClips += fromSource;
    return this.serialize<TranscriptionOutcome>(requestOpts.priority ?? "interactive", async () => {
      // A caller that gave up while this waited in the queue gets nothing from
      // running it; skipping it keeps the transcriber free for work someone
      // still wants.
      if (requestOpts?.signal?.aborted) {
        log.info("Skipped a queued transcription whose caller stopped waiting");
        return { kind: "cancelled" };
      }
      const capability = await this.ensureCapability();
      if (signal.aborted) return { kind: "cancelled" };
      if (!capability) return { kind: "unavailable", reason: this.readiness().reason };
      try {
        let vocabulary: TranscriptionVocabulary | undefined;
        if (
          requestOpts?.allowVocabulary !== false &&
          capability.vocabularyRuntime &&
          this.vocabulary?.enabled()
        ) {
          vocabulary = await this.lookupVocabulary(
            this.vocabulary,
            requestOpts?.context ?? {
              purpose: "source-audio",
              ...(requestOpts?.language ? { languageHints: [requestOpts.language] } : {}),
            },
            requestOpts?.signal,
          );
        }
        if (requestOpts?.signal?.aborted) {
          log.info("Skipped a transcription whose caller stopped waiting");
          return { kind: "cancelled" };
        }
        const result = await capability.transcribe(audio, mimeType, {
          ...(requestOpts?.language ? { language: requestOpts.language } : {}),
          ...(requestOpts?.minTimeoutMs !== undefined
            ? { minTimeoutMs: requestOpts.minTimeoutMs }
            : {}),
          ...(requestOpts?.signal ? { signal: requestOpts.signal } : {}),
          ...(requestOpts?.segments ? { segments: true } : {}),
          ...(vocabulary && this.vocabulary?.enabled()
            ? {
                vocabulary,
                maxPromptTokens: this.vocabulary.maxPromptTokens(),
              }
            : {}),
        });
        return { kind: "transcribed", result };
      } catch (err) {
        if (ownedProcessCleanupReceipt(err)) {
          this.retainFailure(err);
          throw err;
        }
        if (requestOpts?.signal?.aborted) {
          log.info("Stopped a transcription whose caller stopped waiting");
          return { kind: "cancelled" };
        }
        if (err instanceof AudioDecodeError && err.unreadable) {
          log.warn(`Transcription failed: the audio could not be decoded (${err.message})`);
          return { kind: "unreadable" };
        }
        if (err instanceof AudioDecodeError && err.runtimeFailure) {
          // The actual decoder contradicted the startup evidence. Keep the
          // capability, but verify its runtime before serving another recording.
          this.runtime = null;
          this.runtimeGeneration++;
          const resolved = this.resolveAssignment();
          if (resolved.kind === "local" || resolved.kind === "http") {
            this.runtimeKind = runtimeKindOf(resolved);
            this.probeRuntime(resolved);
          }
        }
        log.warn(
          `Transcription failed (will retry on a later sync): ${err instanceof Error ? err.message : String(err)}`,
        );
        return { kind: "failed" };
      }
    }).finally(() => {
      this.sourceClips -= fromSource;
    });
  }

  /**
   * The vocabulary hints for one transcription, or none when the lookup fails,
   * outlasts `VOCABULARY_LOOKUP_TIMEOUT_MS` or loses its caller. Hints are an
   * enhancement, never a reason to hold the queue.
   */
  private async lookupVocabulary(
    vocabulary: NonNullable<TranscribeService["vocabulary"]>,
    context: TranscriptionContext,
    signal: AbortSignal | undefined,
  ): Promise<TranscriptionVocabulary | undefined> {
    if (signal?.aborted) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const lookup = vocabulary.getDictionary(context);
      // An abandoned lookup settles unobserved: its result belonged to this call alone.
      lookup.catch(() => {});
      return await Promise.race([
        lookup,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            log.warn(
              `Vocabulary lookup took over ${VOCABULARY_LOOKUP_TIMEOUT_MS}ms; transcribing without hints`,
            );
            resolve(undefined);
          }, VOCABULARY_LOOKUP_TIMEOUT_MS);
          onAbort = () => resolve(undefined);
          signal?.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } catch {
      // An unavailable read worker must not lose audio.
      log.warn("Vocabulary lookup unavailable; transcribing without hints");
      return undefined;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Run `fn` once every transcription started before it has finished and no
   * queued transcription of a higher priority is waiting.
   */
  private serialize<T>(priority: TranscriptionPriority, fn: () => Promise<T>): Promise<T> {
    try {
      this.assertAdmitting();
    } catch (error) {
      return Promise.reject(error);
    }
    const work = new Promise<T>((resolve, reject) => {
      this.queued[priority].push(() =>
        Promise.resolve()
          .then(fn)
          .then(resolve, (error: unknown) => {
            this.retainFailure(error);
            reject(error);
          }),
      );
      this.runNext();
    });
    this.accepted.add(work);
    void work.then(
      () => this.accepted.delete(work),
      () => this.accepted.delete(work),
    );
    return work;
  }

  private runNext(): void {
    if (this.running) return;
    const next = this.queued.interactive.shift() ?? this.queued.background.shift();
    if (!next) return;
    this.running = true;
    void next().finally(() => {
      this.running = false;
      this.runNext();
    });
  }

  private retainFailure(error: unknown): void {
    const receipt = ownedProcessCleanupReceipt(error);
    if (receipt)
      this.terminalFailure ??= Object.assign(
        new Error("Transcriber cleanup is unconfirmed", { cause: error }),
        { cleanupFailure: receipt.failure },
      );
  }

  private assertAdmitting(): void {
    const failure = this.cleanupFailure();
    const receipt = ownedProcessCleanupReceipt(failure);
    if (receipt && !receipt.pending) {
      this.retainFailure(failure);
      throw this.terminalFailure;
    }
    if (this.closed) throw new Error("The transcriber service is shutting down");
  }

  cleanupFailure(): unknown {
    if (this.terminalFailure) return this.terminalFailure;
    for (const capability of this.capabilities) {
      const failure = capability.cleanupFailure?.();
      const receipt = ownedProcessCleanupReceipt(failure);
      if (receipt && !receipt.pending) return failure;
    }
    return this.capabilities.size || this.loading || this.accepted.size || this.probing
      ? this.pendingCleanup
      : undefined;
  }

  /** A failed disposal cannot silently replace a process that still owns model input. */
  private retire(capability: TranscribeCapability): Promise<void> {
    const prior = this.retiring.get(capability);
    if (prior) return prior;
    const closing = (async () => {
      await Promise.resolve();
      let failure: unknown;
      let failed = false;
      try {
        await capability.dispose();
      } catch (error) {
        failed = true;
        failure = error;
        this.retainFailure(error);
      }
      const remaining = capability.cleanupFailure?.();
      if (ownedProcessCleanupReceipt(remaining)) {
        failed = true;
        this.retainFailure(remaining);
        failure = this.terminalFailure;
      }
      if (!ownedProcessCleanupReceipt(failure)) {
        this.capabilities.delete(capability);
        this.retiring.delete(capability);
      }
      if (failed) throw failure;
    })();
    this.retiring.set(capability, closing);
    void closing.catch(() => {});
    return closing;
  }

  close(): Promise<void> {
    return this.dispose();
  }

  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.shutdown.abort(new Error("The transcriber service is shutting down"));
    this.current = null;
    const stops = [...this.capabilities].map((capability) => this.retire(capability));
    this.closing = (async () => {
      const stopped = await Promise.allSettled(stops);
      await this.loading?.catch((error: unknown) => this.retainFailure(error));
      await this.probing?.catch((error: unknown) => this.retainFailure(error));
      await Promise.allSettled(this.accepted);
      const remaining = await Promise.allSettled(this.retiring.values());
      if (this.terminalFailure) throw this.terminalFailure;
      const failures = [...stopped, ...remaining].flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      if (failures.length) throw new AggregateError(failures, "Transcriber disposal failed");
    })();
    void this.closing.catch(() => {});
    return this.closing;
  }
}
