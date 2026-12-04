// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AuthFailure } from "@omnesis/source-sdk";
import { fakeProviderHost } from "@omnesis/source-sdk/testing";
import { grantState, readGrant } from "./credentials.js";
import {
  authenticateWith,
  cleanupCredentials,
  discoverAccounts,
  FALLBACK_ACCOUNT_ID,
  identify,
} from "./provider.js";
import { resolveEndpoints } from "./oauth.js";
import { BASE_URL, FakeBeeper, LINKEDIN_ACCOUNT, MATRIX_ACCOUNT } from "./testing/fake-beeper.js";
import type { AskableChallenge, AuthChallenge, AuthSession } from "@omnesis/source-sdk";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function configDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-beeper-"));
  dirs.push(dir);
  return dir;
}

const ACCOUNT = "nova-beeper.example";

/** What the browser does with a loopback redirect: request it, and nothing else. */
function browse(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

function scriptedSession(options: {
  configDir: string;
  answer: (challenge: AskableChallenge) => Promise<{ code: string; state?: string }>;
  accountId?: string;
  publicBaseUrl?: string;
}) {
  const shown: AuthChallenge[] = [];
  const asked: AskableChallenge[] = [];
  const session: AuthSession = {
    reason: options.accountId ? "reauthenticate" : "connect",
    flowId: "flow-1",
    accountId: options.accountId,
    publicBaseUrl: options.publicBaseUrl,
    supplied: {},
    host: { ...fakeProviderHost(), configDir: options.configDir },
    canShow: () => true,
    show: (challenge) => void shown.push(challenge),
    ask: (challenge) => {
      asked.push(challenge);
      return options.answer(challenge) as never;
    },
  };
  return { session, shown, asked };
}

const never = () => new Promise<never>(() => {});

/** Approve in the "browser" and let the loopback listener catch the redirect. */
function viaLoopback(fake: FakeBeeper) {
  return (challenge: AskableChallenge) => {
    if (challenge.kind !== "redirect") throw new Error("expected a redirect");
    void browse(fake.approve(challenge.url));
    return never();
  };
}

/** Approve in the "browser" and hand the code back through the host, as the gateway does. */
function viaHost(fake: FakeBeeper) {
  return (challenge: AskableChallenge) => {
    if (challenge.kind !== "redirect") throw new Error("expected a redirect");
    const back = new URL(fake.approve(challenge.url));
    return Promise.resolve({
      code: back.searchParams.get("code")!,
      state: back.searchParams.get("state")!,
    });
  };
}

async function failureFrom(promise: Promise<unknown>): Promise<AuthFailure> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AuthFailure);
  return err as AuthFailure;
}

