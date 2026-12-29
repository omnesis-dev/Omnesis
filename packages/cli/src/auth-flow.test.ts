// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Unit coverage for `runAuthFlowDetailed`'s code-paste channel:
 *
 *   - the paste prompt is armed only for descriptors with
 *     `acceptsAuthCode` (a pasted code for any other provider is
 *     buffered unread by the auth subprocess and strands the flow);
 *   - a network-level failure of the code POST is rendered as an error
 *     line + re-armed prompt, never an unhandled rejection (the paste
 *     handler runs fire-and-forget, so an uncaught rejection would kill
 *     the whole CLI process);
 *   - the re-auth `accountId` rides on the `POST /admin/auth-flows` body.
 *
 * The gateway is mocked at the `gatewayJson` / `gatewayFetch` seam and
 * the SSE stream is a hand-driven web ReadableStream; `node:readline`
 * is mocked so the prompt arming is observable without a real TTY.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";

const rlHolder = vi.hoisted(() => ({
  callbacks: [] as Array<(answer: string) => void>,
  createCount: 0,
}));

const utilsMocks = vi.hoisted(() => ({
  gatewayFetch: vi.fn(),
  gatewayJson: vi.fn(),
  gatewayUrl: "https://omnesis.example.com",
}));

const promptMocks = vi.hoisted(() => ({
  text: vi.fn(),
  password: vi.fn(),
  select: vi.fn(),
  isCancel: vi.fn(() => false),
}));
const qrMock = vi.hoisted(() => vi.fn());
vi.mock("@clack/prompts", () => promptMocks);
vi.mock("qrcode-terminal", () => ({ default: { generate: qrMock } }));

vi.mock("node:readline", () => ({
  createInterface: vi.fn(() => {
    rlHolder.createCount++;
    return {
      question: (_prompt: string, cb: (answer: string) => void) => {
        rlHolder.callbacks.push(cb);
      },
      close: () => {},
    };
  }),
}));

vi.mock("./utils.js", () => ({
  c: new Proxy({}, { get: () => "" }) as Record<string, string>,
  gatewayFetch: utilsMocks.gatewayFetch,
  gatewayJson: utilsMocks.gatewayJson,
  get GATEWAY_URL() {
    return utilsMocks.gatewayUrl;
  },
  buildCliFx: () => Promise.resolve({}),
  linkify: (text: string) => text,
  withSpinner: (_label: string, fn: (spin: { message: (m: string) => void }) => unknown) =>
    Promise.resolve(fn({ message: () => {} })),
}));

import { collectorHostname } from "@omnesis/core";
import { EXIT_USER_ERROR } from "@omnesis/cli-shared";
import { completedAccountIds, describeWait, runAuthFlowDetailed } from "./auth-flow.js";

/** Hand-driven SSE channel masquerading as the events fetch Response. */
function sseChannel(): {
  response: Response;
  push: (event: string, data: unknown) => void;
  close: () => void;
  fail: (err: Error) => void;
} {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const enc = new TextEncoder();
  return {
    response: { ok: true, status: 200, body: stream } as unknown as Response,
    push: (event, data) =>
      controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    close: () => controller.close(),
    fail: (err) => controller.error(err),
  };
}

async function waitFor(predicate: () => boolean, maxTicks = 500): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return;
    await new Promise((r) => setImmediate(r));
  }
  if (!predicate()) throw new Error("waitFor: predicate never became true");
}

const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  rlHolder.callbacks.length = 0;
  rlHolder.createCount = 0;
  utilsMocks.gatewayFetch.mockReset();
  utilsMocks.gatewayJson.mockReset();
  for (const mock of [promptMocks.text, promptMocks.password, promptMocks.select, qrMock])
    mock.mockReset();
  utilsMocks.gatewayUrl = "https://omnesis.example.com";
  vi.stubEnv("SSH_CONNECTION", undefined);
  // The paste prompt only arms on a TTY.
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  if (ttyDescriptor) Object.defineProperty(process.stdin, "isTTY", ttyDescriptor);
  vi.unstubAllEnvs();
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

