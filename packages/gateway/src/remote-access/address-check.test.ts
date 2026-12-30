// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:https";
import * as tls from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { generateSelfSigned } from "../tls.js";
import {
  ADDRESS_CHECK_PATH,
  AddressChecks,
  certificateSentence,
  type AddressCheckDeps,
} from "./address-check.js";
import type { AddressInfo } from "node:net";

/** The real `connect`, with its idle timeout shortened when a test waits one out. */
const socketTimeout = vi.hoisted(() => ({ ms: null as number | null }));
vi.mock("node:tls", async (original) => {
  const real = await original<typeof import("node:tls")>();
  return {
    ...real,
    connect: (options: import("node:tls").ConnectionOptions) => {
      const socket = real.connect(options);
      const setTimeout = socket.setTimeout.bind(socket);
      socket.setTimeout = (ms, done) => setTimeout(socketTimeout.ms ?? ms, done);
      return socket;
    },
  };
});

/** An address that forwards to `answer`, which stands for whatever serves there. */
function deps(
  over: Partial<AddressCheckDeps> & {
    answer?: (path: string) => Promise<{ status: number; body: string }>;
  } = {},
) {
  let now = 1_000;
  const checks: { value?: AddressChecks } = {};
  const base: AddressCheckDeps = {
    resolve: async () => "203.0.113.7",
    certificateProblem: async () => null,
    fetch: async (url) => {
      const path = new URL(url).pathname;
      const reply = over.answer
        ? await over.answer(path)
        : // This gateway, behind the address: it answers the nonce it issued.
          checks.value!.answer(path.slice(ADDRESS_CHECK_PATH.length + 1))
          ? { status: 200, body: path.slice(ADDRESS_CHECK_PATH.length + 1) }
          : { status: 404, body: "" };
      return { status: reply.status, text: async () => reply.body };
    },
    now: () => now,
    ...over,
  };
  checks.value = new AddressChecks(base);
  return { checks: checks.value, advance: (ms: number) => (now += ms) };
}

