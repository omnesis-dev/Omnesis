// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import {
  CredentialPersistError,
  createLogger,
  createPkcePair,
  oauthCallbackHost,
  returnName,
  signInEnd,
} from "@omnesis/core";
import { AuthFailure, config as configSchema } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { PortabilityClient } from "./portability-api.js";
import { RESOURCES, resourceGroup, resourceLabel, resourceScope } from "./resources.js";
import {
  ClientRefusedError,
  ELIGIBLE_COUNTRIES,
  TOKEN_ENDPOINT,
  applyTokenResponse,
  earliestEnd,
  endsSoon,
  loadClientCredentials,
  postTokenForm,
  readGrant,
  refreshConsent,
  renewalUrl,
  sharedResources,
  writeGrant,
} from "./tokens.js";
import type { Resource } from "./resources.js";
import type { AuthNotice, AuthResult, AuthSession, FieldsChallenge } from "@omnesis/source-sdk";
import type { AddressInfo } from "node:net";
import type { Consent, FetchLike, TokenResponse } from "./tokens.js";

const log = createLogger("provider:google-activity");

const AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";

const CALLBACK_PATH = "/oauth2callback";
/**
 * The port of the `localhost` address the wizard has the user register.
 */
const REGISTERED_PORT = 3004;
/** How long the loopback listener waits for the browser before giving up. */
const AUTH_TIMEOUT_MS = 5 * 60 * 1000;
/** A consent shorter than this is worth a word at connect time. */
const REMOVAL_REACH =
  "Google removes it for the whole Google Cloud project, so any other source using the same " +
  "project has to be signed in again too.";
const RENEWAL_POLL_MS = 15_000;
const SHORT_CONSENT_MS = 60 * 24 * 60 * 60 * 1000;

const ACCOUNT_PATTERN = "^[^\\s@/\\\\]+@[^\\s@/\\\\]+\\.[^\\s@/\\\\]+$";

/** What the tests substitute for Google and for the wait. */
export interface AuthenticateDeps {
  fetch?: FetchLike;
  tokenEndpoint?: string;
  apiBaseUrl?: string;
  /** The loopback port to listen on. Defaults to any free one. */
  port?: number;
  timeoutMs?: number;
  renewalPollMs?: number;
}

/** A consent counts as extended once its end moves by more than this. */
const RENEWAL_MIN_MS = 12 * 60 * 60 * 1000;

const ACCOUNT_CHALLENGE: FieldsChallenge = {
  kind: "fields",
  title: "Which Google account is this?",
  instructions:
    "Enter the address of the Google account whose activity you want. Google does not tell " +
    "Omnesis which account signs in for this kind of access, so this is how the connection " +
    "is named. Sign in with the same account on the next screen. Google allows this only for " +
    "accounts in " +
    `${ELIGIBLE_COUNTRIES}.`,
  schema: configSchema.object({
    account: configSchema.string({
      label: "Google account email",
      required: true,
      placeholder: "you@example.com",
      pattern: ACCOUNT_PATTERN,
      patternHint: "Must be an email address",
    }),
  }),
};

function normalizeAccount(value: string | undefined): string | null {
  const account = value?.trim().toLowerCase();
  return account && new RegExp(ACCOUNT_PATTERN, "u").test(account) ? account : null;
}

/**
 * The name this connection is stored under.
 *
 * A Data Portability token is opaque and Google refuses to pair these scopes
 * with one that would name the account, so the owner says which account it
 * is. The answer becomes Google's `login_hint`, which preselects that account
 * at sign-in; it cannot be checked afterwards.
 */
async function resolveAccount(session: AuthSession): Promise<string> {
  if (session.accountId) return session.accountId;
  const supplied = normalizeAccount(session.supplied.account);
  if (supplied) return supplied;
  if (!session.canShow("fields")) {
    throw new AuthFailure(
      "unsupported",
      "This client cannot ask which Google account to connect.",
      { remedy: "Add the source from the portal or an updated CLI." },
    );
  }
  const answer = await session.ask(ACCOUNT_CHALLENGE);
  const account = normalizeAccount(answer.account);
  if (!account) {
    throw new AuthFailure("credential-rejected", "That is not an email address.", {
      remedy: "Start again and enter the Google account's email address.",
    });
  }
  return account;
}

interface CallbackListener {
  readonly port: number;
  /** The authorization the browser delivered here, or why it will not arrive. */
  readonly result: Promise<{ code: string; state?: string }>;
  close(): void;
}

