// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a connection watch's firings go when its keeper polls for them,
 * against a real schema: a recent poll is a route, ranked below the owner's
 * hook and a ticket's open stream and above a ticket whose stream is closed.
 * Fixture data is invented.
 */

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import { setConnectionHook } from "../mcp/events/connection-hook.js";
import {
  openEventStream,
  recordEventPoll,
  revokeEventTickets,
} from "../mcp/events/stream-store.js";
import { POLL_ROUTE_WINDOW_MS } from "./store-firing-delivery.js";
import { connectionWatchRoute, describeWatchRoute } from "./watch-route.js";
import type { HostWatchAgent } from "./host-watch-agent.js";
import type { Db } from "../data/types.js";

const NOW = 1_800_000_000_000;
const SIGNING = `whsec_${Buffer.alloc(32, 3).toString("base64")}`;
const AGENT: HostWatchAgent = {
  issuer: "https://host.example.com",
  person: "person:maya",
  agent: "instance:planner",
};

let db: Db;

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('principal-a', 'Muse fixture', 'interactive', ?, ?)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES ('grant-a', 'principal-a', 'Fixture agent', ?, ?)",
  ).run(NOW, NOW);
  db.pragma("foreign_keys = OFF");
});

afterEach(() => db.close());

function route(watchId = "watch-1", agent: HostWatchAgent | null = null, now = NOW) {
  return connectionWatchRoute(db, { grantId: "grant-a", watchId, agent, now });
}

function poll(at: number, agent: HostWatchAgent | null = null): void {
  recordEventPoll(db, {
    poller: { grantId: "grant-a", agent, ticket: null },
    firingIds: [],
    now: at,
  });
}

function ticket(id: string, watchId = "watch-1"): void {
  db.prepare(
    `INSERT INTO mcp_event_tickets (id, token_hash, access_grant_id, watch_id, created_at)
     VALUES (?, ?, 'grant-a', ?, ?)`,
  ).run(id, `hash-${id}`, watchId, NOW);
}

describe("a keeper that polls", () => {
  it("is the route for its watches while it polled within a day, and nothing after", () => {
    expect(route()).toEqual({ kind: "none" });
    poll(NOW - 60_000);
    expect(route()).toEqual({ kind: "poll" });
    expect(route("watch-2")).toEqual({ kind: "poll" });
    expect(route("watch-1", null, NOW - 60_000 + POLL_ROUTE_WINDOW_MS + 1)).toEqual({
      kind: "none",
    });
  });

  it("is a route only for its own keeper's watches", () => {
    poll(NOW, AGENT);
    expect(route("watch-1", AGENT)).toEqual({ kind: "poll" });
    expect(route("watch-1", null)).toEqual({ kind: "none" });
  });

  it("is a route only for the one watch a narrowed poll asked about", () => {
    recordEventPoll(db, {
      poller: { grantId: "grant-a", agent: null, ticket: null, watchId: "watch-2" },
      firingIds: [],
      now: NOW,
    });
    expect(route("watch-2")).toEqual({ kind: "poll" });
    expect(route("watch-1")).toEqual({ kind: "none" });
  });

  it("ranks below the connection's own hook, which the owner chose", () => {
    poll(NOW);
    setConnectionHook(db, {
      grantId: "grant-a",
      url: "http://agents.internal.example/omnesis",
      secret: SIGNING,
      rotate: false,
      actorTokenId: "portal-token",
      now: NOW,
    });
    expect(route().kind).toBe("hook");
  });

  it("ranks below a ticket's open stream and above a ticket whose stream is closed", () => {
    ticket("ticket-1");
    expect(route()).toEqual({ kind: "stream", open: false });
    poll(NOW);
    expect(route()).toEqual({ kind: "poll" });
    openEventStream(db, {
      id: "stream-1",
      grantId: "grant-a",
      ticketId: "ticket-1",
      watchId: "watch-1",
      agent: null,
      now: NOW,
    });
    expect(route()).toEqual({ kind: "stream", open: true });
  });

  it("counts a ticket's poll for its own watch only, and only while the ticket is live", () => {
    ticket("ticket-1");
    recordEventPoll(db, {
      poller: { grantId: "grant-a", agent: null, ticket: { id: "ticket-1", watchId: "watch-1" } },
      firingIds: [],
      now: NOW,
    });
    expect(route("watch-1")).toEqual({ kind: "poll" });
    expect(route("watch-2")).toEqual({ kind: "none" });
    revokeEventTickets(db, {
      scope: { kind: "watch", watchId: "watch-1" },
      reason: "watch_removed",
      now: NOW,
    });
    expect(route("watch-1")).toEqual({ kind: "none" });
  });

  it("is described as waiting for the app's next check", () => {
    expect(describeWatchRoute({ kind: "poll" })).toContain("next check");
  });
});
