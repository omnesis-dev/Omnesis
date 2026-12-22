// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Turn a resolved `transcriber` assignment into a concrete capability —
 * the transcription analog of `loadCompletionFromResolved`.
 *
 * Backends:
 *   - `local`  → whisper.cpp (`smart-whisper`) in an isolated subprocess.
 *   - `local` + `nativeRuntime` → Apple Speech, on a gateway running macOS 26
 *                or later.
 *   - `http`   → a backend declared in `inference.backends`, through its
 *                OpenAI-compatible transcription endpoint (a GPU whisper
 *                server, speaches, vLLM, llama-server, Ollama, a hosted API)
 *                or, for a speech model served only through a chat API, a
 *                chat completion carrying the audio, or AssemblyAI's own
 *                API. The inference URL policy
 *                keeps it on loopback unless the operator allows remote
 *                inference.
 *   - `replay` → the synthetic transcriber for tests.
 *
 * The chat-agent backends (Anthropic, Codex, Claude Code) offer no
 * transcription model and resolve to null with a log.
 */

import { createLogger, assertNever } from "@omnesis/core";
import {
  LOCAL_WHISPER_UNAVAILABLE,
  WhisperTranscriber,
  whisperDepsAvailable,
} from "./whisper-transcriber.js";
import {
  AppleSpeechTranscriber,
  appleSpeechProblem,
  type SpeechHelperRunner,
} from "./apple-speech-transcriber.js";
import { SyntheticTranscriber } from "./synthetic-transcriber.js";
import { HttpTranscriber } from "./http-transcriber.js";
import { ChatAudioTranscriber } from "./chat-audio-transcriber.js";
import { AssemblyAiTranscriber } from "./assemblyai-transcriber.js";
import {
  audioDecoderAvailable,
  AUDIO_DECODER_UNAVAILABLE,
  isAudioInputFailure,
  type AudioDecoder,
} from "./audio-decode.js";
import type { ResolvedAssignment, TranscribeCapability } from "@omnesis/core";
import type { WhisperModuleLoader, WhisperWorkerSpawner } from "./whisper-transcriber.js";

import type { InferenceHealth } from "../inference/model-health.js";

const log = createLogger("gateway:transcribe:loader");

export interface LoadTranscriberDeps {
  health?: InferenceHealth;
  /** Injectable decoder startup probe; an injected decoder needs no bundled executable. */
  checkAudioDecoder?: (signal?: AbortSignal) => Promise<boolean>;
  /** Own cancellation of runtime probes performed while loading. */
  signal?: AbortSignal;
  /**
   * Injectable native-module loader, used only for the availability probe
   * (tests / a non-default install path). The model itself loads in the worker
   * subprocess.
   */
  loadModule?: WhisperModuleLoader;
  /** Injectable worker spawner (tests run without a real subprocess). */
  spawnWorker?: WhisperWorkerSpawner;
  /** Injectable Apple Speech subprocess runner (tests). */
  runSpeechHelper?: SpeechHelperRunner;
  /** Injectable audio decoder (tests). */
  decodeAudio?: AudioDecoder;
  /** Resolve the bearer token for an HTTP backend (the registry owns the keys). */
  getBackendApiKey?: (backendKey: string) => string | undefined;
  /** Injectable `fetch` for the HTTP backend (tests). */
  fetchFn?: typeof fetch;
}

export interface TranscriberRuntimeReadiness {
  runnable: boolean;
  reason?: string;
}

/** Runtime prerequisites shared by status probes and capability loading. */
export async function transcriberRuntimeReadiness(
  resolved: ResolvedAssignment,
  deps: LoadTranscriberDeps = {},
): Promise<TranscriberRuntimeReadiness> {
  if (resolved.kind === "local" && resolved.nativeRuntime) {
    const reason = await appleSpeechProblem({
      runHelper: deps.runSpeechHelper,
      signal: deps.signal,
    });
    if (reason) return { runnable: false, reason };
  } else if (resolved.kind === "local" && !(await whisperDepsAvailable(deps.loadModule)))
    return { runnable: false, reason: LOCAL_WHISPER_UNAVAILABLE };
  if (
    (resolved.kind === "local" || resolved.kind === "http") &&
    !deps.decodeAudio &&
    !(await (deps.checkAudioDecoder?.(deps.signal) ??
      audioDecoderAvailable({ signal: deps.signal })))
  )
    return { runnable: false, reason: AUDIO_DECODER_UNAVAILABLE };
  return { runnable: true };
}