describe("runAuthFlowDetailed — paste prompt gating + code delivery", () => {
  test("paste prompt is NOT armed on a url event when the descriptor lacks acceptsAuthCode", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-1" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);

    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "listener-source", {});
    sse.push("auth", { type: "url", url: "https://auth.example.com/consent" });
    // Let the url handler run a few ticks — the prompt must stay down.
    await waitFor(() =>
      logSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes("Open this URL")),
    );
    expect(rlHolder.createCount).toBe(0);

    sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    sse.close();
    await expect(run).resolves.toEqual({
      accountIds: ["maya@example.com"],
    });
    expect(rlHolder.createCount).toBe(0);
  });

  test("network failure of the code POST prints an error and re-arms the prompt (no unhandled rejection)", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-2" });
    utilsMocks.gatewayFetch.mockImplementation((path: string) => {
      if (path.includes("/events")) return Promise.resolve(sse.response);
      // The code POST hits a gateway restart / transient network blip.
      return Promise.reject(new Error("socket hang up"));
    });

    const run = runAuthFlowDetailed(
      { deviceId: "dev-1" },
      "code-channel-source",
      {},
      {
        acceptsAuthCode: true,
      },
    );
    sse.push("auth", { type: "url", url: "https://auth.example.com/consent" });
    await waitFor(() => rlHolder.createCount === 1);

    // User pastes a code; the POST rejects at the network level.
    rlHolder.callbacks[0]("abc123");
    await waitFor(() => rlHolder.createCount === 2); // prompt re-armed
    expect(
      errorSpy.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes("Code delivery failed"),
      ),
    ).toBe(true);
    expect(
      errorSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes("socket hang up")),
    ).toBe(true);

    // The flow still completes via SSE afterwards.
    sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    sse.close();
    await expect(run).resolves.toEqual({
      accountIds: ["maya@example.com"],
    });
  });

  test("a successful paste POST reports delivery and leaves completion to the SSE stream", async () => {
    const sse = sseChannel();
    const postCalls: Array<{ path: string; body: unknown }> = [];
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-3" });
    utilsMocks.gatewayFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path.includes("/events")) return Promise.resolve(sse.response);
      postCalls.push({ path, body: JSON.parse(String(init?.body)) });
      return Promise.resolve({ ok: true, status: 200 } as unknown as Response);
    });

    const run = runAuthFlowDetailed(
      { deviceId: "dev-1" },
      "code-channel-source",
      {},
      {
        acceptsAuthCode: true,
      },
    );
    sse.push("auth", { type: "url", url: "https://auth.example.com/consent" });
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]("https://gateway.example.com/oauth/callback?state=flow-3&code=xyz%40789");
    await waitFor(() => postCalls.length === 1);

    expect(postCalls[0].path).toBe("/admin/auth-flows/flow-3/code");
    expect(postCalls[0].body).toEqual({ code: "xyz@789" }); // percent-decoded
    expect(rlHolder.createCount).toBe(1); // not re-armed — waiting on SSE

    sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    sse.close();
    await expect(run).resolves.toEqual({
      accountIds: ["maya@example.com"],
    });
  });

  test("re-auth accountId rides on the POST /admin/auth-flows body", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-4" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);

    const run = runAuthFlowDetailed(
      { deviceId: "dev-1" },
      "code-channel-source",
      {},
      {
        accountId: "maya@example.com",
      },
    );
    sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    sse.close();
    await run;

    expect(utilsMocks.gatewayJson).toHaveBeenCalledWith(
      "/admin/auth-flows",
      expect.objectContaining({ method: "POST" }),
    );
    const init = utilsMocks.gatewayJson.mock.calls[0][1] as { body: string };
    expect(JSON.parse(init.body)).toEqual({
      deviceId: "dev-1",
      sourceType: "code-channel-source",
      accountId: "maya@example.com",
      // Declared on every start: a provider needing something a terminal
      // cannot draw is refused with a sentence instead of emitting it and
      // waiting out the timeout. A widget is the kind that is absent.
      renders: ["redirect", "code", "qr", "fields", "wait"],
      returns: { localhost: "caught", page: true, skip: [] },
    });
  });

  test("says what a terminal can draw, and a hosted widget is not on the list", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-5" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);

    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "code-channel-source", {}, {});
    sse.push("auth", { type: "complete", ok: true, accountId: "someone" });
    sse.close();
    await run;

    const init = utilsMocks.gatewayJson.mock.calls[0][1] as { body: string };
    // A hosted widget is a page a client loads and renders; a terminal has no
    // equivalent. Saying so is what lets the provider refuse in a sentence
    // rather than emitting one and waiting out its timeout.
    expect(JSON.parse(init.body).renders).not.toContain("widget");
  });
});

