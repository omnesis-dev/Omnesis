// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WEB_CAPTURE_RULES,
  type WebCaptureGatewayAddress,
  type WebCapturePolicy,
} from "@omnesis/provider-web/capture-policy";
import { GatewayRoute, usesRelay } from "./gateway-route.js";

const PAIRED = "https://gateway.tailnet.example.com";
const RELAY = "https://g-example.relay.example.com";
const LISTED: WebCaptureGatewayAddress[] = [
  { origin: RELAY, via: "relay" },
  { origin: PAIRED, via: "direct" },
];
const PAIRING = { gatewayUrl: PAIRED, deviceId: "browser-1" };

/** `another-gateway` is an Omnesis gateway this browser is not paired with. */
type Behaviour =
  "up" | "down" | "silent" | "not-the-gateway" | "another-gateway" | { status: number };
const CHECKS = ["/health", "/devices/gateway-proof"];

function policy(gatewayAddresses?: unknown): WebCapturePolicy {
  return {
    updatedAt: "",
    pause: null,
    excludedDomains: [],
    ownedDomains: [],
    rules: DEFAULT_WEB_CAPTURE_RULES,
    removedPages: [],
    removedPagesTruncated: false,
    ...(gatewayAddresses === undefined
      ? {}
      : { gatewayAddresses: gatewayAddresses as WebCaptureGatewayAddress[] }),
  };
}

/** A network of addresses, each behaving as told, and one browser's storage. */
function world() {
  const network: Record<string, Behaviour> = { [PAIRED]: "up", [RELAY]: "up" };
  const requests: Array<{ url: string; method: string; authorized: boolean }> = [];
  const state = {
    stored: undefined as unknown,
    pairing: PAIRING as typeof PAIRING | null,
    permitted: (_origin: string) => true,
  };
  const send = vi.fn((input: string, init: RequestInit = {}): Promise<Response> => {
    const { origin, pathname } = new URL(input);
    const authorized = new Headers(init.headers).has("authorization");
    requests.push({ url: input, method: init.method ?? "GET", authorized });
    const behaviour = network[origin] ?? "down";
    if (behaviour === "down") return Promise.reject(new TypeError("Failed to fetch"));
    if (behaviour === "silent") {
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
    if (behaviour === "not-the-gateway") {
      return Promise.resolve(new Response("not found", { status: 404 }));
    }
    if (pathname === "/health") {
      return Promise.resolve(Response.json({ status: "ok", version: "1.2.3" }));
    }
    if (pathname === "/devices/gateway-proof") {
      return Promise.resolve(
        new Response(null, { status: behaviour === "another-gateway" ? 404 : 200 }),
      );
    }
    const status =
      behaviour === "up" ? 200 : behaviour === "another-gateway" ? 401 : behaviour.status;
    return Promise.resolve(Response.json({ from: origin }, { status }));
  });
  /** A worker over the same storage; Chrome starts one whenever it likes. */
  const wake = () =>
    new GatewayRoute({
      pairing: () => Promise.resolve(state.pairing),
      read: () => Promise.resolve(state.stored),
      write: (record) => Promise.resolve(void (state.stored = record ?? undefined)),
      fetch: send as unknown as typeof fetch,
      proves: (origin, _pairing, signal) =>
        send(`${origin}/devices/gateway-proof`, { method: "POST", signal }).then(
          ({ status }) => status === 200,
          () => false,
        ),
      permitted: (origin) => Promise.resolve(state.permitted(origin)),
    });
  const sent = () => requests.filter(({ url }) => !CHECKS.includes(new URL(url).pathname));
  const authorizedAt = (origin: string) =>
    requests.some(({ url, authorized }) => url.startsWith(origin) && authorized);
  return { network, requests, sent, authorizedAt, state, wake, send };
}

const INIT = { method: "POST", headers: { authorization: "Bearer token" }, body: "{}" };
async function from(route: GatewayRoute, init: RequestInit = INIT): Promise<string> {
  const response = await route.fetch(`${PAIRED}/documents`, init);
  return ((await response.json()) as { from: string }).from;
}

/** A network that takes this long, on the test's own clock. */
const clock = (ms: number): Promise<void> =>
  // stability-ok: every case runs on fake timers, which `through` advances
  new Promise((resolve) => setTimeout(resolve, ms));

/** Let a promise finish while the clock runs. */
async function through<T>(work: Promise<T>, ms = 10_000): Promise<T> {
  work.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(ms);
  return work;
}

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 0, 15, 10) }));
afterEach(() => vi.useRealTimers());

