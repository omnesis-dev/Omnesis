// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { echoGateway, listen, until } from "../test/support.js";
import { createRelayClientProxy } from "./client-proxy.js";
import { connectOrigin } from "./network.js";
import { HttpUpstreamPool } from "./http-upstream-pool.js";
import { AdaptiveGatewayPath } from "./adaptive-path.js";
import { GatewayRequestRefused } from "./google-device-pairing.js";
import { GatewayTlsIdentityRefused } from "./pinned-key.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

async function setup(adaptivePath?: AdaptiveGatewayPath, stallMs?: number) {
  const gateway = await echoGateway();
  cleanup.push(() => gateway.close());
  let connections = 0;
  const upstreams: Awaited<ReturnType<typeof connectOrigin>>[] = [];
  let redirect: { url: string; certificate: string } | undefined;
  const proxy = createRelayClientProxy(
    {
      gatewayUrl: gateway.url,
      gatewayCa: gateway.certificate,
      gatewayFingerprint: gateway.fingerprint,
      expectedGatewayToken: "fixture-token",
      adaptivePath,
    },
    {
      stallMs,
      connect: async (...args) => {
        connections++;
        if (redirect) {
          args[1] = `${gateway.certificate}\n${redirect.certificate}`;
          args[5] = "127.0.0.1";
          args[6] = Number(new URL(redirect.url).port);
        }
        const stream = await connectOrigin(...args);
        upstreams.push(stream);
        return stream;
      },
    },
  );
  cleanup.push(() => proxy.close());
  const url = await listen(proxy.server);
  return {
    gateway,
    proxy,
    url,
    upstreams,
    connections: () => connections,
    redirect: (peer: { url: string; certificate: string }) => {
      redirect = peer;
    },
  };
}

async function response(
  url: string,
  options: { body?: string; token?: string; method?: string } = {},
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    // A new downstream connection per request proves the upstream pool owns reuse.
    const req = request(
      url,
      {
        agent: false,
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers: { authorization: `Bearer ${options.token ?? "fixture-token"}` },
      },
      resolve,
    );
    req.on("error", reject);
    req.end(options.body);
  });
}
async function read(reply: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of reply) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}

test("sequential HTTP requests reuse verified TLS across separate downstream connections", async () => {
  const f = await setup();
  for (let index = 0; index < 3; index++) {
    const reply = await response(`${f.url}/request-${index}`, { body: `payload-${index}` });
    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(await read(reply))).toMatchObject({
      path: `/request-${index}`,
      body: `payload-${index}`,
      method: "POST",
    });
    expect(reply.headers["x-omnesis-relay-session"]).toBeUndefined();
  }
  expect(f.connections()).toBe(1);
  expect(f.gateway.requests).toHaveLength(3);
});

test("a streaming response cannot share its connection with another request", async () => {
  const f = await setup();
  const stream = await response(`${f.url}/stream`);
  stream.on("error", () => {});
  const [initial] = await once(stream, "data");
  expect(initial.toString()).toBe("data: first\n\n");
  const body = "parallel binary request";
  const other = await response(`${f.url}/binary`, { body });
  expect(other.statusCode).toBe(201);
  expect(await read(other)).toBe(body);
  expect(stream.complete).toBe(false);
  expect(stream.destroyed).toBe(false);
  expect(f.connections()).toBe(2);
  stream.destroy();
});

test("a gateway closing its idle connection causes a fresh verified connection", async () => {
  const f = await setup();
  await read(await response(`${f.url}/first`));
  expect(f.connections()).toBe(1);
  f.gateway.server.closeIdleConnections();
  // Wait for the peer's FIN to reach the pool rather than racing a legitimate reset.
  await until(() => f.upstreams.every((stream) => stream.destroyed));
  const reply = await response(`${f.url}/after-close`);
  expect(JSON.parse(await read(reply)).path).toBe("/after-close");
  expect(f.connections()).toBe(2);
});

test("a warmed connection never bypasses per-request credential checks", async () => {
  const f = await setup();
  await read(await response(`${f.url}/authorized`));
  const refused = await response(`${f.url}/forbidden`, { token: "other-device-token" });
  expect(refused.statusCode).toBe(403);
  await read(refused);
  expect(f.gateway.requests.map((req) => req.path)).toEqual(["/authorized"]);
  await read(await response(`${f.url}/authorized-again`));
  expect(f.connections()).toBe(1);
});

