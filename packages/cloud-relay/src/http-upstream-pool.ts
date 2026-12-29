// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Agent } from "node:http";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";

/** Idle connections consume the relay's per-device stream budget too. */
export const HTTP_IDLE_CONNECTIONS = 2;
export const HTTP_IDLE_MS = 4_000;
/** Dials one request may make while the route keeps changing under it. */
export const HTTP_ROUTE_REDIALS = 3;

export interface HttpUpstream {
  stream: Duplex;
  path: "local" | "relay";
  agent: Agent;
  release(): void;
  discard(): void;
}

/** Exclusive HTTP leases: only complete requests and responses may return a socket to the pool. */
export class HttpUpstreamPool {
  private readonly idle: HttpUpstream[] = [];
  private generation = 0;
  private closed = false;

  constructor(
    private readonly connect: (signal: AbortSignal) => Promise<{
      stream: Duplex;
      path: "local" | "relay";
    }>,
  ) {}

  async acquire(signal: AbortSignal): Promise<HttpUpstream> {
    signal.throwIfAborted();
    if (this.closed) throw new Error("HTTP upstream pool is closed");
    let cached: HttpUpstream | undefined;
    while ((cached = this.idle.pop())) {
      // Taking a lease clears its idle expiry before another request owns it.
      this.take(cached);
      if (!cached.stream.destroyed && cached.stream.readable && cached.stream.writable)
        return cached;
      cached.discard();
    }
    // A route change while dialing makes the connection being dialed unfit, not the request: an
    // adapter at home announces its route after every successful check, so failing here would
    // refuse whichever request happened to be connecting at that moment. The request dials again,
    // and the dial decides the route afresh, including a route that is now blocked.
    let generation: number;
    let connected: Awaited<ReturnType<typeof this.connect>>;
    for (let dials = 1; ; dials++) {
      generation = this.generation;
      connected = await this.dial(signal);
      const current = generation === this.generation;
      if (current && !signal.aborted && !this.closed) break;
      connected.stream.destroy();
      if (signal.aborted || this.closed || dials >= HTTP_ROUTE_REDIALS)
        throw new Error("HTTP upstream route changed during connection");
    }
    const { stream, path } = connected;
    const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
    agent.createConnection = () => stream;
    if (stream instanceof Socket) {
      const transferTimeout = stream.timeout ?? 0;
      const reuseSocket = agent.reuseSocket.bind(agent);
      agent.reuseSocket = (socket, request) => {
        reuseSocket(socket, request);
        // The HTTP agent sets an idle timeout while free. Restore the transfer's stall guard
        // on reuse without adding a request timeout that would close a healthy quiet response.
        stream.setTimeout(transferTimeout);
      };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let discarded = false;
    const lease: HttpUpstream = {
      stream,
      path,
      agent,
      discard: () => {
        if (discarded) return;
        discarded = true;
        this.take(lease);
        stream.destroy();
        agent.destroy();
      },
      release: () => {
        if (discarded) return;
        if (generation !== this.generation || stream.destroyed) {
          lease.discard();
          return;
        }
        if (this.idle.length >= HTTP_IDLE_CONNECTIONS) this.idle[0]!.discard();
        this.idle.push(lease);
        timer = setTimeout(lease.discard, HTTP_IDLE_MS);
        timer.unref();
      },
    };
    this.expiries.set(lease, () => clearTimeout(timer));
    stream.once("close", () => {
      lease.discard();
      this.expiries.delete(lease);
    });
    return lease;
  }

  private async dial(signal: AbortSignal): Promise<Awaited<ReturnType<typeof this.connect>>> {
    const dialing = new AbortController();
    const abort = (): void => dialing.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await this.connect(dialing.signal);
    } finally {
      // A finished response must not abort a socket a later request has borrowed.
      signal.removeEventListener("abort", abort);
    }
  }

  private readonly expiries = new Map<HttpUpstream, () => void>();
  private take(lease: HttpUpstream): void {
    this.expiries.get(lease)?.();
    const index = this.idle.indexOf(lease);
    if (index >= 0) this.idle.splice(index, 1);
  }

  /** In-flight responses may finish, but connections from the old route cannot be reused. */
  invalidate(): void {
    this.generation++;
    for (const lease of [...this.idle]) lease.discard();
  }

  close(): void {
    this.closed = true;
    this.invalidate();
    for (const lease of this.expiries.keys()) lease.discard();
  }
}
