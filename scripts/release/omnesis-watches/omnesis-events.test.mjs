// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  REFUSED_WAIT_MS,
  SseReader,
  backoffMs,
  holdStream,
  main,
} from "../../../plugins/omnesis-claude/helper/omnesis-events.mjs";

const URL = "https://gateway.example.com/mcp";
const TICKET = `omtk_${"A".repeat(43)}`;

function frame(message) {
  return `event: message\ndata: ${JSON.stringify(message)}\n\n`;
}

const active = (cursor, heartbeatMs = 30_000) =>
  frame({
    jsonrpc: "2.0",
    method: "notifications/events/active",
    params: { cursor, truncated: false, heartbeatMs },
  });

const event = (firingId, cursor) =>
  frame({
    jsonrpc: "2.0",
    method: "notifications/events/event",
    params: {
      eventId: `evt_${firingId}`,
      name: "omnesis.watch.fired",
      cursor,
      data: { watchId: "watch-1", firingId, condition: "New mail arrives", label: null },
    },
  });

/**
 * A response that streams `frames`, then either ends, fails as a dropped
 * connection does, or stays open until the request is aborted.
 */
function sse(frames, end = "close", signal) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const text of frames) controller.enqueue(encoder.encode(text));
      if (end === "close") controller.close();
      // Erroring at once would discard what was queued; the drop comes after.
      if (end === "drop") setTimeout(() => controller.error(new TypeError("terminated")), 10);
      if (end === "hold") {
        signal?.addEventListener("abort", () => controller.error(new DOMException("aborted")));
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** A fetch that answers each request in turn and records what was asked. */
function scriptedFetch(answers) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const answer = answers.shift();
    if (!answer) throw new Error("no more answers");
    return answer(init.signal);
  };
  return { fetchImpl, requests };
}

function run(answers, extra = {}) {
  const lines = [];
  const sleeps = [];
  const abort = new AbortController();
  const { fetchImpl, requests } = scriptedFetch(answers);
  const done = holdStream({
    url: URL,
    stream: { watchId: "watch-1", ticket: TICKET, cursor: "c1_1_0" },
    emit: (line) => lines.push(line),
    fetchImpl,
    signal: abort.signal,
    sleep: async (ms) => {
      sleeps.push(ms);
      if (answers.length === 0) abort.abort();
    },
    random: () => 0.5,
    now: () => 0,
    ...extra,
  });
  return { done, lines, sleeps, requests, abort };
}