async function learned(listed: unknown = LISTED) {
  const setup = world();
  const route = setup.wake();
  await route.learn(PAIRING, policy(listed));
  return { ...setup, route };
}

describe("with one known address", () => {
  it("sends the request as it was made, and checks nothing when it fails", async () => {
    const { wake, network, requests } = world();
    const route = wake();
    await expect(from(route)).resolves.toBe(PAIRED);
    network[PAIRED] = "down";
    await expect(from(route)).rejects.toThrow("Failed to fetch");
    expect(requests).toHaveLength(2);
  });

  it("leaves a request to anywhere but the paired gateway alone", async () => {
    const { route, requests } = await learned();
    await route.fetch("https://g-other.relay.example.com/documents").catch(() => undefined);
    expect(requests.map(({ url }) => url)).toEqual(["https://g-other.relay.example.com/documents"]);
  });
});

describe("failing over", () => {
  it("sends a request that got no connection once more through the relay", async () => {
    const { route, network, sent, state } = await learned();
    network[PAIRED] = "down";
    await expect(through(from(route))).resolves.toBe(RELAY);
    expect(sent().map(({ url }) => new URL(url).origin)).toEqual([PAIRED, RELAY]);
    expect(usesRelay(PAIRING, state.stored)).toBe(true);
  });

  it("has a new address prove who it is without the credential before it gets one", async () => {
    const { route, network, requests } = await learned();
    network[PAIRED] = "down";
    await through(from(route));
    const relay = requests.filter(({ url }) => url.startsWith(RELAY));
    expect(relay.map(({ url, authorized }) => [new URL(url).pathname, authorized])).toEqual([
      ["/devices/gateway-proof", false],
      ["/documents", true],
    ]);
  });

  it.each(["not-the-gateway", "another-gateway"] as const)(
    "never sends the credential to an address that is %s",
    async (behaviour) => {
      const { route, network, state, authorizedAt } = await learned();
      network[PAIRED] = "down";
      network[RELAY] = behaviour;
      await expect(through(from(route))).rejects.toThrow("Failed to fetch");
      expect(authorizedAt(RELAY)).toBe(false);
      expect(usesRelay(PAIRING, state.stored)).toBe(false);
    },
  );

  it("gives up on an address that says nothing in under three seconds", async () => {
    const { route, network } = await learned();
    network[PAIRED] = "silent";
    const answer = from(route);
    await expect(through(answer, 3_000)).resolves.toBe(RELAY);
  });

  it("keeps waiting for a slow answer while the address still answers its check", async () => {
    const { route, send, sent } = await learned();
    const answered = send.getMockImplementation()!;
    send.mockImplementation(async (input, init) => {
      if (!input.endsWith("/health") && !input.endsWith("/gateway-proof")) {
        await clock(8_000);
      }
      return answered(input, init);
    });
    await expect(through(from(route))).resolves.toBe(PAIRED);
    expect(sent()).toHaveLength(1);
  });

  it.each([401, 403, 404, 409, 429, 500, 503])(
    "takes a %i from the gateway as its answer",
    async (status) => {
      const { route, network, sent, state } = await learned();
      network[PAIRED] = { status };
      const response = await through(route.fetch(`${PAIRED}/documents`, INIT));
      expect(response.status).toBe(status);
      expect(sent()).toHaveLength(1);
      expect(usesRelay(PAIRING, state.stored)).toBe(false);
    },
  );

  it("moves on when the name answers but no longer serves the gateway", async () => {
    const { route, network } = await learned();
    network[PAIRED] = "not-the-gateway";
    await expect(through(from(route))).resolves.toBe(RELAY);
  });

  it.each(["POST", "PATCH"])("moves a %s on when such a name is slow to answer", async (method) => {
    const { route, network, send } = await learned();
    network[PAIRED] = "not-the-gateway";
    const answered = send.getMockImplementation()!;
    send.mockImplementation(async (input, init) => {
      if (input.startsWith(PAIRED)) await clock(1_300);
      return answered(input, init);
    });
    await expect(through(from(route, { ...INIT, method }))).resolves.toBe(RELAY);
  });

  it("returns the gateway's own 404 however late it comes", async () => {
    const { route, network, send, sent } = await learned();
    network[PAIRED] = { status: 404 };
    const answered = send.getMockImplementation()!;
    send.mockImplementation(async (input, init) => {
      if (!input.endsWith("/health")) await clock(1_300);
      return answered(input, init);
    });
    const response = await through(route.fetch(`${PAIRED}/documents`, INIT));
    expect(response.status).toBe(404);
    expect(sent()).toHaveLength(1);
  });

  it("does not repeat an edit the first address may have applied, but moves the next one", async () => {
    const { route, network, sent } = await learned();
    network[PAIRED] = "down";
    const edit = { ...INIT, method: "PATCH" };
    await expect(through(from(route, edit))).rejects.toThrow("Failed to fetch");
    expect(sent()).toHaveLength(1);
    await expect(through(from(route, edit))).resolves.toBe(RELAY);
  });

  it("does not repeat a request its caller gave up on, yet remembers the way that works", async () => {
    const { route, network, sent, state } = await learned();
    network[PAIRED] = "silent";
    const caller = new AbortController();
    const answer = from(route, { ...INIT, signal: caller.signal });
    setTimeout(() => caller.abort(new Error("given up")), 1_100);
    await expect(through(answer)).rejects.toThrow();
    expect(sent()).toHaveLength(1);
    expect(usesRelay(PAIRING, state.stored)).toBe(true);
  });

  it("looks once for requests that fail together", async () => {
    const { route, network, requests } = await learned();
    network[PAIRED] = "down";
    await through(Promise.all([from(route), from(route), from(route)]));
    expect(requests.filter(({ url }) => url === `${RELAY}/devices/gateway-proof`)).toHaveLength(1);
  });

  it("fails as before when no address answers, and stays where it is", async () => {
    const { route, network, state } = await learned();
    network[PAIRED] = "down";
    network[RELAY] = "down";
    await expect(through(from(route))).rejects.toThrow("Failed to fetch");
    expect(usesRelay(PAIRING, state.stored)).toBe(false);
  });

  it("never uses an address Chrome does not let the extension reach", async () => {
    const { route, network, state, requests } = await learned();
    state.permitted = (origin) => origin !== RELAY;
    network[PAIRED] = "down";
    await expect(through(from(route))).rejects.toThrow("Failed to fetch");
    expect(requests.some(({ url }) => url.startsWith(RELAY))).toBe(false);
    await expect(route.origins()).resolves.toEqual([PAIRED]);
  });
});