test("an interrupted upload discards its upstream without replaying the mutation", async () => {
  const f = await setup();
  await read(await response(`${f.url}/warm`));
  let uploads = 0;
  let aborted = false;
  f.gateway.server.on("request", (req) => {
    if (req.url !== "/partial-upload") return;
    uploads++;
    req.once("aborted", () => {
      aborted = true;
    });
  });
  const upload = request(`${f.url}/partial-upload`, {
    method: "POST",
    agent: false,
    headers: {
      authorization: "Bearer fixture-token",
      "content-length": "100000",
    },
  });
  upload.on("error", () => {});
  upload.write("first chunk");
  await until(() => uploads === 1);
  upload.destroy();
  await until(() => aborted);
  const next = await response(`${f.url}/after-abort`);
  expect(JSON.parse(await read(next)).path).toBe("/after-abort");
  expect(uploads).toBe(1);
  expect(f.connections()).toBe(2);
});

test("closing the proxy tears down both idle pooled and streaming connections", async () => {
  const f = await setup();
  const stream = await response(`${f.url}/stream`);
  stream.on("error", () => {});
  await once(stream, "data");
  await read(await response(`${f.url}/idle`));
  expect(f.connections()).toBe(2);
  const closed = once(stream, "close");
  // once also rejects on error; an intentionally truncated response can emit one.
  const settled = closed.catch(() => {});
  await f.proxy.close();
  await settled;
  expect(stream.complete).toBe(false);
  expect(stream.destroyed).toBe(true);
  await until(() => f.upstreams.every((stream) => stream.destroyed));
});

test("an upstream Connection: close response is never returned to the pool", async () => {
  const f = await setup();
  f.gateway.server.removeAllListeners("request");
  f.gateway.server.on("request", (req, res) => {
    req.resume();
    res.writeHead(200, { connection: "close" });
    res.end(req.url);
  });
  expect(await read(await response(`${f.url}/first`))).toBe("/first");
  expect(await read(await response(`${f.url}/second`))).toBe("/second");
  expect(f.connections()).toBe(2);
});

test("a response sent before its upload completes cannot leave a reusable upstream", async () => {
  const f = await setup();
  let uploads = 0;
  f.gateway.server.removeAllListeners("request");
  f.gateway.server.on("request", (req, res) => {
    req.on("error", () => {});
    if (req.url === "/early") {
      uploads++;
      res.end("early response");
    } else {
      req.resume();
      res.end("later response");
    }
  });
  const early = new Promise<IncomingMessage>((resolve, reject) => {
    const upload = request(
      `${f.url}/early`,
      {
        method: "POST",
        agent: false,
        headers: { authorization: "Bearer fixture-token", "content-length": "100000" },
      },
      resolve,
    );
    upload.on("error", reject);
    upload.write("partial upload");
  });
  expect(await read(await early)).toBe("early response");
  await until(() => f.upstreams[0]!.destroyed);
  expect(await read(await response(`${f.url}/later`))).toBe("later response");
  expect(uploads).toBe(1);
  expect(f.connections()).toBe(2);
});

test("an incomplete response is dropped and its request is never replayed", async () => {
  const f = await setup();
  let requests = 0;
  let truncate: (() => void) | undefined;
  f.gateway.server.removeAllListeners("request");
  f.gateway.server.on("request", (req, res) => {
    req.resume();
    requests++;
    if (req.url === "/truncated") {
      res.writeHead(200, { "content-length": "100" });
      res.write("partial");
      truncate = () => res.destroy();
    } else res.end("complete");
  });
  const partial = await response(`${f.url}/truncated`);
  const body = read(partial);
  const refused = expect(body).rejects.toThrow();
  truncate!();
  await refused;
  expect(requests).toBe(1);
  expect(await read(await response(`${f.url}/later`))).toBe("complete");
  expect(requests).toBe(2);
  expect(f.connections()).toBe(2);
});

test("an HTTP failure never replays a completed mutation", async () => {
  const f = await setup();
  await read(await response(`${f.url}/warm`));
  const failed = await response(`${f.url}/disconnect`, { body: "apply this mutation once" });
  expect(failed.statusCode).toBe(502);
  await read(failed);
  expect(f.gateway.requests.filter((req) => req.path === "/disconnect")).toHaveLength(1);
  expect(JSON.parse(await read(await response(`${f.url}/later`))).path).toBe("/later");
  expect(f.connections()).toBe(2);
});

test("redialing after a cached stream closes verifies the pin before sending credentials", async () => {
  const f = await setup();
  await read(await response(`${f.url}/warm`));
  const replacement = await echoGateway();
  cleanup.push(() => replacement.close());
  f.gateway.server.closeIdleConnections();
  await until(() => f.upstreams.every((stream) => stream.destroyed));
  f.redirect(replacement);
  const refused = await response(`${f.url}/wrong-gateway`);
  expect(refused.statusCode).toBe(502);
  await read(refused);
  expect(f.connections()).toBe(2);
  expect(replacement.requests).toHaveLength(0);
});

