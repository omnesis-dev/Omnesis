// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
import { MissingCredentialsError, createLogger } from "@omnesis/core";
import { AuthFailure } from "@omnesis/source-sdk";
import { authenticateWith } from "./auth.js";
import { RESOURCES, resourceScope } from "./resources.js";
import {
  ACCOUNT,
  CLIENT_ID,
  FakeGoogle,
  removeTempDirs,
  tempDir,
  writeClient,
  writeTestGrant,
} from "./testing/fakes.js";
import { readGrant } from "./tokens.js";
import type { AskableChallenge, AuthSession, ShowableChallenge } from "@omnesis/source-sdk";

afterEach(removeTempDirs);

const NOW = new Date("2026-12-20T12:00:00.000Z");
const DAYS_180 = 180 * 24 * 60 * 60;

type Answer = (challenge: AskableChallenge) => Promise<Record<string, unknown>>;

function scriptedSession(options: {
  configDir: string;
  accountId?: string;
  supplied?: Record<string, string>;
  canShow?: boolean;
  returnTo?: AuthSession["returnTo"];
  answer: Answer;
}) {
  const asked: AskableChallenge[] = [];
  const shown: ShowableChallenge[] = [];
  const session: AuthSession = {
    reason: options.accountId ? "reauthenticate" : "connect",
    flowId: "flow-1",
    accountId: options.accountId,
    returnTo: options.returnTo,
    supplied: options.supplied ?? {},
    host: {
      log: createLogger("test:google-activity"),
      now: () => NOW,
      stateDir: options.configDir,
      configDir: options.configDir,
    },
    canShow: () => options.canShow ?? true,
    show: (challenge) => {
      shown.push(challenge);
    },
    ask: (async (challenge: AskableChallenge) => {
      asked.push(challenge);
      return await options.answer(challenge);
    }) as AuthSession["ask"],
  };
  return { session, asked, shown };
}

/** The owner: names the account, then brings the code back by hand. */
const byHand: Answer = (challenge) => {
  if (challenge.kind === "fields")
    return Promise.resolve({ account: ` ${ACCOUNT.toUpperCase()} ` });
  if (challenge.kind !== "redirect") throw new Error(`unexpected ${challenge.kind} challenge`);
  const state = new URL(challenge.url).searchParams.get("state");
  return Promise.resolve({ code: "auth-code", state });
};

function granting(google: FakeGoogle, scope: string, lifetime = DAYS_180): void {
  google.tokenResponse = {
    status: 200,
    body: {
      access_token: "access-new",
      expires_in: 3600,
      refresh_token: "refresh-new",
      refresh_token_expires_in: lifetime,
      scope,
    },
  };
  google.accessTypes = {
    timeBasedResources: scope
      .split(" ")
      .map((value) => value.replace("https://www.googleapis.com/auth/dataportability.", "")),
  };
}

/** The scopes the sign-in address asks Google for. */
function scopesAsked(asked: AskableChallenge[]): string[] | undefined {
  const redirect = asked.find((challenge) => challenge.kind === "redirect");
  if (redirect?.kind !== "redirect") throw new Error("expected a redirect challenge");
  return new URL(redirect.url).searchParams.get("scope")?.split(" ");
}

async function failureOf(run: Promise<unknown>): Promise<AuthFailure> {
  const failure = await run.catch((err: unknown) => err);
  expect(failure).toBeInstanceOf(AuthFailure);
  return failure as AuthFailure;
}

const PAGE = "https://signin.example.com/return";
const GATEWAY_RETURN = "https://gateway.example.net/oauth/callback";

test.each([
  { returnTo: { via: "page", page: PAGE } as const, address: PAGE },
  { returnTo: { via: "gateway", redirectUri: GATEWAY_RETURN } as const, address: GATEWAY_RETURN },
  { returnTo: { via: "loopback" } as const, address: "http://localhost:3004/oauth2callback" },
])("ends where the host chose: $address", async ({ returnTo, address }) => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  granting(google, resourceScope("search"));
  const { session, asked } = scriptedSession({ configDir, returnTo, answer: byHand });

  await authenticateWith(session, { fetch: google.fetch });

  const redirect = asked.find((challenge) => challenge.kind === "redirect");
  expect(redirect).toMatchObject({ via: returnTo.via });
  const { searchParams } = new URL((redirect as { url: string }).url);
  expect(searchParams.get("redirect_uri")).toBe(address);
  // The gateway finds the sign-in by this id.
  if (returnTo.via !== "loopback") expect(searchParams.get("state")).toBe("flow-1");
  const exchange = google.calls.find(({ body }) => String(body).includes("authorization_code"));
  const form = new URLSearchParams(String(exchange?.body));
  expect(form.get("redirect_uri")).toBe(address);
  expect(form.get("code_verifier")).toMatch(/^[\w-]{43}$/);
});

