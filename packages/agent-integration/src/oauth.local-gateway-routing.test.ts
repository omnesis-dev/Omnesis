// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { localGatewayRequestUrl, applyCaTrustInProcess } from "@omnesis/core";
import { integrationOAuthFetch } from "./native-answer-mcp.js";
import { GatewayTrust } from "./trust.js";
import type { AddressInfo } from "node:net";

const HOST = "gateway.port-routing.invalid";
const WRONG_HOST = "other.port-routing.invalid";
const originalLookup = dns.lookup;
const originalSystemLookup = dns.promises.lookup;
const servers: Server[] = [];
let dir: string;
let gatewayPort: number;
let issuerPort: number;
let certificate: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-port-routing-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  const config = join(dir, "cert.cnf");
  writeFileSync(
    config,
    `[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n` +
      `[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\n` +
      `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n` +
      `extendedKeyUsage=serverAuth\n`,
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "3",
      "-keyout",
      key,
      "-out",
      cert,
      "-config",
      config,
    ],
    { stdio: "ignore" },
  );
  applyCaTrustInProcess(cert);
  certificate = readFileSync(cert, "utf8");
  // Both addresses are loopback. The invented host's ordinary DNS answer
  // reaches the issuer, while the local gateway listens on the other address.
  dns.lookup = ((name: string, ...args: any[]) => {
    if (name !== HOST && name !== WRONG_HOST && name !== "localhost")
      return Reflect.apply(originalLookup, dns, [name, ...args]);
    const callback = args.at(-1);
    const address = name === "localhost" ? "127.0.0.1" : "::1";
    const family = name === "localhost" ? 4 : 6;
    queueMicrotask(() => {
      if (typeof args[0] === "object" && args[0]?.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    });
  }) as typeof dns.lookup;
  const listen = async (address: string, role: string): Promise<number> => {
    const server = createServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Connection", "close");
        res.end(JSON.stringify({ role }));
      },
    );
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, address, resolve));
    return (server.address() as AddressInfo).port;
  };
  vi.spyOn(dns.promises, "lookup").mockImplementation(((name: string, options: any) => {
    if (name === HOST || name === WRONG_HOST)
      return Promise.resolve(
        options?.all ? [{ address: "::1", family: 6 }] : { address: "::1", family: 6 },
      );
    return originalSystemLookup(name, options);
  }) as typeof dns.promises.lookup);
  gatewayPort = await listen("127.0.0.1", "gateway");
  issuerPort = await listen("::1", "issuer");
  while (issuerPort === gatewayPort) {
    const duplicate = servers.pop()!;
    await new Promise<void>((resolve) => duplicate.close(() => resolve()));
    issuerPort = await listen("::1", "issuer");
  }
});

afterAll(async () => {
  dns.lookup = originalLookup;
  vi.restoreAllMocks();
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("local gateway routing preserves an OAuth issuer on another port of the same host", async () => {
  const issuer = `https://${HOST}:${issuerPort}/.well-known/oauth-authorization-server`;
  expect(await (await fetch(issuer)).json()).toEqual({ role: "issuer" });
  const local = localGatewayRequestUrl(
    `https://${HOST}:${gatewayPort}`,
    "/fictional-config",
    () => ({
      pid: 4242,
      processStart: null,
      hostname: hostname(),
      startedAt: "2026-01-01T00:00:00Z",
    }),
    (_configDir, requestedHost) => requestedHost === HOST,
  );
  expect(await (await fetch(`${local}/health`)).json()).toEqual({ role: "gateway" });
  const fetchOAuth = integrationOAuthFetch(
    local,
    new GatewayTrust({
      gatewayUrl: local,
      trust: { mode: "system" },
      systemRoots: () => [certificate],
    }),
  );
  expect(await (await fetchOAuth(`${local}/mcp`)).json()).toEqual({ role: "gateway" });
  expect(await (await fetchOAuth(issuer)).json()).toEqual({ role: "issuer" });
});

test("cross-origin issuer lookup still verifies the certificate hostname", async () => {
  const fetchOAuth = integrationOAuthFetch(`https://${HOST}:${gatewayPort}`);
  await expect(fetchOAuth(`https://${WRONG_HOST}:${issuerPort}/oauth/token`)).rejects.toMatchObject(
    {
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    },
  );
});

test("issuer routing cannot send a request to a foreign corpus path or an insecure issuer", async () => {
  const fetchOAuth = integrationOAuthFetch(`https://${HOST}:${gatewayPort}`);
  await expect(fetchOAuth(`https://${HOST}:${issuerPort}/mcp`)).rejects.toThrow(
    "left its pinned gateway endpoint",
  );
  await expect(fetchOAuth(`http://${HOST}:${issuerPort}/oauth/token`)).rejects.toThrow(
    "left its pinned gateway endpoint",
  );
});
