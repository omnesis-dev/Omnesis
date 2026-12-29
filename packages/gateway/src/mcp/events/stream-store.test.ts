// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { createMcpEventStreamTables } from "../../data/migration-mcp-event-streams.js";
import { createMcpEventPollTable } from "../../data/migration-mcp-event-polls.js";
import {
  closeAllEventStreams,
  closeEventStream,
  eventPollerLastPolledAt,
  eventTicketById,
  eventTicketUnrevoked,
  findEventTicket,
  hashTicket,
  isTicketToken,
  issueEventTicket,
  liveTicketHolders,
  MAX_TICKETS_PER_WATCH,
  openEventStream,
  recordEventPoll,
  recordStreamDeliveries,
  revokeEventTickets,
} from "./stream-store.js";
import { MCP_EVENT_RETENTION_MS, pruneMcpEvents } from "./store.js";
import type { Db } from "../../data/types.js";

const NOW = 1_800_000_000_000;
const AGENT = { issuer: "https://host.example.com", person: "person:maya", agent: "instance:1" };

let db: Db;

function grant(id: string): void {
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES (?, 'events-agent', 'interactive', ?, ?)",
  ).run(`principal-${id}`, NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES (?, ?, 'Northstar', ?, ?)",
  ).run(id, `principal-${id}`, NOW, NOW);
}

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  grant("grant-a");
  grant("grant-b");
});

afterEach(() => db.close());

describe("the stream tables' migration", () => {
  it("is idempotent and waits for the access tables", () => {
    createMcpEventStreamTables(db);
    createMcpEventStreamTables(db);
    const bare = new Database(":memory:");
    createMcpEventStreamTables(bare);
    expect(
      bare.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'mcp_event_%'").all(),
    ).toEqual([]);
    bare.close();
  });
});