describe("the push stream helper", () => {
  it("opens the watch's stream with its ticket and reports each firing with its cursor", async () => {
    const { done, lines, requests } = run([
      () => sse([active("c1_1_0"), event("firing-1", "c1_2_0")]),
    ]);
    await done;
    expect(requests[0].url).toBe(URL);
    expect(requests[0].headers.Authorization).toBe(`Bearer ${TICKET}`);
    expect(requests[0].headers["Mcp-Method"]).toBe("events/stream");
    expect(requests[0].body).toMatchObject({
      method: "events/stream",
      params: {
        name: "omnesis.watch.fired",
        arguments: { watchId: "watch-1" },
        cursor: "c1_1_0",
      },
    });
    expect(lines.filter((line) => line.type !== "log")).toEqual([
      {
        type: "event",
        watchId: "watch-1",
        firingId: "firing-1",
        label: "New mail arrives",
        cursor: "c1_2_0",
        test: false,
      },
    ]);
  });

  it("reopens a dropped stream from the last cursor it read", async () => {
    const { done, lines, requests, sleeps } = run([
      () => sse([active("c1_1_0"), event("firing-1", "c1_2_0")], "drop"),
      () => sse([active("c1_2_0"), event("firing-2", "c1_3_0")]),
    ]);
    await done;
    expect(requests.map((request) => request.body.params.cursor)).toEqual(["c1_1_0", "c1_2_0"]);
    expect(lines.filter((line) => line.type === "event").map((line) => line.firingId)).toEqual([
      "firing-1",
      "firing-2",
    ]);
    // A stream that had connected starts its backoff again from the first step.
    expect(sleeps[0]).toBe(backoffMs(1, () => 0.5));
  });

  it("backs off longer after each failure in a row, to a minute at most", async () => {
    const failing = () => new Response("unavailable", { status: 503 });
    const { done, sleeps } = run([failing, failing, failing, failing]);
    await done;
    expect(sleeps).toEqual([1, 2, 3, 4].map((failures) => backoffMs(failures, () => 0.5)));
    expect(sleeps[0]).toBeLessThan(sleeps[3]);
    expect(backoffMs(30, () => 0.999)).toBeLessThanOrEqual(60_000);
    expect(backoffMs(1, () => 0)).toBe(500);
  });

  it("reopens a stream that stays silent for three heartbeats", async () => {
    const { done, requests } = run([
      (signal) => sse([active("c1_1_0", 10)], "hold", signal),
      () => sse([active("c1_1_0")]),
    ]);
    await done;
    expect(requests).toHaveLength(2);
  });

  it("stops for good when the gateway refuses the ticket", async () => {
    const refused = run([() => new Response("{}", { status: 401 })]);
    expect(await refused.done).toBe("ticket_refused");
    expect(refused.lines).toEqual([
      { type: "stopped", watchId: "watch-1", reason: "ticket_refused" },
    ]);
    expect(refused.sleeps).toEqual([]);
  });

  it("stops for good when the gateway says the watch has ended, on opening or in the stream", async () => {
    const atOpen = run([
      () => sse([frame({ jsonrpc: "2.0", id: 1, error: { code: -32023, message: "Ended." } })]),
    ]);
    expect(await atOpen.done).toBe("watch_not_found");
    expect(atOpen.sleeps).toEqual([]);
    const inStream = run([
      () =>
        sse([
          active("c1_1_0"),
          frame({
            jsonrpc: "2.0",
            method: "notifications/events/terminated",
            params: { error: { code: -32023, message: "This watch has ended." } },
          }),
        ]),
    ]);
    expect(await inStream.done).toBe("watch_not_found");
    expect(inStream.requests).toHaveLength(1);
    expect(inStream.lines).toContainEqual({
      type: "stopped",
      watchId: "watch-1",
      reason: "watch_not_found",
    });
  });

  it("waits out a refusal while access is held, then reopens the stream", async () => {
    const { done, sleeps, requests, lines } = run([
      () => sse([frame({ jsonrpc: "2.0", id: 1, error: { code: -32024, message: "Not now." } })]),
      () => sse([active("c1_1_0")]),
    ]);
    await done;
    expect(sleeps[0]).toBe(REFUSED_WAIT_MS);
    expect(requests).toHaveLength(2);
    expect(lines.filter((line) => line.type === "stopped")).toEqual([]);
  });

  it("starts again at the log's head when the gateway cannot read the cursor", async () => {
    const { done, lines, requests } = run([
      () =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "cursor" } }),
          { headers: { "content-type": "application/json" } },
        ),
      () => sse([active("c1_9_0")]),
    ]);
    await done;
    expect(lines).toContainEqual({ type: "cursor", watchId: "watch-1", cursor: null });
    expect(requests[1].body.params.cursor).toBeUndefined();
  });

  it("goes back to the stream after the gateway ends it", async () => {
    const { done, requests } = run([
      () =>
        sse([
          active("c1_1_0"),
          frame({
            jsonrpc: "2.0",
            method: "notifications/events/terminated",
            params: { error: { code: -32024, message: "Access changed." } },
          }),
        ]),
      () => sse([active("c1_1_0")]),
    ]);
    await done;
    expect(requests).toHaveLength(2);
  });
});

describe("reading server-sent events", () => {
  it("reads successive CRLF events even when every line ending is split", () => {
    const reader = new SseReader();
    const bytes = (active("c1_1_0") + event("firing-1", "c1_2_0")).replaceAll("\n", "\r\n");
    expect([...bytes].flatMap((byte) => reader.push(byte)).map((msg) => msg.method)).toEqual([
      "notifications/events/active",
      "notifications/events/event",
    ]);
  });

  it("keeps a partial frame until the rest arrives", () => {
    const reader = new SseReader();
    const text = event("firing-1", "c1_2_0");
    expect(reader.push(text.slice(0, 30))).toEqual([]);
    expect(reader.push(text.slice(30))).toEqual([
      expect.objectContaining({ method: "notifications/events/event" }),
    ]);
  });
});

