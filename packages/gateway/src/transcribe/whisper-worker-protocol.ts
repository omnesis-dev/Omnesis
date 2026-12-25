// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Wire protocol between the Whisper supervisor (`whisper-transcriber.ts`) and
 * the isolated worker subprocess (`whisper-worker.ts`).
 *
 * Why a subprocess at all: whisper.cpp is a native binding, and a native
 * segfault is process-wide — a Node `worker_thread` shares the process and
 * would take the gateway down with it. Only a separate OS process isolates the
 * crash, so the supervisor can observe a non-zero/signal exit, return null, and
 * stay alive. See the supervisor for the full rationale.
 *
 * Two channels, both over the child's own stdio so no extra fds are needed:
 *   - **stdin (parent → worker):** length-prefixed binary frames. Each frame is
 *     a 4-byte big-endian header length, a UTF-8 JSON header, then the raw PCM
 *     bytes. PCM rides as a binary tail rather than JSON so a multi-MB clip
 *     isn't base64-inflated through a JSON string.
 *   - **stdout (worker → parent):** length-prefixed UTF-8 JSON frames (results
 *     and errors are small, so no binary tail). `ready` is emitted once after
 *     the model loads.
 * stderr is left free for the worker's logger.
 *
 * Frames are length-prefixed (not newline-delimited) because PCM is arbitrary
 * binary and a JSON header could contain any byte; a length prefix is the only
 * framing that survives binary payloads.
 */

/** A transcription request: which clip (`id`), the PCM tail length, and opts. */
import { spokenWords } from "./spoken-words.js";
import type { TranscriptSegment } from "@omnesis/core";

export interface WhisperRequestHeader {
  type: "request";
  id: number;
  /** Byte length of the PCM Float32 tail that follows this header. */
  pcmBytes: number;
  /** ISO-639-1 hint or "auto". */
  language: string;
  /** Packed literal phrases, bounded by the local Whisper adapter. */
  vocabularyHint?: import("./vocabulary-adapter.js").WhisperVocabularyHint;
}

/** Worker → parent: emitted once after the model is loaded and ready to serve. */
export interface WhisperReadyMessage {
  type: "ready";
}

/** Worker → parent: a successful transcription for request `id`. */
export interface WhisperResultMessage {
  type: "result";
  id: number;
  text: string;
  language?: string;
  durationSec?: number;
  /** Timed segments, ms from the start of the clip. */
  segments?: TranscriptSegment[];
}

/**
 * The timed segments of a whisper.cpp "detail" result (`from`/`to` in ms),
 * trimmed, without empty ones.
 */
export function timedSegments(
  segments: readonly { text: string; from?: number; to?: number }[],
): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const s of segments) {
    const text = spokenWords(s.text);
    if (!text || typeof s.from !== "number" || typeof s.to !== "number") continue;
    out.push({
      startMs: Math.max(0, Math.round(s.from)),
      endMs: Math.max(0, Math.round(s.to)),
      text,
    });
  }
  return out;
}

/** Worker → parent: a per-request failure (decode/inference error), not a crash. */
export interface WhisperErrorMessage {
  type: "error";
  id: number;
  error: string;
}

export type WhisperWorkerMessage = WhisperReadyMessage | WhisperResultMessage | WhisperErrorMessage;

/**
 * Encode a length-prefixed frame: 4-byte big-endian header length, the UTF-8
 * JSON header, then the optional raw binary tail.
 */
export function encodeFrame(header: object, tail?: ArrayBufferView): Buffer {
  const headerJson = Buffer.from(JSON.stringify(header), "utf-8");
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(headerJson.byteLength, 0);
  if (!tail || tail.byteLength === 0) {
    const frame = Buffer.allocUnsafe(4 + headerJson.byteLength);
    len.copy(frame, 0);
    headerJson.copy(frame, 4);
    return frame;
  }
  const frame = Buffer.allocUnsafe(4 + headerJson.byteLength + tail.byteLength);
  len.copy(frame, 0);
  headerJson.copy(frame, 4);
  Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength).copy(frame, 4 + headerJson.byteLength);
  return frame;
}

/**
 * Incremental decoder for the length-prefixed frame stream. Feed it stdout/stdin
 * chunks; it invokes `onFrame(header, tail)` for each complete frame. `tail` is a
 * zero-copy view into the accumulated buffer — copy it if it must outlive the
 * callback.
 */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);
  constructor(
    private readonly onFrame: (header: unknown, tail: Buffer) => void,
    private readonly limits: { maxTailBytes?: number } = {},
  ) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.byteLength === 0 ? chunk : (Buffer.concat([this.buf, chunk]) as Buffer);
    for (;;) {
      if (this.buf.byteLength < 4) return;
      const headerLen = this.buf.readUInt32BE(0);
      // A ten-minute float32 chunk fits below 40 MiB; headers never carry PCM.
      if (headerLen === 0 || headerLen > 1024 * 1024) {
        this.buf = Buffer.alloc(0);
        throw new Error("Invalid Whisper frame header length");
      }
      // We don't know the tail length from the prefix alone — the header
      // carries it (`pcmBytes`). Parse the header first, then wait for its tail.
      if (this.buf.byteLength < 4 + headerLen) return;
      const headerJson = this.buf.subarray(4, 4 + headerLen).toString("utf-8");
      let header: unknown;
      try {
        header = JSON.parse(headerJson);
      } catch {
        // Unparseable headers terminate the corrupt stream; discard everything so we
        // don't loop forever on a bad prefix.
        this.buf = Buffer.alloc(0);
        throw new Error("Invalid Whisper frame JSON");
      }
      const tailLen = frameTailLength(header);
      if (tailLen > (this.limits.maxTailBytes ?? 40 * 1024 * 1024)) {
        this.buf = Buffer.alloc(0);
        throw new Error("Invalid Whisper frame tail length");
      }
      const frameEnd = 4 + headerLen + tailLen;
      if (this.buf.byteLength < frameEnd) return;
      const tail = this.buf.subarray(4 + headerLen, frameEnd);
      this.onFrame(header, tail);
      this.buf = this.buf.subarray(frameEnd);
    }
  }
}

/** A request header declares its PCM tail length; every other frame has none. */
function frameTailLength(header: unknown): number {
  if (
    typeof header === "object" &&
    header !== null &&
    (header as { type?: unknown }).type === "request"
  ) {
    const n = (header as { pcmBytes?: unknown }).pcmBytes;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n % 4 !== 0)
      throw new Error("Invalid Whisper PCM length");
    return n;
  }
  return 0;
}
