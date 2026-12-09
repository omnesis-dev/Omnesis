// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * Connecting a Beeper account.
 *
 * Sign-in is OAuth with PKCE against the authorization server Beeper serves
 * beside its API, through a client registered dynamically for exactly the
 * redirect this attempt uses: the gateway's callback when the host has a
 * public origin, otherwise a listener on an ephemeral loopback port of the
 * collector. A fresh port per attempt is why the client is registered per
 * attempt (the redirect must match the registration), and it means two
 * sign-ins at once never collide. The loopback listener and its state check
 * follow the Kondo source's.
 *
 * Beeper's approval page is served by the Beeper app itself, so the browser
 * that opens it must be on the machine Beeper runs on, and Beeper must be
 * running. Nothing is written until the token has read the account list.
 */

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  clearProviderAccountCredentials,
  createLogger,
  CredentialPersistError,
  listProviderAccountIds,
  oauthCallbackHost,
} from "@omnesis/core";
import { AuthFailure } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { BEEPER_FILE_KEY, grantFromTokens, MemoryTokens, writeGrant } from "./credentials.js";
import {
  BEEPER_SCOPE,
  buildAuthorizeUrl,
  createPkce,
  exchangeCode,
  OAuthError,
  registerClient,
  resolveEndpoints,
} from "./oauth.js";
import type { AuthResult, AuthSession } from "@omnesis/source-sdk";
import type { BeeperClientOptions } from "./client.js";
import type { OAuthEndpoints, TokenSet } from "./oauth.js";
import type { BeeperAccount } from "./types.js";

const log = createLogger("provider:beeper");

const CALLBACK_PATH = "/callback";

/** The account id used when Beeper's own account id has nothing safe for a path. */
export const FALLBACK_ACCOUNT_ID = "beeper";

export interface AuthenticateDeps {
  fetchImpl?: typeof fetch;
  client?: Omit<BeeperClientOptions, "fetchImpl">;
}

const TITLE = "Approve Omnesis in Beeper";
const INSTRUCTIONS =
  "Open this page on the computer where Beeper Desktop runs, with Beeper open: Beeper shows its " +
  "approval page on that computer only. Approve the request and leave " +
  "its option to allow sensitive actions off: Omnesis asks to read chats and messages only, and never to send. " +
  "If Beeper asks how long the approval lasts, choose one that does not expire, or you will be asked again when it lapses.";

export function authenticate(session: AuthSession): Promise<AuthResult> {
  return authenticateWith(session, {});
}

