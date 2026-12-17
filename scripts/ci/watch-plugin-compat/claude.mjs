// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const resource = "https://gateway.example.org/mcp";
const watchId = "watch-fixture";
const grantId = "grant-a";
const request = { requestId: "request-0001", condition: "A fictional bulletin arrives." };

// The 0.9 plugin received content blocks. The combined plugin must also
// understand Claude Code's serialized structured result on current hosts.
async function createTicket({ db, store, protocol, tools, hook, combined }) {
  const handlers = new Map();
  let compiling = true;
  tools.registerWatchMcpTools(
    { registerTool: (name, _config, handler) => handlers.set(name, handler) },
    {
      // The gateway recognises the plugin's requests and answers them as the
      // plugin's; this stands in for that request.
      plugin: true,
      create: async ({ requestId, condition }) => {
        assert.deepEqual({ requestId, condition }, request);
        if (compiling) return { status: "compiling", requestId, watchId };
        return {
          status: "ready",
          watch: {
            watchId,
            condition,
            label: "Bulletins",
            purpose: null,
            status: "active",
            createdAt: new Date(0).toISOString(),
            lastFiredAt: null,
            firingCount: 0,
            route: { kind: "none" },
            deliverTo: null,
            thread: null,
            instructions: null,
            prefer: null,
            instructionsChange: null,
          },
        };
      },
      issueTicket: async (id) => {
        const issued = store.issueEventTicket(db, {
          grantId,
          watchId: id,
          agent: null,
          now: Date.now(),
        });
        return {
          watchId: id,
          ticket: issued.token,
          cursor: protocol.encodeCursor({ sequence: issued.head, issuedAt: Date.now() }),
          resource,
        };
      },
    },
  );
  const create = async () => {
    const result = await handlers.get("create_watch")(request);
    assert.ok(!result.isError);
    const id = hook.watchIdFromCreateResult(result.content);
    if (combined)
      assert.equal(hook.watchIdFromCreateResult(JSON.stringify(result.structuredContent)), id);
    return id;
  };
  const early = await create();
  // 0.9 gateways returned only a request id during compilation. Their clients
  // retry the same request once compiling finishes. Keep that path working.
  if (!combined || early !== null) assert.equal(early, watchId);
  compiling = false;
  assert.equal(await create(), watchId);
  const ticket = hook.ticketFromResult(
    await handlers.get("get_watch_ticket")({ watchId }),
    watchId,
  );
  assert.equal(ticket?.resource, resource);
  return ticket;
}

export async function claude(gateway, plugin) {
  const mcp = join(gateway, "packages/gateway/src/mcp");
  const combined = existsSync(join(plugin, "plugins/omnesis-claude/hooks/watch-delivery.ts"));
  const root = join(plugin, "plugins", combined ? "omnesis-claude" : "omnesis-watches");
  const hook = await import(join(root, "hooks/watch-delivery.ts"));
  const { readStreamOnce } = await import(join(root, "helper/omnesis-events.mjs"));
  const tools = await import(join(mcp, "watch-tools.ts"));
  const protocol = await import(join(mcp, "events/protocol.ts"));
  const store = await import(join(mcp, "events/stream-store.ts"));
  const { eventsCapabilities } = await import(join(mcp, "events/server.ts"));
  const { registerEventStreamHandler } = await import(join(mcp, "events/stream.ts"));
  const { runSchemaSetup } = await import(join(mcp, "../data/schema.ts"));
  const require = createRequire(join(mcp, "watch-tools.ts"));
  const { createMcpHandler, McpServer } = require("@modelcontextprotocol/server");
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  try {
    runSchemaSetup(db);
    db.exec(`
 INSERT INTO access_principals (id,name,kind,created_at,updated_at) VALUES ('principal-a','fixture','interactive',0,0);
 INSERT INTO access_grants (id,principal_id,name,created_at,updated_at) VALUES ('grant-a','principal-a','Fixture',0,0);
 PRAGMA foreign_keys = OFF;
 `);
    const ticket = await createTicket({ db, store, protocol, tools, hook, combined });
    let state = hook.withTicket(hook.emptyDelivery(Date.now()), ticket, Date.now()).state;
    db.prepare(
      `INSERT INTO subscription_firings (id,subscription_id,revision,workflow_id,index_event_key,status,fired_at,delivery_route,routed_at)
 VALUES ('firing-1','sub-anchor',1,'wf','key','delivered',?,'plugin',?)`,
    ).run(Date.now(), Date.now());
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id,event_name,event_id,subscription_id,firing_id,watch_id,data_json,occurred_at,created_at)
 VALUES (?,?, 'evt_1','sub-anchor','firing-1',?,?,?,?)`,
    ).run(
      grantId,
      protocol.WATCH_FIRED_EVENT,
      watchId,
      JSON.stringify({ watchId, firingId: "firing-1", condition: request.condition }),
      Date.now(),
      Date.now(),
    );
    const [stream] = hook.helperConfig(state, resource).streams;
    // Simulate losing the local cursor before the first reconnect.
    for (let attempt = 0; attempt < 2; attempt++) {
      const stop = new AbortController();
      const lines = [];
      let handler;
      try {
        await readStreamOnce({
          url: resource,
          stream: { ...stream },
          now: Date.now,
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
          emit(line) {
            lines.push(line);
            if (line.type === "event") stop.abort();
          },
          async fetchImpl(url, init) {
            const req = new Request(url, init);
            assert.equal(req.url, resource);
            const bound = store.findEventTicket(db, req.headers.get("authorization").slice(7));
            assert.equal(bound?.watchId, watchId);
            assert.equal(bound.revoked, false);
            handler = createMcpHandler(
              async () => {
                const server = new McpServer(
                  { name: "fixture", version: "1" },
                  { capabilities: eventsCapabilities(), supportedProtocolVersions: ["2026-07-28"] },
                );
                registerEventStreamHandler(server, {
                  db,
                  scope: {
                    grantId: bound.grantId,
                    agent: bound.agent,
                    ticket: { id: bound.id, watchId: bound.watchId },
                  },
                  access: () => "receive",
                  keepsWatch: (id) => id === watchId,
                  writer: {
                    openMcpEventStream: async (input) => store.openEventStream(db, input),
                    closeMcpEventStream: async (input) => store.closeEventStream(db, input),
                    recordMcpStreamDeliveries: async (input) =>
                      store.recordStreamDeliveries(db, input),
                    revokeMcpEventTickets: async (input) => store.revokeEventTickets(db, input),
                  },
                });
                return server;
              },
              { legacy: "stateless", responseMode: "sse", maxSubscriptions: 0 },
            );
            return handler.fetch(req, {});
          },
        });
      } finally {
        await handler?.close();
      }
      assert.equal(lines.filter((line) => line.type === "event").length, 1, JSON.stringify(lines));
      for (const line of lines)
        state = hook.applyHelperLine(state, hook.parseHelperLine(JSON.stringify(line)), Date.now());
      assert.equal(state.pending.length, 1);
      assert.equal(state.pending[0].firingId, "firing-1");
      const prompt = hook.promptFor(state.pending);
      assert.match(prompt, /fictional bulletin/);
      assert.ok(!prompt.includes(ticket.ticket));
    }
  } finally {
    db.close();
  }
}