describe("AddressChecks", () => {
  test("an address that resolves, has a valid certificate and reaches this gateway passes every step", async () => {
    const { checks } = deps();
    const result = await checks.check("https://omnesis.example.org/some/path");
    expect(result.url).toBe("https://omnesis.example.org");
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => [s.id, s.ok])).toEqual([
      ["resolves", true],
      ["certificate", true],
      ["answers", true],
    ]);
    expect(result.steps[0]!.detail).toContain("203.0.113.7");
  });

  test("stops at a name that does not resolve", async () => {
    const certificateProblem = vi.fn();
    const { checks } = deps({
      resolve: async () => Promise.reject(new Error("ENOTFOUND")),
      certificateProblem,
    });
    const result = await checks.check("https://missing.example.org");
    expect(result.ok).toBe(false);
    expect(result.steps).toEqual([expect.objectContaining({ id: "resolves", ok: false })]);
    expect(certificateProblem).not.toHaveBeenCalled();
  });

  test("an IPv6 literal is resolved and verified without its brackets", async () => {
    const seen: string[] = [];
    const { checks } = deps({
      resolve: async (host) => (seen.push(host), host),
      certificateProblem: async (host) => (seen.push(host), null),
    });
    await checks.check("https://[2001:db8::7]:8443");
    expect(seen).toEqual(["2001:db8::7", "2001:db8::7"]);
  });

  test("a TLS failure is told as a fixed sentence, never what the far end sent", () => {
    const failure = (code: string) =>
      Object.assign(new Error(`Hostname/IP does not match: DNS:internal.example.net`), { code });
    expect(certificateSentence(failure("ERR_TLS_CERT_ALTNAME_INVALID"))).toBe(
      "It is for a different name.",
    );
    expect(certificateSentence(failure("CERT_HAS_EXPIRED"))).toBe("It has expired.");
    expect(certificateSentence(failure("DEPTH_ZERO_SELF_SIGNED_CERT"))).toBe(
      "It is not from an authority this computer trusts.",
    );
    expect(certificateSentence(failure("ECONNREFUSED"))).toBe(
      "Nothing accepted a connection there.",
    );
    expect(certificateSentence(failure("SOMETHING_ELSE"))).toBe("It could not be verified.");
  });

  test("stops at a certificate the platform does not accept, naming why", async () => {
    const { checks } = deps({ certificateProblem: async () => "self-signed certificate" });
    const result = await checks.check("https://omnesis.example.org:8443");
    expect(result.steps.at(-1)).toEqual({
      id: "certificate",
      ok: false,
      detail: "The certificate was not accepted: self-signed certificate",
    });
  });

  test("something else answering at the address is not this gateway", async () => {
    const { checks } = deps({ answer: async () => ({ status: 200, body: "a different server" }) });
    const result = await checks.check("https://omnesis.example.org");
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ id: "answers", ok: false });
    expect(result.steps.at(-1)!.detail).toContain("200");
  });

  test("an address that does not answer in time fails the last step", async () => {
    const { checks } = deps({ fetch: async () => Promise.reject(new Error("aborted")) });
    const result = await checks.check("https://omnesis.example.org");
    expect(result.steps.at(-1)).toEqual({
      id: "answers",
      ok: false,
      detail: "The address did not answer in time.",
    });
  });

  test("a nonce is answered once, only while current, and never one this gateway did not issue", async () => {
    let issued = "";
    const { checks } = deps({
      answer: async (path) => {
        issued = path.slice(ADDRESS_CHECK_PATH.length + 1);
        return { status: 404, body: "" };
      },
    });
    expect(checks.answer("never-issued-nonce-value")).toBe(false);
    await checks.check("https://omnesis.example.org");
    // The check spends its nonce when it ends, answered or not.
    expect(checks.answer(issued)).toBe(false);
  });

  test("an issued nonce expires", async () => {
    let issued = "";
    let delay = 0;
    const { checks, advance } = deps({
      answer: async (path) => {
        issued = path.slice(ADDRESS_CHECK_PATH.length + 1);
        advance(delay);
        return { status: 200, body: checks.answer(issued) ? issued : "" };
      },
    });
    delay = 31_000;
    const late = await checks.check("https://omnesis.example.org");
    expect(late.steps.at(-1)).toMatchObject({ id: "answers", ok: false });
  });
});

describe("AddressChecks, its bounds", () => {
  const issued: string[] = [];
  /** An address that takes the question and never answers it, until its signal aborts. */
  const silent = (
    onAsked: (nonce: string) => void = (nonce) => issued.push(nonce),
  ): AddressCheckDeps["fetch"] => {
    return (url, signal) => {
      onAsked(new URL(url).pathname.slice(ADDRESS_CHECK_PATH.length + 1));
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    };
  };
  afterEach(() => {
    issued.length = 0;
    vi.useRealTimers();
  });

  test("an address that never answers is given up on after eight seconds", async () => {
    vi.useFakeTimers();
    const { checks } = deps({ fetch: silent() });
    const result = checks.check("https://omnesis.example.org");
    const settled = vi.fn();
    void result.then(settled);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).steps.at(-1)).toMatchObject({ id: "answers", ok: false });
  });

  test("keeps the thirty-two newest questions, and answers no older one", async () => {
    vi.useFakeTimers();
    const { checks } = deps({ fetch: silent() });
    const running = Array.from({ length: 33 }, () => checks.check("https://omnesis.example.org"));
    await vi.advanceTimersByTimeAsync(0);
    expect(issued).toHaveLength(33);
    expect(checks.answer(issued[0]!)).toBe(false);
    expect(checks.answer(issued[1]!)).toBe(true);
    expect(checks.answer(issued[32]!)).toBe(true);
    await vi.advanceTimersByTimeAsync(8_000);
    await Promise.all(running);
  });

  test("a new question clears the ones whose time is up", async () => {
    vi.useFakeTimers();
    const { checks, advance } = deps({ fetch: silent() });
    const first = checks.check("https://omnesis.example.org");
    await vi.advanceTimersByTimeAsync(0);
    advance(30_000);
    const second = checks.check("https://omnesis.example.org");
    await vi.advanceTimersByTimeAsync(0);
    expect(checks.answer(issued[0]!)).toBe(false);
    expect(checks.answer(issued[1]!)).toBe(true);
    await vi.advanceTimersByTimeAsync(8_000);
    await Promise.all([first, second]);
  });
});

