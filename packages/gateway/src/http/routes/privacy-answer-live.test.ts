// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { LiveAnswerTranscripts } from "../../privacy/answer-live.js";
import { errorResponse, HttpError } from "../errors.js";
import { strictRoute } from "../scope.js";
import { mountPrivacyAnswerLiveRoutes } from "./privacy-answer-live.js";
import type { ChatMessage } from "@omnesis/agent";
import type { DeviceId, Scope, TokenId } from "@omnesis/types";
import type { AppEnv } from "./types.js";

function app(
  transcripts: LiveAnswerTranscripts | null,
  options: { scopes?: Scope[]; heartbeatMs?: number; stillAuthorized?: () => boolean } = {},
) {
  const router = strictRoute(new Hono<AppEnv>());
  router.onError((e, c) => {
    if (e instanceof HttpError) return errorResponse(c, e);
    throw e;
  });
  router.use("*", async (c, next) => {
    c.set("auth", {
      authMethod: "bearer",
      deviceId: "dev_fictional_portal" as DeviceId,
      tokenId: "tok_fictional" as TokenId,
      scopes: options.scopes ?? [SCOPE_ADMIN],
    });
    await next();
  });
  mountPrivacyAnswerLiveRoutes(router, {
    transcripts: () => transcripts,
    ...(options.heartbeatMs ? { heartbeatMs: options.heartbeatMs } : {}),
    ...(options.stillAuthorized ? { stillAuthorized: options.stillAuthorized } : {}),
  });
  return router;
}

/** Reads frames until `count` have arrived or the stream ends. */
async function frames(body: ReadableStream<Uint8Array>, count: number): Promise<string[]> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.split("\n\n").length - 1 < count) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  await reader.cancel();
  return text.split("\n\n").filter(Boolean);
}

function event(frame: string): { event: string; data: Record<string, unknown> } {
  const [head, data] = frame.split("\n");
  return { event: head!.slice("event: ".length), data: JSON.parse(data!.slice("data: ".length)) };
}

const question: ChatMessage = {
  role: "user",
  parts: [{ kind: "text", text: "Where is the fictional offsite?" }],
};
const search: ChatMessage = {
  role: "assistant",
  parts: [{ kind: "tool_use", toolCallId: "call-1", tool: "search", args: { query: "offsite" } }],
};

function running(live: LiveAnswerTranscripts, taskId = "task-a") {
  let messages: ChatMessage[] = [question];
  const observer = live.start(taskId);
  observer.begin({ provider: "fictional", model: "model-one", read: () => messages });
  return {
    observer,
    set(next: ChatMessage[]) {
      messages = next;
      observer.changed();
    },
  };
}

describe("an answer's agent transcript, live", () => {
  test("reads the transcript so far, and 404s a task with no turn running", async () => {
    const live = new LiveAnswerTranscripts(() => 5_000);
    running(live);
    const res = await app(live).request("/admin/privacy/answers/task-a/live");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      taskId: "task-a",
      state: "running",
      startedAt: 5_000,
      provider: "fictional",
      model: "model-one",
      messages: [
        { role: "user", parts: [{ kind: "text", text: "Where is the fictional offsite?" }] },
      ],
    });
    expect((await app(live).request("/admin/privacy/answers/other/live")).status).toBe(404);
    expect((await app(live).request("/admin/privacy/answers/other/live/events")).status).toBe(404);
    // Without the answer boundary, and for anything short of admin.
    expect((await app(null).request("/admin/privacy/answers/task-a/live")).status).toBe(404);
    for (const path of ["live", "live/events"]) {
      const refused = await app(live, { scopes: [SCOPE_READ] }).request(
        `/admin/privacy/answers/task-a/${path}`,
      );
      expect(refused.status).toBe(403);
    }
  });

  test("streams the snapshot, then each change, then the end", async () => {
    const live = new LiveAnswerTranscripts(() => 5_000, { emitMs: 1 });
    const turn = running(live);
    const res = await app(live).request("/admin/privacy/answers/task-a/live/events");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    const pending = frames(res.body!, 3);
    // The end may only follow once the change has been sent to the stream.
    const sent = new Promise<void>((resolve) => {
      live.subscribe("task-a", (signal) => {
        if (signal.kind === "messages") resolve();
      });
    });
    turn.set([question, search]);
    await sent;
    live.finish("task-a");
    const [snapshot, messages, done] = (await pending).map(event);
    expect(snapshot).toMatchObject({
      event: "snapshot",
      data: { taskId: "task-a", state: "running", messages: [{ role: "user" }] },
    });
    expect(messages).toEqual({
      event: "messages",
      data: {
        from: 1,
        omittedParts: 0,
        messages: [
          {
            role: "assistant",
            parts: [
              {
                kind: "tool_use",
                toolCallId: "call-1",
                tool: "search",
                args: { query: "offsite" },
              },
            ],
          },
        ],
      },
    });
    expect(done).toEqual({ event: "done", data: { finishedAt: 5_000 } });
    expect(live.hasRoom()).toBe(true);
  });

  test("names the model to a stream opened before the turn reached it", async () => {
    const live = new LiveAnswerTranscripts();
    const observer = live.start("task-a");
    const res = await app(live).request("/admin/privacy/answers/task-a/live/events");
    const pending = frames(res.body!, 2);
    observer.begin({ provider: "fictional", model: "model-one", read: () => [] });
    const [snapshot, begin] = (await pending).map(event);
    expect(snapshot).toMatchObject({ event: "snapshot", data: { provider: null, model: null } });
    expect(begin).toEqual({ event: "begin", data: { provider: "fictional", model: "model-one" } });
  });

  test("refuses a stream when every slot is taken, and frees the slot when one closes", async () => {
    const live = new LiveAnswerTranscripts(Date.now, { maxListeners: 1 });
    running(live);
    const first = await app(live).request("/admin/privacy/answers/task-a/live/events");
    expect(first.status).toBe(200);
    await frames(first.body!, 1);
    // `frames` cancelled the first stream, which gave its slot back.
    const second = await app(live).request("/admin/privacy/answers/task-a/live/events");
    expect(second.status).toBe(200);
    const reader = second.body!.getReader();
    await reader.read();
    const third = await app(live).request("/admin/privacy/answers/task-a/live/events");
    expect(third.status).toBe(503);
    expect(third.headers.get("Retry-After")).toBe("10");
    expect(await third.json()).toMatchObject({ code: "too-many-streams" });
    await reader.cancel();
  });

  test("beats a quiet stream, and ends one whose credential was revoked", async () => {
    const live = new LiveAnswerTranscripts();
    running(live);
    let authorized = true;
    const res = await app(live, {
      heartbeatMs: 5,
      stillAuthorized: () => authorized,
    }).request("/admin/privacy/answers/task-a/live/events");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: beat")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(text).toContain("event: beat");
    authorized = false;
    let ended = false;
    for (let reads = 0; reads < 50 && !ended; reads += 1) {
      ended = (await reader.read()).done;
    }
    expect(ended).toBe(true);
    expect(live.hasRoom()).toBe(true);
  });
});
