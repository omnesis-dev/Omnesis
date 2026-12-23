// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { eventsCapabilities } from "./server.js";
import { decodeCursor, encodeCursor, WATCH_FIRED_EVENT } from "./protocol.js";
import {
  registerEventStreamHandler,
  type EventStreamAccess,
  type EventStreamDeps,
  type EventStreamScope,
} from "./stream.js";
import {
  closeEventStream,
  issueEventTicket,
  openEventStream,
  recordStreamDeliveries,
  revokeEventTickets,
} from "./stream-store.js";
import type { Db } from "../../data/types.js";

const TIMING = {
  pollMs: 10,
  recheckMs: 10,
  defaultHeartbeatMs: 60,
  minHeartbeatMs: 40,
  maxHeartbeatMs: 1_000,
};
const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "fixture-client", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

let db: Db;
let access: EventStreamAccess;
const handlers: Array<{ close(): Promise<void> }> = [];

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('principal-a', 'events-agent', 'interactive', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES ('grant-a', 'principal-a', 'Northstar', 0, 0)",
  ).run();
  db.pragma("foreign_keys = OFF");
  access = "receive";
});

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.close()));
  db.close();
});

let firings = 0;
/** A firing of `watchId` in the log, as a watch writes one; returns its firing id. */
function fire(watchId: string, grantId = "grant-a"): string {
  firings += 1;
  const firingId = `firing-${firings}`;
  db.prepare(
    `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at, delivery_route, routed_at)
     VALUES (?, 'sub-anchor', 1, 'wf', ?, 'delivered', ?, 'plugin', ?)`,
  ).run(firingId, firingId, Date.now(), Date.now());
  db.prepare(
    `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
     VALUES (?, ?, ?, 'sub-anchor', ?, ?, ?, ?, ?)`,
  ).run(
    grantId,
    WATCH_FIRED_EVENT,
    `evt_${firingId}`,
    firingId,
    watchId,
    JSON.stringify({ watchId, firingId, condition: "A flight change email arrives" }),
    Date.now(),
    Date.now(),
  );
  return firingId;
}

function handler(scope: EventStreamScope, overrides: Partial<EventStreamDeps> = {}) {
  const built = createMcpHandler(
    async () => {
      const server = new McpServer(
        { name: "omnesis-test", version: "1" },
        {
          capabilities: eventsCapabilities() as never,
          supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
        },
      );
      registerEventStreamHandler(server, {
        db,
        writer: {
          openMcpEventStream: async (input) => openEventStream(db, input),
          closeMcpEventStream: async (input) => closeEventStream(db, input),
          recordMcpStreamDeliveries: async (input) => recordStreamDeliveries(db, input),
          revokeMcpEventTickets: async (input) => revokeEventTickets(db, input),
        },
        scope,
        access: () => access,
        keepsWatch: (watchId) => watchId !== "watch-of-someone-else",
        timing: TIMING,
        ...overrides,
      });
      return server;
    },
    { legacy: "stateless", responseMode: "sse", maxSubscriptions: 0 } as never,
  );
  handlers.push(built);
  return built;
}

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

/** The headers a 2026-07-28 request carries, less `Mcp-Name`. */
const MODERN_HEADERS = {
  "mcp-protocol-version": "2026-07-28",
  "mcp-method": "events/stream",
};

/**
 * One `events/stream` request. A `modern` client sends the per-request
 * envelope; a `legacy` one does not.
 */
function request(
  built: ReturnType<typeof handler>,
  params: Record<string, unknown>,
  headers: Record<string, string>,
  era: "modern" | "legacy" = "modern",
  signal?: AbortSignal,
): Promise<Response> {
  return built.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      ...(signal ? { signal } : {}),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "events/stream",
        params: era === "modern" ? { ...params, _meta: MODERN_META } : params,
      }),
    }),
    {},
  );
}