test("connects an account with the products and end date Google granted", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  granting(google, `${resourceScope("search")} ${resourceScope("youtube")}`);
  const { session, asked, shown } = scriptedSession({ configDir, answer: byHand });

  const result = await authenticateWith(session, { fetch: google.fetch });

  expect(result.accounts).toEqual([
    { accountId: ACCOUNT, state: { status: "connected", expiresAt: "2027-06-18T12:00:00.000Z" } },
  ]);
  expect(result.notices?.[0]?.detail).toContain("Google Maps, Google Play, Google Shopping");
  expect(result.notices).toHaveLength(1);
  expect(shown).toEqual([{ kind: "wait", title: "Finishing the Google authorization" }]);

  const redirect = asked.find((challenge) => challenge.kind === "redirect");
  if (redirect?.kind !== "redirect") throw new Error("expected a redirect challenge");
  const url = new URL(redirect.url);
  const params = Object.fromEntries(url.searchParams);
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(params).toMatchObject({
    client_id: CLIENT_ID,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    login_hint: ACCOUNT,
  });
  expect(params.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/u);
  // Only Data Portability scopes, and no request to fold in earlier grants.
  expect(params.scope?.split(" ").every((scope) => scope.includes("/dataportability."))).toBe(true);
  expect(params.scope?.split(" ")).toEqual(RESOURCES.map(resourceScope));
  expect(params.include_granted_scopes).toBe("false");

  const exchange = String(google.calls[0]?.body);
  expect(exchange).toContain("grant_type=authorization_code");
  expect(exchange).toContain("code=auth-code");
  expect(exchange).toContain(`redirect_uri=${encodeURIComponent(params.redirect_uri as string)}`);

  expect(await readGrant(configDir, ACCOUNT)).toEqual({
    consents: [
      {
        refreshToken: "refresh-new",
        accessToken: "access-new",
        accessTokenExpiresAt: NOW.getTime() + 3_600_000,
        consentExpiresAt: "2027-06-18T12:00:00.000Z",
        resources: ["search", "youtube"],
      },
    ],
    connectedAt: NOW.toISOString(),
  });
});

test("the browser on this machine delivers the code to the loopback listener", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  granting(google, resourceScope("search"));
  const { session } = scriptedSession({
    configDir,
    supplied: { account: ACCOUNT },
    answer: async (challenge) => {
      if (challenge.kind !== "redirect") throw new Error("unexpected challenge");
      const url = new URL(challenge.url);
      const callback = url.searchParams.get("redirect_uri") as string;
      const state = url.searchParams.get("state") as string;
      // Somebody else's request is answered and ignored.
      expect((await fetch(`${callback}?code=stolen&state=wrong`)).status).toBe(400);
      expect((await fetch(callback.replace("/oauth2callback", "/other"))).status).toBe(404);
      const landed = await fetch(`${callback}?code=browser-code&state=${state}`);
      expect(await landed.text()).toContain("Authentication successful");
      return new Promise<never>(() => {});
    },
  });
  const result = await authenticateWith(session, { fetch: google.fetch });
  expect(result.accounts[0]?.accountId).toBe(ACCOUNT);
  expect(String(google.calls[0]?.body)).toContain("code=browser-code");
});

test("a consent for a single export is refused, with how to take it back", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  granting(google, resourceScope("search"));
  google.accessTypes = { oneTimeResources: ["myactivity.search"] };
  const { session } = scriptedSession({ configDir, answer: byHand });

  const failure = await failureOf(authenticateWith(session, { fetch: google.fetch }));
  expect(failure.code).toBe("credential-rejected");
  expect(failure.remedy).toContain("180 days");
  expect(failure.remedy).toContain(
    "https://myaccount.google.com/connections/link?project_number=123456789012",
  );
  // Ending it from here would end every source on the same Cloud project.
  expect(google.calls.some((call) => /reset|revoke/u.test(call.url))).toBe(false);
  expect(await readGrant(configDir, ACCOUNT)).toBeNull();
});

