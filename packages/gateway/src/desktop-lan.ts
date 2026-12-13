// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server, type Socket } from "node:net";
import { privateDirectAddress } from "@omnesis/cloud-relay";
import { realLanIpv4s } from "@omnesis/core";
import { MdnsAdvertiser } from "./mdns-advertiser.js";
import type { Server as HttpsServer } from "node:https";

/**
 * A managed home keeps its primary listener on loopback. Add the same port on a
 * private interface only while linked. Pass the original socket to HTTPS so the
 * peer stays remote for every access check, including WebSocket upgrades.
 */
export class DesktopLan {
  private active?: {
    address: string;
    listener: Server;
    peers: Set<Socket>;
    advertiser: MdnsAdvertiser;
  };
  private timer?: NodeJS.Timeout;
  private closing: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: {
      https: HttpsServer;
      port: number;
      linked(): boolean;
      fingerprint(): string;
      addresses?: () => string[];
      advertiser?: () => MdnsAdvertiser;
      privateAddress?: (address: string) => boolean;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.refresh(), 10_000);
    this.timer.unref();
    this.refresh();
  }

  private nextAnnouncement = 0;

  boundAddress(): string | undefined {
    return this.active?.listener.listening && this.options.linked()
      ? this.active.address
      : undefined;
  }

  private announce(): void {
    const active = this.active;
    if (!active || active.advertiser.advertisedHost()) return;
    const bound = active.listener.address();
    if (!bound || typeof bound === "string") return;
    this.nextAnnouncement = Date.now() + 60_000;
    active.advertiser.start({
      port: bound.port,
      hostname: `omnesis-${bound.port}.local`,
      serviceName: "Omnesis",
      fingerprintSha256: this.options.fingerprint(),
      boundAddress: active.address,
    });
  }

  refresh(): void {
    if (!this.timer) return;
    const allowed = this.options.privateAddress ?? privateDirectAddress;
    const address = this.options.linked()
      ? (this.options.addresses ?? realLanIpv4s)().find(allowed)
      : undefined;
    if (this.active?.address === address) {
      if (address && Date.now() >= this.nextAnnouncement) this.announce();
      return;
    }
    this.withdraw();
    if (!address) return;
    const peers = new Set<Socket>();
    const advertiser = this.options.advertiser?.() ?? new MdnsAdvertiser();
    const listener = createServer((socket) => {
      if (
        this.active?.listener !== listener ||
        !this.options.linked() ||
        !allowed(socket.remoteAddress ?? "")
      ) {
        socket.destroy();
        return;
      }
      peers.add(socket);
      socket.once("close", () => peers.delete(socket));
      this.options.https.emit("connection", socket);
    });
    this.active = { address, listener, peers, advertiser };
    // A busy port or a vanished interface must never take down the library.
    listener.on("error", () => {
      if (this.active?.listener === listener) this.withdraw();
    });
    listener.listen({ host: address, port: this.options.port, exclusive: true }, () => {
      if (this.active?.listener !== listener || !this.options.linked()) {
        if (this.active?.listener === listener) this.withdraw();
        else if (listener.listening) listener.close();
        return;
      }
      this.announce();
    });
  }

  setFingerprint(fingerprint: string): void {
    this.active?.advertiser.setFingerprint(fingerprint);
  }

  private withdraw(): void {
    const active = this.active;
    this.active = undefined;
    if (!active) return;
    for (const socket of active.peers) socket.destroy();
    active.listener.close();
    this.closing = Promise.allSettled([this.closing, active.advertiser.stop()]).then(() => {});
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    this.withdraw();
    await this.closing;
  }
}
