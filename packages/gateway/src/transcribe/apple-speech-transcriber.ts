// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Speech-to-text with the on-device models of macOS 26 and later, through a
 * small Swift program run once per chunk of audio (`apple-speech-helper.ts`).
 * Audio is piped to it and never leaves the machine or touches the disk.
 *
 * It takes no vocabulary hints. The process runner is injectable so unit
 * tests run without macOS.
 */

import { createLogger } from "@omnesis/core";
import { z } from "zod";
import { appleRuntimeProblem } from "../apple/native-runtimes.js";
import { SwiftHelper } from "../apple/swift-helper.js";
import {
  assertProcessCleanupConfirmed,
  hasUnconfirmedProcessCleanup,
  processLauncher,
} from "../process-launcher/index.js";
import { APPLE_SPEECH_HELPER_SOURCE } from "./apple-speech-helper.js";
import { transcribeAudio } from "./transcribe-audio.js";
import type { ProcessResult } from "../process-launcher/index.js";
import type { AudioDecoder } from "./audio-decode.js";
import type { ChunkTranscript } from "./chunks.js";
import type { TranscribeCapability, TranscriptionResult } from "@omnesis/core";

const log = createLogger("gateway:transcribe:apple-speech");

const CHECK_TIMEOUT_MS = 30_000;

/** Run the helper with `args`, feeding it `input`. */
export type SpeechHelperRunner = (
  args: string[],
  opts: { input?: Uint8Array; timeoutMs: number; signal?: AbortSignal },
) => Promise<ProcessResult>;

const helper = new SwiftHelper("apple-speech", APPLE_SPEECH_HELPER_SOURCE);

const defaultRunner: SpeechHelperRunner = async (args, opts) =>
  processLauncher().run(await helper.path(), args, opts);

const transcriptSchema = z.object({
  text: z.string(),
  language: z.string().optional(),
  segments: z.array(z.object({ startMs: z.number(), endMs: z.number(), text: z.string() })),
});

function failureOf(run: ProcessResult): string | null {
  if (run.failure === "timeout") return "timed out";
  if (run.failure) return run.failureMessage ?? run.failure;
  if (run.exitCode !== 0) return run.stderr.trim().slice(0, 300) || `exited ${run.exitCode}`;
  return null;
}

/** Why Apple Speech cannot run on this gateway, or null when it can. */
export async function appleSpeechProblem(
  opts: { runHelper?: SpeechHelperRunner; signal?: AbortSignal } = {},
): Promise<string | null> {
  if (!opts.runHelper) {
    const problem = await appleRuntimeProblem("apple-speech");
    if (problem) return problem;
  }
  try {
    const run = await (opts.runHelper ?? defaultRunner)(["check"], {
      timeoutMs: CHECK_TIMEOUT_MS,
      signal: opts.signal,
    });
    assertProcessCleanupConfirmed(run);
    const failure = failureOf(run);
    return failure ? `Apple Speech cannot run: ${failure}.` : null;
  } catch (error) {
    if (hasUnconfirmedProcessCleanup(error)) throw error;
    return `Apple Speech cannot run: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export interface AppleSpeechTranscriberOptions {
  runHelper?: SpeechHelperRunner;
  decodeAudio?: AudioDecoder;
}

export class AppleSpeechTranscriber implements TranscribeCapability {
  readonly name = "Apple Speech";
  readonly modelId = "apple-speech";
  private readonly runHelper: SpeechHelperRunner;
  private readonly decodeAudio?: AudioDecoder;
  private readonly shutdown = new AbortController();
  private readonly accepted = new Set<Promise<unknown>>();

  constructor(opts: AppleSpeechTranscriberOptions = {}) {
    this.runHelper = opts.runHelper ?? defaultRunner;
    this.decodeAudio = opts.decodeAudio;
  }

  async transcribe(
    audio: Uint8Array,
    mimeType: string,
    opts?: Parameters<TranscribeCapability["transcribe"]>[2],
  ): Promise<TranscriptionResult> {
    this.shutdown.signal.throwIfAborted();
    const work = this.perform(audio, mimeType, opts);
    this.accepted.add(work);
    try {
      return await work;
    } finally {
      this.accepted.delete(work);
    }
  }

  private async perform(
    audio: Uint8Array,
    mimeType: string,
    opts?: Parameters<TranscribeCapability["transcribe"]>[2],
  ): Promise<TranscriptionResult> {
    // The language the first chunk with speech was heard in holds for the rest.
    let language = opts?.language && opts.language !== "auto" ? opts.language : undefined;
    const result = await transcribeAudio(
      audio,
      mimeType,
      {
        decodeAudio: this.decodeAudio,
        minTimeoutMs: opts?.minTimeoutMs,
        signal: opts?.signal
          ? AbortSignal.any([opts.signal, this.shutdown.signal])
          : this.shutdown.signal,
      },
      async (pcm, timeoutMs, signal) => {
        const chunk = await this.transcribeChunk(pcm, language, timeoutMs, signal);
        language ??= chunk.language;
        return chunk;
      },
    );
    log.debug(
      `Transcribed ${result.durationSec.toFixed(1)}s of audio → ${result.text.length} chars`,
    );
    return result;
  }

  private async transcribeChunk(
    pcm: Float32Array,
    language: string | undefined,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<ChunkTranscript> {
    const run = await this.runHelper(language ? [language] : [], {
      input: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      timeoutMs,
      signal,
    });
    assertProcessCleanupConfirmed(run);
    signal.throwIfAborted();
    const failure = failureOf(run);
    if (failure) throw new Error(`Apple Speech failed: ${failure}`);
    return transcriptSchema.parse(JSON.parse(new TextDecoder().decode(run.stdout)));
  }

  async dispose(): Promise<void> {
    this.shutdown.abort(new Error("Apple Speech transcriber disposed"));
    await Promise.allSettled(this.accepted);
  }
}