describe("going back", () => {
  async function onRelay() {
    const setup = await learned();
    setup.network[PAIRED] = "down";
    await through(from(setup.route));
    setup.requests.length = 0;
    return setup;
  }

  it("a worker started later still uses the relay, without trying the dead address first", async () => {
    const { wake, state, requests } = await onRelay();
    state.stored = JSON.stringify({
      ...(JSON.parse(state.stored as string) as object),
      retryAt: Date.now() + 60_000,
    });
    await expect(from(wake())).resolves.toBe(RELAY);
    expect(requests.map(({ url }) => new URL(url).origin)).toEqual([RELAY]);
  });

  it("returns to the paired address once it answers, without holding up a request", async () => {
    const { route, network } = await onRelay();
    network[PAIRED] = "up";
    vi.advanceTimersByTime(60_000);
    await expect(from(route)).resolves.toBe(RELAY);
    await through(route.goBack());
    await expect(from(route)).resolves.toBe(PAIRED);
  });

  it("tries less and less often while the paired address stays away", async () => {
    const { route, requests } = await onRelay();
    for (let minute = 0; minute < 60; minute += 1) await through(route.goBack(), 60_000);
    const checks = requests.filter(({ url }) => url === `${PAIRED}/health`).length;
    expect(checks).toBeGreaterThan(5);
    expect(checks).toBeLessThan(12);
  });

  it("tries at once when the network has just come up", async () => {
    const { route, network } = await onRelay();
    await through(route.goBack());
    network[PAIRED] = "up";
    await through(route.goBack());
    await expect(from(route)).resolves.toBe(RELAY);
    await through(route.goBack({ now: true }));
    await expect(from(route)).resolves.toBe(PAIRED);
  });

  it("prefers a direct address over a paired relay", async () => {
    const setup = world();
    const pairing = { ...PAIRING, gatewayUrl: RELAY };
    setup.state.pairing = pairing;
    const route = setup.wake();
    await route.learn(pairing, policy(LISTED));
    await through(route.goBack());
    await route.fetch(`${RELAY}/documents`, INIT);
    expect(setup.sent().at(-1)!.url).toBe(`${PAIRED}/documents`);
    expect(usesRelay(pairing, setup.state.stored)).toBe(false);
  });
});

