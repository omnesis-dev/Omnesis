// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { eventsCapabilities } from "./server.js";
import { decodeCursor, encodeCursor, EVENTS_ERROR, WATCH_FIRED_EVENT } from "./protocol.js";
import {
  checkKeeperFirings,
  KeeperFiringsUnavailable,
  PENDING_FIRINGS_WINDOW_MS,
  registerEventPollHandler,
  type EventPollDeps,
} from "./poll.js";
import { issueEventTicket, recordEventPoll, revokeEventTickets } from "./stream-store.js";
import type { EventStreamAccess, EventStreamScope } from "./stream.js";
import type { Db } from "../../data/types.js";

/**
 * `events/poll` and `check_watch_firings` against a real schema: what a poll
 * returns, what it records on the writer, and when it refuses. Fixture data
 * is invented.
 */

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
/** How often a poll has asked whether it may receive: once to admit it, then on each recheck while it waits. */
let accessChecks: number;
let writes: number;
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
  db.prepare(
    `INSERT INTO subscriptions (id, integration_device_id, owner_id, workflow_id, client_request_id, request_fingerprint, status, created_at, updated_at)
     VALUES ('sub-anchor', 'device-1', 'owner-1', 'wf', 'req-1', 'fp-1', 'active', 0, 0)`,
  ).run();
  access = "receive";
  accessChecks = 0;
  writes = 0;
});

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.close()));
  db.close();
});

let firings = 0;
/** A firing of `watchId` in the log, as a watch writes one; returns its firing id. */
function fire(watchId: string, at = Date.now()): string {
  firings += 1;
  const firingId = `firing-${firings}`;
  db.prepare(
    `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at, delivery_route, routed_at)
     VALUES (?, 'sub-anchor', 1, 'wf', ?, 'delivered', ?, 'plugin', ?)`,
  ).run(firingId, firingId, at, at);
  db.prepare(
    `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
     VALUES ('grant-a', ?, ?, 'sub-anchor', ?, ?, ?, ?, ?)`,
  ).run(
    WATCH_FIRED_EVENT,
    `evt_${firingId}`,
    firingId,
    watchId,
    JSON.stringify({
      watchId,
      firingId,
      firedAt: new Date(at).toISOString(),
      condition: "A flight change email arrives",
      label: "Flight changes",
      matchCount: 1,
    }),
    at,
    at,
  );
  return firingId;
}

function deps(scope: EventStreamScope, overrides: Partial<EventPollDeps> = {}): EventPollDeps {
  return {
    db,
    writer: {
      recordMcpEventPoll: async (input) => {
        writes += 1;
        recordEventPoll(db, input);
      },
      revokeMcpEventTickets: async (input) => revokeEventTickets(db, input),
    },
    scope,
    access: () => {
      accessChecks += 1;
      return access;
    },
    keepsWatch: (watchId) => watchId !== "watch-of-someone-else" && watchId !== "watch-ended",
    timing: TIMING,
    ...overrides,
  };
}

function handler(scope: EventStreamScope, overrides: Partial<EventPollDeps> = {}) {
  const built = createMcpHandler(
    async () => {
      const server = new McpServer(
        { name: "omnesis-test", version: "1" },
        {
          capabilities: eventsCapabilities() as never,
          supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
        },
      );
      registerEventPollHandler(server, deps(scope, overrides));
      return server;
    },
    { legacy: "stateless", responseMode: "sse", maxSubscriptions: 0 } as never,
  );
  handlers.push(built);
  return built;
}

interface PollResult {
  events: Array<{ eventId: string; name: string; data: { firingId: string }; cursor: string }>;
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
}

/**
 * One `events/poll` request. A `modern` client sends the per-request
 * envelope; a `legacy` one does not.
 */
function request(
  built: ReturnType<typeof handler>,
  params: Record<string, unknown>,
  headers: Record<string, string>,
  era: "modern" | "legacy" = "modern",
): Promise<Response> {
  const named = { name: WATCH_FIRED_EVENT, ...params };
  return built.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "events/poll",
        params: era === "modern" ? { ...named, _meta: MODERN_META } : named,
      }),
    }),
    {},
  );
}

/** The headers a 2026-07-28 request carries, less `Mcp-Name`. */
const MODERN_HEADERS = {
  "mcp-protocol-version": "2026-07-28",
  "mcp-method": "events/poll",
};

