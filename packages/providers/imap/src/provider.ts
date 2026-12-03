// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  BrokerCredentialError,
  BrokeredCredentials,
  clearProviderAccountCredentials,
  createLogger,
  CredentialPersistError,
  DEFAULT_BROKER_PURPOSE,
  hasProviderAccountCredentials,
  listBrokeredAccountIds,
  listProviderAccountIds,
  readProviderAccountCredentials,
  MissingCredentialsError,
  writeProviderAccountCredentials,
  type BrokerCredentialResult,
} from "@omnesis/core";
import { AccountId, SyncError } from "@omnesis/types";
import { AuthFailure, credentialsChallenge } from "@omnesis/source-sdk";
import { createImapClient } from "./client.js";
import { imapCredentialsSpec } from "./credentials-spec.js";
import type {
  AuthFlowCallbacks,
  AuthResult,
  AuthSession,
  SourceLifecycleContext,
} from "@omnesis/source-sdk";
import type { ImapConnectionCredentials, ImapDeferredCredentials } from "./client.js";

const log = createLogger("provider:imap");
export const FILE_KEY = "imap";
const HOST_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface StoredImapCredentials extends Record<string, string> {
  host: string;
  email: string;
  username: string;
  app_password: string;
}

export async function authFlow(
  _params?: Record<string, string>,
  callbacks?: AuthFlowCallbacks,
  ctx?: SourceLifecycleContext,
): Promise<AccountId> {
  const supplied = callbacks?.credentials;
  const fields =
    supplied ??
    (callbacks?.accountId
      ? await readProviderAccountCredentials(FILE_KEY, callbacks.accountId, ctx?.configDir)
      : null);
  if (!fields) throw new MissingCredentialsError(FILE_KEY, "IMAP");
  const stored = validateCredentials({
    host: fields.host,
    email: fields.email,
    username: fields.username,
    app_password: fields.app_password,
  });
  const accountId = AccountId(stored.email);
  if (callbacks?.accountId && callbacks.accountId !== accountId) {
    throw new Error(
      `These credentials belong to ${accountId}, not ${callbacks.accountId}. Add them as a separate IMAP account.`,
    );
  }

  const client = createImapClient(toConnectionCredentials(stored));
  try {
    await client.connect();
  } catch (error) {
    // A renewal on this entry point arrives with no fields: the client asks
    // for none, so the stored password is revalidated, and when the stored
    // password is the thing that stopped working there is no way to offer a
    // new one. Reporting it as a missing credential is what opens the wizard
    // that collects a replacement.
    //
    // The typed entry point does not do this and must not: it asks directly,
    // so laundering a refusal into an absence there would send an operator to
    // a wizard for a credential they had just typed.
    if (!supplied && error instanceof SyncError && error.kind === "auth") {
      throw new MissingCredentialsError(FILE_KEY, "IMAP");
    }
    throw error;
  } finally {
    try {
      await client.close();
    } catch {
      log.warn("Failed to close IMAP authentication connection");
    }
  }

  if (supplied) {
    try {
      await writeProviderAccountCredentials(FILE_KEY, accountId, stored, ctx?.configDir);
    } catch (error) {
      throw new CredentialPersistError(FILE_KEY, accountId, error);
    }
  }
  log.info("Authenticated IMAP account");
  return accountId;
}

/**
 * Connect an IMAP mailbox. The email address names the account independently
 * of the server login, which may be a bare or case-sensitive username.
 * Renewals may change the host, login and password but never the mailbox
 * identity. Nothing is written until the server accepts the login.
 */
