// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Ws from "ws";
import { z } from "zod";
import { SPEECH_TO_SPEECH_MODEL } from "@omnesis/core";
import {
  callError,
  providerCallError,
  RealtimeAdmissionError,
  type RealtimeCallError,
} from "./call-error.js";
import { readHandshakeError } from "./handshake-error.js";

export const LIVE_MODEL = SPEECH_TO_SPEECH_MODEL;
const API = "wss://api.openai.com/v1/live/sessions";
const MAX_BODY = 128 * 1024;
export const MAX_LIVE_MESSAGE_BYTES = 2 * 1024 * 1024;
const DEADLINE_MS = 15_000;
const eventSchema = z.object({ type: z.string().max(128) }).passthrough();
const inputSchema = z
  .array(
    z.object({
      role: z.enum(["user", "assistant"]),
      content: z
        .array(z.object({ type: z.literal("input_text"), text: z.string().max(64 * 1024) }))
        .length(1),
    }),
  )
  .max(128);

export type LiveTextMessage = z.infer<typeof inputSchema>[number];
export type LiveProviderEvent = z.infer<typeof eventSchema>;
export type LiveProviderCommand =
  | {
      type: "session.thinking.append" | "session.commentary.append" | "session.instructions.append";
      event_id: string;
      delegation_id: string | null;
      content: string;
    }
  | { type: "session.close"; event_id?: string }
  | { type: "session.input_audio.append"; audio: string };
export interface LiveProviderSession {
  /** Provider identity omitted from gateway signaling responses. */
  readonly id: string;
  send(event: LiveProviderCommand): void;
  close(): Promise<{ usageConfirmed: boolean; seconds?: number }>;
}
export interface LiveProviderCallbacks {
  onEvent(event: LiveProviderEvent): void;
  onFailure(error: RealtimeCallError): void;
}
export interface LiveProvider {
  create(
    input: { instructions: string; input?: LiveTextMessage[]; signal?: AbortSignal },
    callbacks: LiveProviderCallbacks,
  ): Promise<LiveProviderSession>;
}
export interface OpenAILiveProviderOptions {
  apiKey: string;
  connect?: (url: string, options: Ws.ClientOptions) => Ws;
  timeoutMs?: number;
}

function safeFailure(error: unknown, signal?: AbortSignal): RealtimeCallError {
  if (error instanceof RealtimeAdmissionError) return error.detail;
  return callError(signal?.aborted ? "timeout" : "connection_error");
}

/** Owns only the provider transport. The gateway owns conversation state, authority and agent work. */
export class OpenAILiveProvider implements LiveProvider {
  private readonly connect: NonNullable<OpenAILiveProviderOptions["connect"]>;
  private readonly timeout: number;
  constructor(private readonly options: OpenAILiveProviderOptions) {
    this.connect = options.connect ?? ((url, opts) => new Ws(url, opts));
    this.timeout = options.timeoutMs ?? DEADLINE_MS;
  }

