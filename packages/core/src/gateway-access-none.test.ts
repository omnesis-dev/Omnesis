// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A machine with no Cloudflare Access service token — no `OMNESIS_ACCESS_*`
 * variable and no saved token — reaches its gateway exactly as it would
 * without Access support: nothing is installed beneath `fetch`, no header is
 * added, and no ordinary gateway answer is mistaken for Cloudflare refusing it.
 */

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Agent, getGlobalDispatcher } from "undici";
import {
  cloudflareAccessRefusal,
  enableGatewayAccess,
  gatewayAccessClientIdFor,
  readGatewayAccessCredentials,
  scrubGatewayAccessSecretFromEnv,
  withGatewayAccessDispatcher,
} from "./gateway-access.js";
import { fetchAllowingSlowResponse } from "./models/slow-response-fetch.js";
import { readSecretJsonFile } from "./secret-file.js";
import type { AddressInfo } from "node:net";

vi.mock("./secret-file.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./secret-file.js")>();
  return { ...actual, readSecretJsonFile: vi.fn(actual.readSecretJsonFile) };
});

const seen: IncomingHttpHeaders[] = [];
let gateway: Server;
let gatewayUrl: string;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-gateway-access-none-"));
  gateway = createServer((req, res) => {
    seen.push(req.headers);
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end('{"ok":true}');
  });
  gateway.on("upgrade", (req, socket) => {
    seen.push(req.headers);
    socket.destroy();
  });
  gatewayUrl = await new Promise<string>((resolve) =>
    gateway.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(gateway.address() as AddressInfo).port}`),
    ),
  );
});

afterAll(() => {
  gateway.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("with no service token configured", () => {
  test("enabling Access reads no secret file, installs nothing and writes nothing", async () => {
    const dispatcher = getGlobalDispatcher();
    const env: NodeJS.ProcessEnv = { OMNESIS_GATEWAY_URL: gatewayUrl };
    expect(await readGatewayAccessCredentials(dir, env)).toBeNull();
    expect(await enableGatewayAccess([gatewayUrl, "https://localhost:7600"], dir, env)).toBeNull();
    expect(getGlobalDispatcher()).toBe(dispatcher);
    expect(env).toEqual({ OMNESIS_GATEWAY_URL: gatewayUrl });
    expect(readdirSync(dir)).toEqual([]);
    expect(gatewayAccessClientIdFor(gatewayUrl)).toBeNull();
    // No secret-file read, so no root key or keyring is ever opened for it.
    expect(readSecretJsonFile).not.toHaveBeenCalled();
  });

  test("a request's own dispatcher is handed back untouched", () => {
    const agent = new Agent();
    expect(withGatewayAccessDispatcher(agent)).toBe(agent);
    void agent.close();
  });

  test("requests and the WebSocket upgrade carry no Access header", async () => {
    seen.length = 0;
    await (await fetch(`${gatewayUrl}/health`)).text();
    await (await fetchAllowingSlowResponse(`${gatewayUrl}/transcribe`, { method: "POST" })).text();
    const ws = new WebSocket(`${gatewayUrl.replace("http:", "ws:")}/ws`);
    await new Promise<void>((resolve) => {
      ws.addEventListener("error", () => resolve());
      ws.addEventListener("close", () => resolve());
    });
    expect(seen).toHaveLength(3);
    for (const headers of seen) {
      expect(Object.keys(headers).filter((name) => name.startsWith("cf-access-"))).toEqual([]);
    }
  });

  test.each([
    ["a health answer", 200, { "content-type": "application/json" }],
    ["the portal page", 200, { "content-type": "text/html; charset=utf-8" }],
    ["a missing device token", 401, { "content-type": "application/json" }],
    ["a missing scope", 403, { "content-type": "application/json" }],
    ["a plain-text 401", 401, { "content-type": "text/plain" }],
    ["an HTML 403 from a reverse proxy", 403, { "content-type": "text/html" }],
    ["an unknown route", 404, { "content-type": "text/plain" }],
    ["a gateway error", 500, { "content-type": "application/json" }],
    ["a redirect within the gateway", 302, { location: "/portal/" }],
    ["a redirect to another host", 307, { location: "https://gateway.example.org/health" }],
  ] as const)(
    "%s is the gateway's own answer, read in full by the caller",
    async (_, status, h) => {
      const body = status === 302 || status === 307 ? null : '{"error":"fictional"}';
      const res = new Response(body, { status, headers: h });
      expect(await cloudflareAccessRefusal(`${gatewayUrl}/health`, res)).toBeNull();
      expect(res.bodyUsed).toBe(false);
    },
  );

  test.each([
    ["the gateway's plain-text 401", 401, "Unauthorized"],
    ["the gateway's HTML 403", 403, "<html>Forbidden</html>"],
    [
      "an HTML 403 carrying Cloudflare's injected scripts",
      403,
      '<html><script src="/cdn-cgi/scripts/email-decode.min.js"></script>Forbidden</html>',
    ],
  ] as const)(
    "%s through Cloudflare is still the gateway's, and its body stays readable",
    async (_, status, body) => {
      const res = new Response(body, {
        status,
        headers: { "content-type": "text/html", "cf-ray": "8f0e1d2c3b4a5968-SJC" },
      });
      expect(await cloudflareAccessRefusal(`${gatewayUrl}/documents/preview`, res)).toBeNull();
      expect(res.bodyUsed).toBe(false);
      expect(await res.text()).toBe(body);
    },
  );

  test("scrubbing the environment changes nothing when no inline secret is set", () => {
    const before = { ...process.env };
    scrubGatewayAccessSecretFromEnv();
    expect(process.env).toEqual(before);
  });

  test("a followed redirect that stayed on the gateway is not the Access login page", async () => {
    expect(
      await cloudflareAccessRefusal(`${gatewayUrl}/portal`, {
        status: 200,
        headers: new Headers({ "content-type": "text/html" }),
        redirected: true,
        url: `${gatewayUrl}/portal/`,
      }),
    ).toBeNull();
  });
});