test("connecting again after the access ended keeps the account's name and the date it was first connected", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { resources: ["search", "maps"] });
  const google = new FakeGoogle();
  google.ended.add("refresh-1");
  granting(google, resourceScope("search"), 30 * 24 * 60 * 60);
  const { session, asked } = scriptedSession({ configDir, accountId: ACCOUNT, answer: byHand });

  const result = await authenticateWith(session, { fetch: google.fetch });
  // The account is not asked for again.
  expect(asked.map((challenge) => challenge.kind)).toEqual(["redirect"]);
  expect(result.accounts[0]).toEqual({
    accountId: ACCOUNT,
    state: { status: "connected", expiresAt: "2027-01-19T12:00:00.000Z" },
  });
  // A 30-day consent is worth a word.
  expect(result.notices?.map((notice) => notice.title)).toContain(
    "This access ends on 2027-01-19.",
  );
  expect(await readGrant(configDir, ACCOUNT)).toMatchObject({
    consents: [{ refreshToken: "refresh-new", resources: ["search"] }],
    connectedAt: "2026-12-01T00:00:00.000Z",
  });
  expect(scopesAsked(asked)).toEqual(RESOURCES.map(resourceScope));
  // Google may still count what an earlier connection was given.
  expect(asked.find((challenge) => challenge.kind === "redirect")?.instructions).toContain(
    "Incremental auth is not allowed",
  );
});

test("a connected account is asked only for what it does not share, and keeps the rest", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const had = RESOURCES.filter((resource) => resource !== "maps_labeled" && resource !== "mymaps");
  await writeTestGrant(configDir, { resources: had });
  const google = new FakeGoogle();
  google.refreshResponse = { status: 200, body: { access_token: "access-2", expires_in: 3600 } };
  granting(google, resourceScope("mymaps"));
  const { session, asked } = scriptedSession({ configDir, answer: byHand });

  const result = await authenticateWith(session, { fetch: google.fetch });

  expect(scopesAsked(asked)).toEqual([resourceScope("maps_labeled"), resourceScope("mymaps")]);
  expect(result.accounts[0]?.state).toEqual({
    status: "connected",
    expiresAt: "2027-06-01T00:00:00.000Z",
  });
  expect(result.notices?.map((notice) => notice.detail)).toEqual([
    "Not included: Labeled places. Connect again and leave them ticked to add it.",
  ]);
  expect(await readGrant(configDir, ACCOUNT)).toMatchObject({
    consents: [
      { refreshToken: "refresh-1", accessToken: "access-2", resources: had },
      { refreshToken: "refresh-new", accessToken: "access-new", resources: ["mymaps"] },
    ],
    connectedAt: "2026-12-01T00:00:00.000Z",
  });
});

test("a single export offered on top of a working connection leaves that connection alone", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir);
  const google = new FakeGoogle();
  google.refreshResponse = { status: 200, body: { access_token: "access-2", expires_in: 3600 } };
  granting(google, resourceScope("mymaps"));
  google.accessTypes = { oneTimeResources: ["mymaps.maps"] };
  const { session } = scriptedSession({ configDir, answer: byHand });
  const failure = await failureOf(authenticateWith(session, { fetch: google.fetch }));
  expect(failure.code).toBe("credential-rejected");
  expect(google.calls.some((call) => /reset|revoke/u.test(call.url))).toBe(false);
  expect((await readGrant(configDir, ACCOUNT))?.consents).toHaveLength(1);
});

