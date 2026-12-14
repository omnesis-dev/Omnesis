// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { generateKeyPairSync } from "node:crypto";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { listen, closeServer } from "../test/support.js";
import { RelayError } from "./tunnels.js";
import { AppleBrowserLogin } from "./apple-browser-login.js";
import type { RelayWebLoginOptions } from "./relay-web-login.js";

const origin = "https://relay.example.test";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup(clientId = "test.example.web") {
  const accountBrowser = {
    begin: vi.fn<RelayWebLoginOptions["accountBrowser"]["begin"]>(async () => ({
      context: "fixture",
      nonce: "bound-nonce",
    })),
    complete: vi.fn<RelayWebLoginOptions["accountBrowser"]["complete"]>(async () => ({
      cookie: "session=fixture",
      location: "/_relay/account?linked=apple",
    })),
    failed: vi.fn(() => "/_relay/account?failed=apple"),
    retry: vi.fn(() => "/_relay/account"),
  };
  const exchange = vi.fn<typeof fetch>(async () => Response.json({ id_token: "fixture-id-token" }));
  const service = new AppleBrowserLogin({
    signing: {
      teamId: "TESTTEAM01",
      keyId: "TESTKEY001",
      privateKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    },
    fetch: exchange,
    publicOrigin: origin,
    clientId,
    accountBrowser,
  });
  const server = createServer((req, res) => {
    void service
      .handle(req, res)
      .then((handled) => {
        if (!handled) res.writeHead(404).end();
      })
      .catch((error: unknown) =>
        res.writeHead(error instanceof RelayError ? error.status : 500).end(),
      );
  });
  const base = (await listen(server)) + "/_relay/apple/";
  cleanup.push(async () => {
    service.close();
    await closeServer(server);
  });
  const start = async () => {
    const response = await fetch(base + "start", {
      redirect: "manual",
      headers: { "sec-fetch-site": "same-origin" },
    });
    const url = new URL(response.headers.get("location")!);
    return {
      url,
      state: url.searchParams.get("state")!,
      binding: response.headers.get("set-cookie")!.split(";")[0]!,
    };
  };
  const post = (body: URLSearchParams) =>
    fetch(base + "callback", { method: "POST", redirect: "manual", body });
  const finish = (cookie: string) =>
    fetch(base + "finish", { redirect: "manual", headers: { cookie } });
  const ready = async () => {
    const { state, binding } = await start();
    const reply = await post(new URLSearchParams({ state, code: "single-use" }));
    return binding + "; " + reply.headers.get("set-cookie")!.split(";")[0]!;
  };
  return { accountBrowser, start, post, finish, base, exchange, service, ready };
}