describe("the helper's entry point", () => {
  it("reads its configuration on standard input and ends once every stream has stopped", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written = [];
    output.on("data", (chunk) => written.push(String(chunk)));
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response("{}", { status: 401 });
    try {
      const finished = main({ input, output });
      input.end(
        JSON.stringify({
          url: URL,
          streams: [{ watchId: "watch-1", ticket: TICKET, cursor: null, resource: URL }],
        }),
      );
      await finished;
    } finally {
      globalThis.fetch = original;
    }
    expect(
      written
        .join("")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([{ type: "stopped", watchId: "watch-1", reason: "ticket_refused" }]);
  });
});

describe("lifecycle receipts", () => {
  it("requests lifecycle progress with the firing stream, then stops after its terminal receipt", async () => {
    const transition = (state, cursor) =>
      frame({
        jsonrpc: "2.0",
        method: "notifications/events/event",
        params: {
          name: "omnesis.watch.lifecycle",
          eventId: `event-${state}`,
          cursor,
          data: { watchId: "watch-1", state, label: "Planning" },
        },
      });
    const { done, requests, lines } = run([
      () =>
        sse([
          active("c1_0_0"),
          transition("compiled", "c1_1_0"),
          transition("awaiting_approval", "c1_2_0"),
          transition("denied", "c1_3_0"),
        ]),
    ]);
    await done;
    expect(requests[0].body.params.includeLifecycle).toBe(true);
    expect(lines.filter((line) => line.type === "lifecycle").map((line) => line.state)).toEqual([
      "compiled",
      "awaiting_approval",
      "denied",
    ]);
    expect(lines.at(-1)).toMatchObject({ type: "stopped", reason: "denied" });
  });

  it("passes on where a watch's instructions stand and keeps a paused watch's stream open", async () => {
    const { done, lines } = run([
      () =>
        sse([
          active("c1_0_0"),
          frame({
            jsonrpc: "2.0",
            method: "notifications/events/event",
            params: {
              name: "omnesis.watch.lifecycle",
              eventId: "event-paused",
              cursor: "c1_1_0",
              data: {
                watchId: "watch-1",
                state: "paused",
                label: "Planning",
                reason: "The owner paused it.",
                instructions: "pending",
              },
            },
          }),
          frame({
            jsonrpc: "2.0",
            method: "notifications/events/event",
            params: {
              name: "omnesis.watch.lifecycle",
              eventId: "event-ended",
              cursor: "c1_2_0",
              data: { watchId: "watch-1", state: "ended", label: "Planning" },
            },
          }),
        ]),
    ]);
    await done;
    expect(lines.find((line) => line.state === "paused")).toMatchObject({
      type: "lifecycle",
      reason: "The owner paused it.",
      instructions: "pending",
    });
    expect(lines.at(-1)).toMatchObject({ type: "stopped", reason: "ended" });
  });
});

describe("decisions on held answers", () => {
  it("asks for them and reports one as an answer line, never as a firing", async () => {
    const { done, requests, lines } = run([
      () =>
        sse([
          active("c1_0_0"),
          frame({
            jsonrpc: "2.0",
            method: "notifications/events/event",
            params: {
              name: "omnesis.answer.decided",
              eventId: "evt_decided",
              cursor: "c1_1_0",
              data: {
                taskId: "task-1",
                firingId: "firing-1",
                watchId: "watch-1",
                decision: "approved",
              },
            },
          }),
        ]),
    ]);
    await done;
    expect(requests[0].body.params.includeAnswers).toBe(true);
    expect(lines.filter((line) => line.type === "event")).toEqual([]);
    expect(lines.find((line) => line.type === "answer")).toEqual({
      type: "answer",
      watchId: "watch-1",
      eventId: "evt_decided",
      taskId: "task-1",
      decision: "approved",
      cursor: "c1_1_0",
    });
  });
});