function callbackFailure(error: string): AuthFailure {
  if (error === "access_denied") {
    return new AuthFailure("denied", "The Google authorization was declined.", {
      remedy: "Start the connection again and approve the access Omnesis asks for.",
    });
  }
  return new AuthFailure("unknown", `Google refused the authorization: ${error}.`, {
    remedy:
      "Check that the Data Portability API is enabled in your Google Cloud project, that its " +
      "consent screen is published, and that the OAuth client is a Desktop app or lists the " +
      "return addresses Omnesis uses. This access " +
      `is offered to accounts in ${ELIGIBLE_COUNTRIES}.`,
  });
}

/**
 * Bind the loopback listener, and resolve only once it is listening: an owner
 * who is already signed in can finish Google's screen before a listener bound
 * afterwards has come up.
 *
 * A request is accepted only on the callback path and only with the `state`
 * this flow minted, so another local process cannot hand it a code.
 */
function bindCallbackListener(
  expectedState: string,
  port: number,
  timeoutMs: number,
): Promise<CallbackListener> {
  return new Promise<CallbackListener>((bound, bindFailed) => {
    let settle: {
      resolve: (value: { code: string; state?: string }) => void;
      reject: (err: Error) => void;
    };
    const result = new Promise<{ code: string; state?: string }>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // Rejected on a bind failure and on the deadline, when the caller may not
    // be awaiting it.
    void result.catch(() => {});

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const answer = (status: number, body: string): void => {
        res.writeHead(status, { "Content-Type": "text/plain" });
        res.end(body);
      };
      if (url.pathname !== CALLBACK_PATH) return answer(404, "Not found.");
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error) {
        answer(200, "Authentication failed. You can close this tab.");
        return settle.reject(callbackFailure(error));
      }
      if (!code) return answer(400, "Waiting for the Google authorization.");
      if (url.searchParams.get("state") !== expectedState) {
        return answer(400, "This authorization belongs to a different sign-in attempt.");
      }
      answer(200, "Authentication successful! You can close this tab.");
      settle.resolve({ code, state: expectedState });
    });

    server.on("error", (err: NodeJS.ErrnoException) => {
      server.close();
      const failure = new AuthFailure(
        "local-conflict",
        `The Google sign-in listener could not start: ${err.message}`,
        { remedy: "Close any other Omnesis sign-in that is running, then try again." },
      );
      bindFailed(failure);
      settle.reject(failure);
    });

    const deadline = setTimeout(() => {
      settle.reject(
        new AuthFailure("timeout", "Nobody completed the Google sign-in in time.", {
          remedy: "Start the connection again when you are ready to finish it.",
        }),
      );
    }, timeoutMs);
    deadline.unref?.();

    server.listen(port, oauthCallbackHost("127.0.0.1"), () => {
      bound({
        port: (server.address() as AddressInfo).port,
        result,
        close: () => {
          clearTimeout(deadline);
          // Long enough for the answer that ended this flow to reach the browser.
          setTimeout(() => server.close(), 100).unref?.();
        },
      });
    });
  });
}

function clientRejected(): AuthFailure {
  return new AuthFailure(
    "credential-rejected",
    "Google says the client ID or the client secret is wrong.",
    {
      remedy:
        "Copy the client ID again from your Google Cloud project, add a new client secret " +
        "there if you no longer have the first one, then enter both here.",
    },
  );
}

function exchangeFailure(status: number, body: TokenResponse): AuthFailure {
  if (body.error === "invalid_client" || body.error === "unauthorized_client") {
    return clientRejected();
  }
  if (body.error === "invalid_grant") {
    return new AuthFailure("challenge-expired", "The Google authorization code was not accepted.", {
      remedy: "Start the connection again; a code can be used once, shortly after it is issued.",
    });
  }
  if (status >= 500 || status === 429) {
    return new AuthFailure("unavailable", `Google's sign-in service answered ${status}.`);
  }
  return new AuthFailure(
    "unknown",
    `Google refused the token exchange (${body.error ?? `status ${status}`}).`,
  );
}

/**
 * What to tell the owner when Google granted access but would not say what
 * kind. The access is kept, because Google refuses to grant it a second time;
 * the source's own syncs say what is still in the way, and go on once it is
 * cleared.
 */
