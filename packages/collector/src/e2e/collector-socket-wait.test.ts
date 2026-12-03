// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { isWsCommand, isWsEnvelope, makeResponseErr, makeResponseOk } from "@omnesis/core";
import { GatewayWsClient } from "@omnesis/gateway-client";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  observeCollectorSocket,
  waitForCollectorSocket,
  type CollectorSocketWait,
} from "./collector-socket-wait.js";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const BUDGET_MS = 90_000;

/** A clock the wait advances itself: each sleep moves time forward. */
function virtualClock(): Pick<CollectorSocketWait, "now" | "sleep"> & { time: () => number } {
  let time = 0;
  return {
    now: () => time,
    sleep: (ms) => {
      time += ms;
      return Promise.resolve();
    },
    time: () => time,
  };
}

describe("waitForCollectorSocket", () => {
  it("waits for a handshake slower than the old fixed deadline", async () => {
    // The flake: the gateway answered hello only after its writer worked
    // through start-up work, more than ten seconds after the socket opened.
    const clock = virtualClock();
    await waitForCollectorSocket({
      label: "dev-slow",
      authenticated: () => clock.time() >= 12_000,
      online: () => Promise.resolve(clock.time() >= 12_000),
      observer: observeCollectorSocket(),
      budgetMs: BUDGET_MS,
      ...clock,
    });
    expect(clock.time()).toBeGreaterThanOrEqual(12_000);
    expect(clock.time()).toBeLessThan(13_000);
  });

  it("needs both the client's answered hello and the gateway's online listing", async () => {
    const clock = virtualClock();
    await waitForCollectorSocket({
      label: "dev-both",
      authenticated: () => clock.time() >= 3_000,
      online: () => Promise.resolve(clock.time() >= 1_000),
      observer: observeCollectorSocket(),
      budgetMs: BUDGET_MS,
      ...clock,
    });
    expect(clock.time()).toBeGreaterThanOrEqual(3_000);
  });

  it("fails at once when the gateway process exits, with its log", async () => {
    const clock = virtualClock();
    const wait = waitForCollectorSocket({
      label: "dev-exit",
      authenticated: () => false,
      online: () => Promise.resolve(false),
      observer: observeCollectorSocket(),
      gatewayExit: () => (clock.time() >= 500 ? "the gateway process exited with code 1" : null),
      budgetMs: BUDGET_MS,
      diagnostics: () => "\n--- gateway log ---\nFATAL boom",
      ...clock,
    });
    await expect(wait).rejects.toThrow(
      /dev-exit did not come online: the gateway process exited with code 1 after 500ms\.\n--- gateway log ---\nFATAL boom/,
    );
    expect(clock.time()).toBe(500);
  });

  it("fails at once when the gateway refuses the hello", async () => {
    const clock = virtualClock();
    const observer = observeCollectorSocket();
    const wait = waitForCollectorSocket({
      label: "dev-refused",
      authenticated: () => false,
      online: () => {
        if (clock.time() >= 200)
          observer.clientOptions.onHelloRejected("invalid_token", "invalid_token: invalid token");
        return Promise.resolve(false);
      },
      observer,
      budgetMs: BUDGET_MS,
      ...clock,
    });
    await expect(wait).rejects.toThrow(
      "Synthetic collector dev-refused did not come online: the gateway refused its hello (invalid_token: invalid token).",
    );
    expect(clock.time()).toBeLessThan(1_000);
  });

  it("still fails loudly at the boot budget when the collector never connects", async () => {
    const clock = virtualClock();
    const observer = observeCollectorSocket();
    observer.clientOptions.onSocketError(new Error("connect ECONNREFUSED"));
    let calls = 0;
    const wait = waitForCollectorSocket({
      label: "dev-never",
      authenticated: () => false,
      online: () => {
        calls += 1;
        if (calls === 3) return Promise.reject(new Error("fetch failed"));
        return Promise.resolve(false);
      },
      observer,
      budgetMs: BUDGET_MS,
      diagnostics: () => "\n--- gateway log ---",
      ...clock,
    });
    const error = await wait.then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toBe(
      "Synthetic collector dev-never did not come online: the harness stopped waiting after " +
        "90000ms (the shared boot budget in scripts/lib/gateway-boot-budget.json); last socket " +
        "error: connect ECONNREFUSED; it saw:\n" +
        "  +0ms hello unanswered, gateway lists it offline\n" +
        "  +100ms hello unanswered, device list unavailable: fetch failed\n" +
        "  +150ms hello unanswered, gateway lists it offline\n" +
        "--- gateway log ---",
    );
    expect(clock.time()).toBe(BUDGET_MS);
  });
});

/**
 * The same wait against a real `GatewayWsClient` and a gateway stand-in that
 * holds its hello answer, the way a gateway still busy after boot does.
 */
describe("waitForCollectorSocket with a real client", () => {
  let server: Server | null = null;
  let client: GatewayWsClient | null = null;

  afterEach(async () => {
    client?.disconnect();
    client = null;
    await new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
    server = null;
  });

  async function standIn(answer: "accept" | "refuse", delayMs: number): Promise<string> {
    const app = new Hono();
    const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
    app.get(
      "/device/ws",
      upgradeWebSocket(() => ({
        onMessage(event, ws) {
          const envelope: unknown = JSON.parse(String(event.data));
          if (!isWsEnvelope(envelope) || !isWsCommand(envelope) || envelope.type !== "hello")
            return;
          setTimeout(() => {
            ws.send(
              JSON.stringify(
                answer === "accept"
                  ? makeResponseOk(envelope.id, {
                      deviceId: "dev-real",
                      scopes: ["write:*"],
                      deviceName: "collector",
                      deviceKind: "collector",
                      protocolVersion: 1,
                    })
                  : makeResponseErr(envelope.id, "invalid_token", "invalid token"),
              ),
            );
            if (answer === "refuse") ws.close();
          }, delayMs);
        },
      })),
    );
    const listening = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }) as Server;
    injectWebSocket(listening);
    await new Promise<void>((resolve) => listening.once("listening", () => resolve()));
    server = listening;
    return `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
  }

  it("resolves once a held hello is answered", async () => {
    const url = await standIn("accept", 1_500);
    const observer = observeCollectorSocket();
    const ws = new GatewayWsClient(url, "token", observer.clientOptions);
    client = ws;
    ws.connect();
    const started = performance.now();
    await waitForCollectorSocket({
      label: "dev-real",
      authenticated: () => ws.isAuthenticated(),
      online: () => Promise.resolve(ws.isAuthenticated()),
      observer,
      budgetMs: 10_000,
    });
    expect(performance.now() - started).toBeGreaterThanOrEqual(1_400);
  });

  it("names the refusal instead of waiting out the budget", async () => {
    const url = await standIn("refuse", 0);
    const observer = observeCollectorSocket();
    const ws = new GatewayWsClient(url, "token", observer.clientOptions);
    client = ws;
    ws.connect();
    const started = performance.now();
    await expect(
      waitForCollectorSocket({
        label: "dev-real",
        authenticated: () => ws.isAuthenticated(),
        online: () => Promise.resolve(false),
        observer,
        budgetMs: 60_000,
      }),
    ).rejects.toThrow("the gateway refused its hello (invalid_token: invalid token)");
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