test.each(["identity", "authorization"] as const)(
  "%s refusal closes idle and active HTTP connections and blocks subsequent requests",
  async (reason) => {
    let refused = false;
    const path = new AdaptiveGatewayPath({
      candidates: [],
      probe: async () => {},
      refresh: async () => {
        if (refused) {
          if (reason === "identity") throw new GatewayTlsIdentityRefused("Gateway key refused");
          throw new GatewayRequestRefused(401);
        }
        return [];
      },
    });
    const f = await setup(path);
    await path.check();
    const stream = await response(`${f.url}/stream`);
    stream.on("error", () => {});
    await once(stream, "data");
    await read(await response(`${f.url}/warm`));
    await read(await response(`${f.url}/reuse`));
    expect(f.connections()).toBe(2);
    const before = f.gateway.requests.length;
    const closed = once(stream, "close").catch(() => {});
    refused = true;
    await path.check();
    expect(() => path.assertUsable()).toThrow("Repair pairing");
    await closed;
    expect(stream.destroyed).toBe(true);
    expect(stream.complete).toBe(false);
    await until(() => f.upstreams.every((upstream) => upstream.destroyed));
    const blocked = await response(`${f.url}/blocked`);
    expect(blocked.statusCode).toBe(502);
    await read(blocked);
    expect(f.gateway.requests).toHaveLength(before);
    expect(f.connections()).toBe(2);
  },
);

test("cancellation while a cached acquisition returns discards the lease before forwarding a mutation", async () => {
  const f = await setup();
  await read(await response(`${f.url}/warm`));
  const cached = f.upstreams[0]!;
  expect(f.connections()).toBe(1);
  const actualAcquire = HttpUpstreamPool.prototype.acquire;
  let caller: ReturnType<typeof request> | undefined;
  vi.spyOn(HttpUpstreamPool.prototype, "acquire").mockImplementation(async function (
    this: HttpUpstreamPool,
    signal,
  ) {
    const lease = await actualAcquire.call(this, signal);
    expect(lease.stream).toBe(cached);
    expect(lease.stream.destroyed).toBe(false);
    // The caller leaves after the cache has handed out a lease but before the
    // request handler resumes. Its closed response must discard that lease.
    caller!.destroy();
    await until(() => signal.aborted);
    return lease;
  });
  const cancelled = new Promise<IncomingMessage>((resolve, reject) => {
    caller = request(
      `${f.url}/cancelled-mutation`,
      {
        method: "POST",
        agent: false,
        headers: { authorization: "Bearer fixture-token" },
      },
      resolve,
    );
    caller.on("error", reject);
    caller.end("must not be forwarded");
  });
  await expect(cancelled).rejects.toThrow();
  await until(() => cached.destroyed);
  expect(f.gateway.requests.map((req) => req.path)).toEqual(["/warm"]);
  expect(f.connections()).toBe(1);
});

test("a reused TLS connection retains upload stall detection while permitting a quiet response", async () => {
  const stallMs = 2_000;
  const f = await setup(undefined, stallMs);
  let uploads = 0;
  f.gateway.server.removeAllListeners("request");
  f.gateway.server.on("request", (req, res) => {
    if (req.url === "/stalled") {
      uploads++;
      // Leaving the body unread fills both peers' buffers, so the adapter holds
      // bytes that the established connection no longer accepts.
      return;
    }
    req.resume();
    if (req.url === "/quiet") {
      // An idle response has no queued upload bytes and must outlive the same timer.
      setTimeout(() => res.end("quiet response"), stallMs * 1.5);
    } else res.end("warm response");
  });
  expect(await read(await response(`${f.url}/warm`))).toBe("warm response");
  const quiet = await response(`${f.url}/quiet`);
  expect(await read(quiet)).toBe("quiet response");
  expect(f.connections()).toBe(1);
  const stalled = await fetch(`${f.url}/stalled`, {
    method: "POST",
    headers: { authorization: "Bearer fixture-token" },
    body: Buffer.alloc(48 * 1024 * 1024),
  }).then(
    (reply) => reply.status,
    () => "closed",
  );
  expect([502, "closed"]).toContain(stalled);
  expect(f.connections()).toBe(1);
  expect(uploads).toBe(1);
  await until(() => f.upstreams[0]!.destroyed);
}, 20_000);