test("Apple requests no profile scopes and a signed ID token only completes in the initiating browser", async () => {
  const f = await setup();
  const retry = await fetch(f.base + "start", { redirect: "manual" });
  expect(retry.headers.get("location")).toBe("/_relay/account");
  expect(f.accountBrowser.begin).not.toHaveBeenCalled();
  const { url, state, binding } = await f.start();
  expect(url.origin + url.pathname).toBe("https://appleid.apple.com/auth/authorize");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: "test.example.web",
    state: expect.stringMatching(/^[\w-]{43}$/),
    nonce: "bound-nonce",
    response_mode: "form_post",
    response_type: "code",
    redirect_uri: origin + "/_relay/apple/callback",
  });
  const form = new URLSearchParams({ state, code: "single-use-code" });
  expect(
    (
      await f.post(new URLSearchParams({ state, id_token: "untrusted", code: "rejected" }))
    ).headers.get("location"),
  ).toBe("/_relay/account?failed=apple");
  const reply = await f.post(form);
  expect(reply.headers.get("location")).toBe("/_relay/apple/finish");
  const response = reply.headers.get("set-cookie")!.split(";")[0]!;
  expect(response).not.toContain("fixture-id-token");
  expect((await f.post(form)).headers.get("location")).toBe("/_relay/account?failed=apple");
  for (const cookie of [binding, response, response + "; " + (await f.start()).binding]) {
    expect((await f.finish(cookie)).headers.get("location")).toBe("/_relay/account?failed=apple");
  }
  expect(f.accountBrowser.complete).not.toHaveBeenCalled();
  expect(f.exchange).not.toHaveBeenCalled();
  const cookies = binding + "; " + response;
  const success = await f.finish(cookies);
  expect(success.headers.get("location")).toBe(origin + "/_relay/account?linked=apple");
  expect(success.headers.getSetCookie()).toContain("session=fixture");
  expect(f.accountBrowser.complete).toHaveBeenCalledWith(
    "fixture-id-token",
    "bound-nonce",
    "fixture",
    expect.anything(),
  );
  expect((await f.finish(cookies)).headers.get("location")).toBe("/_relay/account?failed=apple");
  expect(f.accountBrowser.complete).toHaveBeenCalledOnce();
  expect(f.exchange).toHaveBeenCalledOnce();
  const exchanged = new URLSearchParams(String(f.exchange.mock.calls[0]![1]?.body));
  expect(exchanged.get("code")).toBe("single-use-code");
  expect(exchanged.get("redirect_uri")).toBe(origin + "/_relay/apple/callback");
});
test("duplicate state is refused and Apple cancellation returns to the pending operation without a session", async () => {
  const f = await setup();
  const { state, binding } = await f.start();
  const form = new URLSearchParams({ state, error: "user_cancelled_authorize" });
  form.append("state", state);
  expect((await f.post(form)).headers.get("location")).toBe("/_relay/account?failed=apple");
  form.set("state", state);
  const reply = await f.post(form);
  const response = reply.headers.get("set-cookie")!.split(";")[0]!;
  const failed = await f.finish(binding + "; " + response);
  expect(failed.headers.get("location")).toBe("/_relay/account?failed=apple");
  expect(f.accountBrowser.failed).toHaveBeenLastCalledWith("fixture");
  expect(f.accountBrowser.complete).not.toHaveBeenCalled();
});

test("a completed form cannot create a session after the original request expires", async () => {
  const f = await setup();
  const { state, binding } = await f.start();
  const reply = await f.post(new URLSearchParams({ state, code: "unused" }));
  const response = reply.headers.get("set-cookie")!.split(";")[0]!;
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
  try {
    const expired = await f.finish(binding + "; " + response);
    expect(expired.headers.get("location")).toBe("/_relay/account?failed=apple");
    expect(f.accountBrowser.complete).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

test("a failed exchange consumes the code and never completes a session", async () => {
  const f = await setup();
  const { state, binding } = await f.start();
  const reply = await f.post(new URLSearchParams({ state, code: "fictional-code" }));
  const cookies = binding + "; " + reply.headers.get("set-cookie")!.split(";")[0]!;
  f.exchange.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await f.finish(cookies)).headers.get("location")).toBe("/_relay/account?failed=apple");
  }
  expect(f.accountBrowser.complete).not.toHaveBeenCalled();
  expect(f.exchange).toHaveBeenCalledOnce();
});

test("Apple requires a Services ID and serves only its three exact routes", async () => {
  await expect(setup(" ")).rejects.toThrow("Services ID");
  const f = await setup();
  expect((await fetch(f.base + "other")).status).toBe(404);
  expect((await fetch(f.base + "callback")).status).toBe(405);
  expect((await fetch(f.base + "finish?state=unused")).status).toBe(405);
  expect((await fetch(f.base + "finish", { redirect: "manual" })).headers.get("location")).toBe(
    "/_relay/account?failed=apple",
  );
  f.service.close();
  expect((await fetch(f.base + "start")).status).toBe(503);
});

test("missing, unexpected and oversized callback forms never yield an exchange ticket", async () => {
  const f = await setup();
  const { state } = await f.start();
  for (const body of [
    undefined,
    JSON.stringify({ state, code: "ignored" }),
    new URLSearchParams({ state, code: "x".repeat(24577) }),
  ]) {
    const response = await fetch(f.base + "callback", { method: "POST", redirect: "manual", body });
    expect(response.headers.get("location")).toBe("/_relay/account?failed=apple");
    expect(response.headers.has("set-cookie")).toBe(false);
  }
  expect(f.exchange).not.toHaveBeenCalled();
});