/** Open a stream and read its messages as they arrive. */
async function open(
  built: ReturnType<typeof handler>,
  params: Record<string, unknown>,
  era: "modern" | "legacy" = "modern",
) {
  const abort = new AbortController();
  const headers =
    era === "modern"
      ? { ...MODERN_HEADERS, "mcp-name": String(params["name"] ?? WATCH_FIRED_EVENT) }
      : { "mcp-protocol-version": "2025-11-25" };
  const response = await request(built, params, headers, era, abort.signal);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const queue: Message[] = [];
  let buffer = "";
  let ended = false;
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index: number;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          for (const line of frame.split("\n")) {
            if (line.startsWith("data:")) queue.push(JSON.parse(line.slice(5)) as Message);
          }
        }
      }
    } catch {
      // Aborted by the test.
    } finally {
      ended = true;
    }
  })();
  /** The next message matching `predicate`, waiting up to two seconds. */
  const next = async (predicate: (message: Message) => boolean = () => true) => {
    const deadline = Date.now() + 2_000;
    for (;;) {
      const found = queue.findIndex(predicate);
      if (found >= 0) return queue.splice(found, 1)[0]!;
      if (ended || Date.now() > deadline) {
        throw new Error(`no matching message; saw ${JSON.stringify(queue)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const close = async () => {
    abort.abort();
    await pump;
  };
  return { next, close, queue, ended: () => ended, pump };
}

const sinkScope: EventStreamScope = { grantId: "grant-a", agent: null, ticket: null };
const ticketScope: EventStreamScope = {
  grantId: "grant-a",
  agent: null,
  ticket: { id: "ticket-1", watchId: "watch-1" },
};

function method(name: string) {
  return (message: Message) => message.method === name;
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("events/stream", () => {
  it("opens with active, then sends each new firing with its cursor and subscription id", async () => {
    fire("watch-1");
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT, arguments: {} });
    const active = await stream.next(method("notifications/events/active"));
    expect(active.params).toMatchObject({
      truncated: false,
      heartbeatMs: 60,
      _meta: { "io.modelcontextprotocol/subscriptionId": 7 },
    });
    // No cursor: only firings from now on.
    expect(decodeCursor(String(active.params!["cursor"]))?.sequence).toBe(1);
    const firingId = fire("watch-1");
    const event = await stream.next(method("notifications/events/event"));
    expect(event.params).toMatchObject({
      eventId: `evt_${firingId}`,
      name: WATCH_FIRED_EVENT,
      data: { watchId: "watch-1", firingId },
      _meta: { "io.modelcontextprotocol/subscriptionId": 7 },
    });
    expect(decodeCursor(String(event.params!["cursor"]))?.sequence).toBe(2);
    await stream.close();
  });

  it("records a firing it wrote out as delivered, and the stream as open until the client leaves", async () => {
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT });
    await stream.next(method("notifications/events/active"));
    expect(
      db.prepare("SELECT ticket_id, watch_id, closed_at FROM mcp_event_streams").all(),
    ).toEqual([{ ticket_id: "ticket-1", watch_id: "watch-1", closed_at: null }]);
    const firingId = fire("watch-1");
    await stream.next(method("notifications/events/event"));
    await waitFor(
      () =>
        (
          db
            .prepare("SELECT delivered_at FROM subscription_firings WHERE id = ?")
            .get(firingId) as { delivered_at: number | null }
        ).delivered_at !== null,
    );
    await stream.close();
    await waitFor(
      () =>
        (
          db
            .prepare("SELECT COUNT(*) AS open FROM mcp_event_streams WHERE closed_at IS NULL")
            .get() as {
            open: number;
          }
        ).open === 0,
    );
  });

  it("sends a heartbeat with the cursor when nothing else was sent for the interval", async () => {
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT, heartbeatMs: 45 });
    const active = await stream.next(method("notifications/events/active"));
    expect(active.params!["heartbeatMs"]).toBe(45);
    const heartbeat = await stream.next(method("notifications/events/heartbeat"));
    expect(heartbeat.params).toMatchObject({
      _meta: { "io.modelcontextprotocol/subscriptionId": 7 },
    });
    expect(decodeCursor(String(heartbeat.params!["cursor"]))?.sequence).toBe(
      decodeCursor(String(active.params!["cursor"]))?.sequence,
    );
    await stream.close();
  });

  it("holds a requested heartbeat interval inside the gateway's bounds", async () => {
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT, heartbeatMs: 1 });
    expect((await stream.next(method("notifications/events/active"))).params!["heartbeatMs"]).toBe(
      40,
    );
    await stream.close();
  });

  it("resumes after a drop from the client's cursor, replaying what fired meanwhile", async () => {
    const built = handler(ticketScope);
    const first = await open(built, { name: WATCH_FIRED_EVENT });
    await first.next(method("notifications/events/active"));
    const before = fire("watch-1");
    const seen = await first.next(method("notifications/events/event"));
    await first.close();
    const missedOne = fire("watch-1");
    const missedTwo = fire("watch-1");
    const second = await open(built, {
      name: WATCH_FIRED_EVENT,
      cursor: seen.params!["cursor"],
    });
    await second.next(method("notifications/events/active"));
    const replayed = [
      await second.next(method("notifications/events/event")),
      await second.next(method("notifications/events/event")),
    ].map((message) => (message.params!["data"] as { firingId: string }).firingId);
    expect(replayed).toEqual([missedOne, missedTwo]);
    expect(replayed).not.toContain(before);
    await second.close();
  });

  it("replays a firing whose stream dropped before the client saved its cursor", async () => {
    const built = handler(ticketScope);
    const first = await open(built, { name: WATCH_FIRED_EVENT });
    const active = await first.next(method("notifications/events/active"));
    const firingId = fire("watch-1");
    await first.next(method("notifications/events/event"));
    await first.close();
    // The client kept the cursor from before the firing, so it is sent again;
    // the client drops the repeat by its firing id.
    const second = await open(built, { name: WATCH_FIRED_EVENT, cursor: active.params!["cursor"] });
    const again = await second.next(method("notifications/events/event"));
    expect((again.params!["data"] as { firingId: string }).firingId).toBe(firingId);
    await second.close();
  });

  it("says when a cursor older than the log's retention starts later than asked", async () => {
    const stale = encodeCursor({ sequence: 0, issuedAt: Date.now() - 60 * 24 * 60 * 60_000 });
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT, cursor: stale });
    expect((await stream.next(method("notifications/events/active"))).params!["truncated"]).toBe(
      true,
    );
    await stream.close();
  });

  it("sends a ticket's stream only its own watch's firings", async () => {
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT });
    await stream.next(method("notifications/events/active"));
    fire("watch-2");
    fire("watch-1", "grant-b");
    const own = fire("watch-1");
    const event = await stream.next(method("notifications/events/event"));
    expect((event.params!["data"] as { firingId: string }).firingId).toBe(own);
    expect(stream.queue.filter(method("notifications/events/event"))).toEqual([]);
    await stream.close();
  });

  it("refuses a ticket's stream asked for another watch", async () => {
    const stream = await open(handler(ticketScope), {
      name: WATCH_FIRED_EVENT,
      arguments: { watchId: "watch-2" },
    });
    const reply = await stream.next((message) => message.id === 7);
    expect(reply.error).toMatchObject({ code: -32024 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_event_streams").get()).toEqual({ n: 0 });
  });

  it("refuses an unknown event, a bad cursor and a stream that may not receive", async () => {
    const built = handler(sinkScope);
    const unknown = await open(built, { name: "example.other" });
    expect((await unknown.next((m) => m.id === 7)).error).toMatchObject({ code: -32023 });
    const badCursor = await open(built, { name: WATCH_FIRED_EVENT, cursor: "c9_nope" });
    expect((await badCursor.next((m) => m.id === 7)).error).toMatchObject({ code: -32602 });
    const notKept = await open(built, {
      name: WATCH_FIRED_EVENT,
      arguments: { watchId: "watch-of-someone-else" },
    });
    expect((await notKept.next((m) => m.id === 7)).error).toMatchObject({ code: -32023 });
    access = "held";
    const refused = await open(built, { name: WATCH_FIRED_EVENT });
    expect((await refused.next((m) => m.id === 7)).error).toMatchObject({ code: -32024 });
  });

  it("refuses a 2026-07-28 request whose Mcp-Name header is missing or names another event", async () => {
    const built = handler(sinkScope);
    for (const headers of [MODERN_HEADERS, { ...MODERN_HEADERS, "mcp-name": "example.other" }]) {
      const response = await request(built, { name: WATCH_FIRED_EVENT }, headers);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ id: 7, error: { code: -32020 } });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_event_streams").get()).toEqual({ n: 0 });
  });

  it("streams to a client with no per-request envelope, which sends no Mcp-Name header", async () => {
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT }, "legacy");
    await stream.next(method("notifications/events/active"));
    const firingId = fire("watch-1");
    const event = await stream.next(method("notifications/events/event"));
    expect((event.params!["data"] as { firingId: string }).firingId).toBe(firingId);
    await stream.close();
  });

  it("refuses a wrong Mcp-Name header from a client with no per-request envelope", async () => {
    const response = await request(
      handler(sinkScope),
      { name: WATCH_FIRED_EVENT },
      { "mcp-protocol-version": "2025-11-25", "mcp-name": "example.other" },
      "legacy",
    );
    expect(await response.text()).toContain('"code":-32020');
  });

  it("sends a sign-in stream every watch the keeper keeps", async () => {
    const stream = await open(handler(sinkScope), { name: WATCH_FIRED_EVENT });
    await stream.next(method("notifications/events/active"));
    const one = fire("watch-1");
    const two = fire("watch-2");
    const ids = [
      await stream.next(method("notifications/events/event")),
      await stream.next(method("notifications/events/event")),
    ].map((message) => (message.params!["data"] as { firingId: string }).firingId);
    expect(ids).toEqual([one, two]);
    await stream.close();
  });

  it("ends with terminated and a complete result once it may no longer receive", async () => {
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT });
    await stream.next(method("notifications/events/active"));
    access = "held";
    const terminated = await stream.next(method("notifications/events/terminated"));
    expect(terminated.params).toMatchObject({
      error: { code: -32024 },
      _meta: { "io.modelcontextprotocol/subscriptionId": 7 },
    });
    const result = await stream.next((message) => message.id === 7);
    expect(result.result).toMatchObject({ resultType: "complete" });
    await stream.pump;
    expect(
      db.prepare("SELECT COUNT(*) AS open FROM mcp_event_streams WHERE closed_at IS NULL").get(),
    ).toEqual({ open: 0 });
  });

  it("answers not found to a ticket whose watch has ended, and revokes the watch's tickets", async () => {
    const issued = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      agent: null,
      now: Date.now(),
    });
    const scope: EventStreamScope = {
      grantId: "grant-a",
      agent: null,
      ticket: { id: issued.ticketId, watchId: "watch-1" },
    };
    access = "ended";
    const refused = await open(handler(scope), { name: WATCH_FIRED_EVENT });
    expect((await refused.next((m) => m.id === 7)).error).toMatchObject({ code: -32023 });
    expect(db.prepare("SELECT revoked_reason FROM mcp_event_tickets").all()).toEqual([
      { revoked_reason: "watch_ended" },
    ]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_event_streams").get()).toEqual({ n: 0 });
  });

  it("ends an open ticket stream with not found once its watch has ended", async () => {
    issueEventTicket(db, { grantId: "grant-a", watchId: "watch-1", agent: null, now: Date.now() });
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT });
    await stream.next(method("notifications/events/active"));
    access = "ended";
    const terminated = await stream.next(method("notifications/events/terminated"));
    expect(terminated.params).toMatchObject({ error: { code: -32023 } });
    expect((await stream.next((message) => message.id === 7)).result).toMatchObject({
      resultType: "complete",
    });
    await stream.pump;
    expect(db.prepare("SELECT revoked_reason FROM mcp_event_tickets").all()).toEqual([
      { revoked_reason: "watch_ended" },
    ]);
  });

  it("starts a cursor past the log's head at the head, so the next firings are sent", async () => {
    fire("watch-1");
    // A cursor kept across a restore from an older backup: ahead of the log.
    const ahead = encodeCursor({ sequence: 50, issuedAt: Date.now() });
    const stream = await open(handler(ticketScope), { name: WATCH_FIRED_EVENT, cursor: ahead });
    const active = await stream.next(method("notifications/events/active"));
    expect(decodeCursor(active.params!["cursor"] as string)?.sequence).toBe(1);
    const next = fire("watch-1");
    const sent = await stream.next(method("notifications/events/event"));
    expect((sent.params!["data"] as { firingId: string }).firingId).toBe(next);
    await stream.close();
  });

  it("ends every stream when the gateway shuts down", async () => {
    const shutdown = new AbortController();
    const stream = await open(handler(ticketScope, { shutdown: shutdown.signal }), {
      name: WATCH_FIRED_EVENT,
    });
    await stream.next(method("notifications/events/active"));
    shutdown.abort();
    await stream.next(method("notifications/events/terminated"));
    expect((await stream.next((message) => message.id === 7)).result).toMatchObject({
      resultType: "complete",
    });
  });
});