export async function authenticate(session: AuthSession): Promise<AuthResult> {
  const configDir = session.host.configDir;
  const reauthAccountId = session.accountId;
  const existing = reauthAccountId
    ? await readProviderAccountCredentials(FILE_KEY, reauthAccountId, configDir)
    : null;

  const challenge = credentialsChallenge(
    {
      fields: imapCredentialsSpec.fields.map((field) =>
        field.name === "email" ? { ...field, required: true } : field,
      ),
    },
    {
      title: reauthAccountId ? `Reconnect ${reauthAccountId}` : "Connect an IMAP account",
      instructions:
        "Omnesis connects with TLS on port 993. Use an app-specific password when your mail " +
        "provider offers one.",
    },
  );
  if (existing) {
    challenge.prefill = {
      ...(existing.host ? { host: existing.host } : {}),
      email: existing.email || reauthAccountId || existing.username,
      ...(existing.username ? { username: existing.username } : {}),
    };
  }

  // Accept the email-shaped username older clients collected as both identity
  // and login. New clients supply the mailbox address separately.
  const answered = hasSuppliedCredentials(session.supplied)
    ? session.supplied
    : await session.ask(challenge);

  let next: StoredImapCredentials;
  try {
    next = validateCredentials({
      host: answered.host,
      email: answered.email,
      username: answered.username,
      app_password: answered.app_password,
    });
  } catch (error) {
    throw new AuthFailure(
      "credential-rejected",
      error instanceof Error ? error.message : String(error),
      { remedy: "Check the hostname, email address, IMAP username and password, then try again." },
    );
  }

  const accountId = AccountId(next.email);
  // Before the server is contacted: a mailbox that is not the one being
  // renewed is refused whether or not its password happens to work.
  if (reauthAccountId && reauthAccountId !== String(accountId)) {
    throw new AuthFailure(
      "identity-mismatch",
      `These credentials belong to ${accountId}, not ${reauthAccountId}.`,
      { remedy: "Add them as a separate IMAP account instead of re-authenticating this one." },
    );
  }

  session.show({ kind: "wait", title: "Checking the connection" });
  const client = createImapClient(toConnectionCredentials(next));
  try {
    await client.connect();
  } catch (error) {
    throw connectFailure(error, next.host);
  } finally {
    try {
      await client.close();
    } catch {
      log.warn("Failed to close IMAP authentication connection");
    }
  }

  // A revalidation that changed nothing must not rewrite the secret: storing
  // it goes through the keyring, and re-encrypting unchanged values buys
  // nothing. Decided by comparing what is stored with what will be stored, so
  // that a pasted value identical to the stored one is the no-op it is.
  const unchanged =
    existing !== null &&
    (existing.email ?? existing.username?.trim().toLowerCase()) === next.email &&
    existing.host === next.host &&
    existing.username === next.username &&
    existing.app_password === next.app_password;
  if (!unchanged) {
    try {
      await writeProviderAccountCredentials(FILE_KEY, String(accountId), next, configDir);
    } catch (error) {
      throw new CredentialPersistError(FILE_KEY, String(accountId), error);
    }
  }
  log.info("Authenticated IMAP account");
  return { accounts: [{ accountId: String(accountId), state: { status: "connected" } }] };
}

/** Whether a client already collected every field this flow would ask for. */
function hasSuppliedCredentials(values: Readonly<Record<string, string>>): boolean {
  return (
    ["host", "app_password"].every((name) => (values[name] ?? "").trim() !== "") &&
    Boolean((values.email || values.username || "").trim())
  );
}

/**
 * Certificate problems, as OpenSSL and Node name them.
 *
 * Kept apart from an unreachable server because waiting will not clear one: a
 * name the certificate does not cover, or an issuer this machine has no reason
 * to believe, stays wrong until the hostname or the server changes.
 */
const TLS_TRUST_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/** The trust-failure code somewhere in an error's cause chain, if there is one. */
function tlsTrustCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current && typeof current === "object"; depth++) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (typeof candidate.code === "string" && TLS_TRUST_CODES.has(candidate.code)) {
      return candidate.code;
    }
    current = candidate.cause;
  }
  return undefined;
}

/**
 * Why the login did not happen, in the vocabulary a client acts on.
 *
 * The credential rejection and the unreachable server arrive already
 * classified. A certificate this machine will not trust does not: it is a
 * plain transport error, and left alone it reaches the operator as the
 * library's own text about issuers and chains. It is named here, with the
 * hostname it is about, because the hostname is usually the thing to fix.
 */