function uncheckedAccess(err: unknown): AuthNotice {
  const said = err instanceof Error ? err.message : String(err);
  return {
    title: "Connected, but Google is not serving this data yet.",
    detail:
      err instanceof SyncError && err.kind === "permission"
        ? `${said} Once that is fixed the source goes on by itself. The account must be in ` +
          `${ELIGIBLE_COUNTRIES}, belong to someone aged 18 or over, and not be in Advanced ` +
          "Protection or managed by an organization that has not allowed this."
        : `${said} Omnesis tries again at the next sync.`,
  };
}

/**
 * The consents Google still honours, each with a fresh token. One that ended,
 * was removed, or belongs to another OAuth client is left out, so what it
 * covered is asked for again. A client Google does not accept says nothing
 * about any of them.
 */
async function workingConsents(
  consents: readonly Consent[],
  options: Parameters<typeof refreshConsent>[1],
): Promise<Consent[]> {
  const working: Consent[] = [];
  for (const consent of consents) {
    try {
      working.push(await refreshConsent(consent, options));
    } catch (err) {
      if (err instanceof ClientRefusedError) throw clientRejected();
      if (err instanceof SyncError && err.kind === "auth") continue;
      throw new AuthFailure("unavailable", err instanceof Error ? err.message : String(err));
    }
  }
  return working;
}

/**
 * Send the owner to extend consents that end soon, and wait until Google
 * reports the later end. Google extends an existing consent only on its own
 * page, which sends nothing back here.
 */
async function renewed(
  session: AuthSession,
  consents: readonly Consent[],
  url: string,
  options: Parameters<typeof refreshConsent>[1],
  timing: { pollMs: number; timeoutMs: number },
): Promise<Consent[]> {
  const ends = Date.parse(earliestEnd(consents) ?? "");
  session.show({
    kind: "redirect",
    via: "elsewhere",
    title: "Extend the access at Google",
    instructions:
      "Open this page while signed in to the same Google account and extend the access by " +
      "180 days. This screen continues by itself once Google confirms it.",
    url,
  });
  for (let waited = 0; waited < timing.timeoutMs; waited += timing.pollMs) {
    await new Promise((resolve) => setTimeout(resolve, timing.pollMs));
    const latest = await workingConsents(consents, options);
    // Google gives the time left in seconds, so one date read twice differs a little.
    const moved = Date.parse(earliestEnd(latest) ?? "") - ends > RENEWAL_MIN_MS;
    if (latest.length === consents.length && moved) return latest;
  }
  throw new AuthFailure("timeout", "Google has not reported a later end date for this access.", {
    remedy: `The connection still works until it ends. Extend it at ${url}, then try again.`,
  });
}

/** What of a consent can be exported more than once. Empty for a single export. */
async function repeatableResources(
  consent: Consent,
  options: { fetch: FetchLike; now: () => Date; apiBaseUrl?: string },
): Promise<Resource[]> {
  const access = await new PortabilityClient({
    fetch: options.fetch,
    accessToken: () => Promise.resolve(consent.accessToken as string),
    now: options.now,
    ...(options.apiBaseUrl ? { baseUrl: options.apiBaseUrl } : {}),
  }).accessTypes();
  const repeatable = consent.resources.filter((p) => access.timeBased.includes(resourceGroup(p)));
  // Google named no kind for anything granted; the first export says.
  return repeatable.length === 0 && access.oneTime.length === 0 ? consent.resources : repeatable;
}

/**
 * Left for the owner to take back. Google ends access for a whole Cloud project
 * at once, so doing it from here could disconnect other sources.
 */
function singleExport(clientId: string): AuthFailure {
  return new AuthFailure(
    "credential-rejected",
    "Google was given access for a single export, which cannot keep the data up to date.",
    {
      remedy:
        `Remove this app's access at ${renewalUrl(clientId)}, then start again and choose ` +
        `180 days where Google asks how long to give access. ${REMOVAL_REACH}`,
    },
  );
}

function connected(accountId: string, consents: Consent[], notices: AuthNotice[]): AuthResult {
  const expiresAt = earliestEnd(consents);
  return {
    accounts: [{ accountId, state: { status: "connected", ...(expiresAt ? { expiresAt } : {}) } }],
    ...(notices.length > 0 ? { notices } : {}),
  };
}

