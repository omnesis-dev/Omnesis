// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * A stand-in for the `tailscale` command on the gateway's computer, first on the
 * PATH of a gateway started with {@link env}. It answers the two read-only
 * questions the gateway asks, and says the computer serves nothing until
 * {@link serve}. No Tailscale is involved, and nothing is published.
 */
export class FakeHostTailscale {
  private readonly dir = mkdtempSync(join(tmpdir(), "omnesis-fake-tailscale-"));

  constructor() {
    this.answer("status", { BackendState: "Stopped" });
    this.answer("serve", {});
    const command = join(this.dir, "tailscale");
    writeFileSync(
      command,
      `#!/bin/sh\ncase "$1" in status|serve) exec cat "${this.dir}/$1.json" ;; esac\nexit 1\n`,
    );
    chmodSync(command, 0o755);
  }

  get env(): Record<string, string> {
    return { PATH: `${this.dir}${delimiter}${process.env.PATH ?? ""}` };
  }

  /** From now on `dnsName` forwards `port` to the gateway; returns that origin. */
  serve(dnsName: string, port: number, gatewayPort: number): string {
    this.answer("serve", {
      TCP: { [port]: { HTTPS: true } },
      Web: {
        [`${dnsName}:${port}`]: {
          Handlers: { "/": { Proxy: `https+insecure://localhost:${gatewayPort}` } },
        },
      },
    });
    this.answer("status", { BackendState: "Running", Self: { DNSName: `${dnsName}.` } });
    return `https://${dnsName}:${port}`;
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** Replaced whole, so the command never reads half an answer. */
  private answer(question: string, value: unknown): void {
    const file = join(this.dir, `${question}.json`);
    writeFileSync(`${file}.next`, JSON.stringify(value));
    renameSync(`${file}.next`, file);
  }
}

/** A port of this computer that forwards to the gateway's until it is taken down. */
export class AddressForward {
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  port = 0;
  /** Connections taken so far. */
  connections = 0;

  constructor(private readonly gatewayPort: number) {}

  async up(): Promise<void> {
    const server = createServer((socket) => {
      this.connections += 1;
      const gateway = connect(this.gatewayPort, "localhost");
      for (const [from, to] of [
        [socket, gateway],
        [gateway, socket],
      ] as const) {
        this.sockets.add(from);
        from.on("error", () => to.destroy());
        from.on("close", () => {
          this.sockets.delete(from);
          to.destroy();
        });
        from.pipe(to);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.port, "127.0.0.1", resolve);
    });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async down(): Promise<void> {
    const { server } = this;
    this.server = null;
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }
}