describe("delivery tickets", () => {
  it("stores only the ticket's hash and finds it by the bearer", () => {
    const issued = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      agent: AGENT,
      now: NOW,
    });
    expect(isTicketToken(issued.token)).toBe(true);
    const stored = db.prepare("SELECT * FROM mcp_event_tickets").all() as Array<
      Record<string, unknown>
    >;
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(issued.token);
    expect(stored[0]!["token_hash"]).toBe(hashTicket(issued.token));
    expect(findEventTicket(db, issued.token)).toEqual({
      id: issued.ticketId,
      grantId: "grant-a",
      principalId: "principal-grant-a",
      watchId: "watch-1",
      agent: AGENT,
      revoked: false,
    });
  });

  it("finds a ticket by its id, and nothing for an id it does not store", () => {
    const issued = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      agent: AGENT,
      now: NOW,
    });
    expect(eventTicketById(db, issued.ticketId)).toEqual(findEventTicket(db, issued.token));
    expect(eventTicketById(db, "mcptk_missing")).toBeNull();
  });

  it("lists each watch holding a live ticket once, with its keeper", () => {
    issueEventTicket(db, { grantId: "grant-a", watchId: "watch-1", agent: AGENT, now: NOW });
    issueEventTicket(db, { grantId: "grant-a", watchId: "watch-1", agent: AGENT, now: NOW + 1 });
    issueEventTicket(db, { grantId: "grant-b", watchId: "watch-2", agent: null, now: NOW });
    issueEventTicket(db, { grantId: "grant-b", watchId: "watch-3", agent: null, now: NOW });
    revokeEventTickets(db, {
      scope: { kind: "watch", watchId: "watch-3" },
      reason: "watch_removed",
      now: NOW,
    });
    expect(liveTicketHolders(db).sort((x, y) => x.watchId.localeCompare(y.watchId))).toEqual([
      { watchId: "watch-1", grantId: "grant-a", agent: AGENT },
      { watchId: "watch-2", grantId: "grant-b", agent: null },
    ]);
  });

  it("finds nothing for a token nobody issued or one of the wrong shape", () => {
    issueEventTicket(db, { grantId: "grant-a", watchId: "watch-1", agent: null, now: NOW });
    expect(findEventTicket(db, `omtk_${"A".repeat(43)}`)).toBeNull();
    expect(findEventTicket(db, "Bearer something")).toBeNull();
    expect(isTicketToken("omtk_short")).toBe(false);
  });

  it("starts the first stream at the log's head when it was issued", () => {
    // The event's firing and record are beside the point here.
    db.pragma("foreign_keys = OFF");
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
       VALUES ('grant-a', 'omnesis.watch.fired', 'evt_1', 's', 'f', 'watch-1', '{}', ?, ?)`,
    ).run(NOW, NOW);
    const issued = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      agent: null,
      now: NOW,
    });
    expect(issued.head).toBe(1);
  });

  it("keeps at most four live tickets per watch, revoking the oldest", () => {
    const tokens: string[] = [];
    for (let index = 0; index < MAX_TICKETS_PER_WATCH + 2; index += 1) {
      tokens.push(
        issueEventTicket(db, {
          grantId: "grant-a",
          watchId: "watch-1",
          agent: null,
          now: NOW + index,
        }).token,
      );
    }
    const live = tokens.map((token) => !findEventTicket(db, token)!.revoked);
    expect(live).toEqual([false, false, true, true, true, true]);
    const reasons = db
      .prepare("SELECT revoked_reason FROM mcp_event_tickets WHERE revoked_at IS NOT NULL")
      .all();
    expect(reasons).toEqual([{ revoked_reason: "rotated" }, { revoked_reason: "rotated" }]);
    // Another watch's tickets are not counted against this one.
    const other = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-2",
      agent: null,
      now: NOW,
    });
    expect(findEventTicket(db, other.token)!.revoked).toBe(false);
  });

  it("revokes by watch, by connection and all at once", () => {
    const one = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      agent: null,
      now: NOW,
    });
    const two = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-2",
      agent: null,
      now: NOW,
    });
    const three = issueEventTicket(db, {
      grantId: "grant-b",
      watchId: "watch-3",
      agent: null,
      now: NOW,
    });
    expect(
      revokeEventTickets(db, {
        scope: { kind: "watch", watchId: "watch-1" },
        reason: "watch_removed",
        now: NOW,
      }),
    ).toBe(1);
    expect(eventTicketUnrevoked(db, one.ticketId)).toBe(false);
    expect(eventTicketUnrevoked(db, two.ticketId)).toBe(true);
    expect(
      revokeEventTickets(db, {
        scope: { kind: "connection", grantId: "grant-a" },
        reason: "connection_gone",
        now: NOW,
      }),
    ).toBe(1);
    expect(eventTicketUnrevoked(db, two.ticketId)).toBe(false);
    expect(eventTicketUnrevoked(db, three.ticketId)).toBe(true);
    expect(
      revokeEventTickets(db, { scope: { kind: "all" }, reason: "watches_off", now: NOW }),
    ).toBe(1);
    expect(eventTicketUnrevoked(db, three.ticketId)).toBe(false);
  });
});

describe("push stream records", () => {
  it("records a stream open until it is closed, and closes every one at start", () => {
    const open = (id: string) =>
      openEventStream(db, {
        id,
        grantId: "grant-a",
        ticketId: null,
        watchId: null,
        agent: null,
        now: NOW,
      });
    open("st-1");
    open("st-2");
    closeEventStream(db, { id: "st-1", now: NOW + 5 });
    closeEventStream(db, { id: "st-1", now: NOW + 9 });
    expect(db.prepare("SELECT closed_at FROM mcp_event_streams WHERE id = 'st-1'").get()).toEqual({
      closed_at: NOW + 5,
    });
    expect(closeAllEventStreams(db, NOW + 10)).toBe(1);
    expect(
      db.prepare("SELECT COUNT(*) AS open FROM mcp_event_streams WHERE closed_at IS NULL").get(),
    ).toEqual({ open: 0 });
  });

  it("records each firing a stream wrote out as delivered, once", () => {
    db.pragma("foreign_keys = OFF");
    db.prepare(
      `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at)
       VALUES ('firing-1', 'sub-1', 1, 'wf', 'key-1', 'delivered', ?)`,
    ).run(NOW);
    recordStreamDeliveries(db, { firingIds: ["firing-1"], now: NOW + 1 });
    recordStreamDeliveries(db, { firingIds: ["firing-1"], now: NOW + 2 });
    expect(
      db.prepare("SELECT delivered_at FROM subscription_firings WHERE id = 'firing-1'").get(),
    ).toEqual({ delivered_at: NOW + 1 });
  });

  it("prunes closed streams and revoked tickets after a week", () => {
    openEventStream(db, {
      id: "st-old",
      grantId: "grant-a",
      ticketId: null,
      watchId: null,
      agent: null,
      now: NOW,
    });
    closeEventStream(db, { id: "st-old", now: NOW });
    openEventStream(db, {
      id: "st-open",
      grantId: "grant-a",
      ticketId: null,
      watchId: null,
      agent: null,
      now: NOW,
    });
    issueEventTicket(db, { grantId: "grant-a", watchId: "watch-1", agent: null, now: NOW });
    const live = issueEventTicket(db, {
      grantId: "grant-a",
      watchId: "watch-2",
      agent: null,
      now: NOW,
    });
    revokeEventTickets(db, {
      scope: { kind: "watch", watchId: "watch-1" },
      reason: "watch_removed",
      now: NOW,
    });
    pruneMcpEvents(db, { now: NOW + 8 * 24 * 60 * 60_000, limit: 100 });
    expect(db.prepare("SELECT id FROM mcp_event_streams").all()).toEqual([{ id: "st-open" }]);
    expect(db.prepare("SELECT id FROM mcp_event_tickets").all()).toEqual([{ id: live.ticketId }]);
  });
});

describe("recording polls", () => {
  const poller = { grantId: "grant-a", agent: AGENT, ticket: null };

  it("keeps one row per keeper whose time only moves forward, and delivers the firings a poll returned", () => {
    db.pragma("foreign_keys = OFF");
    db.prepare(
      `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at, delivery_route, routed_at)
       VALUES ('firing-1', 'sub-1', 1, 'wf', 'k1', 'delivered', ?, 'plugin', ?)`,
    ).run(NOW, NOW);
    expect(eventPollerLastPolledAt(db, poller)).toBeNull();
    recordEventPoll(db, { poller, firingIds: ["firing-1"], now: NOW });
    recordEventPoll(db, { poller, firingIds: [], now: NOW - 60_000 });
    expect(eventPollerLastPolledAt(db, poller)).toBe(NOW);
    expect(eventPollerLastPolledAt(db, { ...poller, agent: null })).toBeNull();
    expect(
      eventPollerLastPolledAt(db, { ...poller, ticket: { id: "ticket-1", watchId: "watch-1" } }),
    ).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_event_polls").get()).toEqual({ n: 1 });
    expect(
      db.prepare("SELECT delivered_at FROM subscription_firings WHERE id = 'firing-1'").get(),
    ).toEqual({ delivered_at: NOW });
  });

  it("keeps only the latest poll of a keeper long gone, while its connection stands", () => {
    recordEventPoll(db, { poller, firingIds: [], now: NOW - 1 });
    recordEventPoll(db, { poller: { ...poller, watchId: "watch-1" }, firingIds: [], now: NOW });
    pruneMcpEvents(db, { now: NOW + 2 * MCP_EVENT_RETENTION_MS, limit: 100 });
    expect(db.prepare("SELECT watch_id FROM mcp_event_polls").all()).toEqual([
      { watch_id: "watch-1" },
    ]);
  });

  it("forgets a revoked connection's polls after the log's retention, and goes with its connection", () => {
    db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-a'").run(NOW);
    recordEventPoll(db, { poller, firingIds: [], now: NOW });
    recordEventPoll(db, {
      poller: { grantId: "grant-b", agent: null, ticket: null },
      firingIds: [],
      now: NOW + MCP_EVENT_RETENTION_MS,
    });
    pruneMcpEvents(db, { now: NOW + MCP_EVENT_RETENTION_MS + 1, limit: 100 });
    expect(db.prepare("SELECT access_grant_id FROM mcp_event_polls").all()).toEqual([
      { access_grant_id: "grant-b" },
    ]);
    db.pragma("foreign_keys = ON");
    db.prepare("DELETE FROM access_grants WHERE id = 'grant-b'").run();
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_event_polls").get()).toEqual({ n: 0 });
  });

  it("creates its table idempotently, once the access tables exist", () => {
    createMcpEventPollTable(db);
    createMcpEventPollTable(db);
    const bare = new Database(":memory:");
    createMcpEventPollTable(bare);
    expect(
      bare.prepare("SELECT name FROM sqlite_master WHERE name = 'mcp_event_polls'").all(),
    ).toEqual([]);
    bare.close();
  });
});
