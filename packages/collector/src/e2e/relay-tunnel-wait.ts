// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Waiting for a gateway's cloud-relay tunnel, on the relay's own record of it.
 *
 * A gateway's tunnel is up only after the gateway has acquired a routing session
 * (read its identity files and proved its key to the relay) and the relay has
 * accepted its control socket. Each step has its own product bound — 30 s for the
 * session, 15 s for each key-exchange request and for the socket handshake — and a
 * failed attempt is retried a second later. A fixed budget shorter than one such
 * attempt, counted from the gateway's own health, can therefore expire while a
 * slow but healthy first attempt is still under way.
 *
 * So this waits for the relay to report the tunnel connected and for a request
 * through it to be answered. The only bound is a backstop (the shared gateway boot
 * budget), and reaching it reports what the relay saw of the tunnel along the way.
 */

/** The relay's metrics that describe one gateway's tunnel, by bounded label. */
export interface RelayTunnelSnapshot {
  /** Tunnels the relay holds right now. */
  online: number;
  /** `tunnel_events_total` by event: connected, disconnected, socket_error, … */
  events: Record<string, number>;
  /** Requests on the routes a tunnel uses to register, as `route:status`. */
  requests: Record<string, number>;
}

/** The routes a gateway calls to prove its key and open its tunnel. */
const REGISTRATION_ROUTES = new Set(["key_challenge", "key_enrollment", "tunnel_upgrade"]);

export function parseRelayTunnelMetrics(text: string): RelayTunnelSnapshot {
  const snapshot: RelayTunnelSnapshot = { online: 0, events: {}, requests: {} };
  for (const line of text.split("\n")) {
    const online = /^cloud_relay_online_gateways (\d+)$/.exec(line);
    if (online) snapshot.online = Number(online[1]);
    const event = /^cloud_relay_tunnel_events_total\{event="([a-z_]+)"\} (\d+)$/.exec(line);
    if (event) snapshot.events[event[1]!] = Number(event[2]);
    const request =
      /^cloud_relay_http_requests_total\{route="([a-z_]+)",method="[A-Za-z]+",status="(\w+)",status_class="\w+"\} (\d+)$/.exec(
        line,
      );
    if (request && REGISTRATION_ROUTES.has(request[1]!))
      snapshot.requests[`${request[1]}:${request[2]}`] = Number(request[3]);
  }
  return snapshot;
}

function summarize(snapshot: RelayTunnelSnapshot): string {
  const counts = [...Object.entries(snapshot.requests), ...Object.entries(snapshot.events)]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => `${name}=${count}`);
  return [`online=${snapshot.online}`, ...counts].join(" ");
}

export interface RelayedGatewayWait {
  /** The relay's Prometheus text, from its private metrics port. */
  metrics: () => Promise<string>;
  /** One request through the relay to the gateway; resolves to its HTTP status. */
  request: () => Promise<number>;
  /** Backstop only: how long the tunnel may take before the wait reports what it saw. */
  budgetMs: number;
  /** Appended to the backstop's message, for example the gateway's log tail. */
  diagnostics?: () => string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Resolves once the relay holds the gateway's tunnel and a request through it answers 200. */
export async function waitForRelayedGateway(options: RelayedGatewayWait): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();
  // Each distinct state the relay reported, with when it was first seen.
  const timeline: string[] = [];
  let lastStatus: number | string = "not requested";
  for (;;) {
    let state: string;
    let online = false;
    try {
      const snapshot = parseRelayTunnelMetrics(await options.metrics());
      state = summarize(snapshot);
      online = snapshot.online > 0;
    } catch (error) {
      state = `metrics unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (timeline.at(-1)?.endsWith(` ${state}`) !== true)
      timeline.push(`+${Math.round(now() - started)}ms ${state}`);
    if (online) {
      try {
        lastStatus = await options.request();
      } catch (error) {
        lastStatus = error instanceof Error ? error.message : String(error);
      }
      if (lastStatus === 200) return;
    }
    if (now() - started >= options.budgetMs)
      throw new Error(
        `Gateway tunnel did not register within ${options.budgetMs}ms; ` +
          `last relayed request: ${lastStatus}; relay saw:\n  ${timeline.join("\n  ")}` +
          (options.diagnostics?.() ?? ""),
      );
    await sleep(25);
  }
}