/** One `events/poll` request; its result or its error. */
async function poll(
  built: ReturnType<typeof handler>,
  params: Record<string, unknown>,
  era: "modern" | "legacy" = "modern",
): Promise<{ result?: PollResult; error?: { code: number; message: string } }> {
  const headers =
    era === "modern"
      ? { ...MODERN_HEADERS, "mcp-name": String(params["name"] ?? WATCH_FIRED_EVENT) }
      : { "mcp-protocol-version": "2025-11-25" };
  const response = await request(built, params, headers, era);
  const text = await response.text();
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const message = JSON.parse(line.slice(5)) as {
      id?: number;
      result?: PollResult;
      error?: { code: number; message: string };
    };
    if (message.id === 9) return message;
  }
  throw new Error(`no response in ${text}`);
}

const sinkScope: EventStreamScope = { grantId: "grant-a", agent: null, ticket: null };
const ticketScope: EventStreamScope = {
  grantId: "grant-a",
  agent: null,
  ticket: { id: "ticket-1", watchId: "watch-1" },
};

/** Resolves once a poll started after `before` checks has rechecked access, so it is waiting. */
async function waiting(before: number): Promise<void> {
  await vi.waitFor(() => expect(accessChecks).toBeGreaterThan(before + 1), { timeout: 2_000 });
}

function polls() {
  return db.prepare("SELECT ticket_id, watch_id, last_polled_at FROM mcp_event_polls").all();
}

function deliveredAt(firingId: string): number | null {
  return (
    db.prepare("SELECT delivered_at FROM subscription_firings WHERE id = ?").get(firingId) as {
      delivered_at: number | null;
    }
  ).delivered_at;
}