describe("typed challenge rendering through the live event loop", () => {
  test("a new shown challenge invalidates the previous paste prompt even for legacy-code-capable providers", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-steps" });
    utilsMocks.gatewayFetch.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/events") ? sse.response : { ok: true }),
    );
    const run = runAuthFlowDetailed(
      { deviceId: "dev-1" },
      "fixture",
      {},
      { acceptsAuthCode: true },
    );
    sse.push("auth", {
      type: "challenge",
      id: "redirect",
      expectsAnswer: true,
      challenge: {
        kind: "redirect",
        title: "Connect",
        url: "https://example.com/connect",
        via: "elsewhere",
      },
    });
    await waitFor(() => rlHolder.createCount === 1);
    sse.push("auth", {
      type: "challenge",
      id: "wait",
      expectsAnswer: false,
      challenge: { kind: "wait", title: "Approval in progress" },
    });
    await waitFor(() =>
      logSpy.mock.calls.some(([line]: unknown[]) => String(line).includes("Approval in progress")),
    );
    rlHolder.callbacks[0]("stale-answer");
    sse.push("auth", { type: "complete", ok: true, accountId: "owner@example.com" });
    sse.close();
    await run;
    expect(utilsMocks.gatewayFetch.mock.calls.filter(([path]) => path.endsWith("/code"))).toEqual(
      [],
    );
    expect(rlHolder.createCount).toBe(1);
  });
  async function render(
    challenge: Record<string, unknown>,
    expectsAnswer = true,
    echoes: Record<string, unknown>[] = [],
  ) {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow/typed" });
    utilsMocks.gatewayFetch.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/events") ? sse.response : { ok: true }),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "fixture", {}, { interactive: true });
    sse.push("auth", { type: "challenge", id: "question-1", challenge, expectsAnswer });
    for (const echo of echoes) sse.push("auth", echo);
    sse.push("auth", { type: "complete", ok: true, accountId: "owner@example.com" });
    sse.close();
    await expect(run).resolves.toEqual({
      accountIds: ["owner@example.com"],
    });
  }

  test("an asked code posts its challenge identity, not the legacy paste channel", async () => {
    promptMocks.text.mockResolvedValue(" 123456 ");
    await render({ kind: "code", title: "Enter verification code" });
    expect(utilsMocks.gatewayFetch).toHaveBeenCalledWith(
      "/admin/auth-flows/flow%2Ftyped/answer",
      expect.objectContaining({
        body: JSON.stringify({ challengeId: "question-1", answer: { code: "123456" } }),
      }),
    );
    expect(rlHolder.createCount).toBe(0);
  });

  test("fields choose password and select prompts without echoing the secret", async () => {
    promptMocks.password.mockResolvedValue("fictional-private-token");
    promptMocks.select.mockResolvedValue("read");
    await render({
      kind: "fields",
      title: "Connect",
      fields: [
        { name: "token", label: "Token", type: "secret" },
        { name: "mode", label: "Mode", options: [{ value: "read", label: "Read only" }] },
      ],
    });
    expect(promptMocks.password).toHaveBeenCalledWith({ message: "Token" });
    expect(promptMocks.select).toHaveBeenCalledWith({
      message: "Mode",
      options: [{ value: "read", label: "Read only" }],
    });
    expect(utilsMocks.gatewayFetch).toHaveBeenCalledWith(
      "/admin/auth-flows/flow%2Ftyped/answer",
      expect.objectContaining({
        body: JSON.stringify({
          challengeId: "question-1",
          answer: { token: "fictional-private-token", mode: "read" },
        }),
      }),
    );
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain("fictional-private-token");
  });

  test.each(["code", "fields", "wait"])("a shown %s is not a question", async (kind) => {
    await render(
      { kind, title: "Connection information", fields: [{ name: "token", type: "secret" }] },
      false,
    );
    expect(promptMocks.text).not.toHaveBeenCalled();
    expect(promptMocks.password).not.toHaveBeenCalled();
    expect(utilsMocks.gatewayFetch.mock.calls.filter(([path]) => path.endsWith("/answer"))).toEqual(
      [],
    );
  });

  test("typed QR suppresses its legacy duplicate", async () => {
    await render({ kind: "qr", title: "Scan", data: "fixture-pairing" }, false, [
      { type: "qr", data: "fixture-pairing" },
    ]);
    expect(qrMock).toHaveBeenCalledTimes(1);
  });

  test("typed redirect suppresses its legacy duplicate and does not ask when shown", async () => {
    await render(
      {
        kind: "redirect",
        title: "Open connection",
        url: "https://example.com/connect",
        via: "elsewhere",
      },
      false,
      [{ type: "url", url: "https://example.com/connect" }],
    );
    expect(
      logSpy.mock.calls.filter(([line]: unknown[]) =>
        String(line).includes("https://example.com/connect"),
      ),
    ).toHaveLength(1);
    expect(rlHolder.createCount).toBe(0);
  });
});

