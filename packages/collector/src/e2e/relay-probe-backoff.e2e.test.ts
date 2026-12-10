// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn, setTimeout as drainNetwork } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { GatewayCloudRelayManagement, type CloudRelayManagerOptions } from "@omnesis/cloud-relay";

const ORIGIN = "https://gateway.example.test";

test("a real public-route network outage backs off, recovers, and stops with the relay manager", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omnesis-route-backoff-"));
  let requests = 0;
  let completed = 0;
  let rejected = 0;
  let unavailable = true;
  const server = createServer((request, response) => {
    requests++;
    if (unavailable) {
      // Exercise fetch's real network rejection, rather than an HTTP error response.
      request.socket.destroy();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ resource: `${ORIGIN}/mcp` }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server has no address");
  const transport = globalThis.fetch;
  let manager: GatewayCloudRelayManagement | undefined;
  try {
    // Route the public-looking name to loopback. The production probe still performs its real
    // HTTP fetch, response parsing and rejection handling; enrollment and TLS actors are seams.
    vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(String(input)).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
      try {
        return await transport(
          `http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/mcp`,
          init,
        );
      } catch (error) {
        rejected++;
        throw error;
      } finally {
        completed++;
      }
    });
    const options = {
      configDir: directory,
      env: {
        OMNESIS_CLOUD_RELAY_URL: "https://relay.example.test",
        OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "0",
      },
      gatewayUrl: () => "https://localhost:17699",
      activate: async () => {},
      directCertificateCoversHostname: () => false,
      directIdentity: () => ({
        id: "direct" as const,
        names: ["localhost"],
        kind: "self-signed" as const,
        state: "valid" as const,
        pinPolicy: "existing-device-policy" as const,
      }),
      fetch: async () => new Response(null, { status: 404 }),
      discover: async (_url: string, gatewayId: string) => ({
        protocol: 2 as const,
        gatewayId,
        publicOrigin: ORIGIN,
        invitationRequired: false,
        dnsChallenges: true,
      }),
      prepare: async ({ gatewayId }: { gatewayId: string }) => ({
        gatewayId,
        accountId: "a".repeat(64),
      }),
      register: async () => ({
        token: "invented-routing-token",
        accountId: "a".repeat(64),
        expiresAt: 4_000_000_000,
      }),
      controller: async () => ({
        cleanupFailure: () => undefined,
        close: async () => {},
        renew: async () => true,
        fingerprintSha256: () => "b".repeat(64),
        spkiFingerprintSha256: () => "c".repeat(64),
      }),
      startTunnel: (() => ({
        stop: () => {},
        close: async () => {},
        cleanupFailure: () => undefined,
        status: () => ({ state: "online" as const }),
        online: async () => {},
      })) as unknown as CloudRelayManagerOptions["startTunnel"],
      // Keep the separate enrollment/renewal retry outside this short route-check journey.
      probeRetryMs: 60 * 60_000,
    } satisfies CloudRelayManagerOptions;
    manager = await GatewayCloudRelayManagement.open(options);
    await manager.configure({ relayUrl: "https://relay.example.test", termsAccepted: true });
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const settled = async (count: number) => {
      await vi.waitFor(() => expect(completed).toBe(count));
      await nextTurn();
      expect(requests).toBe(count);
    };
    await manager.enable();
    await settled(1);
    await vi.waitFor(async () => expect((await manager!.status()).can.reconnect).toBe(true));
    for (let attempt = 2; attempt <= 11; attempt++) {
      await vi.advanceTimersByTimeAsync(30_000);
      await settled(attempt);
    }
    await vi.advanceTimersByTimeAsync(30_000);
    // Let real socket callbacks run while virtual time remains inside the quiet window.
    await drainNetwork(100);
    expect(requests).toBe(11);
    expect(rejected).toBe(11);
    await vi.advanceTimersByTimeAsync(30_000);
    await settled(12);
    expect((await manager.status()).publicMcp.ready).toBe(false);

    unavailable = false;
    await vi.advanceTimersByTimeAsync(120_000);
    await settled(13);
    await vi.waitFor(async () => expect((await manager!.status()).publicMcp.ready).toBe(true));
    await manager.disable();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(requests).toBe(13);
  } finally {
    await manager?.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
