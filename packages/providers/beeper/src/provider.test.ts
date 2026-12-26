// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AuthFailure, parseFieldsAnswer } from "@omnesis/source-sdk";
import { fakeProviderHost } from "@omnesis/source-sdk/testing";
import { BeeperClient } from "./client.js";
import { grantState, readGrant, StoredTokens, writeGrant } from "./credentials.js";
import {
  authenticateWith,
  cleanupCredentials,
  discoverAccounts,
  accountKey,
  sourcesFor,
} from "./provider.js";
import { resolveEndpoints } from "./oauth.js";
import { parseServerAddress } from "./server-sign-in.js";
import { BASE_URL, FakeBeeper, LINKEDIN_ACCOUNT, MATRIX_ACCOUNT } from "./testing/fake-beeper.js";
import type {
  AskableChallenge,
  AuthChallenge,
  AuthSession,
  FieldsChallenge,
} from "@omnesis/source-sdk";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function configDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-beeper-"));
  dirs.push(dir);
  return dir;
}

/** The three accounts connected in the fake Beeper. */
const ACCOUNTS = ["matrix", "linkedin", "instagramgo"];
const ACCOUNT = "linkedin";
const connected = (ids: string[]) =>
  ids.map((accountId) => ({ accountId, state: { status: "connected" } }));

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
  /** Answers to the form questions, by field; a field left out keeps its prefilled value. */
  form?: Record<string, string>;
  /** A client that can draw no form. */
  noForms?: boolean;
}) {
  const shown: AuthChallenge[] = [];
  /** Every question but the forms, which are in `forms`. */
  const asked: AskableChallenge[] = [];
  const forms: FieldsChallenge[] = [];
  const session: AuthSession = {
    reason: options.accountId ? "reauthenticate" : "connect",
    flowId: "flow-1",
    accountId: options.accountId,
    publicBaseUrl: options.publicBaseUrl,
    supplied: {},
    host: { ...fakeProviderHost(), configDir: options.configDir },
    canShow: (kind) => !(options.noForms && kind === "fields"),
    show: (challenge) => void shown.push(challenge),
    ask: (challenge) => {
      if (challenge.kind === "fields") {
        forms.push(challenge);
        // As the host does: the answer is parsed by the question's own schema.
        const parsed = parseFieldsAnswer(challenge, { ...challenge.prefill, ...options.form });
        return (
          parsed.ok
            ? Promise.resolve(parsed.value)
            : Promise.reject(new Error(parsed.issues.join()))
        ) as never;
      }
      asked.push(challenge);
      return options.answer(challenge) as never;
    },
  };
  return { session, shown, asked, forms };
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

/** Approve in the "browser" and hand the code back through the host instead of the listener. */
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

    expect(result.accounts).toEqual(connected(ACCOUNTS));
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
    // Each network is a source of its own, named for the network; Beeper is the conduit.
    expect(grant).toMatchObject({
      base_url: BASE_URL,
      scope: "read",
      label: "LinkedIn via Beeper",
      beeper_account: "linkedin",
      network: "LinkedIn",
      bridge_type: "linkedin",
    });
    expect((await readGrant("matrix", dir))?.label).toBe("Beeper chats");
    expect((await readGrant("instagramgo", dir))?.label).toBe("Instagram via Beeper");
    // One approval, one token, shared by every network's source.
    expect((await readGrant("instagramgo", dir))?.access_token).toBe(grant?.access_token);
    expect(grant?.access_token).toMatch(/^fake-token-/);
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });
    expect(discoverAccounts(dir).sort()).toEqual([...ACCOUNTS].sort());
    expect(fake.writes()).toEqual([]);
    // The sign-in's own requests refuse redirects too, so a code is never resent elsewhere.
    expect(new Set(fake.requests.map((r) => r.redirect))).toEqual(new Set(["error"]));
  });

  test("a host with a public origin still redirects to the collector's loopback", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    fake.expiresIn = 3600;
    const { session, asked } = scriptedSession({
      configDir: dir,
      answer: viaLoopback(fake),
      publicBaseUrl: "https://gateway.example/",
    });
    await authenticateWith(session, { fetchImpl: fake.fetch });
    const challenge = asked[0];
    if (challenge.kind !== "redirect") throw new Error("expected a redirect");
    expect(challenge.via).toBe("loopback");
    const url = new URL(challenge.url);
    expect(url.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    expect(url.searchParams.get("state")).not.toBe("flow-1");
    expect((await readGrant(ACCOUNT, dir))?.expires_at).toMatch(/^20\d\d-/);
  });

  test("a wider grant than was asked for is told to the operator, and nothing else changes", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    fake.grantScope = "read write";
    const { session } = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
    });
    const result = await authenticateWith(session, { fetchImpl: fake.fetch });
    expect(result.accounts).toEqual(connected(ACCOUNTS));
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
      answer: (challenge) => {
        if (challenge.kind !== "redirect") throw new Error("expected a redirect");
        const state = new URL(challenge.url).searchParams.get("state")!;
        return Promise.resolve({ code: "made-up", state });
      },
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("challenge-expired");
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("an answer for another attempt is refused", async () => {
    const fake = new FakeBeeper();
    const { session } = scriptedSession({
      configDir: await configDir(),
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
      accountId: "whatsapp",
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("identity-mismatch");
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("re-approving for one network renews the token of every network's source", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const first = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
    });
    await authenticateWith(first.session, { fetchImpl: fake.fetch });
    const before = (await readGrant("instagramgo", dir))?.access_token;
    const again = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      accountId: ACCOUNT,
    });
    await authenticateWith(again.session, { fetchImpl: fake.fetch });
    const after = (await readGrant("instagramgo", dir))?.access_token;
    expect(after).not.toBe(before);
    expect(after).toBe((await readGrant(ACCOUNT, dir))?.access_token);
  });

  test("re-approving adds no source the owner did not add or has removed", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const first = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
    });
    await authenticateWith(first.session, { fetchImpl: fake.fetch });
    await cleanupCredentials("instagramgo", dir);
    const again = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      accountId: ACCOUNT,
    });
    const result = await authenticateWith(again.session, { fetchImpl: fake.fetch });
    expect(result.accounts.map((a) => a.accountId).sort()).toEqual(["linkedin", "matrix"]);
    expect(discoverAccounts(dir).sort()).toEqual(["linkedin", "matrix"]);
  });

  test("cleanup removes only the named network's source", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const { session } = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
    });
    await authenticateWith(session, { fetchImpl: fake.fetch });
    await cleanupCredentials(ACCOUNT, dir);
    expect(discoverAccounts(dir).sort()).toEqual(["instagramgo", "matrix"]);
  });

  test("a Beeper with no connected account adds nothing", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    fake.accounts = [];
    const { session } = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.message).toMatch(/no connected account/);
    expect(discoverAccounts(dir)).toEqual([]);
  });
});