/**
 * Connect a Google account's activity.
 *
 * The authorization is caught two ways at once, as the other Google
 * connection does: a listener on this machine takes the redirect when the
 * browser is here, and the same redirect is put to the owner as a question, so
 * a browser on another machine gets through by bringing the address it landed
 * on back by hand.
 *
 * Google's screen is where the owner chooses which products to share and for
 * how long. A consent for a single export is refused: it would import history
 * once and then leave the source failing every later sync.
 *
 * Google refuses a request that repeats anything already shared, so an account
 * that is connected is asked only for what no working consent covers.
 */
export function authenticate(session: AuthSession): Promise<AuthResult> {
  return authenticateWith(session, {});
}

/** {@link authenticate}, with the endpoints its tests substitute. */
export async function authenticateWith(
  session: AuthSession,
  deps: AuthenticateDeps = {},
): Promise<AuthResult> {
  const configDir = session.host.configDir;
  const fetchImpl: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  // Thrown as the real class: the host routes a missing client to the wizard
  // that collects one.
  const creds = await loadClientCredentials(configDir);
  const accountId = await resolveAccount(session);

  const previous = await readGrant(configDir, accountId).catch(() => null);
  const refreshing = {
    configDir,
    fetch: fetchImpl,
    now: () => session.host.now(),
    ...(deps.tokenEndpoint ? { tokenEndpoint: deps.tokenEndpoint } : {}),
  };
  const stored = previous?.consents ?? [];
  let working = await workingConsents(stored, refreshing);
  const connectedAt = previous?.connectedAt ?? session.host.now().toISOString();
  const save = async (consents: Consent[]): Promise<void> => {
    try {
      await writeGrant(configDir, accountId, { consents, connectedAt });
    } catch (err) {
      throw new CredentialPersistError("google-activity", accountId, err);
    }
  };
  const checking = { ...refreshing, ...(deps.apiBaseUrl ? { apiBaseUrl: deps.apiBaseUrl } : {}) };
  for (const consent of working.filter((each) => each.unchecked)) {
    // Still unknown when Google will not say now either; a later sign-in asks again.
    const repeatable = await repeatableResources(consent, checking).catch(() => null);
    if (!repeatable) continue;
    const rest = working.filter((each) => each !== consent);
    if (repeatable.length === 0) {
      await save(rest);
      throw singleExport(creds.clientId);
    }
    const { unchecked: _, ...checked } = consent;
    working = [...rest, { ...checked, resources: repeatable }];
  }
  // Kept whatever comes of this sign-in: a later end date Google just reported
  // is how access extended after its old date comes back.
  if (working.length > 0 && working.length === stored.length) await save(working);
  const nowMs = session.host.now().getTime();
  const lapsed = stored.some(
    ({ consentExpiresAt }) =>
      consentExpiresAt !== undefined && Date.parse(consentExpiresAt) <= nowMs,
  );
  const shared = sharedResources(working);
  const missing = RESOURCES.filter((resource) => !shared.includes(resource));
  // Reconnecting an account whose consents all still work is about their end
  // date, whatever was left unticked; adding it again is about what is missing.
  const reconnecting = session.accountId !== undefined && working.length === stored.length;
  if (endsSoon(working, session.host.now()) && (reconnecting || missing.length === 0)) {
    const extended = await renewed(session, working, renewalUrl(creds.clientId), refreshing, {
      pollMs: deps.renewalPollMs ?? RENEWAL_POLL_MS,
      timeoutMs: deps.timeoutMs ?? AUTH_TIMEOUT_MS,
    });
    await save(extended);
    return connected(accountId, extended, []);
  }
  if (reconnecting && lapsed) {
    return connected(accountId, working, [
      {
        title: "This access was already extended at Google.",
        detail: "The source goes on from where it stopped.",
      },
    ]);
  }
  if (missing.length === 0) {
    await save(working);
    return connected(accountId, working, [
      {
        title: "This account already shares everything.",
        detail: `To extend the access, open ${renewalUrl(creds.clientId)}.`,
      },
    ]);
  }

  const end = signInEnd({ returnTo: session.returnTo });
  // Google compares a registered address whole. A client saved without a list is
  // a Desktop app one, which may return to any free port instead.
  const registered = session.returnTo !== undefined;
  // The gateway finds the sign-in a browser brings back by its flow id.
  const state = end.via === "loopback" ? randomUUID() : session.flowId;
  const listener =
    end.via === "loopback"
      ? await bindCallbackListener(
          state,
          deps.port ?? (registered ? REGISTERED_PORT : 0),
          deps.timeoutMs ?? AUTH_TIMEOUT_MS,
        )
      : null;
  const redirectUri = listener
    ? `http://${registered ? "localhost" : "127.0.0.1"}:${listener.port}${CALLBACK_PATH}`
    : returnName(end);
  const pkce = registered ? createPkcePair() : undefined;
  const authUrl = `${AUTHORIZE_ENDPOINT}?${new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    // Only these: Google refuses an authorization that mixes Data Portability
    // scopes with any other, or that asks to include earlier grants.
    scope: missing.map(resourceScope).join(" "),
    include_granted_scopes: "false",
    access_type: "offline",
    prompt: "consent",
    login_hint: accountId,
    state,
    ...(pkce ? { code_challenge: pkce.challenge, code_challenge_method: "S256" } : {}),
  }).toString()}`;

  let code: string;
  try {
    const delivered = session.ask({
      kind: "redirect",
      ...(end.via === "page" ? { via: end.via, page: end.page } : { via: end.via }),
      title: "Authorize Omnesis in Google",
      instructions:
        `Sign in as ${accountId}. Leave ticked everything you want Omnesis to read, and ` +
        "under how long to give access choose **180 days**: with a single export Omnesis " +
        "could not keep the data up to date, and refuses the connection." +
        (shared.length > 0
          ? " Google lists only what this account does not share yet."
          : ' If Google answers "Incremental auth is not allowed", it still counts an earlier ' +
            `connection: remove this app's access at ${renewalUrl(creds.clientId)}, then start ` +
            `again. ${REMOVAL_REACH}`),
      url: authUrl,
    });
    // Only one of the two is awaited to completion; the other needs a reader.
    void delivered.catch(() => {});
    const answer = await (listener ? Promise.race([listener.result, delivered]) : delivered);
    if (answer.state !== undefined && answer.state !== state) {
      throw new AuthFailure(
        "unknown",
        "The Google authorization that came back belongs to a different sign-in attempt.",
        { remedy: "Close any other Google sign-in you have open, then start this one again." },
      );
    }
    code = answer.code;
  } finally {
    listener?.close();
  }

  session.show({ kind: "wait", title: "Finishing the Google authorization" });
  const now = session.host.now();
  let exchanged: { status: number; body: TokenResponse };
  try {
    exchanged = await postTokenForm(fetchImpl, deps.tokenEndpoint ?? TOKEN_ENDPOINT, {
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: redirectUri,
      ...(pkce ? { code_verifier: pkce.verifier } : {}),
      grant_type: "authorization_code",
    });
  } catch (err) {
    throw new AuthFailure(
      "unavailable",
      `Google could not be reached: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const { status, body } = exchanged;
  if (status !== 200 || !body.access_token || !body.refresh_token) {
    throw exchangeFailure(status, body);
  }

  let consent = applyTokenResponse({ refreshToken: body.refresh_token, resources: [] }, body, now);
  if (consent.resources.length === 0) {
    throw new AuthFailure("denied", "Nothing was left ticked on Google's screen.", {
      remedy: "Start the connection again and leave at least one item ticked.",
    });
  }

  const notices: AuthNotice[] = [];
  try {
    const repeatable = await repeatableResources(consent, checking);
    if (repeatable.length === 0) throw singleExport(creds.clientId);
    consent = { ...consent, resources: repeatable };
  } catch (err) {
    if (err instanceof AuthFailure) throw err;
    if (err instanceof SyncError && err.kind === "auth") {
      throw new AuthFailure("unknown", err.message);
    }
    consent = { ...consent, unchecked: true };
    notices.push(uncheckedAccess(err));
  }

  const consents = [...working, consent];
  await save(consents);
  log.info(`Connected Google activity for ${consent.resources.length} kind(s) of data`);

  const nowShared = sharedResources(consents);
  const withheld = RESOURCES.filter((resource) => !nowShared.includes(resource));
  if (withheld.length > 0) {
    notices.push({
      title: "Some data was not shared.",
      detail:
        `Not included: ${withheld.map(resourceLabel).join(", ")}. Connect ` +
        "again and leave them ticked to add it.",
    });
  }
  if (
    consent.consentExpiresAt &&
    Date.parse(consent.consentExpiresAt) - now.getTime() < SHORT_CONSENT_MS
  ) {
    notices.push({
      title: `This access ends on ${consent.consentExpiresAt.slice(0, 10)}.`,
      detail: `Google offers up to 180 days. To extend it later, open ${renewalUrl(creds.clientId)}.`,
    });
  }
  return connected(accountId, consents, notices);
}
