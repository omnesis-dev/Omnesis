// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { LiveCompileTranscripts } from "../../watch/compile-live.js";
import { errorResponse, HttpError } from "../errors.js";
import { strictRoute } from "../scope.js";
import { mountWatchCompileLiveRoutes } from "./watch-compile-live.js";
import type { DeviceId, TokenId } from "@omnesis/types";
import type { AppEnv } from "./types.js";

function app(transcripts: LiveCompileTranscripts, scopes = [SCOPE_ADMIN], enabled = true) {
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
      scopes,
    });
    await next();
  });
  mountWatchCompileLiveRoutes(router, { isEnabled: () => enabled, transcripts: () => transcripts });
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

const request = (text: string) =>
  ({
    type: "agent.user.message",
    payload: { sessionId: "s", userMessageId: "u", text },
  }) as const;

function event(frame: string): { event: string; data: Record<string, unknown> } {
  const [head, data] = frame.split("\n");
  return { event: head!.slice("event: ".length), data: JSON.parse(data!.slice("data: ".length)) };
}

describe("a watch request's compile, live", () => {
  test("reads the transcript so far, and 404s a watch with nothing compiling", async () => {
    const live = new LiveCompileTranscripts(() => 5_000);
    live.start("watch-a").event(request("A fictional invoice arrives."));
    const res = await app(live).request("/admin/watch/watches/watch-a/compile");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      watchId: "watch-a",
      state: "compiling",
      entries: [{ seq: 1, kind: "request", text: "A fictional invoice arrives.", at: 5_000 }],
    });
    expect((await app(live).request("/admin/watch/watches/other/compile")).status).toBe(404);
    // Off with Watches, and admin only.
    expect(
      (await app(live, [SCOPE_ADMIN], false).request("/admin/watch/watches/watch-a/compile"))
        .status,
    ).toBe(404);
    expect(
      (await app(live, [SCOPE_READ]).request("/admin/watch/watches/watch-a/compile")).status,
    ).toBe(403);
  });

  test("streams a snapshot, each new entry, then how it settled", async () => {
    const live = new LiveCompileTranscripts(() => 5_000);
    const observe = live.start("watch-a");
    observe.begin("run_example");
    observe.event(request("A fictional invoice arrives."));
    const controller = new AbortController();
    const res = await app(live).request("/admin/watch/watches/watch-a/compile/events", {
      signal: controller.signal,
    });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const read = frames(res.body!, 3);
    await new Promise((resolve) => setTimeout(resolve, 0));
    observe.event(request("E_UNKNOWN_FIELD: fix it"));
    observe.settled("compiled");
    live.finish("watch-a", "pending_approval");
    const [snapshot, entry, done] = (await read).map(event);
    expect(snapshot).toMatchObject({
      event: "snapshot",
      data: { runId: "run_example", state: "compiling", entries: [{ seq: 1 }] },
    });
    expect(entry).toMatchObject({ event: "entry", data: { seq: 2, kind: "feedback" } });
    expect(done).toEqual({
      event: "done",
      data: {
        outcome: "compiled",
        watchStatus: "pending_approval",
        finishedAt: 5_000,
        runId: "run_example",
      },
    });
    controller.abort();
    // The stream's slot is free again.
    expect(live.hasRoom()).toBe(true);
  });

  test("streams a queued compile's place in line, then its start", async () => {
    const live = new LiveCompileTranscripts(() => 5_000);
    const observe = live.start("watch-q");
    live.queued("watch-q", 1);
    const controller = new AbortController();
    const res = await app(live).request("/admin/watch/watches/watch-q/compile/events", {
      signal: controller.signal,
    });
    const read = frames(res.body!, 4);
    await new Promise((resolve) => setTimeout(resolve, 0));
    live.queued("watch-q", 0);
    live.queued("watch-q", null);
    observe.begin("run_q", "fictional-backend/fictional-model");
    observe.event(request("A fictional invoice arrives."));
    const [snapshot, ahead, started, entry] = (await read).map(event);
    expect(snapshot).toMatchObject({
      event: "snapshot",
      data: { state: "compiling", queuedAhead: 1, entries: [] },
    });
    expect(ahead).toEqual({ event: "queue", data: { queuedAhead: 0 } });
    expect(started).toEqual({ event: "queue", data: { queuedAhead: null } });
    expect(entry).toMatchObject({ event: "entry", data: { seq: 1, kind: "request" } });
    controller.abort();
    const document = await (await app(live).request("/admin/watch/watches/watch-q/compile")).json();
    expect(document).toMatchObject({ model: "fictional-backend/fictional-model" });
    expect(document).not.toHaveProperty("queuedAhead");
  });

  test("a compile already finished streams its snapshot and end at once", async () => {
    const live = new LiveCompileTranscripts(() => 5_000);
    live.start("watch-a").settled("refused");
    live.finish("watch-a", "refused");
    const res = await app(live).request("/admin/watch/watches/watch-a/compile/events");
    const all = (await frames(res.body!, 5)).map(event);
    expect(all.map((f) => f.event)).toEqual(["snapshot", "done"]);
    expect(all[1]!.data).toMatchObject({ outcome: "refused", watchStatus: "refused" });
  });

  test("refuses a stream when every slot is taken", async () => {
    const live = new LiveCompileTranscripts(() => 5_000, { maxListeners: 1 });
    live.start("watch-a");
    const controller = new AbortController();
    const first = await app(live).request("/admin/watch/watches/watch-a/compile/events", {
      signal: controller.signal,
    });
    await frames(first.body!, 1).catch(() => undefined);
    // `frames` cancelled the reader, which released the slot; hold it with a listener.
    live.subscribe("watch-a", () => undefined);
    const second = await app(live).request("/admin/watch/watches/watch-a/compile/events");
    expect(second.status).toBe(503);
    expect(await second.json()).toMatchObject({ code: "too-many-streams" });
    controller.abort();
  });
});