describe("signing in to a headless server", () => {
  const SERVER = "http://127.0.0.1:23374";
  const refuseRedirect = () => Promise.reject(new Error("no approval page expected"));

  function server(): { fake: FakeBeeper; token: string } {
    const fake = new FakeBeeper();
    fake.origin = SERVER;
    return { fake, token: fake.issueToken() };
  }

  test("a pasted token connects every network, with no OAuth and nothing but reads", async () => {
    const dir = await configDir();
    const { fake, token } = server();
    const { session, asked, forms } = scriptedSession({
      configDir: dir,
      answer: refuseRedirect,
      form: { beeper: "server", address: `${SERVER}/`, token: `  ${token}\n` },
    });
    const result = await authenticateWith(session, { fetchImpl: fake.fetch });

    expect(result.accounts).toEqual(connected(ACCOUNTS));
    expect(asked).toEqual([]);
    expect(forms.map((form) => Object.keys(form.schema.fields))).toEqual([
      ["beeper"],
      ["address", "token"],
    ]);
    expect(forms[1].schema.fields.token.kind).toBe("secret");
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /v1/accounts"]);
    expect(await readGrant(ACCOUNT, dir)).toEqual({
      base_url: SERVER,
      access_token: token,
      beeper_kind: "server",
      scope: "read write",
      label: "LinkedIn via Beeper",
      beeper_account: "linkedin",
      network: "LinkedIn",
      bridge_type: "linkedin",
    });
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });
  });

  test("the operator is told the token can write, before and after", async () => {
    const { fake, token } = server();
    const { session, forms } = scriptedSession({
      configDir: await configDir(),
      answer: refuseRedirect,
      form: { beeper: "server", address: SERVER, token },
    });
    const result = await authenticateWith(session, { fetchImpl: fake.fetch });
    expect(forms[1].instructions).toMatch(/can also send messages/);
    expect(result.notices).toHaveLength(1);
    expect(result.notices![0].title).toMatch(/more than read/);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test("Desktop is the answer already filled in, and the one used when no form can be shown", async () => {
    const fake = new FakeBeeper();
    const asking = scriptedSession({ configDir: await configDir(), answer: viaHost(fake) });
    await authenticateWith(asking.session, { fetchImpl: fake.fetch });
    expect(asking.forms[0].prefill).toEqual({ beeper: "desktop" });
    expect(asking.asked.map((c) => c.kind)).toEqual(["redirect"]);

    const formless = scriptedSession({
      configDir: await configDir(),
      answer: viaHost(fake),
      noForms: true,
    });
    await authenticateWith(formless.session, { fetchImpl: fake.fetch });
    expect(formless.forms).toEqual([]);
    expect(formless.asked.map((c) => c.kind)).toEqual(["redirect"]);
  });

  test("a refused token stores nothing, is not repeated, and says where to find the right one", async () => {
    const dir = await configDir();
    const { fake } = server();
    const { session } = scriptedSession({
      configDir: dir,
      answer: refuseRedirect,
      form: { beeper: "server", address: SERVER, token: "made-up" },
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("credential-rejected");
    expect(err.message).not.toContain("made-up");
    expect(err.remedy).toMatch(/accessToken and baseURL/);
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("a Server that is not running is unavailable, naming the address tried", async () => {
    const dir = await configDir();
    const { fake, token } = server();
    fake.down = true;
    const { session } = scriptedSession({
      configDir: dir,
      answer: refuseRedirect,
      form: { beeper: "server", address: SERVER, token },
    });
    const err = await failureFrom(authenticateWith(session, { fetchImpl: fake.fetch }));
    expect(err.code).toBe("unavailable");
    expect(err.message).toContain(SERVER);
    expect(err.remedy).toMatch(/is running and that the address/);
    expect(discoverAccounts(dir)).toEqual([]);
  });

  test("signing in again starts from the Server and address used last", async () => {
    const dir = await configDir();
    const { fake, token } = server();
    const form = { beeper: "server", address: SERVER, token };
    const first = scriptedSession({ configDir: dir, answer: refuseRedirect, form });
    await authenticateWith(first.session, { fetchImpl: fake.fetch });
    expect(first.forms[1].prefill).toEqual({ address: "http://127.0.0.1:23374" });

    fake.revokeAll();
    const again = scriptedSession({
      configDir: dir,
      answer: refuseRedirect,
      accountId: ACCOUNT,
      form: { token: fake.issueToken() },
    });
    await authenticateWith(again.session, { fetchImpl: fake.fetch });
    expect(again.forms.map((f) => f.prefill)).toEqual([{ beeper: "server" }, { address: SERVER }]);
  });

  test("an account moves from Desktop to Server and back, and running sources follow", async () => {
    const dir = await configDir();
    const desktop = new FakeBeeper();
    const { fake: headless, token } = server();
    const add = scriptedSession({ configDir: dir, answer: viaHost(desktop) });
    await authenticateWith(add.session, { fetchImpl: desktop.fetch });

    const route: typeof fetch = (input, init) =>
      (new URL(String(input)).origin === SERVER ? headless : desktop).fetch(input, init);
    // Another network's source, already running while LinkedIn signs in again.
    const running = new BeeperClient(new StoredTokens("instagramgo", dir), { fetchImpl: route });
    await running.listAccounts();
    expect(headless.requests).toEqual([]);

    const toServer = scriptedSession({
      configDir: dir,
      answer: refuseRedirect,
      accountId: ACCOUNT,
      form: { beeper: "server", address: SERVER, token },
    });
    await authenticateWith(toServer.session, { fetchImpl: route });
    const before = desktop.requests.length;
    await running.listAccounts();
    // The Server's token went to the Server, never to Desktop.
    expect(desktop.requests.length).toBe(before);
    expect(discoverAccounts(dir).sort()).toEqual([...ACCOUNTS].sort());

    const back = scriptedSession({
      configDir: dir,
      answer: viaHost(desktop),
      accountId: ACCOUNT,
      form: { beeper: "desktop" },
    });
    await authenticateWith(back.session, { fetchImpl: route });
    expect(await readGrant(ACCOUNT, dir)).toMatchObject({
      base_url: BASE_URL,
      beeper_kind: "desktop",
      scope: "read",
    });
  });

  test("a grant stored without a kind signs in again through Desktop", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    await writeGrant(ACCOUNT, { base_url: BASE_URL, access_token: fake.issueToken() }, dir);
    const again = scriptedSession({
      configDir: dir,
      answer: viaHost(fake),
      accountId: ACCOUNT,
    });
    await authenticateWith(again.session, { fetchImpl: fake.fetch });
    expect(again.forms.map((f) => f.prefill)).toEqual([{ beeper: "desktop" }]);
  });
});

describe("parseServerAddress", () => {
  test.each([
    ["http://127.0.0.1:23373", "http://127.0.0.1:23373"],
    [" http://localhost:23374/ ", "http://localhost:23374"],
    ["http://[::1]:23373", "http://[::1]:23373"],
    ["https://beeper.example.com", "https://beeper.example.com"],
  ])("accepts %s", (value, origin) => {
    expect(parseServerAddress(value)).toBe(origin);
  });

  test.each([
    "127.0.0.1:23373",
    "ftp://127.0.0.1",
    "https://beeper.example.com/api",
    "https://user:secret@beeper.example.com",
    // The token can send messages, so it never crosses a network in the clear.
    "http://beeper.example.com:23373",
    "http://127.0.0.1.example.com:23373",
  ])("refuses %s", (value) => {
    expect(() => parseServerAddress(value)).toThrow(AuthFailure);
  });
});

describe("sourcesFor", () => {
  test("names each network's source, skips a disabled account, and tells two of one network apart", () => {
    const accounts = [
      toAccount(MATRIX_ACCOUNT),
      toAccount(LINKEDIN_ACCOUNT),
      { ...toAccount(LINKEDIN_ACCOUNT), accountID: "linkedin.second/odd id", status: "disabled" },
      {
        ...toAccount(LINKEDIN_ACCOUNT),
        accountID: "instagramgo.1",
        network: "Instagram",
        bridge: { type: "instagramgo" },
        user: { id: "@a:beeper.example", username: "first" },
      },
      {
        ...toAccount(LINKEDIN_ACCOUNT),
        accountID: "instagramgo.2",
        network: "Instagram",
        bridge: { type: "instagramgo" },
        user: { id: "@b:beeper.example", username: "second" },
      },
    ];
    expect(sourcesFor(accounts)).toEqual([
      {
        accountId: "matrix",
        beeperAccount: "matrix",
        label: "Beeper chats",
        network: "Beeper",
        bridgeType: "matrix",
      },
      {
        accountId: "linkedin",
        beeperAccount: "linkedin",
        label: "LinkedIn via Beeper",
        network: "LinkedIn",
        bridgeType: "linkedin",
      },
      {
        accountId: "instagramgo.1",
        beeperAccount: "instagramgo.1",
        label: "Instagram via Beeper (first)",
        network: "Instagram",
        bridgeType: "instagramgo",
      },
      {
        accountId: "instagramgo.2",
        beeperAccount: "instagramgo.2",
        label: "Instagram via Beeper (second)",
        network: "Instagram",
        bridgeType: "instagramgo",
      },
    ]);
    expect(accountKey("imessage_ab/c d")).toBe("imessage_ab-c-d");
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

function toAccount(a: typeof MATRIX_ACCOUNT) {
  return {
    accountID: a.accountID,
    network: a.network,
    bridge: { id: a.accountID, type: a.bridgeType, provider: "cloud" },
    user: a.user,
    status: "connected",
  };
}