function connectFailure(error: unknown, host: string): AuthFailure {
  if (error instanceof SyncError) {
    if (error.kind === "auth") {
      return new AuthFailure("credential-rejected", error.message, {
        remedy:
          "Paste a current password for this mailbox — an app-specific password when your mail " +
          "provider issues them.",
      });
    }
    if (error.kind === "network" || error.kind === "transient") {
      return new AuthFailure("unavailable", error.message);
    }
  }
  const trustCode = tlsTrustCode(error);
  if (trustCode) {
    return new AuthFailure(
      "insecure-connection",
      `The certificate ${host} presented could not be verified (${trustCode}).`,
      {
        remedy:
          "Check the hostname against the one your mail provider publishes for TLS IMAP. " +
          "Omnesis will not connect to a server whose certificate it cannot verify.",
      },
    );
  }
  return new AuthFailure("unknown", error instanceof Error ? error.message : String(error));
}

/** Accounts with a stored login, and those whose login the broker holds. */
export function discoverAccounts(configDir?: string): AccountId[] {
  const ids = new Set([
    ...listProviderAccountIds(FILE_KEY, configDir),
    ...listBrokeredAccountIds(FILE_KEY, configDir),
  ]);
  return [...ids].flatMap((value) => {
    try {
      return [AccountId(value)];
    } catch {
      return [];
    }
  });
}

export function hasCredentials(accountId: string, configDir?: string): boolean {
  return hasProviderAccountCredentials(FILE_KEY, accountId, configDir);
}

export async function loadCredentials(
  accountId: string,
  configDir?: string,
): Promise<ImapConnectionCredentials> {
  const fields = await readProviderAccountCredentials(FILE_KEY, accountId, configDir);
  if (!fields) throw new MissingCredentialsError(FILE_KEY, "IMAP");
  const stored = validateCredentials({
    host: fields.host,
    email: fields.email,
    username: fields.username,
    app_password: fields.app_password,
  });
  if (stored.email !== accountId) {
    throw new Error(`Stored IMAP email address does not match account ${accountId}`);
  }
  return toConnectionCredentials(stored);
}

/**
 * The login for a mailbox whose password the credential broker holds.
 *
 * Nango has no IMAP integration, so the operator stores the login in a
 * generic **`private-api-basic`** integration (Nango auth mode `BASIC`):
 * `username` is the exact server login and `password` its IMAP password (an
 * app-specific one when the provider issues them). The server is not a secret
 * and is recorded in the binding when the account is linked
 * (`--param host=imap.example.com`). A separate mailbox address is recorded
 * with `--param email=account@example.com`; new links also pin the login so a
 * broker-side username change cannot repoint the account. The port and TLS are fixed,
 * since Omnesis only connects with TLS on port 993.
 *
 * The login is asked of the broker each time a connection opens. It is held
 * to the account it was linked as: a broker connection edited to name another
 * mailbox would otherwise repoint this account at someone else's mail.
 */
export async function loadBrokeredCredentials(
  accountId: string,
  configDir?: string,
): Promise<ImapDeferredCredentials> {
  const credentials = await BrokeredCredentials.load(FILE_KEY, accountId, configDir);
  const host = credentials.binding.params?.host?.trim().toLowerCase() ?? "";
  if (!HOST_PATTERN.test(host)) {
    throw new BrokerCredentialError(
      "unbound",
      `The broker link for IMAP account ${accountId} names no valid hostname; link it again with --param host=<imap hostname>`,
    );
  }
  return {
    host,
    async login(opts = {}) {
      let stored: StoredImapCredentials;
      try {
        stored = await brokeredLogin(credentials, host, opts, credentials.binding.params?.email);
      } catch (error) {
        if (error instanceof SyncError) throw error;
        throw new SyncError("auth", `The broker's IMAP login is unusable: ${describe(error)}`, {
          scope: "connection",
        });
      }
      if (
        stored.email !== accountId ||
        !matchesBrokerLogin(stored.username, accountId, credentials.binding.params?.username)
      ) {
        throw new SyncError(
          "auth",
          `The broker's IMAP login no longer matches account ${accountId}; link the connection again`,
          { scope: "connection" },
        );
      }
      return { username: stored.username, password: stored.app_password };
    },
  };
}