export async function loadTranscriberFromResolved(
  resolved: ResolvedAssignment,
  deps: LoadTranscriberDeps = {},
): Promise<TranscribeCapability | null> {
  return (await loadTranscriberWithReadiness(resolved, deps)).capability;
}

/** Return the runtime evidence with its capability, so status cannot invent readiness. */
export async function loadTranscriberWithReadiness(
  resolved: ResolvedAssignment,
  deps: LoadTranscriberDeps = {},
): Promise<{ capability: TranscribeCapability | null; runtime?: TranscriberRuntimeReadiness }> {
  const beginModelCall = deps.health?.callFactory(resolved.role);
  let runtime: TranscriberRuntimeReadiness | undefined;
  if (
    (resolved.kind === "local" && resolved.available) ||
    (resolved.kind === "http" && resolved.available && resolved.model)
  ) {
    runtime = await transcriberRuntimeReadiness(resolved, deps);
    if (!runtime.runnable) {
      log.warn(runtime.reason ?? "The transcription runtime is unavailable.");
      return { capability: null, runtime };
    }
  }
  const provider = await loadProvider(resolved, deps);
  // A recording that does not decode says nothing about the model.
  const capability =
    provider && deps.health
      ? deps.health.observe(resolved, provider, ["transcribe"], beginModelCall, isAudioInputFailure)
      : provider;
  return { capability, runtime };
}

async function loadProvider(
  resolved: ResolvedAssignment,
  deps: LoadTranscriberDeps,
): Promise<TranscribeCapability | null> {
  switch (resolved.kind) {
    case "local": {
      if (!resolved.available) {
        log.warn(
          `Transcriber model ${resolved.catalogId} not available: ${resolved.reason ?? "not installed"}`,
        );
        return null;
      }
      if (resolved.nativeRuntime)
        return new AppleSpeechTranscriber({
          runHelper: deps.runSpeechHelper,
          decodeAudio: deps.decodeAudio,
        });
      return new WhisperTranscriber({
        modelPath: resolved.modelPath,
        modelId: resolved.catalogId,
        name: resolved.catalogEntry?.name ?? resolved.catalogId,
        spawnWorker: deps.spawnWorker,
        decodeAudio: deps.decodeAudio,
      });
    }
    case "replay":
      return new SyntheticTranscriber();
    case "http":
      if (!resolved.model) {
        log.warn(
          `Transcriber HTTP backend "${resolved.backendKey}" has no model — set one in the assignment.`,
        );
        return null;
      }
      if (!resolved.available) {
        // The registry has a reason: the backend is down, or its transcription
        // probe found it cannot transcribe (a chat-only server such as Ollama).
        // Building a transcriber for it would only turn every voice note into
        // a failed request.
        log.warn(
          `Transcriber HTTP backend "${resolved.backendKey}" cannot run: ${resolved.reason ?? "backend unavailable"}. Assign a local Whisper model or a backend that serves the OpenAI audio transcription API (whisper-server, speaches, vLLM).`,
        );
        return null;
      }
      {
        const options = {
          url: resolved.url,
          apiPathPrefix: resolved.apiPathPrefix,
          model: resolved.model,
          apiKey: deps.getBackendApiKey?.(resolved.backendKey),
          allowRemoteInference: resolved.allowRemoteInference,
          confidential: resolved.confidential,
          maxChunkSeconds: resolved.transcription?.maxChunkSeconds,
          fetchFn: deps.fetchFn,
          decodeAudio: deps.decodeAudio,
        };
        // The protocol the operator set or the provider is known by, else the
        // one the transcription probe found the backend answers on; the
        // transcription API when none.
        const protocol = resolved.transcription?.protocol ?? "audio";
        switch (protocol) {
          case "assemblyai":
            return new AssemblyAiTranscriber(options);
          case "chat-audio":
            return new ChatAudioTranscriber(options);
          case "audio":
            return new HttpTranscriber(options);
          default:
            return assertNever(protocol);
        }
      }
    case "anthropic":
      log.warn(
        "Anthropic does not offer a transcription model — assign a local Whisper model or an HTTP transcription backend.",
      );
      return null;
    case "codex":
      log.warn(
        "Codex does not provide an audio-transcription backend — assign a local Whisper model or an HTTP transcription backend.",
      );
      return null;
    case "claude-code":
      log.warn(
        "Claude Code does not provide an audio-transcription backend — assign a local Whisper model or an HTTP transcription backend.",
      );
      return null;
    case "disabled":
    case "unresolved":
    case "decision":
    case "typesafe":
      return null;
    default:
      return assertNever(resolved);
  }
}