describe("a sign-in caught on this computer", () => {
  async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }

  /** Starts a flow whose redirect is on this computer, and records what reaches the gateway. */
  async function begin(
    answer: (path: string) => Response,
    more: Record<string, unknown> = { catchable: true },
  ) {
    const port = await freePort();
    const redirect = `http://localhost:${port}/callback`;
    const url = `https://auth.example.com/consent?state=s1&redirect_uri=${encodeURIComponent(redirect)}`;
    const sse = sseChannel();
    const posts: Array<{ path: string; body: unknown }> = [];
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-1" });
    utilsMocks.gatewayFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith("/events")) return Promise.resolve(sse.response);
      posts.push({ path, body: JSON.parse(String(init?.body)) });
      return Promise.resolve(answer(path));
    });
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "files-source", {});
    sse.push("auth", {
      type: "challenge",
      id: "c1",
      expectsAnswer: true,
      challenge: { kind: "redirect", via: "loopback", title: "Sign in", url, ...more },
    });
    await waitFor(() => logSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes(url)));
    return { redirect, sse, run, posts };
  }

  test("passes the code and its scope on, and stops listening when the flow ends", async () => {
    const { redirect, sse, run, posts } = await begin(() => new Response("{}"));
    const stray = await fetch(`${redirect}?state=other&code=x`);
    expect(stray.status).toBe(404);
    const page = await fetch(`${redirect}?state=s1&code=c-1&scope=files.read`);
    expect(await page.text()).toContain("Signed in");
    await vi.waitFor(() =>
      expect(posts).toEqual([
        { path: "/admin/auth-flows/flow-1/code", body: { code: "c-1", scope: "files.read" } },
      ]),
    );
    sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    await expect(run).resolves.toEqual({ accountIds: ["maya@example.com"] });
    await expect(fetch(redirect)).rejects.toThrow();
  });

  test.each([{}, { catchable: false }])(
    "a gateway that does not say the sign-in may come back gets no listener: %j",
    async (more) => {
      const { redirect, sse, run, posts } = await begin(() => new Response("{}"), more);
      await expect(fetch(redirect)).rejects.toThrow();
      const printed = logSpy.mock.calls.flat().join("\n");
      expect(printed).not.toContain("comes back");
      sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
      await expect(run).resolves.toEqual({ accountIds: ["maya@example.com"] });
      expect(posts).toEqual([]);
    },
  );

  test("reports a refusal at the provider as declined", async () => {
    const { redirect, sse, run, posts } = await begin(() => new Response("{}"));
    const page = await fetch(`${redirect}?state=s1&error=access_denied`);
    expect(await page.text()).toContain("Nothing was connected");
    await vi.waitFor(() =>
      expect(posts).toEqual([
        { path: "/admin/auth-flows/flow-1/cancel", body: { reason: "denied" } },
      ]),
    );
    sse.push("auth", { type: "complete", ok: false, error: "Declined", code: "denied" });
    await expect(run).resolves.toMatchObject({ errorMessage: "Declined" });
  });

  test("keeps the code through a gateway that fails for a moment", async () => {
    let failures = 1;
    const { redirect, sse, run, posts } = await begin(() =>
      failures-- > 0 ? new Response("", { status: 502 }) : new Response("{}"),
    );
    await fetch(`${redirect}?state=s1&code=c-1`);
    await vi.waitFor(() => expect(posts).toHaveLength(2), 5_000);
    expect(posts[1]).toEqual(posts[0]);
    sse.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    await run;
  });
});