export async function authenticateWith(
  session: AuthSession,
  deps: AuthenticateDeps,
): Promise<AuthResult> {
  const oauthDeps = { fetchImpl: deps.fetchImpl };
  const anonymous = new BeeperClient(undefined, { ...deps.client, fetchImpl: deps.fetchImpl });
  const info = await withAuthFailure(() => anonymous.readInfo());
  const { endpoints, trusted } = resolveEndpoints(anonymous.baseUrl, info.endpoints.oauth);
  if (!trusted) {
    log.warn("Beeper reported sign-in endpoints on another server; using its documented paths");
  }
  const pkce = createPkce();

  let code: string;
  let redirectUri: string;
  let clientId: string;
  if (session.publicBaseUrl) {
    if (!session.flowId) {
      throw new AuthFailure("unknown", "This sign-in attempt has no id to match the redirect to.", {
        remedy: "Start the sign-in again.",
      });
    }
    redirectUri = `${session.publicBaseUrl.replace(/\/+$/, "")}/oauth/callback`;
    clientId = await withAuthFailure(() => registerClient(endpoints, redirectUri, oauthDeps));
    const answer = await session.ask({
      kind: "redirect",
      via: "gateway",
      title: TITLE,
      instructions: INSTRUCTIONS,
      url: buildAuthorizeUrl(endpoints, {
        clientId,
        redirectUri,
        state: session.flowId,
        challenge: pkce.challenge,
      }),
    });
    assertMatchingState(answer.state, session.flowId);
    code = answer.code;
  } else {
    const state = randomUUID();
    const listener = await bindCallbackListener(state);
    try {
      redirectUri = `http://127.0.0.1:${listener.port}${CALLBACK_PATH}`;
      clientId = await withAuthFailure(() => registerClient(endpoints, redirectUri, oauthDeps));
      const delivered = session.ask({
        kind: "redirect",
        via: "loopback",
        title: TITLE,
        instructions: INSTRUCTIONS,
        url: buildAuthorizeUrl(endpoints, {
          clientId,
          redirectUri,
          state,
          challenge: pkce.challenge,
        }),
      });
      void delivered.catch(() => {});
      void listener.result.catch(() => {});
      const answer: { code: string; state?: string } = await Promise.race([
        listener.result,
        delivered,
      ]);
      assertMatchingState(answer.state, state);
      code = answer.code;
    } finally {
      listener.close();
    }
  }

  session.show({ kind: "wait", title: "Finishing the Beeper sign-in" });
  const tokens = await exchange(
    endpoints,
    { clientId, code, redirectUri, verifier: pkce.verifier },
    oauthDeps,
  );
  const client = new BeeperClient(new MemoryTokens(tokens), {
    ...deps.client,
    fetchImpl: deps.fetchImpl,
  });
  const { accounts } = await withAuthFailure(() => client.listAccounts());
  const sources = sourcesFor(accounts);
  if (sources.length === 0) {
    throw new AuthFailure("unknown", "Beeper lists no connected account to read.", {
      remedy: "Connect a chat network in Beeper Desktop, then add the source again.",
    });
  }
  if (session.accountId && !sources.some((source) => source.accountId === session.accountId)) {
    throw new AuthFailure(
      "identity-mismatch",
      `This Beeper does not list the account ${session.accountId}.`,
      {
        remedy:
          "Sign in to Beeper Desktop as the Beeper user that has this network connected, or connect the network in Beeper again.",
      },
    );
  }

  // One approval covers every network. Adding Beeper adds a source for each;
  // re-approving for one source renews the token of every source of this
  // Beeper already added, and adds none the owner did not.
  const stored = new Set(discoverAccounts(session.host.configDir));
  const renewed = session.accountId
    ? sources.filter(
        (source) => source.accountId === session.accountId || stored.has(source.accountId),
      )
    : sources;
  for (const source of renewed) {
    try {
      await writeGrant(
        source.accountId,
        grantFromTokens(tokens, {
          base_url: client.baseUrl,
          client_id: clientId,
          label: source.label,
          beeper_account: source.beeperAccount,
          ...(source.network ? { network: source.network } : {}),
          ...(source.bridgeType ? { bridge_type: source.bridgeType } : {}),
        }),
        session.host.configDir,
      );
    } catch (err) {
      throw new CredentialPersistError(BEEPER_FILE_KEY, source.accountId, err);
    }
  }
  log.info(`Connected Beeper: ${renewed.map((source) => source.label).join(", ")}`);
  const granted = (tokens.scope ?? "").split(/\s+/).filter(Boolean);
  const beyondRead = granted.filter((scope) => scope !== BEEPER_SCOPE);
  if (beyondRead.length > 0) {
    log.warn(`Beeper granted more than was asked for (${granted.join(" ")}); Omnesis only reads`);
  }
  return {
    accounts: renewed.map((source) => ({
      accountId: source.accountId,
      state: { status: "connected" as const },
    })),
    ...(beyondRead.length > 0
      ? {
          notices: [
            {
              title: "Beeper granted Omnesis more than read access.",
              detail:
                `Omnesis asked to read only, and Beeper's approval covers "${granted.join(" ")}". ` +
                "Omnesis never sends or changes anything in Beeper: its client can only issue read requests. " +
                "To narrow it, remove Omnesis from Beeper's approved connections and connect again, leaving the approval page's option to allow sensitive actions off.",
            },
          ],
        }
      : {}),
  };
}

/** One source per account connected in Beeper: the network is the source, Beeper the conduit. */
export interface BeeperSourceAccount {
  /** The Omnesis account id: Beeper's account id made safe for a path. */
  accountId: string;
  /** Beeper's own account id, as its API takes it. */
  beeperAccount: string;
  /** "LinkedIn via Beeper". */
  label: string;
  /** The network as Beeper names it: "LinkedIn". */
  network?: string;
  /** Beeper's bridge type for the network: "linkedin", "instagramgo". */
  bridgeType?: string;
}

/** Beeper's account id as an Omnesis account id. */
export function accountKey(beeperAccount: string): string {
  const key = beeperAccount.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return key || FALLBACK_ACCOUNT_ID;
}

export function sourcesFor(accounts: readonly BeeperAccount[]): BeeperSourceAccount[] {
  const seen = new Set<string>();
  const sources: BeeperSourceAccount[] = [];
  const perNetwork = new Map<string, number>();
  for (const account of accounts) {
    const network = account.network?.trim() || account.bridge?.type?.trim() || "Chats";
    perNetwork.set(network, (perNetwork.get(network) ?? 0) + 1);
  }
  for (const account of accounts) {
    if (account.status === "disabled") continue;
    const accountId = accountKey(account.accountID);
    if (seen.has(accountId)) continue;
    seen.add(accountId);
    const network = account.network?.trim() || account.bridge?.type?.trim() || "Chats";
    // Beeper's own Matrix chats are not "Beeper via Beeper".
    const base = account.bridge?.type === "matrix" ? "Beeper chats" : `${network} via Beeper`;
    // Two accounts on one network are told apart by the handle Beeper shows.
    const handle = account.user?.username?.trim();
    const label = (perNetwork.get(network) ?? 0) > 1 && handle ? `${base} (${handle})` : base;
    const bridgeType = account.bridge?.type?.trim();
    sources.push({
      accountId,
      beeperAccount: account.accountID,
      label,
      ...(account.network?.trim() ? { network: account.network.trim() } : {}),
      ...(bridgeType ? { bridgeType } : {}),
    });
  }
  return sources;
}

