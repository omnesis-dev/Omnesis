// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:http";
import { isIP } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createWebhookTransport,
  parseRetryAfter,
  trustedCallbackOriginsFromEnv,
} from "./webhook-transport.js";
import { parseWebhookSecret, signWebhook } from "./webhook-signing.js";

let server: Server;
let origin: string;
let respond: (path: string) => { status: number; body?: string; headers?: Record<string, string> };
let received: Array<{ path: string; headers: Record<string, string | string[] | undefined> }>;

beforeEach(async () => {
  received = [];
  respond = () => ({ status: 200, body: "{}" });
  server = createServer((request, response) => {
    received.push({ path: request.url ?? "", headers: request.headers });
    request.resume();
    request.on("end", () => {
      const reply = respond(request.url ?? "");
      response.writeHead(reply.status, reply.headers);
      response.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("the webhook transport", () => {
  it("refuses plain http and private addresses unless the origin is trusted", async () => {
    const untrusted = createWebhookTransport();
    expect(untrusted.acceptsUrl(`${origin}/hook`)).toBe(false);
    const privateHttps = createWebhookTransport({
      resolve: async () => [{ address: "10.1.2.3", family: 4 }],
    });
    expect(await privateHttps.post("https://hooks.example.com/x", {}, "{}")).toEqual({
      ok: false,
      failure: "connection_refused",
      requestSent: false,
    });
    expect(received).toHaveLength(0);
  });

  it("sends to a private address the owner typed, and plain http only where nothing is public", async () => {
    const loopback = createWebhookTransport({
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    expect(loopback.acceptsUrl(`${origin}/hook`)).toBe(false);
    expect(loopback.acceptsUrl(`${origin}/hook`, { ownerEntered: true })).toBe(true);
    expect(loopback.acceptsUrl("ftp://hooks.example.com/x", { ownerEntered: true })).toBe(false);
    expect(
      loopback.acceptsUrl("https://user:secret@hooks.example.com/x", { ownerEntered: true }),
    ).toBe(false);
    // An app's webhook never reaches the owner's network.
    expect(await loopback.post(`${origin}/hook`, {}, "{}")).toEqual({
      ok: false,
      failure: "connection_refused",
      requestSent: false,
    });
    expect(await loopback.post(`${origin}/hook`, {}, "{}", { ownerEntered: true })).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(received).toHaveLength(1);

    // Plain http to a public address would cross the internet unencrypted.
    const publicHost = createWebhookTransport({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(
      await publicHost.post("http://hooks.example.com/x", {}, "{}", { ownerEntered: true }),
    ).toEqual({ ok: false, failure: "connection_refused", requestSent: false });
    expect(received).toHaveLength(1);
  });

  it("posts to a trusted origin and reports the response", async () => {
    const transport = createWebhookTransport({ trustedOrigins: new Set([origin]) });
    respond = () => ({ status: 200, body: '{"challenge":"abc"}' });
    const result = await transport.post(`${origin}/hook`, { "webhook-id": "msg_1" }, "{}");
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(result.ok && result.body.toString()).toBe('{"challenge":"abc"}');
    expect(received[0]?.headers["webhook-id"]).toBe("msg_1");
    expect(received[0]?.headers["content-type"]).toBe("application/json");
  });

  it.each([
    "8.8.8.8",
    "0.0.0.0",
    "192.0.2.1",
    "224.0.0.1",
    "::ffff:8.8.8.8",
    "::ffff:808:808",
    "64:ff9b::808:808",
    "2002:0808:0808::1",
    "2001:db8::1",
    "ff02::1",
    "::",
  ])("refuses owner HTTP when any DNS answer is non-private: %s", async (address) => {
    // The first answer is our receiver: a faulty check sends locally, never
    // to the second address. Every answer must pass before any POST is sent.
    const transport = createWebhookTransport({
      resolve: async () => [
        { address: "127.0.0.1", family: 4 },
        { address, family: isIP(address) as 4 | 6 },
      ],
    });
    expect(await transport.post(`${origin}/hook`, {}, "{}", { ownerEntered: true })).toEqual({
      ok: false,
      failure: "connection_refused",
      requestSent: false,
    });
    expect(received).toHaveLength(0);
  });

  it.each([
    "10.2.3.4",
    "100.64.0.1",
    "127.0.0.2",
    "169.254.1.2",
    "172.16.0.1",
    "192.168.0.1",
    "::1",
    "fd7a:115c:a1e0::1",
    "fe80::1",
    "::ffff:10.2.3.4",
  ])("allows owner HTTP with only local-network answers: %s", async (address) => {
    const transport = createWebhookTransport({
      resolve: async () => [
        { address: "127.0.0.1", family: 4 },
        { address, family: isIP(address) as 4 | 6 },
      ],
    });
    expect(await transport.post(`${origin}/hook`, {}, "{}", { ownerEntered: true })).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(received).toHaveLength(1);
  });

  it("keeps owner HTTPS available even when another answer is public", async () => {
    let connected = false;
    server.once("connection", () => {
      connected = true;
    });
    const transport = createWebhookTransport({
      resolve: async () => [
        { address: "127.0.0.1", family: 4 },
        { address: "::ffff:8.8.8.8", family: 6 },
      ],
    });
    // This HTTP receiver cannot finish TLS. Reaching it proves the address
    // policy allowed HTTPS without weakening certificate verification.
    expect(
      await transport.post(origin.replace("http:", "https:"), {}, "{}", { ownerEntered: true }),
    ).toMatchObject({ ok: false, failure: "connection_refused" });
    expect(connected).toBe(true);
    expect(received).toHaveLength(0);
  });

  it("keeps private mapped IPv4 reachable over owner HTTP", async () => {
    const transport = createWebhookTransport({
      resolve: async () => [{ address: "::ffff:127.0.0.1", family: 6 }],
    });
    expect(await transport.post(`${origin}/hook`, {}, "{}", { ownerEntered: true })).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(received).toHaveLength(1);
  });

  it("treats a redirect and errors as failures, by category", async () => {
    const transport = createWebhookTransport({ trustedOrigins: new Set([origin]) });
    respond = () => ({ status: 302, headers: { Location: "http://127.0.0.1:1/" } });
    expect(await transport.post(`${origin}/hook`, {}, "{}")).toMatchObject({
      ok: false,
      failure: "http_4xx",
      status: 302,
    });
    respond = () => ({ status: 503 });
    expect(await transport.post(`${origin}/hook`, {}, "{}")).toMatchObject({
      ok: false,
      failure: "http_5xx",
    });
    expect(received).toHaveLength(2);
  });

  it("reads Retry-After on 429 and 503 only", async () => {
    const transport = createWebhookTransport({ trustedOrigins: new Set([origin]) });
    respond = () => ({ status: 429, headers: { "Retry-After": "120" } });
    expect(await transport.post(`${origin}/hook`, {}, "{}")).toMatchObject({
      ok: false,
      status: 429,
      retryAfterMs: 120_000,
    });
    respond = () => ({ status: 500, headers: { "Retry-After": "120" } });
    expect(await transport.post(`${origin}/hook`, {}, "{}")).not.toHaveProperty("retryAfterMs");
  });

  it("parses Retry-After as seconds or an HTTP date", () => {
    const now = Date.parse("2026-03-04T10:00:00Z");
    expect(parseRetryAfter("30", now)).toBe(30_000);
    expect(parseRetryAfter("Wed, 04 Mar 2026 10:01:00 GMT", now)).toBe(60_000);
    expect(parseRetryAfter("Wed, 04 Mar 2026 09:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter("soon", now)).toBeNull();
    expect(parseRetryAfter(undefined, now)).toBeNull();
  });

  it("gives up after its timeout", async () => {
    respond = () => {
      throw new Error("unreachable");
    };
    server.removeAllListeners("request");
    server.on("request", () => {
      // Never answers.
    });
    const transport = createWebhookTransport({ trustedOrigins: new Set([origin]), timeoutMs: 100 });
    // The connection was made, so the request may have reached the receiver.
    expect(await transport.post(`${origin}/hook`, {}, "{}")).toEqual({
      ok: false,
      failure: "timeout",
      requestSent: true,
    });
  });

  it("reads trusted origins from the environment", () => {
    expect([
      ...trustedCallbackOriginsFromEnv("http://127.0.0.1:4100/hooks, not a url,https://x.example"),
    ]).toEqual(["http://127.0.0.1:4100", "https://x.example"]);
  });
});

describe("webhook signing", () => {
  it("accepts only whsec_ secrets of 24 to 64 bytes", () => {
    expect(parseWebhookSecret(`whsec_${Buffer.alloc(24).toString("base64")}`)).not.toBeNull();
    expect(parseWebhookSecret(`whsec_${Buffer.alloc(23).toString("base64")}`)).toBeNull();
    expect(parseWebhookSecret(`whsec_${Buffer.alloc(65).toString("base64")}`)).toBeNull();
    expect(parseWebhookSecret(Buffer.alloc(32).toString("base64"))).toBeNull();
    expect(parseWebhookSecret("whsec_not base64!")).toBeNull();
  });

  it("matches the Standard Webhooks reference signature", () => {
    // The worked example published in the Standard Webhooks specification.
    // The prefix is joined at run time because secret scanners read the
    // whole literal as a Stripe signing secret; this key is public and signs
    // nothing real.
    const referenceSecret = ["whsec", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"].join("_");
    expect(
      signWebhook({
        secrets: [referenceSecret],
        webhookId: "msg_p5jXN8AQM9LWM0D4loKWxJek",
        timestampSeconds: 1614265330,
        body: '{"test": 2432232314}',
      }),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("signs once per secret so a rotation verifies under either", () => {
    const a = `whsec_${Buffer.alloc(32, 1).toString("base64")}`;
    const b = `whsec_${Buffer.alloc(32, 2).toString("base64")}`;
    const header = signWebhook({
      secrets: [a, b],
      webhookId: "msg_1",
      timestampSeconds: 1,
      body: "{}",
    });
    expect(header.split(" ")).toHaveLength(2);
    expect(header.split(" ").every((part) => part.startsWith("v1,"))).toBe(true);
  });
});