describe("the ways a sign-in can come back", () => {
  const consent = (redirect: string) =>
    `https://auth.example.com/consent?state=flow-1&redirect_uri=${encodeURIComponent(redirect)}`;
  const PAGE = "https://signin.example.com/return";
  const viaGateway = {
    kind: "redirect",
    title: "Sign in",
    via: "gateway",
    catchable: true,
    url: consent("https://omnesis.example.com/oauth/callback"),
  };
  const viaPage = {
    kind: "redirect",
    title: "Sign in",
    via: "page",
    catchable: true,
    page: PAGE,
    url: consent(PAGE),
  };

  /** One stream per sign-in the command starts, and what it asked for each time. */
  function gateway(
    count: number,
    collectorHostname = "studio.example.com",
    endOfCancelled: Record<string, unknown> = { ok: false, error: "cancelled" },
  ) {
    const streams = Array.from({ length: count }, sseChannel);
    const started: Array<Record<string, unknown>> = [];
    const posts: Array<{ path: string; body: unknown }> = [];
    utilsMocks.gatewayJson.mockImplementation((path: string, init?: RequestInit) => {
      if (path.startsWith("/admin/credentials")) {
        return Promise.resolve({ hostname: collectorHostname, items: [] });
      }
      started.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Promise.resolve({ flowId: `flow-${started.length}` });
    });
    utilsMocks.gatewayFetch.mockImplementation((path: string, init?: RequestInit) => {
      const stream = /flow-(\d)\/events$/.exec(path);
      if (stream) return Promise.resolve(streams[Number(stream[1]) - 1]!.response);
      posts.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const left = /flow-(\d)\/cancel$/.exec(path);
      if (left) {
        // The flow's own ending reaches the stream before the cancel is answered.
        streams[Number(left[1]) - 1]!.push("auth", { type: "complete", ...endOfCancelled });
        return new Promise((resolve) => setTimeout(() => resolve(new Response("{}")), 20));
      }
      return Promise.resolve(new Response("{}"));
    });
    const show = (at: number, challenge: Record<string, unknown>) =>
      streams[at]!.push("auth", {
        type: "challenge",
        id: `c${at}`,
        expectsAnswer: true,
        challenge,
      });
    const finish = (at: number) =>
      streams[at]!.push("auth", { type: "complete", ok: true, accountId: "maya@example.com" });
    return { started, posts, show, finish };
  }
  const printed = () => logSpy.mock.calls.map(([line]: unknown[]) => String(line)).join("\n");
  const begin = () =>
    runAuthFlowDetailed({ deviceId: "dev-1" }, "files", {}, { acceptsAuthCode: true });

  test("a sign-in through the page is printed as one link that returns to this gateway", async () => {
    const { show, finish } = gateway(1);
    const run = begin();
    show(0, viaPage);
    await waitFor(() => rlHolder.createCount === 1);
    const link = new URL(/https:\/\/signin\.example\.com\/start\S+/.exec(printed())![0]);
    const carried = new URLSearchParams(link.hash.slice(1));
    expect(carried.get("to")).toBe("https://omnesis.example.com");
    expect(carried.get("next")).toBe(viaPage.url);
    finish(0);
    await expect(run).resolves.toEqual({ accountIds: ["maya@example.com"] });
  });

  test("typing `other` leaves this sign-in and starts the next way", async () => {
    const { started, posts, show, finish } = gateway(2);
    const run = begin();
    const skip = [viaGateway.url];
    show(0, { ...viaGateway, otherWay: skip });
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]!(" Other ");
    await waitFor(() => started.length === 2);
    expect(posts).toEqual([{ path: "/admin/auth-flows/flow-1/cancel", body: undefined }]);
    expect(started[0]!.returns).toEqual({ localhost: "caught", page: true, skip: [] });
    expect(started[1]!.returns).toEqual({ localhost: "caught", page: true, skip });
    show(1, viaPage);
    await waitFor(() => rlHolder.createCount === 2);
    finish(1);
    await expect(run).resolves.toEqual({ accountIds: ["maya@example.com"] });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  const localhost = "http://localhost:3999/callback";
  const threeWays = [
    { via: "gateway", address: viaGateway.url, skip: ["page", "localhost"], current: true },
    { via: "page", address: PAGE, skip: ["gateway", "localhost"], passedOver: true },
    { via: "loopback", address: localhost, skip: ["gateway", "page"] },
    { via: "carrier-pigeon", address: "https://example.com/coop", skip: [] },
  ];

  test("`other` lists every way by number, and a number starts that one", async () => {
    const { started, show, finish } = gateway(2);
    const run = begin();
    show(0, { ...viaGateway, otherWay: ["gateway"], ways: threeWays });
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]!("other");
    await waitFor(() => rlHolder.createCount === 2);
    expect(printed()).toMatch(/1 {2}Your gateway .*using this one/);
    expect(printed()).toMatch(/2 {2}Omnesis sign-in page .*skipped last time/);
    expect(printed()).toMatch(/3 {2}This computer .*localhost:3999/);
    expect(printed()).not.toContain("coop");
    rlHolder.callbacks[1]!("3");
    await waitFor(() => started.length === 2);
    expect(started[1]!.returns).toMatchObject({ skip: ["gateway", "page"] });
    show(1, viaPage);
    await waitFor(() => rlHolder.createCount === 3);
    finish(1);
    await run;
  });

  test("Enter, or the way in use, keeps the sign-in as it is", async () => {
    const { started, posts, show, finish } = gateway(1);
    const run = begin();
    show(0, { ...viaGateway, ways: threeWays });
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]!("other");
    await waitFor(() => rlHolder.createCount === 2);
    rlHolder.callbacks[1]!("1");
    await waitFor(() => rlHolder.createCount === 3);
    rlHolder.callbacks[2]!("other");
    await waitFor(() => rlHolder.createCount === 4);
    rlHolder.callbacks[3]!("");
    await waitFor(() => rlHolder.createCount === 5);
    // Outside the list a number is an ordinary answer.
    rlHolder.callbacks[4]!("2");
    await waitFor(() => posts.length === 1);
    expect(posts[0]!.body).toEqual({ code: "2" });
    expect(started).toHaveLength(1);
    finish(0);
    await run;
  });

  test("a number that is not on the list asks again and sends nothing", async () => {
    const { started, posts, show, finish } = gateway(2);
    const run = begin();
    show(0, { ...viaGateway, ways: threeWays });
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]!("other");
    await waitFor(() => rlHolder.createCount === 2);
    rlHolder.callbacks[1]!("7");
    await waitFor(() => rlHolder.createCount === 3);
    expect(posts).toEqual([]);
    rlHolder.callbacks[2]!("2");
    await waitFor(() => started.length === 2);
    expect(started[1]!.returns).toMatchObject({ skip: ["gateway", "localhost"] });
    show(1, viaPage);
    finish(1);
    await run;
  });

  test("a declined sign-in is said as such, not as an error", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-1" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);
    const run = begin();
    sse.push("auth", {
      type: "complete",
      ok: false,
      error: "The sign-in was declined.",
      code: "denied",
      remedy: "Start again.",
    });
    await expect(run).resolves.toEqual({ errorMessage: "The sign-in was declined." });
    const said = errorSpy.mock.calls.flat().join("\n");
    expect(said).toContain("Nothing was connected. The sign-in was declined.");
    expect(said).toContain("Start again.");
    expect(said).not.toContain("error");
  });

  test("a sign-in that succeeds as it is left for another way is kept", async () => {
    const { started, show } = gateway(1, undefined, { ok: true, accountId: "maya@example.com" });
    const run = begin();
    show(0, { ...viaGateway, otherWay: [viaGateway.url] });
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]!("other");
    await expect(run).resolves.toEqual({ accountIds: ["maya@example.com"] });
    expect(started).toHaveLength(1);
  });

  test("the word is an ordinary answer when there is no other way", async () => {
    const { started, posts, show, finish } = gateway(1);
    const run = begin();
    show(0, viaGateway);
    await waitFor(() => rlHolder.createCount === 1);
    rlHolder.callbacks[0]!("other");
    await waitFor(() => posts.length === 1);
    expect(posts[0]).toEqual({ path: "/admin/auth-flows/flow-1/code", body: { code: "other" } });
    finish(0);
    await run;
    expect(started).toHaveLength(1);
  });

  async function heldAddress() {
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const { port } = holder.address() as AddressInfo;
    const challenge = {
      kind: "redirect",
      title: "Sign in",
      via: "loopback",
      catchable: true,
      url: consent(`http://localhost:${port}/callback`),
      otherWay: ["localhost"],
    };
    return { challenge, release: () => new Promise((resolve) => holder.close(resolve)) };
  }

  test("moves on by itself when another program holds the localhost address", async () => {
    const { challenge, release } = await heldAddress();
    try {
      const { started, show, finish } = gateway(2);
      const run = begin();
      show(0, challenge);
      await vi.waitFor(() => expect(started).toHaveLength(2));
      expect(started[1]!.returns).toMatchObject({ skip: ["localhost"] });
      expect(printed()).not.toContain(challenge.url);
      show(1, viaGateway);
      await waitFor(() => rlHolder.createCount === 1);
      expect(printed()).toContain(viaGateway.url);
      finish(1);
      await expect(run).resolves.toEqual({ accountIds: ["maya@example.com"] });
    } finally {
      await release();
    }
  });

  test("stays when the program that holds it is the collector on this computer", async () => {
    const { challenge, release } = await heldAddress();
    try {
      const { started, show, finish } = gateway(1, collectorHostname());
      const run = begin();
      show(0, challenge);
      await vi.waitFor(() => expect(printed()).toContain(challenge.url));
      finish(0);
      await run;
      expect(started).toHaveLength(1);
    } finally {
      await release();
    }
  });

  test.each([
    ["https://omnesis.example.com", true],
    ["http://localhost:7600", false],
    ["http://192.0.2.10:7600", false],
  ])("over SSH with the gateway at %s, the page is usable: %s", async (url, page) => {
    vi.stubEnv("SSH_CONNECTION", "192.0.2.1 50000 192.0.2.2 22");
    utilsMocks.gatewayUrl = url;
    const { started, finish } = gateway(1);
    const run = begin();
    await waitFor(() => started.length === 1);
    expect(started[0]!.returns).toEqual({ localhost: "paste", page, skip: [] });
    finish(0);
    await run;
  });
});