async function exchange(
  endpoints: OAuthEndpoints,
  params: { clientId: string; code: string; redirectUri: string; verifier: string },
  oauthDeps: { fetchImpl?: typeof fetch },
): Promise<TokenSet> {
  try {
    return await exchangeCode(endpoints, params, oauthDeps);
  } catch (err) {
    if (err instanceof OAuthError && err.reason === "refused") {
      throw new AuthFailure(
        "challenge-expired",
        `Beeper refused the authorization code: ${err.message}`,
        {
          remedy: "Start the sign-in again; an authorization code works once and expires quickly.",
        },
      );
    }
    throw toAuthFailure(err);
  }
}

async function withAuthFailure<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw toAuthFailure(err);
  }
}

function toAuthFailure(err: unknown): AuthFailure {
  if (err instanceof AuthFailure) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof OAuthError) {
    return err.reason === "unavailable"
      ? new AuthFailure("unavailable", message, {
          remedy: "Check that Beeper Desktop is running, then try again.",
        })
      : new AuthFailure("unknown", message);
  }
  if (err instanceof SyncError) {
    if (err.kind === "auth" || err.kind === "permission") {
      return new AuthFailure("credential-rejected", message, {
        remedy: "Start the sign-in again and approve Omnesis in Beeper.",
      });
    }
    if (err.remediation) {
      return new AuthFailure("unavailable", message, { remedy: err.remediation.steps[0] });
    }
    if (err.kind === "network" || err.kind === "transient" || err.kind === "rate-limit") {
      return new AuthFailure("unavailable", message, { retryAfterMs: err.retryAfterMs });
    }
  }
  return new AuthFailure("unknown", message);
}

function assertMatchingState(answered: string | undefined, expected: string): void {
  if (answered === undefined || answered === expected) return;
  throw new AuthFailure(
    "unknown",
    "The Beeper authorization that came back belongs to a different sign-in attempt.",
    { remedy: "Close any other Beeper approval page you have open, then start this one again." },
  );
}

interface CallbackListener {
  readonly port: number;
  readonly result: Promise<{ code: string; state?: string }>;
  close(): void;
}

/**
 * Bind the loopback listener on a port the OS picks, and resolve once it is
 * listening so the redirect is registered for a port that answers.
 */
function bindCallbackListener(expectedState: string): Promise<CallbackListener> {
  return new Promise<CallbackListener>((bound, bindFailed) => {
    let settle: ((value: { code: string; state?: string }) => void) | undefined;
    let fail: ((err: Error) => void) | undefined;
    const result = new Promise<{ code: string; state?: string }>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    void result.catch(() => {});

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found.");
        return;
      }
      if (url.searchParams.get("state") !== expectedState) {
        log.warn("Ignored a Beeper sign-in callback with a different state");
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("This sign-in belongs to a different attempt. You can close this tab.");
        return;
      }
      const error = url.searchParams.get("error");
      if (error) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          "<html><body><h2>Beeper sign-in failed</h2><p>You can close this tab.</p></body></html>",
        );
        fail?.(
          error === "access_denied"
            ? new AuthFailure("denied", "The Beeper sign-in was declined.", {
                remedy: "Start the sign-in again and approve Omnesis in Beeper.",
              })
            : new AuthFailure("unknown", `Beeper reported a sign-in error: ${error.slice(0, 80)}`),
        );
        return;
      }
      const code = url.searchParams.get("code");
      if (!code) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Waiting for the Beeper sign-in.");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<html><body><h2>Beeper is connected</h2><p>You can close this tab.</p></body></html>",
      );
      settle?.({ code, state: expectedState });
    });

    server.on("error", (err: NodeJS.ErrnoException) => {
      const failure = new AuthFailure(
        "local-conflict",
        `The Beeper sign-in listener could not start: ${err.message}`,
        { remedy: "Check that this machine allows listening on a loopback port, then try again." },
      );
      bindFailed(failure);
      fail?.(failure);
    });

    server.listen(0, oauthCallbackHost("127.0.0.1"), () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      bound({
        port,
        result,
        close: () => {
          setTimeout(() => server.close(), 100).unref?.();
        },
      });
    });
  });
}

/** Accounts with a stored grant. Offline. */
export function discoverAccounts(configDir?: string): string[] {
  return listProviderAccountIds(BEEPER_FILE_KEY, configDir);
}

export async function cleanupCredentials(accountId: string, configDir?: string): Promise<void> {
  await clearProviderAccountCredentials(BEEPER_FILE_KEY, accountId, configDir);
  log.info(`Removed the Beeper sign-in for account ${accountId}`);
}