/**
 * The account check a sync makes on a brokered login (the exact pinned login,
 * or the email-shaped account key on legacy links), as a broker spec `verify` so
 * `omnesis broker status` reports a login swapped at the broker.
 */
export function verifyImapLogin(
  accountId: string,
  username?: string,
): (purpose: string, result: BrokerCredentialResult) => void {
  return (_purpose, { credential }) => {
    if (
      credential.type === "basic" &&
      !matchesBrokerLogin(credential.username.trim(), accountId, username)
    ) {
      throw new BrokerCredentialError(
        "identity-changed",
        `The broker's IMAP login no longer matches account ${accountId}; link the connection again`,
      );
    }
  };
}

/**
 * Which mailbox a brokered login is for, checked against the server first.
 *
 * The mailbox address names the account independently of its login, just as
 * it does for locally stored credentials. The exact login is pinned. The connection is
 * tried before anything is written, for the reason the paste flow tries it:
 * a hostname or password the server will not accept should leave no account.
 */
export async function resolveBrokeredAccount(
  credentials: BrokeredCredentials,
  params: Record<string, string>,
): Promise<{ accountId: string; params: Record<string, string> }> {
  const stored = await brokeredLogin(credentials, params.host, {}, params.email);
  const client = createImapClient(toConnectionCredentials(stored));
  try {
    await client.connect();
  } catch (error) {
    throw connectFailure(error, stored.host);
  } finally {
    try {
      await client.close();
    } catch {
      log.warn("Failed to close IMAP authentication connection");
    }
  }
  return {
    accountId: stored.email,
    params: { host: stored.host, email: stored.email, username: stored.username },
  };
}

/** The broker's Basic login for this account, validated as a pasted one is. */
async function brokeredLogin(
  credentials: BrokeredCredentials,
  host: string | undefined,
  opts: { fresh?: boolean } = {},
  email?: string,
): Promise<StoredImapCredentials> {
  const { credential } = await credentials.get(
    DEFAULT_BROKER_PURPOSE,
    opts.fresh ? { forceRefresh: true } : {},
  );
  if (credential.type !== "basic") {
    throw new BrokerCredentialError(
      "unsupported",
      "The broker's IMAP connection holds a token, not a login; store the mailbox in a " +
        "private-api-basic integration with the IMAP login as username and the IMAP password as password",
    );
  }
  return validateCredentials({
    host,
    email,
    username: credential.username,
    app_password: credential.password,
  });
}

/** Old links used an email-shaped login as the account key; new links pin its exact case. */
function matchesBrokerLogin(login: string, accountId: string, pinnedUsername?: string): boolean {
  return pinnedUsername === undefined
    ? login.toLowerCase() === accountId
    : login === pinnedUsername;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function cleanupCredentials(accountId: string, configDir?: string): Promise<void> {
  await clearProviderAccountCredentials(FILE_KEY, accountId, configDir);
}

function validateCredentials(fields: {
  host?: string;
  email?: string;
  username?: string;
  app_password?: string;
}): StoredImapCredentials {
  const host = fields.host?.trim().toLowerCase() ?? "";
  const email = (fields.email?.trim() || fields.username?.trim() || "").toLowerCase();
  const username = fields.username?.trim() || fields.email?.trim() || "";
  const appPassword = fields.app_password?.trim() ?? "";
  if (!HOST_PATTERN.test(host)) throw new Error("Enter a valid IMAP hostname");
  if (email.length > 320 || !EMAIL_PATTERN.test(email)) {
    throw new Error("Enter a valid email address for the IMAP mailbox");
  }
  if (username.length > 320 || /[\x00-\x1f\x7f]/.test(username)) {
    throw new Error("Enter a valid IMAP username");
  }
  if (!appPassword || appPassword.length > 1024) throw new Error("Enter a valid IMAP password");
  return { host, email, username, app_password: appPassword };
}

function toConnectionCredentials(stored: StoredImapCredentials): ImapConnectionCredentials {
  return { host: stored.host, username: stored.username, password: stored.app_password };
}