describe("a typed answer with no terminal to type it on", () => {
  test.each([
    ["code", { kind: "code", title: "Enter verification code" }],
    [
      "fields",
      { kind: "fields", title: "Server details", fields: [{ name: "host", label: "Host" }] },
    ],
  ])("a %s challenge cancels the flow and fails, naming the step", async (_kind, challenge) => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-headless" });
    utilsMocks.gatewayFetch.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/events") ? sse.response : { ok: true }),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "fixture", {}, { interactive: false });
    sse.push("auth", { type: "challenge", id: "question-1", challenge, expectsAnswer: true });
    await expect(run).rejects.toMatchObject({
      exitCode: EXIT_USER_ERROR,
      message: expect.stringContaining(String(challenge.title)),
    });
    expect(utilsMocks.gatewayFetch).toHaveBeenCalledWith(
      "/admin/auth-flows/flow-headless/cancel",
      expect.objectContaining({ method: "POST" }),
    );
    expect(promptMocks.text).not.toHaveBeenCalled();
    sse.close();
  });

  const headless = async (challenge: Record<string, unknown>) => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-headless" });
    utilsMocks.gatewayFetch.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/events") ? sse.response : { ok: true }),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "fixture", {}, { interactive: false });
    sse.push("auth", { type: "challenge", id: "question-1", challenge, expectsAnswer: true });
    sse.push("auth", { type: "complete", ok: true, accountId: "owner@example.com" });
    sse.close();
    return run;
  };

  const choice = {
    name: "app",
    label: "App",
    type: "select",
    options: [
      { value: "one", label: "One" },
      { value: "two", label: "Two" },
    ],
  };

  test("a form that arrives filled in is answered as it stands", async () => {
    await expect(
      headless({ kind: "fields", title: "Which app", fields: [choice], prefill: { app: "two" } }),
    ).resolves.toEqual({ accountIds: ["owner@example.com"] });
    expect(utilsMocks.gatewayFetch).toHaveBeenCalledWith(
      "/admin/auth-flows/flow-headless/answer",
      expect.objectContaining({
        body: JSON.stringify({ challengeId: "question-1", answer: { app: "two" } }),
      }),
    );
    expect(promptMocks.select).not.toHaveBeenCalled();
  });

  test("a form with one field left to type is still refused", async () => {
    await expect(
      headless({
        kind: "fields",
        title: "Which app",
        fields: [choice, { name: "key", label: "Key", type: "secret" }],
        prefill: { app: "two" },
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_USER_ERROR });
  });

  test("a code only shown, not asked, still renders without a terminal", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-shown" });
    utilsMocks.gatewayFetch.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/events") ? sse.response : { ok: true }),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "fixture", {}, { interactive: false });
    sse.push("auth", {
      type: "challenge",
      id: "question-1",
      challenge: { kind: "code", title: "Type this code on the other device" },
      expectsAnswer: false,
    });
    sse.push("auth", { type: "complete", ok: true, accountId: "owner@example.com" });
    sse.close();
    await expect(run).resolves.toEqual({
      accountIds: ["owner@example.com"],
    });
  });
});

