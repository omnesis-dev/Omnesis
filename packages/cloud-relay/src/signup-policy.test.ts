// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { expect, test, vi } from "vitest";
import {
  SignupPolicySource,
  type FlagshipSignupFlag,
  type SignupPolicy,
  type SignupPolicyStore,
} from "./signup-policy.js";
import type { AddressInfo } from "node:net";

const flagIds = {
  accountId: "0123456789abcdef0123456789abcdef",
  appId: "00000000-0000-4000-8000-000000000001",
  token: "fictional-evaluate-token",
  flagKey: "signup-policy",
};

/** A stand-in for Flagship's evaluation API that answers what the test sets, or fails. */
function flagship() {
  const state: { answer: unknown; status: number; fail: boolean; calls: URL[]; auth: string[] } = {
    answer: "invite",
    status: 200,
    fail: false,
    calls: [],
    auth: [],
  };
  const fetch = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    state.calls.push(new URL(String(input)));
    state.auth.push(new Headers(init?.headers).get("authorization") ?? "");
    if (state.fail) throw new TypeError("fetch failed");
    return new Response(
      JSON.stringify({ flagKey: "signup-policy", value: state.answer, reason: "STATIC" }),
      { status: state.status, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof globalThis.fetch;
  return { state, flag: { ...flagIds, fetch } satisfies FlagshipSignupFlag };
}

function memoryStore(initial?: SignupPolicy): SignupPolicyStore & { saved: SignupPolicy[] } {
  let value = initial;
  const saved: SignupPolicy[] = [];
  return {
    saved,
    load: () => value,
    save: (policy) => {
      value = policy;
      saved.push(policy);
    },
  };
}

test("without a flag the configured policy is the policy, and nothing is asked", async () => {
  const source = new SignupPolicySource({ configured: "invite" });
  expect(source.dynamic()).toBe(false);
  expect(source.current()).toBe("invite");
  expect(await source.refresh()).toBe("invite");
});

test("a refresh asks the flag, and its answer becomes the policy and is kept", async () => {
  let now = 1_000_000;
  const { state, flag } = flagship(),
    store = memoryStore();
  const source = new SignupPolicySource({ configured: "invite", flag, store, now: () => now });
  expect(source.current()).toBe("invite");
  state.answer = "open";
  expect(await source.refresh()).toBe("open");
  expect(source.current()).toBe("open");
  expect(state.calls[0]!.pathname).toBe(
    `/client/v4/accounts/${flagIds.accountId}/flagship/apps/${flagIds.appId}/evaluate`,
  );
  expect(state.calls[0]!.searchParams.get("flagKey")).toBe("signup-policy");
  expect(state.auth[0]).toBe(`Bearer ${flagIds.token}`);
  state.answer = "closed";
  // An answer is reused for five seconds, so requests can't make the relay ask without bound.
  now += 4_999;
  expect(await source.refresh()).toBe("open");
  expect(state.calls).toHaveLength(1);
  now += 1;
  expect(await source.refresh()).toBe("closed");
  // Asked again with the same answer, nothing new is written.
  now += 5_000;
  expect(await source.refresh()).toBe("closed");
  expect(state.calls).toHaveLength(3);
  expect(store.saved).toEqual(["open", "closed"]);
});

test("an answer Flagship marks as an error, or for another flag, is not the policy", async () => {
  for (const answer of [
    { flagKey: "signup-policy", value: "open", reason: "ERROR" },
    { flagKey: "another-flag", value: "open", reason: "STATIC" },
  ]) {
    const fetch = vi.fn(async () => Response.json(answer)) as unknown as typeof globalThis.fetch;
    const source = new SignupPolicySource({
      configured: "invite",
      flag: { ...flagIds, fetch },
      store: memoryStore("closed"),
    });
    expect(await source.refresh()).toBe("closed");
  }
});

test("a policy the store can't save still applies", async () => {
  const { state, flag } = flagship();
  state.answer = "open";
  const source = new SignupPolicySource({
    configured: "invite",
    flag,
    store: {
      load: () => undefined,
      save: () => {
        throw new Error("disk full");
      },
    },
  });
  expect(await source.refresh()).toBe("open");
  expect(source.current()).toBe("open");
  // Whatever the store throws.
  const odd = new SignupPolicySource({
    configured: "invite",
    flag,
    store: {
      load: () => undefined,
      save: () => {
        throw "disk full";
      },
    },
  });
  expect(await odd.refresh()).toBe("open");
});

test("a failure that is not an Error still keeps the last known policy", async () => {
  const fetch = vi.fn(() => Promise.reject("offline")) as unknown as typeof globalThis.fetch;
  const source = new SignupPolicySource({ configured: "closed", flag: { ...flagIds, fetch } });
  expect(await source.refresh()).toBe("closed");
  expect(fetch).toHaveBeenCalledOnce();
});

test("without an injected fetch the flag is asked over HTTP with the token", async () => {
  const seen: { url?: string; auth?: string } = {};
  const server = createServer((req, res) => {
    seen.url = req.url;
    seen.auth = req.headers.authorization;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ flagKey: "signup-policy", value: "open", reason: "STATIC" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const source = new SignupPolicySource({
      configured: "invite",
      flag: { ...flagIds, apiBase: `http://127.0.0.1:${port}` },
    });
    expect(await source.refresh()).toBe("open");
    expect(seen.url).toBe(
      `/accounts/${flagIds.accountId}/flagship/apps/${flagIds.appId}/evaluate?flagKey=signup-policy`,
    );
    expect(seen.auth).toBe(`Bearer ${flagIds.token}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("while the flag cannot be read the last known policy stays, whatever it was", async () => {
  for (const known of ["open", "closed", "invite"] as const) {
    let now = 1_000_000;
    const { state, flag } = flagship(),
      store = memoryStore();
    const source = new SignupPolicySource({ configured: "invite", flag, store, now: () => now });
    state.answer = known;
    await source.refresh();
    for (const failure of [
      () => (state.fail = true),
      () => ((state.fail = false), (state.status = 503)),
      () => ((state.status = 200), (state.answer = "everyone")),
      () => (state.answer = undefined),
    ]) {
      failure();
      now += 60_000;
      expect(await source.refresh()).toBe(known);
      expect(source.current()).toBe(known);
    }
    expect(store.saved).toEqual([known]);
  }
});

test("a relay restarted while the flag is unreadable keeps the policy it last learned", async () => {
  const { state, flag } = flagship(),
    store = memoryStore("open");
  state.fail = true;
  const source = new SignupPolicySource({ configured: "invite", flag, store });
  expect(source.current()).toBe("open");
  expect(await source.refresh()).toBe("open");
  // One that never learned any uses the configured policy until the flag answers.
  const fresh = new SignupPolicySource({ configured: "invite", flag, store: memoryStore() });
  expect(await fresh.refresh()).toBe("invite");
});

test("after a failure the flag is asked again only once the retry delay has passed", async () => {
  let now = 1_000_000;
  const { state, flag } = flagship();
  const source = new SignupPolicySource({ configured: "invite", flag, now: () => now });
  state.fail = true;
  await source.refresh();
  state.fail = false;
  state.answer = "open";
  now += 29_000;
  expect(await source.refresh()).toBe("invite");
  expect(state.calls).toHaveLength(1);
  now += 1_000;
  expect(await source.refresh()).toBe("open");
  expect(state.calls).toHaveLength(2);
});

test("callers asking at the same moment share one request", async () => {
  const { state, flag } = flagship();
  state.answer = "open";
  const source = new SignupPolicySource({ configured: "invite", flag });
  expect(await Promise.all([source.refresh(), source.refresh(), source.refresh()])).toEqual([
    "open",
    "open",
    "open",
  ]);
  expect(state.calls).toHaveLength(1);
});

test("a flag that does not answer in time counts as unreadable", async () => {
  const hanging = vi.fn(
    (_input: URL | RequestInfo, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
      ),
  ) as unknown as typeof globalThis.fetch;
  const source = new SignupPolicySource({
    configured: "invite",
    flag: { ...flagIds, fetch: hanging, timeoutMs: 20 },
    store: memoryStore("closed"),
  });
  expect(await source.refresh()).toBe("closed");
});
