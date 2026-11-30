// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { parseRelayTunnelMetrics, waitForRelayedGateway } from "./relay-tunnel-wait.js";

/** Relay metrics text in the relay's own exposition format. */
function metrics(options: {
  online: number;
  events?: Record<string, number>;
  requests?: Record<string, number>;
}): string {
  return [
    "# TYPE cloud_relay_online_gateways gauge",
    `cloud_relay_online_gateways ${options.online}`,
    "# TYPE cloud_relay_http_requests_total counter",
    ...Object.entries(options.requests ?? {}).map(([key, count]) => {
      const [route, status] = key.split(":");
      return `cloud_relay_http_requests_total{route="${route}",method="${route === "tunnel_upgrade" ? "GET" : "POST"}",status="${status}",status_class="${status![0]}xx"} ${count}`;
    }),
    `cloud_relay_http_requests_total{route="account_page",method="GET",status="200",status_class="2xx"} 7`,
    "# TYPE cloud_relay_tunnel_events_total counter",
    ...Object.entries(options.events ?? {}).map(
      ([event, count]) => `cloud_relay_tunnel_events_total{event="${event}"} ${count}`,
    ),
  ].join("\n");
}

/** A clock that advances only when the wait sleeps, so no assertion depends on real time. */
function virtualClock() {
  let at = 0;
  return {
    now: () => at,
    sleep: async (ms: number) => {
      at += ms;
    },
  };
}

describe("parseRelayTunnelMetrics", () => {
  test("reads the online gauge, tunnel events and registration routes only", () => {
    expect(
      parseRelayTunnelMetrics(
        metrics({
          online: 1,
          events: { connected: 2, disconnected: 1 },
          requests: { "key_challenge:200": 1, "tunnel_upgrade:101": 2, "tunnel_upgrade:401": 1 },
        }),
      ),
    ).toEqual({
      online: 1,
      events: { connected: 2, disconnected: 1 },
      requests: { "key_challenge:200": 1, "tunnel_upgrade:101": 2, "tunnel_upgrade:401": 1 },
    });
  });
});

describe("waitForRelayedGateway", () => {
  test("keeps waiting while a slow first registration is under way, however long it takes", async () => {
    const clock = virtualClock();
    let polls = 0;
    const requests: number[] = [];
    // The gateway's first attempt spends a whole minute before the relay sees its tunnel.
    await waitForRelayedGateway({
      budgetMs: 90_000,
      now: clock.now,
      sleep: clock.sleep,
      metrics: async () => {
        polls++;
        return clock.now() < 60_000
          ? metrics({ online: 0, requests: { "key_challenge:200": 1 } })
          : metrics({ online: 1, events: { connected: 1 }, requests: { "tunnel_upgrade:101": 1 } });
      },
      request: async () => {
        requests.push(clock.now());
        return 200;
      },
    });
    expect(clock.now()).toBe(60_000);
    expect(polls).toBe(60_000 / 25 + 1);
    // Nothing is asked of the relayed route before the relay holds the tunnel.
    expect(requests).toEqual([60_000]);
  });

  test("an online tunnel whose first relayed answer is not yet 200 is asked again", async () => {
    const clock = virtualClock();
    const statuses = [502, 502, 200];
    await waitForRelayedGateway({
      budgetMs: 90_000,
      now: clock.now,
      sleep: clock.sleep,
      metrics: async () => metrics({ online: 1, events: { connected: 1 } }),
      request: async () => statuses.shift()!,
    });
    expect(statuses).toEqual([]);
  });

  test("the backstop names what the relay saw, the last relayed answer and the diagnostics", async () => {
    const clock = virtualClock();
    const wait = waitForRelayedGateway({
      budgetMs: 1_000,
      now: clock.now,
      sleep: clock.sleep,
      metrics: async () => {
        if (clock.now() === 500) throw new Error("connection refused");
        return clock.now() < 250
          ? metrics({ online: 0 })
          : metrics({
              online: 0,
              events: { connected: 1, disconnected: 1 },
              requests: { "key_challenge:200": 1, "tunnel_upgrade:101": 1 },
            });
      },
      request: async () => 200,
      diagnostics: () => "\n--- gateway log ---\nfictional warning",
    });
    await expect(wait).rejects.toThrow(
      [
        "Gateway tunnel did not register within 1000ms; last relayed request: not requested; relay saw:",
        "  +0ms online=0",
        "  +250ms online=0 connected=1 disconnected=1 key_challenge:200=1 tunnel_upgrade:101=1",
        "  +500ms metrics unavailable: connection refused",
        "  +525ms online=0 connected=1 disconnected=1 key_challenge:200=1 tunnel_upgrade:101=1",
        "--- gateway log ---",
        "fictional warning",
      ].join("\n"),
    );
  });

  test("a request that throws is reported as the last relayed answer", async () => {
    const clock = virtualClock();
    await expect(
      waitForRelayedGateway({
        budgetMs: 100,
        now: clock.now,
        sleep: clock.sleep,
        metrics: async () => metrics({ online: 1 }),
        request: async () => {
          throw new Error("socket hang up");
        },
      }),
    ).rejects.toThrow("last relayed request: socket hang up;");
  });
});