describe("a failed flow says why", () => {
  // A rejected password or an unreachable server has nothing for a wizard to
  // recover; its message is the only explanation the operator gets.
  async function fail(event: "complete" | "error", payload: Record<string, unknown>) {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-failed" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "imap", {});
    sse.push(
      "auth",
      event === "complete"
        ? { type: "complete", ok: false, ...payload }
        : { type: "error", ...payload },
    );
    sse.close();
    const result = await run;
    const printed = errorSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    return { result, printed };
  }

  test.each(["complete", "error"] as const)(
    "a typed failure prints its message and its remedy (%s event)",
    async (event) => {
      const { result, printed } = await fail(event, {
        code: "credential-rejected",
        error: "IMAP credentials were rejected",
        remedy: { summary: "Paste a current app password" },
      });
      expect(printed).toContain("IMAP credentials were rejected");
      expect(result).toEqual({
        errorMessage: "IMAP credentials were rejected",
        credentialRejected: true,
      });
    },
  );

  test("a typed failure without a remedy still prints its message", async () => {
    const { printed } = await fail("complete", {
      code: "unavailable",
      error: "IMAP server is unreachable",
    });
    expect(printed).toContain("IMAP server is unreachable");
  });

  test("a missing application credential is left to the setup wizard", async () => {
    const { result, printed } = await fail("complete", {
      code: "missing-credentials",
      error: "Google credentials are not set up",
      fileKey: "google",
      providerName: "Google",
    });
    expect(printed).not.toContain("Google credentials are not set up");
    expect(result).toMatchObject({
      missingCredentials: { fileKey: "google", providerName: "Google" },
    });
  });
});

describe("a wait an operator can act on", () => {
  test("rounds, because what it answers is whether to stay or come back", () => {
    expect(describeWait(30_000)).toBe("a minute");
    expect(describeWait(60_000)).toBe("a minute");
    expect(describeWait(9 * 60_000)).toBe("about 9 minutes");
    expect(describeWait(60 * 60_000)).toBe("about an hour");
    expect(describeWait(6 * 60 * 60_000)).toBe("about 6 hours");
  });
});

