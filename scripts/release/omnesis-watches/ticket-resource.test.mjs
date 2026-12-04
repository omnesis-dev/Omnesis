// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  emptyDelivery,
  helperConfig,
  parseSessionDelivery,
  ticketFromResult,
  withTicket,
} from "../../../plugins/omnesis-watches/hooks/watch-delivery.ts";
import { holdStream, main } from "../../../plugins/omnesis-watches/helper/omnesis-events.mjs";

const TICKET = "fixture-receive-only-ticket";
const servers = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

async function peer(reply = () => ({ status: 401 })) {
  const received = [];
  const server = createServer((request, response) => {
    received.push({ url: request.url, authorization: request.headers.authorization });
    const { status, headers } = reply();
    response.writeHead(status, headers);
    response.end();
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, received };
}

async function replay(state, url) {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  input.end(JSON.stringify(helperConfig(state, url)));
  await main({ input, output });
}

describe("watch delivery ticket resource custody", () => {
  it("never sends an A ticket to B after a persisted session changes its MCP URL", async () => {
    const a = await peer();
    const b = await peer();
    const ticket = ticketFromResult(
      {
        structuredContent: {
          watchId: "watch-fixture",
          ticket: TICKET,
          cursor: "c1_0",
          resource: a.url,
        },
      },
      "watch-fixture",
    );
    const saved = withTicket(emptyDelivery(1), ticket, 1).state;
    await replay(JSON.parse(JSON.stringify(saved)), b.url);
    expect(b.received).toEqual([]);
    expect(a.received).toEqual([]);
  });

  it.each(["/other/mcp", "/mcp?tenant=other"])(
    "does not replay across resource %s",
    async (path) => {
      const a = await peer();
      const ticket = ticketFromResult(
        {
          structuredContent: {
            watchId: "watch-fixture",
            ticket: TICKET,
            cursor: "c1_0",
            resource: a.url,
          },
        },
        "watch-fixture",
      );
      const saved = withTicket(emptyDelivery(1), ticket, 1).state;
      await replay(saved, new URL(path, a.url).href);
      expect(a.received).toEqual([]);
    },
  );

  it("resumes only at the issuing resource after persistence", async () => {
    const a = await peer();
    const ticket = ticketFromResult(
      {
        structuredContent: {
          watchId: "watch-fixture",
          ticket: TICKET,
          cursor: "c1_0",
          resource: a.url,
        },
      },
      "watch-fixture",
    );
    const saved = withTicket(emptyDelivery(1), ticket, 1).state;
    await replay(parseSessionDelivery(JSON.parse(JSON.stringify(saved)), 2), a.url);
    expect(a.received).toEqual([{ url: "/mcp", authorization: `Bearer ${TICKET}` }]);
  });

  it("never follows an issuing resource redirect to a second receiver", async () => {
    const b = await peer();
    const a = await peer(() => ({ status: 307, headers: { Location: b.url } }));
    const abort = new AbortController();
    await holdStream({
      url: a.url,
      stream: {
        watchId: "watch-fixture",
        ticket: TICKET,
        cursor: null,
        resource: a.url,
      },
      emit() {},
      signal: abort.signal,
      sleep: () => {
        abort.abort();
        return Promise.resolve();
      },
    });
    expect(a.received).toHaveLength(1);
    expect(b.received).toEqual([]);
  });

  it("also rejects mismatched resources at the standalone helper entry", async () => {
    const a = await peer();
    const b = await peer();
    const input = new PassThrough();
    const output = new PassThrough();
    const messages = [];
    output.on("data", (data) => messages.push(String(data)));
    input.end(
      JSON.stringify({
        url: b.url,
        streams: [
          {
            watchId: "watch-fixture",
            ticket: "fixture-ticket",
            cursor: null,
            resource: a.url,
          },
        ],
      }),
    );
    await main({ input, output });
    expect(b.received).toEqual([]);
    expect(messages.join("")).toContain("ticket resource is missing or changed");
  });

  it("holds legacy unbound tickets without losing pending firings or credentials", async () => {
    const a = await peer();
    const saved = parseSessionDelivery(
      {
        streams: {
          old: {
            ticket: "fixture-legacy-ticket",
            cursor: "c1_9",
            stopped: null,
          },
        },
        pending: [{ firingId: "f1", watchId: "old", label: "Fictional update" }],
        announced: [],
        updatedAt: 1,
      },
      2,
    );
    await replay(saved, a.url);
    expect(a.received).toEqual([]);
    expect(saved.streams.old.ticket).toBe("fixture-legacy-ticket");
    expect(saved.streams.old.cursor).toBe("c1_9");
    expect(saved.pending).toHaveLength(1);
    expect(
      ticketFromResult(
        {
          structuredContent: {
            watchId: "old",
            ticket: "fixture-old-gateway-ticket",
            cursor: "c1_0",
          },
        },
        "old",
      ),
    ).toBeNull();
  });

  it.each([
    undefined,
    "not a URL",
    "https://user:password@example.org/mcp",
    "https://example.org/mcp#fragment",
    "https://example.org/mcp#",
    "http://example.org/mcp",
  ])("rejects invalid issuing resource %s", (resource) => {
    expect(
      ticketFromResult(
        {
          structuredContent: {
            watchId: "old",
            ticket: "fixture-ticket",
            cursor: "c1_0",
            resource,
          },
        },
        "old",
      ),
    ).toBeNull();
  });
});