describe("Beeper sign-in", () => {
  test("loopback: registers a client, asks for read only, and stores the verified grant", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const { session, asked } = scriptedSession({ configDir: dir, answer: viaLoopback(fake) });
    const result = await authenticateWith(session, { fetchImpl: fake.fetch });

    expect(result.accounts).toEqual([{ accountId: ACCOUNT, state: { status: "connected" } }]);
    // Beeper granted exactly what was asked for, so there is nothing to tell the operator.
    expect(result.notices).toBeUndefined();
    const challenge = asked[0];
    if (challenge.kind !== "redirect") throw new Error("expected a redirect");
    expect(challenge.via).toBe("loopback");
    expect(challenge.title).toBeTruthy();
    expect(challenge.instructions).toMatch(/never to send/);
    const url = new URL(challenge.url);
    expect(url.origin + url.pathname).toBe(`${BASE_URL}/oauth/authorize`);
    expect(url.searchParams.get("scope")).toBe("read");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    const grant = await readGrant(ACCOUNT, dir);
    expect(grant).toMatchObject({ base_url: BASE_URL, scope: "read", label: "@nova" });
    expect(grant?.access_token).toMatch(/^fake-token-/);
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });
    expect(discoverAccounts(dir)).toEqual([ACCOUNT]);
    expect(fake.writes()).toEqual([]);
    // The sign-in's own requests refuse redirects too, so a code is never resent elsewhere.
    expect(new Set(fake.requests.map((r) => r.redirect))).toEqual(new Set(["error"]));
  });

  test("gateway: the redirect goes to the public origin with the flow id as state", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    fake.expiresIn = 3600;
    const { session, asked } = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      publicBaseUrl: "https://gateway.example/",
    });
    await authenticateWith(session, { fetchImpl: fake.fetch });
    const challenge = asked[0];
    if (challenge.kind !== "redirect") throw new Error("expected a redirect");
    expect(challenge.via).toBe("gateway");
    const url = new URL(challenge.url);
    expect(url.searchParams.get("redirect_uri")).toBe("https://gateway.example/oauth/callback");
    expect(url.searchParams.get("state")).toBe("flow-1");
    expect((await readGrant(ACCOUNT, dir))?.expires_at).toMatch(/^20\d\d-/);
  });

  test("a wider grant than was asked for is told to the operator, and nothing else changes", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    fake.grantScope = "read write";
    const { session } = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      publicBaseUrl: "https://gateway.example",
    });
    const result = await authenticateWith(session, { fetchImpl: fake.fetch });
    expect(result.accounts).toEqual([{ accountId: ACCOUNT, state: { status: "connected" } }]);
    expect(result.notices).toHaveLength(1);
    expect(result.notices![0].title).toMatch(/more than read access/);
    expect(result.notices![0].detail).toContain('"read write"');
    expect((await readGrant(ACCOUNT, dir))?.scope).toBe("read write");
  });

  test("two sign-ins at once use different loopback ports", async () => {
    const fake = new FakeBeeper();
    const a = scriptedSession({ configDir: await configDir(), answer: viaLoopback(fake) });
    const b = scriptedSession({ configDir: await configDir(), answer: viaLoopback(fake) });
    await Promise.all([
      authenticateWith(a.session, { fetchImpl: fake.fetch }),
      authenticateWith(b.session, { fetchImpl: fake.fetch }),
    ]);
    const port = (asked: AskableChallenge[]) => {
      const challenge = asked[0];
      if (challenge.kind !== "redirect") throw new Error("expected a redirect");
      return new URL(new URL(challenge.url).searchParams.get("redirect_uri")!).port;
    };
    expect(port(a.asked)).not.toBe(port(b.asked));
  });

  test("Beeper not running fails as unavailable and stores nothing", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    fake.down = true;
    const { session, asked } = scriptedSession({ configDir: dir, answer: viaHost(fake) });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("unavailable");
    expect(asked).toEqual([]);
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("a code Beeper refuses is a stale challenge and stores nothing", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const { session } = scriptedSession({
      configDir: dir,
      publicBaseUrl: "https://gateway.example",
      answer: () => Promise.resolve({ code: "made-up", state: "flow-1" }),
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("challenge-expired");
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("an answer for another attempt is refused", async () => {
    const fake = new FakeBeeper();
    const { session } = scriptedSession({
      configDir: await configDir(),
      publicBaseUrl: "https://gateway.example",
      answer: async (challenge) => ({ ...(await viaHost(fake)(challenge)), state: "other-flow" }),
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.message).toMatch(/different sign-in attempt/);
  });

  test("re-authentication as a different Beeper user is an identity mismatch", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const { session } = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      publicBaseUrl: "https://gateway.example",
      accountId: "someone-else-beeper.example",
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("identity-mismatch");
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("cleanup removes only the named account", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const first = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      publicBaseUrl: "https://gateway.example",
    });
    await authenticateWith(first.session, { fetchImpl: fake.fetch });
    fake.accounts = [
      { ...MATRIX_ACCOUNT, user: { id: "@juno:beeper.example", username: "@juno", isSelf: true } },
    ];
    const second = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      publicBaseUrl: "https://gateway.example",
    });
    await authenticateWith(second.session, { fetchImpl: fake.fetch });
    expect(discoverAccounts(dir).sort()).toEqual(["juno-beeper.example", ACCOUNT]);
    await cleanupCredentials(ACCOUNT, dir);
    expect(discoverAccounts(dir)).toEqual(["juno-beeper.example"]);
  });
});

describe("resolveEndpoints", () => {
  const reported = {
    authorization_endpoint: `${BASE_URL}/oauth/authorize`,
    token_endpoint: `${BASE_URL}/oauth/token`,
    registration_endpoint: `${BASE_URL}/oauth/register`,
  };

  test("uses what Beeper reports when it points back at the same server", () => {
    expect(resolveEndpoints(BASE_URL, reported)).toEqual({ endpoints: reported, trusted: true });
    // localhost and the loopback address are one server.
    expect(resolveEndpoints("http://127.0.0.1:23373", reported).trusted).toBe(true);
  });

  test("never sends a code to another server: falls back to the documented paths", () => {
    const elsewhere = { ...reported, token_endpoint: "https://collector.example/oauth/token" };
    expect(resolveEndpoints(BASE_URL, elsewhere)).toEqual({ endpoints: reported, trusted: false });
    const otherPort = { ...reported, registration_endpoint: "http://localhost:9/oauth/register" };
    expect(resolveEndpoints(BASE_URL, otherPort).trusted).toBe(false);
  });
});

describe("identify", () => {
  test("keys the inbox by the Beeper user's own id, made safe for a path", () => {
    expect(identify([LINKEDIN_ACCOUNT, MATRIX_ACCOUNT].map(toAccount))).toEqual({
      accountId: ACCOUNT,
      label: "@nova",
    });
  });

  test("falls back to a fixed id when Beeper names no identity of its own", () => {
    expect(identify([toAccount(LINKEDIN_ACCOUNT)])).toEqual({ accountId: FALLBACK_ACCOUNT_ID });
    expect(identify([])).toEqual({ accountId: FALLBACK_ACCOUNT_ID });
  });
});

function toAccount(a: typeof MATRIX_ACCOUNT) {
  return {
    accountID: a.accountID,
    network: a.network,
    bridge: { id: a.accountID, type: a.bridgeType, provider: "cloud" },
    user: a.user,
    status: "connected",
  };
}