test("reconnecting before the access ends finishes once Google reports it extended", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  // Something was left unticked; reconnecting does not ask for it again.
  await writeTestGrant(configDir, { consentExpiresAt: "2026-12-30T00:00:00.000Z" });
  const google = new FakeGoogle();
  const refreshed = (days: number) => ({
    status: 200,
    body: {
      access_token: "access-2",
      expires_in: 3600,
      refresh_token_expires_in: days * 24 * 60 * 60,
    },
  });
  google.refreshResponse = refreshed(9);
  const { session, asked, shown } = scriptedSession({
    configDir,
    accountId: ACCOUNT,
    answer: byHand,
  });

  const waiting = { fetch: google.fetch, renewalPollMs: 5, timeoutMs: 20 };
  expect((await failureOf(authenticateWith(session, waiting))).code).toBe("timeout");

  // The owner extends the access once the renewal page is in front of them,
  // never before the flow has checked the current end date.
  const show = session.show;
  session.show = (challenge) => {
    show(challenge);
    if (challenge.kind === "redirect") google.refreshResponse = refreshed(180);
  };
  const run = authenticateWith(session, { ...waiting, timeoutMs: 5000 });
  expect((await run).accounts[0]?.state).toEqual({
    status: "connected",
    expiresAt: "2027-06-18T12:00:00.000Z",
  });
  expect(asked).toEqual([]);
  expect(shown[0]).toMatchObject({
    kind: "redirect",
    via: "elsewhere",
    url: "https://myaccount.google.com/connections/link?project_number=123456789012",
  });
  expect((await readGrant(configDir, ACCOUNT))?.consents).toMatchObject([
    { refreshToken: "refresh-1", consentExpiresAt: "2027-06-18T12:00:00.000Z" },
  ]);
});

test("an account that shares everything is not sent to Google again", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { resources: [...RESOURCES] });
  const google = new FakeGoogle();
  const { session, asked } = scriptedSession({ configDir, accountId: ACCOUNT, answer: byHand });
  const result = await authenticateWith(session, { fetch: google.fetch });
  expect(asked).toEqual([]);
  expect(result.accounts[0]?.state.status).toBe("connected");
  expect(result.notices?.[0]?.detail).toContain("project_number=123456789012");

  // Whether the consent still works is unknown, so nothing is asked or changed.
  google.refreshResponse = { status: 503, body: {} };
  expect((await failureOf(authenticateWith(session, { fetch: google.fetch }))).code).toBe(
    "unavailable",
  );
  expect((await readGrant(configDir, ACCOUNT))?.consents).toHaveLength(1);
});

test("an install with no OAuth client is sent to the wizard", async () => {
  const { session } = scriptedSession({ configDir: tempDir(), answer: byHand });
  await expect(authenticateWith(session, {})).rejects.toBeInstanceOf(MissingCredentialsError);
});

test("each way the sign-in can go wrong is named for the owner", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  const run = (
    answer: Answer = byHand,
    extra: Partial<Parameters<typeof scriptedSession>[0]> = {},
  ) =>
    failureOf(
      authenticateWith(scriptedSession({ configDir, answer, ...extra }).session, {
        fetch: google.fetch,
      }),
    );

  // A client that cannot ask which account it is.
  expect((await run(byHand, { canShow: false })).code).toBe("unsupported");
  // Not an email address.
  expect(
    (await run((c) => Promise.resolve(c.kind === "fields" ? { account: "maya" } : {}))).code,
  ).toBe("credential-rejected");
  // A code that answers another attempt.
  expect(
    (
      await run((c) =>
        Promise.resolve(c.kind === "fields" ? { account: ACCOUNT } : { code: "x", state: "other" }),
      )
    ).message,
  ).toContain("different sign-in attempt");

  google.tokenResponse = { status: 401, body: { error: "invalid_client" } };
  expect((await run()).code).toBe("credential-rejected");
  google.tokenResponse = { status: 400, body: { error: "invalid_grant" } };
  expect((await run()).code).toBe("challenge-expired");
  google.tokenResponse = { status: 503, body: {} };
  expect((await run()).code).toBe("unavailable");
  // Google answered without a refresh token.
  google.tokenResponse = { status: 200, body: { access_token: "a", expires_in: 3600 } };
  expect((await run()).code).toBe("unknown");

  // Every product unticked.
  granting(google, "openid");
  expect((await run()).code).toBe("denied");

  expect(await readGrant(configDir, ACCOUNT)).toBeNull();

  const unreachable = await failureOf(
    authenticateWith(scriptedSession({ configDir, answer: byHand }).session, {
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    }),
  );
  expect(unreachable.code).toBe("unavailable");
});

