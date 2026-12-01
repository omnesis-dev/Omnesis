// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A collector with no Cloudflare Access service token starts and waits for
 * its gateway exactly as it would without Access support: the startup step
 * installs nothing, and an ordinary gateway's answer to `/health` — JSON or
 * not — is the gateway being up, reached with one request and no Access header.
 */

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { enableGatewayAccess } from "@omnesis/core";
import { gatewayAccessTargets, waitForGateway } from "./main.js";
import type { AddressInfo } from "node:net";

const seen: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
let healthType = "application/json";
let gateway: Server;
let gatewayUrl: string;
let dir: string;

/** The dispatcher `fetch` and `WebSocket` use, read where undici keeps it. */
const globalDispatcher = () =>
  (globalThis as Record<symbol, unknown>)[Symbol.for("undici.globalDispatcher.1")];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-collector-no-access-"));
  gateway = createServer((req, res) => {
    seen.push({ path: req.url ?? "", headers: req.headers });
    res.setHeader("content-type", healthType);
    res.end(healthType.includes("json") ? '{"status":"ok"}' : "<html>ok</html>");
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

describe("a collector with no service token", () => {
  test("the startup step reads no token and installs nothing", async () => {
    for (const name of Object.keys(process.env)) {
      if (name.startsWith("OMNESIS_ACCESS_")) delete process.env[name];
    }
    const before = { ...process.env };
    const dispatcher = globalDispatcher();
    for (const source of ["env", "paired", "mdns", "default"] as const) {
      const targets = gatewayAccessTargets({ url: gatewayUrl, source });
      expect(await enableGatewayAccess(targets, dir)).toBeNull();
    }
    expect(globalDispatcher()).toBe(dispatcher);
    expect(process.env).toEqual(before);
    expect(readdirSync(dir)).toEqual([]);
  });

  test.each(["application/json", "text/html"])(
    "a gateway answering /health with %s is up after one request",
    async (type) => {
      healthType = type;
      seen.length = 0;
      await expect(waitForGateway(gatewayUrl, dir, undefined)).resolves.toBe(gatewayUrl);
      expect(seen.map((r) => r.path)).toEqual(["/health"]);
      expect(Object.keys(seen[0]!.headers).filter((h) => h.startsWith("cf-access-"))).toEqual([]);
    },
  );
});