describe("an address in use for a while", () => {
  /** On the relay, with the last proof too old and the paired address not tried by itself. */
  async function later() {
    const setup = await learned();
    setup.network[PAIRED] = "down";
    await through(from(setup.route));
    vi.setSystemTime(Date.now() + 10 * 60_000);
    setup.state.stored = JSON.stringify({
      ...(JSON.parse(setup.state.stored as string) as object),
      retryAt: Date.now() + 60 * 60_000,
    });
    setup.requests.length = 0;
    return setup;
  }

  it("proves itself again before it gets the credential, then not for some minutes", async () => {
    const { wake, requests } = await later();
    await expect(through(from(wake()), 1_000)).resolves.toBe(RELAY);
    await expect(through(from(wake()), 1_000)).resolves.toBe(RELAY);
    const relay = requests.filter(({ url }) => url.startsWith(RELAY));
    expect(relay.map(({ url }) => new URL(url).pathname)).toEqual([
      "/devices/gateway-proof",
      "/documents",
      "/documents",
    ]);
  });

  it("gets nothing once its name belongs to another gateway, and the paired one is used", async () => {
    const { route, network, state, authorizedAt } = await later();
    network[RELAY] = "another-gateway";
    await expect(through(from(route))).rejects.toThrow("Failed to fetch");
    await expect(through(from(route))).rejects.toThrow("Failed to fetch");
    expect(authorizedAt(RELAY)).toBe(false);
    network[PAIRED] = "up";
    await expect(through(from(route))).resolves.toBe(PAIRED);
    expect(usesRelay(PAIRING, state.stored)).toBe(false);
    expect(authorizedAt(RELAY)).toBe(false);
  });

  it("is asked once for requests sent together", async () => {
    const { route, requests } = await later();
    await through(Promise.all([from(route), from(route), from(route)]));
    expect(requests.filter(({ url }) => url === `${RELAY}/devices/gateway-proof`)).toHaveLength(1);
  });
});

describe("what the gateway lists", () => {
  it("keeps an address left out of a list as a fallback for a day, but not for the portal", async () => {
    const { route, network, state, wake } = await learned();
    network[PAIRED] = "down";
    await through(from(route));
    await route.learn(PAIRING, policy([]));
    await expect(route.origins()).resolves.toEqual([PAIRED]);
    vi.setSystemTime(Date.now() + 23 * 60 * 60_000);
    await route.learn(PAIRING, policy([]));
    await expect(through(from(wake()))).resolves.toBe(RELAY);
    expect(usesRelay(PAIRING, state.stored)).toBe(true);

    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(usesRelay(PAIRING, state.stored)).toBe(false);
    await expect(through(from(wake()))).rejects.toThrow("Failed to fetch");
    await expect(route.hosts()).resolves.toContain(new URL(RELAY).hostname);
  });

  it("takes an address back that is listed again", async () => {
    const { route } = await learned();
    await route.learn(PAIRING, policy([]));
    await route.learn(PAIRING, policy(LISTED));
    vi.setSystemTime(Date.now() + 48 * 60 * 60_000);
    await expect(route.origins()).resolves.toEqual([PAIRED, RELAY]);
  });

  it("keeps what it knows when a policy says nothing of addresses", async () => {
    const { route } = await learned();
    await route.learn(PAIRING, policy());
    await expect(route.origins()).resolves.toEqual([PAIRED, RELAY]);
  });

  it.each([
    "http://plain.example.com",
    "https://192.0.2.20:7600",
    "https://[fd00::1]",
    "https://localhost:7600",
    "https://user@gateway.example.com",
    "https://gateway.example.com/path",
    7,
  ])("ignores %s", async (origin) => {
    const { route } = await learned([{ origin, via: "direct" }]);
    await expect(route.origins()).resolves.toEqual([PAIRED]);
  });

  it("ignores a list learned for a pairing that has ended", async () => {
    const { route, state } = await learned();
    state.pairing = null;
    await route.clear();
    await route.learn(PAIRING, policy(LISTED));
    expect(state.stored).toBeUndefined();
    await expect(route.hosts()).resolves.toEqual([]);
  });

  it("starts afresh for another pairing, and on a damaged record", async () => {
    const { route, state } = await learned();
    state.pairing = { ...PAIRING, deviceId: "browser-2" };
    await expect(route.origins()).resolves.toEqual([PAIRED]);
    state.stored = "{";
    await expect(route.origins()).resolves.toEqual([PAIRED]);
  });
});
