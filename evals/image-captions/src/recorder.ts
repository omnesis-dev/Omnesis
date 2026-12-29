// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Sits between the gateway and the model server, passes everything on as it
 * is, and notes what each request cost and what came back. It can also drop the
 * pictures on the way, which is what a server that ignores them looks like to
 * the gateway, or answer from an earlier run instead of asking the model.
 */

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedCall {
  /** SHA-256 of the picture in the request. */
  picture: string;
  /** Milliseconds since the recorder started, and how long the reply took. */
  at: number;
  ms: number;
  status: number;
  maxTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  finish?: string;
  reply?: string;
  /** Characters the server returned as the model's thinking, apart from the reply. */
  thinking?: number;
  /** The gateway gave up before the reply was complete. */
  abandoned?: true;
  error?: string;
}

export interface Recorder {
  url: string;
  calls: RecordedCall[];
  close(): Promise<void>;
}

interface ChatRequest {
  model: string;
  max_tokens?: number;
  max_completion_tokens?: number;
  messages: Array<{ content: string | Array<{ type: string; image_url?: { url: string } }> }>;
}

interface ChatReply {
  choices?: Array<{
    message?: { content?: string | null; reasoning?: string; reasoning_content?: string };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export const digest = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export async function startRecorder(
  upstream: string,
  opts: {
    blind?: boolean;
    answers?: ReadonlyMap<string, string>;
    /** With `answers`: what to say of a picture that is not among them, as in the model check. */
    otherwise?: (picture: Uint8Array) => string;
    onCall?: (call: RecordedCall) => void;
  } = {},
): Promise<Recorder> {
  const calls: RecordedCall[] = [];
  const started = Date.now();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => void pass(Buffer.concat(chunks)));

    const send = (status: number, body: string) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body);
    };

    const pass = async (body: Buffer): Promise<void> => {
      const url = `${upstream}${req.url}`;
      if (!req.url!.includes("chat/completions")) {
        try {
          const reply = await fetch(url, {
            method: req.method,
            headers: { "Content-Type": "application/json" },
            ...(body.length > 0 ? { body: new Uint8Array(body) } : {}),
          });
          send(reply.status, await reply.text());
        } catch {
          send(502, "{}");
        }
        return;
      }
      const request = JSON.parse(body.toString()) as ChatRequest;
      let picture = "";
      let bytes: Uint8Array = new Uint8Array();
      for (const message of request.messages) {
        if (typeof message.content === "string") continue;
        const image = message.content.find((part) => part.image_url)?.image_url?.url;
        if (image) {
          bytes = Buffer.from(image.split(",")[1]!, "base64");
          picture = digest(bytes);
        }
        if (opts.blind) message.content = message.content.filter((part) => !part.image_url);
      }
      const kept = opts.answers?.get(picture) ?? opts.otherwise?.(bytes);
      if (kept !== undefined) {
        send(
          200,
          JSON.stringify({ choices: [{ message: { content: kept }, finish_reason: "stop" }] }),
        );
        return;
      }
      const begun = Date.now();
      const call: RecordedCall = { picture, at: begun - started, ms: 0, status: 0 };
      const maxTokens = request.max_tokens ?? request.max_completion_tokens;
      if (maxTokens !== undefined) call.maxTokens = maxTokens;
      const gone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) gone.abort();
      });
      try {
        const reply = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          signal: gone.signal,
        });
        const text = await reply.text();
        call.status = reply.status;
        if (reply.ok) {
          const { choices, usage } = JSON.parse(text) as ChatReply;
          const message = choices?.[0]?.message;
          call.reply = message?.content ?? "";
          call.thinking = (message?.reasoning ?? message?.reasoning_content ?? "").length;
          call.finish = choices?.[0]?.finish_reason;
          call.promptTokens = usage?.prompt_tokens;
          call.completionTokens = usage?.completion_tokens;
        } else {
          call.error = text.slice(0, 300);
        }
        send(reply.status, text);
      } catch (error) {
        if (gone.signal.aborted) call.abandoned = true;
        else {
          call.error = String(error);
          send(502, "{}");
        }
      }
      call.ms = Date.now() - begun;
      calls.push(call);
      opts.onCall?.(call);
    };
  });
  // A reply can take minutes, and nothing is sent before it is complete.
  server.requestTimeout = 0;
  server.timeout = 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