test("declining at Google, and never finishing, end the flow", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  const declined = scriptedSession({
    configDir,
    supplied: { account: ACCOUNT },
    answer: async (challenge) => {
      if (challenge.kind !== "redirect") throw new Error("unexpected challenge");
      const callback = new URL(challenge.url).searchParams.get("redirect_uri") as string;
      await fetch(`${callback}?error=access_denied`);
      return new Promise<never>(() => {});
    },
  });
  expect((await failureOf(authenticateWith(declined.session, { fetch: google.fetch }))).code).toBe(
    "denied",
  );

  const abandoned = scriptedSession({
    configDir,
    supplied: { account: ACCOUNT },
    answer: () => new Promise<never>(() => {}),
  });
  expect(
    (await failureOf(authenticateWith(abandoned.session, { fetch: google.fetch, timeoutMs: 20 })))
      .code,
  ).toBe("timeout");
});

test("access Google granted is kept when it will not be checked, because it is not granted twice", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  granting(google, resourceScope("search"));
  google.apiFailure = { status: 403, body: { error: { message: "API has not been used" } } };
  const { session } = scriptedSession({ configDir, answer: byHand });
  const result = await authenticateWith(session, { fetch: google.fetch });
  expect(result.notices?.[0]?.detail).toContain("Data Portability API is enabled");
  expect((await readGrant(configDir, ACCOUNT))?.consents).toMatchObject([
    { refreshToken: "refresh-new", resources: ["search"] },
  ]);
});

test("a client secret Google refuses is asked for again, and the connection is kept", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir);
  const google = new FakeGoogle();
  google.refreshResponse = { status: 401, body: { error: "invalid_client" } };
  const { session, asked } = scriptedSession({ configDir, accountId: ACCOUNT, answer: byHand });
  const failure = await failureOf(authenticateWith(session, { fetch: google.fetch }));
  expect(failure.code).toBe("credential-rejected");
  expect(asked).toEqual([]);
  expect((await readGrant(configDir, ACCOUNT))?.consents).toMatchObject([
    { refreshToken: "refresh-1" },
  ]);
});

test("reconnecting after the access was extended late asks for nothing more", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  // Something was left unticked, which a reconnect must not turn into a sign-in.
  await writeTestGrant(configDir, { consentExpiresAt: "2026-12-10T00:00:00.000Z" });
  const google = new FakeGoogle();
  google.refreshResponse = {
    status: 200,
    body: { access_token: "access-2", expires_in: 3600, refresh_token_expires_in: DAYS_180 },
  };
  const { session, asked } = scriptedSession({ configDir, accountId: ACCOUNT, answer: byHand });
  const result = await authenticateWith(session, { fetch: google.fetch });
  expect(asked).toEqual([]);
  expect(result.accounts[0]?.state).toEqual({
    status: "connected",
    expiresAt: "2027-06-18T12:00:00.000Z",
  });
  expect((await readGrant(configDir, ACCOUNT))?.consents[0]?.consentExpiresAt).toBe(
    "2027-06-18T12:00:00.000Z",
  );
});

test("extending by 30 days finishes the reconnect, though the new end is still near", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { consentExpiresAt: "2026-12-25T00:00:00.000Z" });
  const google = new FakeGoogle();
  const refreshed = (days: number) => ({
    status: 200,
    body: { access_token: "a", expires_in: 3600, refresh_token_expires_in: days * 86_400 },
  });
  google.refreshResponse = refreshed(5);
  const { session } = scriptedSession({ configDir, accountId: ACCOUNT, answer: byHand });
  const show = session.show;
  session.show = (challenge) => {
    show(challenge);
    if (challenge.kind === "redirect") google.refreshResponse = refreshed(29);
  };
  const run = authenticateWith(session, { fetch: google.fetch, renewalPollMs: 5, timeoutMs: 2000 });
  expect((await run).accounts[0]?.state.status).toBe("connected");
});

test("access that could not be checked is checked when connecting again", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const google = new FakeGoogle();
  granting(google, RESOURCES.map(resourceScope).join(" "));
  google.apiFailure = { status: 503, body: {} };
  const connect = () =>
    authenticateWith(scriptedSession({ configDir, answer: byHand }).session, {
      fetch: google.fetch,
    });
  await connect();
  expect((await readGrant(configDir, ACCOUNT))?.consents[0]?.unchecked).toBe(true);

  // It was for a single export, which connecting again has to say.
  google.apiFailure = undefined;
  google.refreshResponse = { status: 200, body: { access_token: "a", expires_in: 3600 } };
  google.accessTypes = { oneTimeResources: ["myactivity.search"] };
  expect((await failureOf(connect())).remedy).toContain("180 days");
  expect((await readGrant(configDir, ACCOUNT))?.consents).toEqual([]);
});