describe("a dropped event stream is not a failed flow", () => {
  // The flow keeps running on the collector when the gateway stalls long
  // enough to cut the CLI's stream; the gateway's record says how it ended.
  const recordResponse = (body: unknown, status = 200) =>
    ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as unknown as Response;

  function route(sse: ReturnType<typeof sseChannel>, record: () => Promise<Response>) {
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-dropped" });
    utilsMocks.gatewayFetch.mockImplementation(async (path: string) =>
      path.endsWith("/events") ? sse.response : record(),
    );
  }

  test("a stream cut before the terminal event takes the account from the flow record", async () => {
    const sse = sseChannel();
    route(sse, () =>
      Promise.resolve(
        recordResponse({
          state: "completed",
          resolvedAccountId: "ORexample01",
          resolvedNotices: [{ title: "One number was skipped" }],
        }),
      ),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.fail(new TypeError("terminated"));
    expect(await run).toEqual({ accountIds: ["ORexample01"] });
    const logged = logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    expect(logged).toContain("Lost the gateway's event stream");
    expect(utilsMocks.gatewayFetch).toHaveBeenCalledWith("/admin/auth-flows/flow-dropped");
  });

  test("a stream that ends without a terminal event reports the recorded failure and its remedy", async () => {
    const sse = sseChannel();
    route(sse, () =>
      Promise.resolve(
        recordResponse({
          state: "error",
          errorMessage: "Quo rejected this API key",
          errorDetail: { code: "credential-rejected", remedy: "Generate a new key in Quo" },
        }),
      ),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.close();
    expect(await run).toEqual({
      errorMessage: "Quo rejected this API key",
      credentialRejected: true,
    });
    const printed = errorSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    expect(printed).toContain("Quo rejected this API key");
    expect(printed).toContain("Generate a new key in Quo");
    const logged = logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    expect(logged).toContain("checking the flow");
  });

  test("a record completed without an account ends at once instead of polling", async () => {
    const sse = sseChannel();
    const record = vi.fn(() => Promise.resolve(recordResponse({ state: "completed" })));
    route(sse, record);
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.close();
    expect(await run).toEqual({ errorMessage: "no account id" });
    expect(record).toHaveBeenCalledTimes(1);
  });

  test("a record that does not match its schema ends at once instead of polling", async () => {
    const sse = sseChannel();
    const record = vi.fn(() =>
      Promise.resolve(recordResponse({ state: "completed", resolvedAccountId: 42 })),
    );
    route(sse, record);
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.fail(new TypeError("terminated"));
    expect(await run).toEqual({ errorMessage: "no account id" });
    expect(record).toHaveBeenCalledTimes(1);
  });

  test("a terminal event without an account does not read the record", async () => {
    const sse = sseChannel();
    const record = vi.fn(() => Promise.resolve(recordResponse({ state: "completed" })));
    route(sse, record);
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.push("auth", { type: "complete", ok: true });
    sse.close();
    expect(await run).toEqual({ errorMessage: "no account id" });
    expect(record).not.toHaveBeenCalled();
  });

  test("a flow the gateway no longer knows ends at once instead of polling", async () => {
    const sse = sseChannel();
    const record = vi.fn(() => Promise.resolve(recordResponse({ error: "flow not found" }, 404)));
    route(sse, record);
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.fail(new TypeError("terminated"));
    expect(await run).toEqual({ errorMessage: "no account id" });
    expect(record).toHaveBeenCalledTimes(1);
  });

  test("an unreachable gateway is retried until the record settles", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const sse = sseChannel();
      const record = vi
        .fn<() => Promise<Response>>()
        .mockRejectedValueOnce(new TypeError("fetch failed"))
        .mockResolvedValueOnce(recordResponse({ state: "completing" }))
        .mockResolvedValue(
          recordResponse({ state: "completed", resolvedAccountId: "ORexample02" }),
        );
      route(sse, record);
      const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "quo-messages", {});
      await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
      sse.fail(new TypeError("terminated"));
      await waitFor(() => record.mock.calls.length >= 1);
      await vi.advanceTimersByTimeAsync(2_000);
      await waitFor(() => record.mock.calls.length >= 2);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await run).toEqual({ accountIds: ["ORexample02"] });
      expect(record).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("runAuthFlowDetailed — a sign-in that resolves several accounts", () => {
  test("the complete event's full list is the outcome, first account first", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-many" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);

    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "chat-source", {});
    sse.push("auth", {
      type: "complete",
      ok: true,
      accountId: "team-north",
      accountIds: ["team-north", "team-south", "team-east"],
    });
    sse.close();
    await expect(run).resolves.toEqual({
      accountIds: ["team-north", "team-south", "team-east"],
    });
  });

  test("a terminal event ends the flow even when the stream stays open", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-replayed" });
    utilsMocks.gatewayFetch.mockResolvedValue(sse.response);
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "chat-source", {});
    // A flow that finished before the stream opened: its ending is replayed
    // and the stream is never closed.
    sse.push("auth", {
      type: "complete",
      ok: true,
      accountId: "team-north",
      accountIds: ["team-north", "team-south"],
    });
    await expect(run).resolves.toEqual({ accountIds: ["team-north", "team-south"] });
  });

  test("a stream cut before the terminal event takes the full list from the flow record", async () => {
    const sse = sseChannel();
    utilsMocks.gatewayJson.mockResolvedValue({ flowId: "flow-many-dropped" });
    utilsMocks.gatewayFetch.mockImplementation(async (path: string) =>
      path.endsWith("/events")
        ? sse.response
        : new Response(
            JSON.stringify({
              state: "completed",
              resolvedAccountId: "team-north",
              resolvedAccountIds: ["team-north", "team-south"],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
    );
    const run = runAuthFlowDetailed({ deviceId: "dev-1" }, "chat-source", {});
    await waitFor(() => utilsMocks.gatewayFetch.mock.calls.length >= 1);
    sse.fail(new TypeError("terminated"));
    expect(await run).toEqual({
      accountIds: ["team-north", "team-south"],
    });
  });
});

describe("completedAccountIds", () => {
  test("prefers the full list, without duplicates or blanks", () => {
    expect(completedAccountIds({ accountId: "a", accountIds: ["a", "b", "a", "", 3] })).toEqual([
      "a",
      "b",
    ]);
  });

  test("falls back to the single account when the list is absent or empty", () => {
    expect(completedAccountIds({ accountId: "a" })).toEqual(["a"]);
    expect(completedAccountIds({ accountId: "a", accountIds: [] })).toEqual(["a"]);
  });

  test("names no account when neither field does", () => {
    expect(completedAccountIds({})).toBeUndefined();
    expect(completedAccountIds({ accountId: "" })).toBeUndefined();
  });
});