describe("events/poll", () => {
  it("without a cursor answers with nothing and the head, then returns what fired after it", async () => {
    fire("watch-1");
    const built = handler(sinkScope);
    const first = (await poll(built, {})).result!;
    expect(first.events).toEqual([]);
    expect(decodeCursor(first.cursor)?.sequence).toBe(1);
    const one = fire("watch-1");
    const two = fire("watch-2");
    const second = (await poll(built, { cursor: first.cursor })).result!;
    expect(second.events.map((event) => event.data.firingId)).toEqual([one, two]);
    expect(second.events[0]).toMatchObject({ eventId: `evt_${one}`, name: WATCH_FIRED_EVENT });
    expect(decodeCursor(second.events[1]!.cursor)?.sequence).toBe(3);
    expect(decodeCursor(second.cursor)?.sequence).toBe(3);
    expect(second.hasMore).toBe(false);
    const third = (await poll(built, { cursor: second.cursor })).result!;
    expect(third.events).toEqual([]);
  });

  it("refuses a 2026-07-28 poll with no Mcp-Name header, recording nothing", async () => {
    const response = await request(handler(sinkScope), {}, MODERN_HEADERS);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ id: 9, error: { code: -32020 } });
    expect(writes).toBe(0);
  });

  it("answers a client with no per-request envelope, which sends no Mcp-Name header", async () => {
    const built = handler(sinkScope);
    const first = (await poll(built, {}, "legacy")).result!;
    const firingId = fire("watch-1");
    const second = (await poll(built, { cursor: first.cursor }, "legacy")).result!;
    expect(second.events.map((event) => event.data.firingId)).toEqual([firingId]);
  });

  it("skips firings older than maxAgeMs from a cursor, and says the answer was truncated", async () => {
    fire("watch-1", Date.now() - 10 * 60_000);
    const recent = fire("watch-1");
    const result = (
      await poll(handler(sinkScope), {
        cursor: encodeCursor({ sequence: 0, issuedAt: Date.now() }),
        maxAgeMs: 60_000,
      })
    ).result!;
    expect(result.events.map((event) => event.data.firingId)).toEqual([recent]);
    expect(result.truncated).toBe(true);
  });

  it("pages with limit and says when more are waiting", async () => {
    const start = (await poll(handler(sinkScope), {})).result!.cursor;
    const ids = [fire("watch-1"), fire("watch-1"), fire("watch-1")];
    const built = handler(sinkScope);
    const page = (await poll(built, { cursor: start, limit: 2 })).result!;
    expect(page.events.map((event) => event.data.firingId)).toEqual(ids.slice(0, 2));
    expect(page.hasMore).toBe(true);
    const rest = (await poll(built, { cursor: page.cursor, limit: 2 })).result!;
    expect(rest.events.map((event) => event.data.firingId)).toEqual(ids.slice(2));
    expect(rest.hasMore).toBe(false);
  });

  it("records the poll and delivers what it returned, and writes nothing more for a quiet poll soon after", async () => {
    const built = handler(ticketScope);
    const start = (await poll(built, {})).result!.cursor;
    expect(writes).toBe(1);
    expect(polls()).toEqual([
      { ticket_id: "ticket-1", watch_id: "watch-1", last_polled_at: expect.any(Number) },
    ]);
    const firingId = fire("watch-1");
    const result = (await poll(built, { cursor: start })).result!;
    expect(result.events).toHaveLength(1);
    expect(writes).toBe(2);
    expect(deliveredAt(firingId)).not.toBeNull();
    await poll(built, { cursor: result.cursor });
    expect(writes).toBe(2);
  });

  it("records a sign-in poll narrowed to one watch as a poll of that watch only", async () => {
    await poll(handler(sinkScope), { arguments: { watchId: "watch-2" } });
    expect(polls()).toEqual([
      { ticket_id: null, watch_id: "watch-2", last_polled_at: expect.any(Number) },
    ]);
  });

  it("writes nothing for firings replayed from an old cursor that were already delivered", async () => {
    const built = handler(sinkScope);
    const start = (await poll(built, {})).result!.cursor;
    fire("watch-1");
    await poll(built, { cursor: start });
    expect(writes).toBe(2);
    const replayed = (await poll(built, { cursor: start })).result!;
    expect(replayed.events).toHaveLength(1);
    expect(writes).toBe(2);
  });

  it("records a quiet poll again once its recorded time is five minutes old", async () => {
    let clock = 1_800_000_000_000;
    const built = handler(sinkScope, { now: () => clock });
    await poll(built, {});
    clock += 4 * 60_000;
    await poll(built, {});
    expect(writes).toBe(1);
    clock += 60_000;
    await poll(built, {});
    expect(writes).toBe(2);
  });

  it("waits with waitMs and answers as soon as a firing arrives", async () => {
    const built = handler(sinkScope);
    const start = (await poll(built, {})).result!.cursor;
    const before = accessChecks;
    // Longer than the test's own timeout: only an early answer passes.
    const pending = poll(built, { cursor: start, waitMs: 60_000 });
    await waiting(before);
    const firingId = fire("watch-1");
    const result = (await pending).result!;
    expect(result.events.map((event) => event.data.firingId)).toEqual([firingId]);
  });

  it("answers with nothing once the wait ends", async () => {
    const built = handler(sinkScope);
    const start = (await poll(built, {})).result!.cursor;
    const result = (await poll(built, { cursor: start, waitMs: 60 })).result!;
    expect(result.events).toEqual([]);
  });

  it("gives a ticket only its own watch's firings and refuses another watch", async () => {
    const built = handler(ticketScope);
    const start = (await poll(built, {})).result!.cursor;
    fire("watch-2");
    const own = fire("watch-1");
    const result = (await poll(built, { cursor: start })).result!;
    expect(result.events.map((event) => event.data.firingId)).toEqual([own]);
    const other = await poll(built, { arguments: { watchId: "watch-2" } });
    expect(other.error).toMatchObject({ code: EVENTS_ERROR.forbidden });
  });

  it("refuses a watch the keeper does not keep, a bad cursor and a keeper that may not receive", async () => {
    const built = handler(sinkScope);
    expect(
      (await poll(built, { arguments: { watchId: "watch-of-someone-else" } })).error,
    ).toMatchObject({ code: EVENTS_ERROR.notFound });
    expect((await poll(built, { cursor: "c9_nope" })).error).toMatchObject({
      code: EVENTS_ERROR.invalidParams,
    });
    access = "held";
    expect((await poll(built, {})).error).toMatchObject({ code: EVENTS_ERROR.forbidden });
    expect(writes).toBe(0);
  });

  it("answers not found to a ticket whose watch has ended, and revokes its tickets", async () => {
    const issued = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      agent: null,
      now: Date.now(),
    });
    access = "ended";
    const refused = await poll(
      handler({
        grantId: "grant-a",
        agent: null,
        ticket: { id: issued.ticketId, watchId: "watch-1" },
      }),
      {},
    );
    expect(refused.error).toMatchObject({ code: EVENTS_ERROR.notFound });
    expect(db.prepare("SELECT revoked_reason FROM mcp_event_tickets").all()).toEqual([
      { revoked_reason: "watch_ended" },
    ]);
  });

  it("ends a waiting poll for a ticket whose watch ends meanwhile, and revokes its tickets", async () => {
    issueEventTicket(db, { grantId: "grant-a", watchId: "watch-1", agent: null, now: Date.now() });
    const built = handler(ticketScope);
    const start = (await poll(built, {})).result!.cursor;
    const before = accessChecks;
    const pending = poll(built, { cursor: start, waitMs: 5_000 });
    await waiting(before);
    access = "ended";
    expect((await pending).error).toMatchObject({ code: EVENTS_ERROR.notFound });
    expect(db.prepare("SELECT revoked_reason FROM mcp_event_tickets").all()).toEqual([
      { revoked_reason: "watch_ended" },
    ]);
  });

  it("starts a cursor past the log's head at the head", async () => {
    fire("watch-1");
    const ahead = encodeCursor({ sequence: 50, issuedAt: Date.now() });
    const built = handler(sinkScope);
    const result = (await poll(built, { cursor: ahead })).result!;
    expect(decodeCursor(result.cursor)?.sequence).toBe(1);
    const next = fire("watch-1");
    const after = (await poll(built, { cursor: result.cursor })).result!;
    expect(after.events.map((event) => event.data.firingId)).toEqual([next]);
  });

  it("ends a waiting poll when the gateway shuts down", async () => {
    const shutdown = new AbortController();
    const built = handler(sinkScope, { shutdown: shutdown.signal });
    const start = (await poll(built, {})).result!.cursor;
    const before = accessChecks;
    const pending = poll(built, { cursor: start, waitMs: 30_000 });
    await waiting(before);
    shutdown.abort();
    expect((await pending).result!.events).toEqual([]);
  });
});

