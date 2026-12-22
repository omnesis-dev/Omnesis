// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  MissingCredentialsError,
  readProviderCredentials,
  readSecretJsonFile,
  writeSecretJsonFile,
} from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { resourcesFromScope } from "./resources.js";
import type { Resource } from "./resources.js";

/** The key every file this provider keeps is filed under. */
export const FILE_KEY = "google-activity";

export const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** A refreshed access token is treated as spent this long before Google says so. */
const ACCESS_TOKEN_MARGIN_MS = 60_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** What one connected Google account keeps on disk. */
export interface StoredGrant {
  refreshToken: string;
  accessToken?: string;
  /** Epoch milliseconds. */
  accessTokenExpiresAt?: number;
  /**
   * When Google ends the consent, ISO 8601. The owner chose 30 or 180 days on
   * Google's screen; renewing there moves it, and the next token refresh
   * reports the new date.
   */
  consentExpiresAt?: string;
  /** What the owner left ticked on Google's screen. */
  resources: Resource[];
  /** When the account was connected, ISO 8601. */
  connectedAt: string;
}

/** What Google's token endpoint returns, for an exchange and for a refresh. */
export interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

export async function loadClientCredentials(configDir: string): Promise<ClientCredentials> {
  const fields = await readProviderCredentials(FILE_KEY, configDir);
  if (!fields?.client_id || !fields.client_secret) {
    throw new MissingCredentialsError(FILE_KEY, "Google Activity");
  }
  return { clientId: fields.client_id, clientSecret: fields.client_secret };
}

/**
 * The Cloud project number an OAuth client belongs to: the digits its client
 * id starts with. Google's page for renewing a consent is addressed by it.
 */
export function projectNumberOf(clientId: string): string | null {
  return /^(\d+)-/u.exec(clientId)?.[1] ?? null;
}

/** Where the owner extends this consent without signing in again. */
export function renewalUrl(clientId: string): string | null {
  const project = projectNumberOf(clientId);
  return project ? `https://myaccount.google.com/connections/link?project_number=${project}` : null;
}

function accountDir(configDir: string, accountId: string): string {
  return join(configDir, FILE_KEY, accountId);
}

function grantPath(configDir: string, accountId: string): string {
  return join(accountDir(configDir, accountId), "credentials.json");
}

export function discoverAccounts(configDir: string): string[] {
  const root = join(configDir, FILE_KEY);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(root, entry.name, "credentials.json")),
    )
    .map((entry) => entry.name);
}

export async function readGrant(configDir: string, accountId: string): Promise<StoredGrant | null> {
  const path = grantPath(configDir, accountId);
  if (!existsSync(path)) return null;
  return readSecretJsonFile<StoredGrant>(path, { configDir });
}

export async function writeGrant(
  configDir: string,
  accountId: string,
  grant: StoredGrant,
): Promise<void> {
  await writeSecretJsonFile(grantPath(configDir, accountId), grant, { configDir });
}

export async function removeGrant(configDir: string, accountId: string): Promise<void> {
  await rm(accountDir(configDir, accountId), { recursive: true, force: true });
}

/** A grant's fields as one token response reports them, merged over what was stored. */
export function applyTokenResponse(
  previous: Pick<StoredGrant, "refreshToken" | "resources" | "connectedAt" | "consentExpiresAt">,
  response: TokenResponse,
  now: Date,
): StoredGrant {
  const granted = resourcesFromScope(response.scope);
  return {
    refreshToken: response.refresh_token ?? previous.refreshToken,
    accessToken: response.access_token,
    accessTokenExpiresAt:
      typeof response.expires_in === "number"
        ? now.getTime() + response.expires_in * 1000
        : undefined,
    consentExpiresAt:
      typeof response.refresh_token_expires_in === "number"
        ? new Date(now.getTime() + response.refresh_token_expires_in * 1000).toISOString()
        : previous.consentExpiresAt,
    resources: granted.length > 0 ? granted : previous.resources,
    connectedAt: previous.connectedAt,
  };
}

/** POST a form to Google's token endpoint and read the JSON it answers with. */
export async function postTokenForm(
  fetchImpl: FetchLike,
  endpoint: string,
  form: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ status: number; body: TokenResponse }> {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    signal,
  });
  let body: TokenResponse = {};
  try {
    body = (await response.json()) as TokenResponse;
  } catch {
    // A non-JSON answer carries nothing to read; the status speaks for it.
  }
  return { status: response.status, body };
}

export interface AccessTokenSourceOptions {
  configDir: string;
  accountId: string;
  fetch: FetchLike;
  now: () => Date;
  tokenEndpoint?: string;
}

/**
 * Hands out a usable access token for one account, refreshing it when the
 * stored one has run out and writing back whatever the refresh changed: the
 * new access token, a rotated refresh token, and the consent's end date, which
 * moves when the owner renews at Google.
 */
export class AccessTokenSource {
  constructor(private readonly options: AccessTokenSourceOptions) {}

  /** The stored grant, or a sync failure that sends the owner to reconnect. */
  async grant(): Promise<StoredGrant> {
    const grant = await readGrant(this.options.configDir, this.options.accountId);
    if (!grant?.refreshToken) {
      throw new SyncError("auth", "This Google account is not connected. Connect it again.");
    }
    return grant;
  }

  async accessToken(signal?: AbortSignal): Promise<string> {
    const grant = await this.grant();
    const now = this.options.now();
    if (
      grant.accessToken &&
      grant.accessTokenExpiresAt !== undefined &&
      grant.accessTokenExpiresAt - ACCESS_TOKEN_MARGIN_MS > now.getTime()
    ) {
      return grant.accessToken;
    }
    return (await this.refresh(grant, signal)).accessToken as string;
  }

  /** Exchange the refresh token now, whatever the stored access token's age. */
  async refresh(grant?: StoredGrant, signal?: AbortSignal): Promise<StoredGrant> {
    const current = grant ?? (await this.grant());
    const creds = await loadClientCredentials(this.options.configDir);
    let result: { status: number; body: TokenResponse };
    try {
      result = await postTokenForm(
        this.options.fetch,
        this.options.tokenEndpoint ?? TOKEN_ENDPOINT,
        {
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          refresh_token: current.refreshToken,
          grant_type: "refresh_token",
        },
        signal,
      );
    } catch (err) {
      throw new SyncError("network", "Google's sign-in service could not be reached.", {
        cause: err,
      });
    }
    const { status, body } = result;
    if (body.error === "invalid_grant") {
      throw new SyncError(
        "auth",
        "Google no longer accepts this connection: the access you granted has ended or was " +
          "removed. Connect the account again and choose 180 days.",
      );
    }
    if (body.error === "invalid_client" || body.error === "unauthorized_client") {
      throw new SyncError(
        "auth",
        "Google refused the OAuth client this install presents. Check the client ID and " +
          "client secret against your Google Cloud project.",
      );
    }
    if (status >= 500 || status === 429) {
      throw new SyncError("transient", `Google's sign-in service answered ${status}.`);
    }
    if (status !== 200 || !body.access_token) {
      throw new SyncError(
        "unknown",
        `Google would not refresh the connection (${body.error ?? `status ${status}`}).`,
      );
    }
    const next = applyTokenResponse(current, body, this.options.now());
    await writeGrant(this.options.configDir, this.options.accountId, next);
    return next;
  }
}
