// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { listen, closeServer } from "../test/support.js";
import { AppleBrowserLogin } from "./apple-browser-login.js";

const origin = "https://relay.example.test";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup() {
  const accountBrowser = {
    begin: vi.fn(async () => ({ context: "fixture", nonce: "bound-nonce" })),
    complete: vi.fn(async () => ({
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
    clientId: "test.example.web",
    accountBrowser,
  });
  const server = createServer((req, res) => {
    void service.handle(req, res).catch(() => res.writeHead(500).end());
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
  return { accountBrowser, start, post, finish, base, exchange };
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
