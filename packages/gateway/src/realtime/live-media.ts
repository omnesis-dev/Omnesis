// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { callError, RealtimeAdmissionError, type RealtimeCallError } from "./call-error.js";
import {
  MAX_LIVE_MESSAGE_BYTES,
  type LiveProviderCommand,
  type LiveProviderEvent,
} from "./live-provider.js";

export interface LiveMediaPeer {
  send(data: string): void;
  close(code: number, reason: string): void;
  readonly bufferedAmount: number;
}
const input = z
  .object({
    type: z.literal("session.input_audio.append"),
    audio: z
      .string()
      .min(4)
      .max(65536)
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  })
  .strict();
const output = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.output_audio.delta"),
    delta: z.string().max(MAX_LIVE_MESSAGE_BYTES),
  }),
  z.object({
    type: z.literal("session.input_transcript.delta"),
    delta: z.string().max(64 * 1024),
    event_id: z.string().max(256),
    start_ms: z.number().int().nonnegative(),
    end_ms: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("session.output_transcript.delta"),
    delta: z.string().max(64 * 1024),
    event_id: z.string().max(256),
    start_ms: z.number().int().nonnegative(),
    end_ms: z.number().int().nonnegative(),
  }),
]);
const MAX_BUFFER = 512 * 1024;

/** A bounded media relay. Device input can never issue provider instructions or agent commands. */
export class LiveMedia {
  private peer: LiveMediaPeer | undefined;
  private attached = false;
  private ended = false;
  private pending: string[] = [];
  private pendingBytes = 0;

  constructor(private readonly fail: (error: RealtimeCallError) => void) {}

  attach(peer: LiveMediaPeer): void {
    if (this.ended || this.attached) throw new RealtimeAdmissionError(callError("session_busy"));
    this.attached = true;
    this.peer = peer;
    this.send(JSON.stringify({ type: "session.started" }));
    for (const event of this.pending) this.send(event);
    this.pending = [];
    this.pendingBytes = 0;
  }

  get connected(): boolean {
    return !!this.peer && !this.ended;
  }

  receive(raw: string): LiveProviderCommand {
    if (!this.connected || Buffer.byteLength(raw) > 96 * 1024)
      throw new RealtimeAdmissionError(callError("protocol_error"));
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      throw new RealtimeAdmissionError(callError("protocol_error"));
    }
    const parsed = input.safeParse(value);
    if (!parsed.success || Buffer.from(parsed.data.audio, "base64").length % 2 !== 0)
      throw new RealtimeAdmissionError(callError("protocol_error"));
    return parsed.data;
  }

  publish(event: LiveProviderEvent): void {
    if (this.ended) return;
    const parsed = output.safeParse(event);
    if (!parsed.success) {
      if (output.options.some((option) => option.shape.type.value === event.type))
        this.fail(callError("protocol_error"));
      return;
    }
    const raw = JSON.stringify(parsed.data);
    if (this.peer) {
      this.send(raw);
      return;
    }
    this.pendingBytes += Buffer.byteLength(raw);
    if (this.pendingBytes > MAX_BUFFER || this.pending.length >= 256) {
      this.fail(callError("connection_error"));
      return;
    }
    this.pending.push(raw);
  }

  close(): void {
    this.ended = true;
    this.pending = [];
    this.pendingBytes = 0;
    const peer = this.peer;
    this.peer = undefined;
    try {
      peer?.close(1000, "Call ended");
    } catch {
      /* The disconnected media peer owns no work. */
    }
  }

  private send(raw: string): void {
    try {
      if (!this.peer || this.peer.bufferedAmount > MAX_BUFFER)
        throw new Error("media_backpressure");
      this.peer.send(raw);
    } catch {
      this.fail(callError("connection_error"));
    }
  }
}