  async create(
    input: Parameters<LiveProvider["create"]>[0],
    callbacks: LiveProviderCallbacks,
  ): Promise<LiveProviderSession> {
    const valid = z
      .object({
        instructions: z.string().max(64 * 1024),
        input: inputSchema.optional(),
      })
      .safeParse(input);
    if (
      !valid.success ||
      Buffer.byteLength(JSON.stringify(valid.data)) > MAX_BODY ||
      (valid.data.input ?? []).reduce(
        (bytes, message) => bytes + Buffer.byteLength(message.content[0]!.text),
        0,
      ) > 8192
    )
      throw new RealtimeAdmissionError(callError("protocol_error"));
    const configuration = {
      model: LIVE_MODEL,
      store: false,
      instructions: valid.data.instructions,
      input: (valid.data.input ?? []).map((message) => ({
        type: "message",
        role: message.role,
        content: [
          {
            type: message.role === "assistant" ? "output_text" : "input_text",
            text: message.content[0]!.text,
          },
        ],
      })),
      delegation: { type: "client" },
      audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } },
    };
    const timeout = AbortSignal.timeout(this.timeout);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    return new Promise<LiveProviderSession>((resolve, reject) => {
      const socket = this.connect(API, {
        headers: { Authorization: `Bearer ${this.options.apiKey}` },
        maxPayload: MAX_LIVE_MESSAGE_BYTES,
        handshakeTimeout: this.timeout,
      });
      let opened = false;
      let ended = false;
      let closed = false;
      let failing = false;
      let rejectingHandshake = false;
      let closeTask: Promise<{ usageConfirmed: boolean; seconds?: number }> | undefined;
      let finalSeconds: number | undefined;
      let finalized: (() => void) | undefined;
      const report = (detail: RealtimeCallError) => {
        if (failing || closed) return;
        failing = true;
        if (!opened) reject(new RealtimeAdmissionError(detail));
        else callbacks.onFailure(detail);
        socket.terminate();
      };
      const aborted = () => report(callError("timeout"));
      signal.addEventListener("abort", aborted, { once: true });
      const send = (event: LiveProviderCommand) => {
        if (closed || ended || socket.readyState !== Ws.OPEN)
          throw new RealtimeAdmissionError(callError("connection_error"));
        if (event.type === "session.input_audio.append") {
          if (
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(event.audio) ||
            event.audio.length === 0 ||
            event.audio.length > 65536 ||
            Buffer.from(event.audio, "base64").length % 2 !== 0
          )
            throw new RealtimeAdmissionError(callError("protocol_error"));
        } else if (
          event.type !== "session.close" &&
          (!event.event_id ||
            (event.delegation_id !== null && !event.delegation_id) ||
            Buffer.byteLength(event.content) > 500)
        )
          throw new RealtimeAdmissionError(callError("protocol_error"));
        if (socket.bufferedAmount > 2 * 1024 * 1024) {
          report(callError("connection_error"));
          throw new RealtimeAdmissionError(callError("connection_error"));
        }
        socket.send(JSON.stringify(event));
      };
      const close = () =>
        (closeTask ??= (async () => {
          if (ended) {
            closed = true;
            socket.close();
            return { usageConfirmed: finalSeconds !== undefined, seconds: finalSeconds };
          }
          try {
            await new Promise<void>((done, fail) => {
              const timer = setTimeout(
                () => fail(new RealtimeAdmissionError(callError("session_end_failed"))),
                Math.max(1, this.timeout - Math.max(1, Math.floor(this.timeout / 3))),
              );
              finalized = () => {
                clearTimeout(timer);
                done();
              };
              try {
                send({ type: "session.close" });
              } catch (error) {
                clearTimeout(timer);
                fail(error);
              }
            });
          } catch {
            // A disconnected primary socket ends its media session; unconfirmed usage stays explicit.
          } finally {
            closed = true;
            socket.terminate();
          }
          return { usageConfirmed: ended && finalSeconds !== undefined, seconds: finalSeconds };
        })());
      socket.on("message", (bytes) => {
        let event: LiveProviderEvent;
        try {
          event = eventSchema.parse(JSON.parse(bytes.toString()));
        } catch {
          report(callError("protocol_error"));
          return;
        }
        if (closed || failing) return;
        if (event.type === "session.input_audio.append") return;
        if (!opened) {
          if (event.type === "error") {
            report(providerCallError(event));
            return;
          }
          if (event.type !== "session.started") {
            report(callError("protocol_error"));
            return;
          }
          const identity = z
            .object({ session: z.object({ id: z.string().min(1).max(512) }) })
            .safeParse(event);
          if (!identity.success) {
            report(callError("protocol_error"));
            return;
          }
          const id = identity.data.session.id;
          opened = true;
          signal.removeEventListener("abort", aborted);
          resolve({ id, send, close });
        }
        if (event.type === "session.closed") {
          const usage = z
            .object({ usage: z.object({ seconds: z.number().finite().nonnegative() }) })
            .safeParse(event);
          finalSeconds = usage.success ? usage.data.usage.seconds : undefined;
          ended = true;
          finalized?.();
        }
        if (event.type === "error") {
          report(providerCallError(event));
          return;
        }
        callbacks.onEvent(event);
        if (ended) socket.close();
      });
      socket.on("unexpected-response", (_request, response) => {
        rejectingHandshake = true;
        void readHandshakeError(response, signal).then(report);
      });
      socket.on("error", () => {
        if (!rejectingHandshake) report(callError("connection_error"));
      });
      socket.on("close", () => {
        if (!ended && !rejectingHandshake) report(callError("connection_error"));
      });
      socket.once("open", () => {
        if (signal.aborted || failing) {
          aborted();
          return;
        }
        socket.send(JSON.stringify({ type: "session.start", session: configuration }));
      });
      if (signal.aborted) aborted();
    }).catch((error: unknown) => {
      throw new RealtimeAdmissionError(safeFailure(error, signal));
    });
  }
}
