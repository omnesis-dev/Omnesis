// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkServerIdentity,
  connect as tlsConnect,
  createServer,
  getCACertificates,
  type Server,
  type TLSSocket,
} from "node:tls";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";

/** A certificate and key on disk, as `OMNESIS_TLS_CERT` and `OMNESIS_TLS_KEY` take them. */
export interface IssuedCertificate {
  cert: string;
  key: string;
}

/** What a client meets at an address, judged the way an Omnesis program judges it. */
export interface Met {
  /** An authority every computer knows vouches for the certificate. */
  publiclyTrusted: boolean;
  /** The certificate names the host that was dialled. */
  named: boolean;
}

/**
 * Names on the Internet, a tailnet and the home network that exist only on this
 * computer, with a public certificate authority of their own. A gateway or a
 * command started with {@link env} resolves them here and trusts that authority
 * as it does the ones Node ships, so the certificate check it runs is the real
 * one. A browser gets the same names from {@link chromiumArgs}, and `curl` from
 * the {@link curlArgs}. Nothing leaves the computer.
 */
export class FictionalInternet {
  private readonly dir = mkdtempSync(join(tmpdir(), "omnesis-fictional-internet-"));
  private readonly preload = join(this.dir, "preload.mjs");
  private readonly routesFile = join(this.dir, "routes.json");
  private readonly authority: IssuedCertificate;
  private readonly fronts: Array<{ server: Server; sockets: Set<TLSSocket> }> = [];
  /** Where `host:port` really answers on this computer. */
  private readonly routes: Record<string, number> = {};
  private issued = 0;

  /** `hosts` maps each invented name to its address here, for the ports no {@link front} answers. */
  constructor(private readonly hosts: Readonly<Record<string, string>>) {
    this.authority = {
      cert: join(this.dir, "authority.pem"),
      key: join(this.dir, "authority-key.pem"),
    };
    this.openssl(
      ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"],
      ["-days", "3", "-subj", "/CN=Fictional Public Authority"],
      ["-addext", "keyUsage=critical,keyCertSign,cRLSign"],
      ["-keyout", this.authority.key, "-out", this.authority.cert],
    );
    this.writeRoutes();
    writeFileSync(
      this.preload,
      `import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import dns from "node:dns";
import net from "node:net";
import tls from "node:tls";
const hosts = new Map(${JSON.stringify(Object.entries(this.hosts))});
const authority = readFileSync(${JSON.stringify(this.authority.cert)}, "utf8");
const known = tls.getCACertificates;
tls.getCACertificates = (type = "default") =>
  type === "bundled" ? [...known(type), authority] : known(type);
tls.setDefaultCACertificates([...known("default"), authority]);
const dial = (host, port) => {
  const front = JSON.parse(readFileSync(${JSON.stringify(this.routesFile)}, "utf8"))[host + ":" + port];
  return front ? { host: "127.0.0.1", port: front } : { host: hosts.get(host), port };
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]);
  const options = normalized ? args[0][0] : args[0];
  if (options && typeof options === "object" && hosts.has(options.host)) {
    const here = { ...options, ...dial(options.host, options.port) };
    if (normalized) args[0][0] = here;
    else args[0] = here;
  }
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = (host, options, callback) => {
  if (!hosts.has(host)) return lookup(host, options, callback);
  const done = callback ?? options;
  const all = typeof options === "object" && options?.all;
  process.nextTick(() =>
    all
      ? done(null, [{ address: hosts.get(host), family: 4 }])
      : done(null, hosts.get(host), 4),
  );
};
syncBuiltinESMExports();
`,
    );
  }

  /** The variables that put a Node process on this network, added to `inherited` options. */
  env(inherited = process.env.NODE_OPTIONS ?? ""): Record<string, string> {
    const load = `--import=${JSON.stringify(pathToFileURL(this.preload).href)}`;
    return { NODE_OPTIONS: [inherited.trim(), load].filter(Boolean).join(" ") };
  }

  /** The switches that put a Chromium on this network, for the fronts opened so far. */
  get chromiumArgs(): string[] {
    const rules = [
      ...Object.entries(this.routes).map(([at, port]) => `MAP ${at} 127.0.0.1:${port}`),
      ...Object.entries(this.hosts).map(([host, address]) => `MAP ${host} ${address}`),
    ];
    return [`--host-resolver-rules=${rules.join(", ")}`];
  }

  /** The options that put a `curl` on this network. */
  get curlArgs(): string[] {
    const everyAuthority = join(this.dir, "every-authority.pem");
    writeFileSync(everyAuthority, this.publicAuthorities().join("\n"));
    return [
      "--cacert",
      everyAuthority,
      ...Object.entries(this.routes).flatMap(([at, port]) => [
        "--connect-to",
        `${at}:127.0.0.1:${port}`,
      ]),
      ...Object.entries(this.hosts).flatMap(([host, address]) => [
        "--connect-to",
        `${host}::${address}:`,
      ]),
    ];
  }