describe("checkKeeperFirings", () => {
  it("lists the keeper's unhandled firings and records the check, delivering only new ones", async () => {
    const one = fire("watch-1");
    const two = fire("watch-2");
    const first = await checkKeeperFirings(deps(sinkScope));
    expect(first.more).toBe(false);
    expect(first.firings).toEqual([
      expect.objectContaining({
        watchId: "watch-1",
        firingId: one,
        condition: "A flight change email arrives",
        label: "Flight changes",
        matchCount: 1,
        seenBefore: false,
      }),
      expect.objectContaining({ watchId: "watch-2", firingId: two, seenBefore: false }),
    ]);
    expect(deliveredAt(one)).not.toBeNull();
    expect(polls()).toHaveLength(1);
    const again = await checkKeeperFirings(deps(sinkScope));
    expect(again.firings.map((firing) => firing.seenBefore)).toEqual([true, true]);
    expect(writes).toBe(1);
  });

  it("narrows to one watch", async () => {
    fire("watch-1");
    const two = fire("watch-2");
    const result = await checkKeeperFirings(deps(sinkScope), { watchId: "watch-2" });
    expect(result.firings.map((firing) => firing.firingId)).toEqual([two]);
  });

  it("leaves out handled, withdrawn, ended-watch, other-keeper and week-old firings", async () => {
    const handled = fire("watch-1");
    db.prepare("UPDATE subscription_firings SET handled_at = 1 WHERE id = ?").run(handled);
    const blocked = fire("watch-1");
    db.prepare("UPDATE subscription_firings SET status = 'blocked' WHERE id = ?").run(blocked);
    fire("watch-ended");
    fire("watch-1", Date.now() - PENDING_FIRINGS_WINDOW_MS - 60_000);
    db.prepare(
      `INSERT INTO subscriptions (id, integration_device_id, owner_id, workflow_id, client_request_id, request_fingerprint, status, created_at, updated_at, host_issuer, host_person, host_agent)
       VALUES ('sub-agent', 'device-1', 'owner-1', 'wf', 'req-2', 'fp-2', 'active', 0, 0, 'https://host.example.com', 'person:maya', 'instance:planner')`,
    ).run();
    const agents = fire("watch-1");
    db.prepare("UPDATE mcp_events SET subscription_id = 'sub-agent' WHERE firing_id = ?").run(
      agents,
    );
    const kept = fire("watch-1");
    const result = await checkKeeperFirings(deps(sinkScope));
    expect(result.firings.map((firing) => firing.firingId)).toEqual([kept]);
  });

  it("refuses when the keeper may not receive, and records nothing", async () => {
    fire("watch-1");
    access = "held";
    await expect(checkKeeperFirings(deps(sinkScope))).rejects.toBeInstanceOf(
      KeeperFiringsUnavailable,
    );
    expect(writes).toBe(0);
  });
});