test("a callback that never finishes its request body is disconnected at the deadline", async () => {
  const f = await setup();
  const req = new IncomingMessage(new Socket());
  req.url = "/_relay/apple/callback";
  req.method = "POST";
  req.headers["content-type"] = "application/x-www-form-urlencoded";
  const res = new ServerResponse(req);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const pending = f.service.handle(req, res);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(pending).resolves.toBe(true);
    expect(req.destroyed).toBe(true);
    expect(res.statusCode).toBe(303);
    expect(f.accountBrowser.failed).toHaveBeenCalledWith(undefined);
    expect(f.exchange).not.toHaveBeenCalled();
  } finally {
    req.destroy();
    vi.useRealTimers();
  }
});

test("abandoned Apple operations release their capacity even without another request", async () => {
  const f = await setup();
  const launch = async () => {
    const req = new IncomingMessage(new Socket());
    req.url = "/_relay/apple/start";
    req.method = "GET";
    req.headers["sec-fetch-site"] = "same-origin";
    const res = new ServerResponse(req);
    try {
      await f.service.handle(req, res);
      expect(res.statusCode).toBe(303);
    } finally {
      req.destroy();
    }
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (let i = 0; i < 32; i++) await launch();
    await expect(launch()).rejects.toMatchObject({ status: 429 });
    // Advance timers alone, so pruning by Date.now() cannot mask a missing expiry callback.
    await vi.advanceTimersByTimeAsync(300000);
    await launch();
  } finally {
    f.service.close();
    vi.useRealTimers();
  }
});

test("shutdown while preparing a sign-in never issues a browser binding", async () => {
  const f = await setup();
  f.accountBrowser.begin.mockImplementationOnce(async () => {
    f.service.close();
    return {};
  });
  const response = await fetch(f.base + "start", {
    headers: { "sec-fetch-site": "same-origin" },
    redirect: "manual",
  });
  expect(response.status).toBe(503);
  expect(response.headers.has("set-cookie")).toBe(false);
});

test("shutdown or expiry during code redemption never completes an account login", async () => {
  for (const shutdown of [true, false]) {
    const f = await setup();
    const cookies = await f.ready();
    const clock = vi.spyOn(Date, "now");
    try {
      f.exchange.mockImplementationOnce(async () => {
        if (shutdown) f.service.close();
        else clock.mockReturnValue(Date.now() + 301000);
        return Response.json({ id_token: "unused" });
      });
      expect((await f.finish(cookies)).headers.get("location")).toBe(
        "/_relay/account?failed=apple",
      );
      expect(f.exchange).toHaveBeenCalledOnce();
      expect(f.accountBrowser.complete).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  }
});

test("a continuation must stay on the relay, and a cookie-free continuation clears both temporary cookies", async () => {
  const f = await setup();
  f.accountBrowser.complete.mockResolvedValueOnce({
    location: "https://foreign.example.test",
    cookie: "session=unused",
  });
  const refused = await f.finish(await f.ready());
  expect(refused.headers.get("location")).toBe("/_relay/account?failed=apple");
  expect(refused.headers.getSetCookie()).not.toContain("session=unused");
  f.accountBrowser.begin.mockResolvedValueOnce({});
  f.accountBrowser.complete.mockResolvedValueOnce({ location: "/_relay/account" });
  const continued = await f.finish(await f.ready());
  expect(continued.headers.get("location")).toBe(origin + "/_relay/account");
  const cleared = continued.headers.getSetCookie();
  expect(cleared).toHaveLength(2);
  for (const line of cleared) expect(line).toContain("Max-Age=0");
  expect(f.accountBrowser.complete).toHaveBeenLastCalledWith(
    "fixture-id-token",
    expect.stringMatching(/^[\w-]{43}$/),
    undefined,
    expect.anything(),
  );
});