  /** A certificate from the public authority, for these names. */
  issue(...names: string[]): IssuedCertificate {
    const base = join(this.dir, `leaf-${(this.issued += 1)}`);
    const extensions = `${base}.ext`;
    writeFileSync(
      extensions,
      `subjectAltName=${names.map((name) => `DNS:${name}`).join(",")}\nextendedKeyUsage=serverAuth\n`,
    );
    this.openssl(
      ["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"],
      ["-subj", `/CN=${names[0]}`, "-keyout", `${base}-key.pem`, "-out", `${base}.csr`],
    );
    this.openssl(
      ["x509", "-req", "-in", `${base}.csr`, "-CA", this.authority.cert],
      ["-CAkey", this.authority.key, "-CAcreateserial", "-days", "2"],
      ["-extfile", extensions, "-out", `${base}.pem`],
    );
    chmodSync(`${base}-key.pem`, 0o600);
    return { cert: `${base}.pem`, key: `${base}-key.pem` };
  }

  /**
   * Answers `host:port` with a publicly trusted certificate and passes what it
   * receives to the gateway, as Tailscale Serve or a reverse proxy does.
   */
  async front(host: string, port: number, gatewayPort: number): Promise<void> {
    const { cert, key } = this.issue(host);
    const sockets = new Set<TLSSocket>();
    const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (client) => {
      // Loopback only, to the gateway this test started.
      // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
      const gateway = tlsConnect({
        host: "localhost",
        port: gatewayPort,
        // A forwarder is told to skip this check (`https+insecure` in Tailscale's words).
        rejectUnauthorized: false,
      });
      for (const [from, to] of [
        [client, gateway],
        [gateway, client],
      ] as const) {
        sockets.add(from);
        from.on("error", () => to.destroy());
        from.on("close", () => {
          sockets.delete(from);
          to.destroy();
        });
        from.pipe(to);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    this.fronts.push({ server, sockets });
    this.routes[`${host}:${port}`] = (server.address() as AddressInfo).port;
    this.writeRoutes();
  }

  /** The certificate at an address, or null when nothing answers there. */
  meet(origin: string): Promise<Met | null> {
    const { host, port, servername } = this.dial(origin);
    return new Promise((resolve) => {
      const socket = tlsConnect(
        // Loopback only; the point is to see whichever certificate answers, trusted or not.
        // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
        {
          host,
          port,
          ...(servername ? { servername } : {}),
          ca: this.publicAuthorities(),
          rejectUnauthorized: false,
          checkServerIdentity: () => undefined,
          timeout: 5_000,
        },
        () => {
          const certificate = socket.getPeerCertificate();
          resolve({
            publiclyTrusted: socket.authorized,
            named: checkServerIdentity(new URL(origin).hostname, certificate) === undefined,
          });
          socket.destroy();
        },
      );
      socket.once("error", () => resolve(null));
      socket.once("timeout", () => {
        socket.destroy();
        resolve(null);
      });
    });
  }

  /** One request to an address, with its certificate left to {@link meet}. */
  fetch(url: string, method = "GET"): Promise<{ status: number; body: string }> {
    const { host, port, servername } = this.dial(url);
    const { pathname, host: named } = new URL(url);
    return new Promise((resolve, reject) => {
      const sent = request(
        // Loopback only; `meet` judges the certificate, and this reads the answer behind it.
        // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
        {
          host,
          port,
          path: pathname,
          method,
          headers: { host: named },
          ...(servername ? { servername } : {}),
          rejectUnauthorized: false,
          timeout: 10_000,
        },
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => (body += chunk));
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
        },
      );
      sent.on("timeout", () => sent.destroy(new Error(`${url} did not answer`)));
      sent.on("error", reject);
      sent.end();
    });
  }

  async close(): Promise<void> {
    for (const { server, sockets } of this.fronts.splice(0)) {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      await closed;
    }
    rmSync(this.dir, { recursive: true, force: true });
  }

  private dial(target: string): { host: string; port: number; servername?: string } {
    const url = new URL(target);
    const port = Number(url.port || 443);
    const address = this.hosts[url.hostname];
    if (!address) return { host: url.hostname, port };
    const front = this.routes[`${url.hostname}:${port}`];
    return {
      ...(front ? { host: "127.0.0.1", port: front } : { host: address, port }),
      servername: url.hostname,
    };
  }

  private publicAuthorities(): string[] {
    return [...getCACertificates("bundled"), readFileSync(this.authority.cert, "utf8")];
  }

  private writeRoutes(): void {
    writeFileSync(this.routesFile, JSON.stringify(this.routes));
  }

  private openssl(...args: string[][]): void {
    execFileSync("openssl", args.flat(), { stdio: ["ignore", "ignore", "pipe"] });
  }
}
