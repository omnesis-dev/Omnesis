// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * A stand-in for the `tailscale` command on the gateway's computer, first on the
 * PATH of a gateway started with {@link env}. It answers the two read-only
 * questions the gateway asks, and says the computer serves nothing until
 * {@link serve}. No Tailscale is involved, and nothing is published.
 *
 * The command is a genuine executable, so every platform finds and starts it
 * the way it would the real one: Windows resolves a bare `tailscale` only to
 * `tailscale.exe` and cannot run a shell script. It is a copy of this Node
 * binary that a preload, carried in `NODE_OPTIONS`, turns into the fake when
 * the running executable is that copy; every other Node process ignores it.
 */
export class FakeHostTailscale {
  private readonly dir = mkdtempSync(join(tmpdir(), "omnesis-fake-tailscale-"));
  private readonly preload = join(this.dir, "tailscale-preload.mjs");

  constructor() {
    this.stopServing();
    const command = join(this.dir, process.platform === "win32" ? "tailscale.exe" : "tailscale");
    copyFileSync(process.execPath, command);
    chmodSync(command, 0o755);
    const answers = Object.fromEntries(
      ["status", "serve"].map((question) => [question, join(this.dir, `${question}.json`)]),
    );
    writeFileSync(
      this.preload,
      `import { readFileSync, realpathSync, writeSync } from "node:fs";
import { resolve } from "node:path";
if (realpathSync.native(process.execPath) === ${JSON.stringify(realpathSync.native(command))}) {
  const answers = ${JSON.stringify(answers)};
  const question = Object.keys(answers).find((name) => process.argv[1] === resolve(name));
  if (!question) process.exit(1);
  writeSync(1, readFileSync(answers[question]));
  process.exit(0);
}
`,
    );
  }

  /**
   * Puts the command first on the search path, under the name the environment
   * already uses for it (Windows spells it `Path`), and loads its preload.
   */
  get env(): Record<string, string> {
    const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    const inherited = process.env.NODE_OPTIONS?.trim();
    return {
      [pathKey]: `${this.dir}${delimiter}${process.env[pathKey] ?? ""}`,
      NODE_OPTIONS: [inherited, `--import=${JSON.stringify(pathToFileURL(this.preload).href)}`]
        .filter(Boolean)
        .join(" "),
    };
  }

  /**
   * From now on `dnsName` forwards `port` to the gateway, on the tailnet or
   * with Funnel for the Internet too; returns that origin.
   */
  serve(
    dnsName: string,
    port: number,
    gatewayPort: number,
    { funnel = false }: { funnel?: boolean } = {},
  ): string {
    this.answer("serve", {
      TCP: { [port]: { HTTPS: true } },
      Web: {
        [`${dnsName}:${port}`]: {
          Handlers: { "/": { Proxy: `https+insecure://localhost:${gatewayPort}` } },
        },
      },
      ...(funnel ? { AllowFunnel: { [`${dnsName}:${port}`]: true } } : {}),
    });
    this.answer("status", { BackendState: "Running", Self: { DNSName: `${dnsName}.` } });
    return new URL(`https://${dnsName}:${port}`).origin;
  }

  /** From now on the computer publishes nothing, as before {@link serve}. */
  stopServing(): void {
    this.answer("serve", {});
    this.answer("status", { BackendState: "Stopped" });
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