describe("AddressChecks against a real server", () => {
  let server: Server;
  let origin: string;
  let certificate: string;
  let reply: (nonce: string) => { status: number; body: string };
  const trusted = tls.getCACertificates("default");

  beforeAll(async () => {
    const material = await generateSelfSigned();
    certificate = material.cert;
    server = createServer({ cert: material.cert, key: material.key }, (request, response) => {
      const { status, body } = reply(request.url!.slice(ADDRESS_CHECK_PATH.length + 1));
      response.writeHead(
        status,
        status === 302 ? { location: "https://elsewhere.example.org" } : {},
      );
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
    origin = `https://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  afterEach(() => {
    tls.setDefaultCACertificates(trusted);
    vi.unstubAllGlobals();
    socketTimeout.ms = null;
  });

  test("a certificate this computer does not trust stops the check, naming why", async () => {
    const result = await new AddressChecks().check(origin);
    expect(result.ok).toBe(false);
    expect(result.steps.map((step) => [step.id, step.ok])).toEqual([
      ["resolves", true],
      ["certificate", false],
    ]);
    expect(result.steps[1]!.detail).toBe(
      "The certificate was not accepted: It is not from an authority this computer trusts.",
    );
  });

  test("a trusted certificate and this gateway's own answer pass every step", async () => {
    tls.setDefaultCACertificates([...trusted, certificate]);
    const checks = new AddressChecks();
    reply = (nonce) =>
      checks.answer(nonce) ? { status: 200, body: `${nonce}\n` } : { status: 404, body: "" };
    expect(await checks.check(origin)).toMatchObject({ url: origin, ok: true });
  });

  test("a redirect is not followed, and a long answer is not this gateway's", async () => {
    tls.setDefaultCACertificates([...trusted, certificate]);
    reply = () => ({ status: 302, body: "" });
    expect((await new AddressChecks().check(origin)).steps.at(-1)!.detail).toContain("(302)");
    reply = (nonce) => ({ status: 200, body: `${nonce}${"x".repeat(100_000)}` });
    expect((await new AddressChecks().check(origin)).steps.at(-1)).toMatchObject({
      id: "answers",
      ok: false,
    });
  });

  test("an answer is read no further than a nonce needs, whatever ending the read does", async () => {
    tls.setDefaultCACertificates([...trusted, certificate]);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          pulled += 1;
          controller.enqueue(new Uint8Array(100).fill(120));
        },
        cancel: () => Promise.reject(new Error("the far end is gone")),
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal("fetch", async () => new Response(endless));
    expect((await new AddressChecks().check(origin)).steps.at(-1)!.detail).toContain(
      "Something answered (200)",
    );
    expect(pulled).toBe(2);
  });

  test("an answer with no body at all is not this gateway's", async () => {
    tls.setDefaultCACertificates([...trusted, certificate]);
    vi.stubGlobal("fetch", async () => new Response(null));
    expect((await new AddressChecks().check(origin)).steps.at(-1)!.detail).toContain(
      "Something answered (200)",
    );
  });

  test("a server that accepts and then says nothing is given up on", async () => {
    const { createServer: createPlain } = await import("node:net");
    const mute = createPlain((socket) => void socket.resume());
    await new Promise<void>((resolve) => mute.listen(0, "localhost", resolve));
    socketTimeout.ms = 20;
    const { port } = mute.address() as AddressInfo;
    const result = await new AddressChecks().check(`https://localhost:${port}`);
    expect(result.steps.at(-1)!.detail).toBe(
      "The certificate was not accepted: Nothing answered in time.",
    );
    await new Promise<void>((resolve) => mute.close(() => resolve()));
  });
});
