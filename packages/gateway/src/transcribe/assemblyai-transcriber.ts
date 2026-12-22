// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Transcription through AssemblyAI's Sync API, `POST /v1/transcribe`: one
 * multipart request with the audio and an optional JSON `config`, answered
 * with the transcript. It is not the OpenAI transcription API: the model goes
 * in the `X-AAI-Model` header, the key is the whole `Authorization` value, and
 * timings come per word.
 *
 * The audio is decoded to 16 kHz mono PCM and sent as WAV in chunks of two
 * minutes, each under its own deadline (`chunks.ts`), and the transcripts are
 * joined. AssemblyAI gives a request 30 seconds, so a chunk is kept small
 * enough (under 4 MB) to upload well within that on a slow connection.
 *
 * Same policy as `HttpTranscriber`: the inference URL policy requires remote
 * inference to be allowed. Personal vocabulary is never sent.
 */

import {
  createLogger,
  fetchAllowingSlowResponse,
  fetchWithInferenceUrlPolicy,
  normalizeApiPathPrefix,
  retryRateLimitedRequest,
} from "@omnesis/core";
import { PCM_SAMPLE_RATE, type AudioDecoder } from "./audio-decode.js";
import { transcribeAudio } from "./transcribe-audio.js";
import { chunkSamples, type ChunkTranscript } from "./chunks.js";
import { encodeMultipart, encodeWav } from "./http-transcriber.js";
import type {
  ConfidentialInferenceConfig,
  TranscribeCapability,
  TranscriptSegment,
  TranscriptionResult,
} from "@omnesis/core";

const log = createLogger("gateway:transcribe:assemblyai");

/**
 * The models the Sync API serves. AssemblyAI has no model-list endpoint, so
 * these are what a reachable backend offers in the model picker; another id
 * can still be assigned by hand.
 */
export const ASSEMBLYAI_MODELS: readonly string[] = ["universal-3-6-pro"];

/** The Sync API's transcription path, after the API path prefix. */
export const ASSEMBLYAI_TRANSCRIBE_PATH = "/transcribe";

/** Answers without a key when the service is up; there is no model list to ask for. */
export const ASSEMBLYAI_WARM_PATH = "/warm";

export const DEFAULT_ASSEMBLYAI_CHUNK_SECONDS = 120;

/** The API refuses audio under 80 ms; a shorter chunk is padded with silence to this. */
const MIN_CHUNK_SAMPLES = PCM_SAMPLE_RATE / 10;

/** Too many requests, and a model that is starting or at its concurrency cap. */
const RETRY_STATUSES = [429, 503];

/** A pause between words this long starts a new segment. */
const SEGMENT_GAP_MS = 1_000;
const SENTENCE_END = /[.!?…。！？]["'”’)\]]*$/u;

/** The languages `language_codes` accepts; the API refuses a request naming any other. */
const LANGUAGES: ReadonlySet<string> = new Set(
  "en es de fr it pt tr nl sv no nn da fi hi vi ar he ja ur zh ko ca gl ru ro et fa yue af mr zu xh".split(
    " ",
  ),
);

export interface AssemblyAiTranscriberOptions {
  /** Base URL of the Sync API, without the API path prefix. */
  url: string;
  /** API path prefix (`/v1` when unset). */
  apiPathPrefix?: string;
  /** Speech model id. */
  model: string;
  apiKey?: string;
  /** Permit non-loopback HTTP inference. Defaults off. */
  allowRemoteInference?: boolean;
  /** Set when the backend is confidential: requests go only to its verified enclave, sealed. */
  confidential?: ConfidentialInferenceConfig;
  /** Longest stretch of audio per request, in seconds (two minutes when unset). */
  maxChunkSeconds?: number;
  /** Injectable for tests; defaults to a fetch with no built-in response deadline. */
  fetchFn?: typeof fetch;
  /** Injectable audio decoder (tests). */
  decodeAudio?: AudioDecoder;
}

/** The headers that name the model and carry the key, which takes no `Bearer` scheme. */
export function assemblyAiHeaders(
  model: string,
  apiKey: string | undefined,
): Record<string, string> {
  return { "X-AAI-Model": model, ...(apiKey ? { Authorization: apiKey } : {}) };
}

/** The multipart body of one request. `config` goes first, as the API recommends. */
export function assemblyAiRequestBody(
  pcm: Float32Array,
  config: Record<string, unknown> = {},
): ReturnType<typeof encodeMultipart> {
  let audio = pcm;
  if (pcm.length < MIN_CHUNK_SAMPLES) {
    audio = new Float32Array(MIN_CHUNK_SAMPLES);
    audio.set(pcm);
  }
  return encodeMultipart(
    Object.keys(config).length > 0 ? [["config", JSON.stringify(config), "application/json"]] : [],
    { name: "audio", filename: "audio.wav", contentType: "audio/wav", data: encodeWav(audio) },
  );
}

/** The API's code for a language hint such as `en` or `pt-BR`, when it accepts that language. */
function languageCode(hint: string | undefined): string | undefined {
  const code = hint?.toLowerCase().split(/[-_]/)[0];
  return code && LANGUAGES.has(code) ? code : undefined;
}

/**
 * Group timed words into segments, a new one after each sentence and each long
 * pause. The text of a segment is cut from the transcript itself, so scripts
 * written without spaces stay intact. A word the API could not align belongs
 * to the segment around it. Undefined when the words carry no timings or do
 * not match the transcript.
 */
export function assemblyAiSegments(text: string, words: unknown): TranscriptSegment[] | undefined {
  if (!text.trim()) return [];
  if (!Array.isArray(words)) return undefined;
  const out: TranscriptSegment[] = [];
  let from = 0;
  let position = 0;
  let startMs: number | undefined;
  let endMs = 0;
  const close = (until: number): void => {
    if (startMs === undefined) return;
    const spoken = text.slice(from, until).trim();
    if (spoken) out.push({ startMs, endMs, text: spoken });
    from = until;
    startMs = undefined;
  };
  for (const raw of words as unknown[]) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const word = raw as Record<string, unknown>;
    if (typeof word.text !== "string") return undefined;
    const at = text.indexOf(word.text, position);
    if (at < 0) return undefined;
    if (typeof word.start === "number" && typeof word.end === "number") {
      if (startMs !== undefined && word.start - endMs >= SEGMENT_GAP_MS) close(at);
      startMs ??= Math.max(0, Math.round(word.start));
      endMs = Math.max(startMs, Math.round(word.end));
    }
    position = at + word.text.length;
    if (SENTENCE_END.test(word.text)) close(position);
  }
  close(text.length);
  const last = out.at(-1);
  if (!last) return undefined;
  // Words after the last timed one still belong to the transcript.
  const rest = text.slice(from).trim();
  if (rest) last.text = `${last.text} ${rest}`;
  return out;
}

