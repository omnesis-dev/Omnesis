// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The CLI on a machine with no Cloudflare Access service token: a gateway
 * request is one request with the headers it always carried, and the gateway's
 * own answers — errors included — come back to the command as the gateway
 * sent them, never turned into a Cloudflare refusal.
 */

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { gatewayFetch } from "./utils.js";
import type { AddressInfo } from "node:net";

const TOKEN = `omn_${"b".repeat(32)}`;
const seen: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
let gateway: Server;
let gatewayUrl: string;

beforeAll(async () => {
  gateway = createServer((req, res) => {
    seen.push({ path: req.url ?? "", headers: req.headers });
    req.resume();
    if (req.url === "/admin/config") {
      res.writeHead(403, { "content-type": "application/json" });
      res.end('{"error":"Forbidden"}');
      return;
    }
    if (req.url === "/portal") {
      res.writeHead(401, { "content-type": "text/html" });
      res.end("<html>Sign in</html>");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"status":"ok"}');
  });
  gatewayUrl = await new Promise<string>((resolve) =>
    gateway.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(gateway.address() as AddressInfo).port}`),
    ),
  );
  vi.stubEnv("OMNESIS_TOKEN", TOKEN);
});

afterEach(() => {
  seen.length = 0;
});

afterAll(() => {
  vi.unstubAllEnvs();
  gateway.close();
});

test("a request carries the device token and no Access header", async () => {
  const res = await gatewayFetch(`${gatewayUrl}/status`);
  expect(await res.json()).toEqual({ status: "ok" });
  expect(seen.map((r) => r.path)).toEqual(["/status"]);
  expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(Object.keys(seen[0]!.headers).filter((h) => h.startsWith("cf-access-"))).toEqual([]);
});

test.each([
  ["/admin/config", 403, '{"error":"Forbidden"}'],
  ["/portal", 401, "<html>Sign in</html>"],
])("the gateway's own %s answer reaches the command unread", async (path, status, body) => {
  const res = await gatewayFetch(`${gatewayUrl}${path}`);
  expect(res.status).toBe(status);
  expect(await res.text()).toBe(body);
  expect(seen).toHaveLength(1);
});
