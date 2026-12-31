// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { describe, expect, test } from "vitest";
import { SyncError } from "@omnesis/types";
import { BeeperClient, DEFAULT_BASE_URL, READ_PATHS } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import { FakeBeeper, LINKEDIN_ACCOUNT, MAYA, msg } from "./testing/fake-beeper.js";
import type { TokenSource } from "./client.js";

function setup(): { fake: FakeBeeper; client: BeeperClient; token: string } {
  const fake = new FakeBeeper();
  fake.addChat({
    id: "!li-maya:beeper.example",
    accountID: LINKEDIN_ACCOUNT.accountID,
    participants: [LINKEDIN_ACCOUNT.user, MAYA],
    messages: [msg(MAYA, "2026-03-08T08:00:00.000Z", "Hello")],
  });
  const token = fake.issueToken();
  const client = new BeeperClient(new MemoryTokens({ accessToken: token }), {
    fetchImpl: fake.fetch,
  });
  return { fake, client, token };
}

async function failure(run: Promise<unknown>): Promise<SyncError> {
  const err = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SyncError);
  return err as SyncError;
}

describe("BeeperClient", () => {
  test("reads accounts, the chat list, a chat and its messages with the bearer token", async () => {
    const { fake, client } = setup();
    expect(client.baseUrl).toBe(DEFAULT_BASE_URL);
    const { accounts } = await client.listAccounts();
    expect(accounts.map((a) => a.network)).toEqual(["Beeper", "LinkedIn", "Instagram"]);
    const chats = await client.listChats({ limit: 50 });
    expect(chats.items.map((c) => c.id)).toEqual(["!li-maya:beeper.example"]);
    expect(chats.items[0].lastActivity).toBe(Date.parse("2026-03-08T08:00:00.000Z"));
    const chat = await client.getChat("!li-maya:beeper.example", 200);
    expect(chat?.participants).toHaveLength(2);
    const messages = await client.listMessages("!li-maya:beeper.example", {});
    expect(messages.items.map((m) => m.text)).toEqual(["Hello"]);
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /v1/accounts",
      "GET /v1/chats",
      "GET /v1/chats/!li-maya%3Abeeper.example",
      "GET /v1/chats/!li-maya%3Abeeper.example/messages",
    ]);
    expect(fake.requests[2].query).toEqual({ maxParticipantCount: "200" });
  });

  test("pages older with the cursor and direction=before", async () => {
    const { fake, client } = setup();
    await client.listChats({ limit: 10, cursor: "chats:10" });
    expect(fake.requests[0].query).toEqual({
      limit: "10",
      cursor: "chats:10",
      direction: "before",
    });
    await client.listMessages("!li-maya:beeper.example", { cursor: "messages:20" });
    expect(fake.requests[1].query).toEqual({ cursor: "messages:20", direction: "before" });
  });

  test("the read allow-list holds no write endpoint and the client has no other way out", () => {
    // `/v1/chats/x/messages/y` is allowed: the client only ever reads it with `GET`.
    const writes = [
      "/v1/chats/x/messages/y/reactions",
      "/v1/chats/x/archive",
      "/v1/chats/x/read",
      "/v1/assets/upload",
      "/v1/assets/download",
      "/v1/focus",
      "/v1/bridges/x/logins/y/remove",
    ];
    for (const path of writes) {
      expect(READ_PATHS.some((allowed) => allowed.test(path))).toBe(false);
    }
    const methods = Object.getOwnPropertyNames(BeeperClient.prototype).filter(
      (name) => name !== "constructor",
    );
    expect(methods.sort()).toEqual(
      [
        "downloadFile",
        "failure",
        "get",
        "getChat",
        "getMessage",
        "listAccounts",
        "listChats",
        "listMessages",
        "page",
        "readInfo",
        "request",
        "searchMessages",
      ].sort(),
    );
  });

  test("a chat id cannot steer a request off the allow-list", async () => {
    const { fake, client } = setup();
    for (const id of ["..", "."]) {
      await expect(client.getChat(id, 10)).rejects.toThrow(/outside the read endpoints/);
      await expect(client.listMessages(id, {})).rejects.toThrow(/outside the read endpoints/);
    }
    expect(fake.requests).toEqual([]);
    // A slash in an id is encoded, so it stays one segment of an allowed path.
    expect(await client.getChat("../../oauth/revoke", 10)).toBeNull();
    expect(fake.requests.map((r) => r.method)).toEqual(["GET"]);
    expect(fake.requests[0].path).toMatch(/^\/v1\/chats\/[^/]+$/);
  });

  test("a file is streamed from Beeper, and each refusal is told apart", async () => {
    const { fake, client } = setup();
    const url = "mxc://beeper.example/photo?key=a b&x=1";
    const limits = { maxBytes: 4, timeoutMs: 5_000 };
    fake.files.set(url, new Uint8Array([1, 2, 3, 4]));
    expect(await client.downloadFile(url, limits)).toEqual({
      kind: "data",
      data: new Uint8Array([1, 2, 3, 4]),
    });
    expect(fake.requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/v1/assets/serve",
      query: { url },
      redirect: "error",
    });
    // The limit counts the bytes that arrive, whatever size was announced.
    expect(await client.downloadFile(url, { ...limits, maxBytes: 3 })).toEqual({
      kind: "too-large",
    });
    expect(await client.downloadFile("mxc://beeper.example/none", limits)).toEqual({
      kind: "gone",
    });
    for (const [status, kind] of [
      [403, "refused"],
      [422, "gone"],
      [429, "slow-down"],
      [502, "failed"],
    ] as const) {
      fake.fileStatus.set(url, status);
      expect((await client.downloadFile(url, limits)).kind).toBe(kind);
    }
    fake.down = true;
    expect((await client.downloadFile(url, limits)).kind).toBe("failed");
    fake.down = false;
    fake.revokeAll();
    expect((await failure(client.downloadFile(url, limits))).kind).toBe("auth");
  });

  test("a file that never arrives times out, and a cancelled sync stops waiting for it", async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        if (init!.signal!.aborted) reject(init!.signal!.reason as Error);
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason as Error));
      });
    const client = new BeeperClient(new MemoryTokens({ accessToken: "t" }), { fetchImpl: hanging });
    expect(await client.downloadFile("mxc://a/b", { maxBytes: 1, timeoutMs: 5 })).toEqual({
      kind: "timed-out",
    });
    const stop = new AbortController();
    const waiting = client.downloadFile(
      "mxc://a/b",
      { maxBytes: 1, timeoutMs: 60_000 },
      stop.signal,
    );
    stop.abort(new Error("stopped"));
    await expect(waiting).rejects.toThrow("stopped");
  });

  test("server info needs no token and names the OAuth endpoints", async () => {
    const fake = new FakeBeeper();
    const info = await new BeeperClient(undefined, { fetchImpl: fake.fetch }).readInfo();
    expect(info.endpoints.oauth.token_endpoint).toBe(`${DEFAULT_BASE_URL}/oauth/token`);
  });

  test("a closed Beeper is a transient failure with something to open", async () => {
    const { fake, client } = setup();
    fake.down = true;
    const err = await failure(client.listAccounts());
    expect(err.kind).toBe("transient");
    expect(err.remediation?.steps.join(" ")).toMatch(/running on the collector's machine/);
  });

  test("a 401 is reported to the token source once and surfaces as an auth failure", async () => {
    const fake = new FakeBeeper();
    const rejected: string[] = [];
    const tokens: TokenSource = {
      credential: () => Promise.resolve({ token: "stale-token" }),
      rejected: (token) => {
        rejected.push(token);
        return Promise.resolve();
      },
    };
    const err = await failure(new BeeperClient(tokens, { fetchImpl: fake.fetch }).listAccounts());
    expect(err.kind).toBe("auth");
    expect(err.message).not.toContain("stale-token");
    expect(rejected).toEqual(["stale-token"]);
  });

  test("maps 403, 429 and 5xx to their kinds, quoting only the error code", async () => {
    const { fake, client } = setup();
    fake.failNext.push({
      status: 403,
      body: { code: "forbidden", message: "chat !secret:beeper.example is not yours" },
    });
    const forbidden = await failure(client.listAccounts());
    expect(forbidden.kind).toBe("permission");
    expect(forbidden.message).toContain("forbidden");
    expect(forbidden.message).not.toContain("!secret");

    fake.failNext.push({ status: 429 });
    const limited = await failure(client.listAccounts());
    expect(limited.kind).toBe("rate-limit");
    expect(limited.retryAfterMs).toBe(60_000);
    expect(limited.quota).toEqual({ kind: "account" });

    fake.failNext.push({ status: 502 });
    expect((await failure(client.listAccounts())).kind).toBe("transient");
    fake.failNext.push({ status: 418 });
    expect((await failure(client.listAccounts())).kind).toBe("unknown");
  });

  test("a chat that no longer exists reads as missing, not as a failure", async () => {
    const { client } = setup();
    expect(await client.getChat("!gone:beeper.example", 10)).toBeNull();
    expect(await client.listMessages("!gone:beeper.example", {})).toEqual({
      items: [],
      skipped: 0,
      hasMore: false,
    });
  });

  test("an answer that is not the documented shape is a transient failure", async () => {
    const { fake, client } = setup();
    fake.failNext.push({ status: 200, body: { nothing: "useful" } });
    expect((await failure(client.listChats({ limit: 5 }))).kind).toBe("transient");
    fake.failNext.push({ status: 200, body: { not: "an array" } });
    expect((await failure(client.listAccounts())).kind).toBe("transient");
  });

  test("unreadable rows in a list are counted and the rest returned", async () => {
    const { fake, client } = setup();
    fake.failNext.push({
      status: 200,
      body: {
        items: [{ id: "c1", accountID: "linkedin" }, { nope: true }],
        hasMore: false,
        oldestCursor: null,
        newestCursor: null,
      },
    });
    const page = await client.listChats({ limit: 5 });
    expect(page.items.map((c) => c.id)).toEqual(["c1"]);
    expect(page.skipped).toBe(1);
  });
});