export class AssemblyAiTranscriber implements TranscribeCapability {
  readonly name: string;
  readonly modelId: string;
  private readonly endpoint: string;
  private readonly maxChunkSamples: number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly opts: AssemblyAiTranscriberOptions) {
    this.endpoint = `${opts.url.replace(/\/+$/, "")}${normalizeApiPathPrefix(opts.apiPathPrefix)}${ASSEMBLYAI_TRANSCRIBE_PATH}`;
    this.modelId = opts.model;
    this.name = `assemblyai-transcriber:${opts.model}`;
    this.fetchFn = opts.fetchFn ?? fetchAllowingSlowResponse;
    this.maxChunkSamples = chunkSamples(opts.maxChunkSeconds ?? DEFAULT_ASSEMBLYAI_CHUNK_SECONDS);
  }

  async transcribe(
    audio: Uint8Array,
    mimeType: string,
    opts?: Parameters<TranscribeCapability["transcribe"]>[2],
  ): Promise<TranscriptionResult> {
    const wantSegments = opts?.segments === true;
    const language = languageCode(opts?.language);
    const config = {
      ...(language ? { language_codes: language } : {}),
      ...(wantSegments ? { timestamps: true } : {}),
    };
    const { text, segments, durationSec } = await transcribeAudio(
      audio,
      mimeType,
      {
        decodeAudio: this.opts.decodeAudio,
        signal: opts?.signal,
        maxChunkSamples: this.maxChunkSamples,
        minTimeoutMs: opts?.minTimeoutMs,
      },
      (chunk, ms, caller) =>
        this.transcribeChunk(
          chunk,
          config,
          wantSegments,
          AbortSignal.any([caller, AbortSignal.timeout(ms)]),
        ),
    );
    if (durationSec === 0) return { text: "", durationSec: 0 };
    log.debug(
      `Transcribed ${durationSec.toFixed(1)}s of audio via AssemblyAI ${this.modelId} → ${text.length} chars`,
    );
    return { text, durationSec, ...(segments ? { segments } : {}) };
  }

  private async transcribeChunk(
    pcm: Float32Array,
    config: Record<string, unknown>,
    wantSegments: boolean,
    signal: AbortSignal,
  ): Promise<ChunkTranscript> {
    const { body, contentType } = assemblyAiRequestBody(pcm, config);
    const headers = {
      ...assemblyAiHeaders(this.modelId, this.opts.apiKey),
      "Content-Type": contentType,
    };
    const res = await retryRateLimitedRequest(
      () =>
        fetchWithInferenceUrlPolicy(
          this.endpoint,
          { method: "POST", headers, body, signal },
          {
            allowRemoteInference: this.opts.allowRemoteInference === true,
            fetchFn: this.fetchFn,
            confidential: this.opts.confidential,
          },
        ),
      {
        signal,
        retryStatuses: RETRY_STATUSES,
        onRetry: ({ attempt, delayMs }) =>
          log.warn(
            `AssemblyAI is busy for model=${this.modelId}; retrying attempt ${attempt} after ${delayMs}ms`,
          ),
      },
    );
    if (!res.ok) {
      // Drained unread: a server can echo the request, which is the speech.
      await res.text().catch(() => "");
      throw new Error(`AssemblyAI ${this.modelId} refused the audio (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { text?: unknown; words?: unknown } | null;
    if (typeof json?.text !== "string") {
      throw new Error(`AssemblyAI ${this.modelId} returned no text`);
    }
    const segments = wantSegments ? assemblyAiSegments(json.text, json.words) : undefined;
    return { text: json.text.trim(), ...(segments ? { segments } : {}) };
  }

  async dispose(): Promise<void> {}
}
