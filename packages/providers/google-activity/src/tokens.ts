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
import { RESOURCES, resourceLabel, resourcesFromScope } from "./resources.js";
import type { Resource } from "./resources.js";

/** The key every file this provider keeps is filed under. */
export const FILE_KEY = "google-activity";

export const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** A refreshed access token is treated as spent this long before Google says so. */
const ACCESS_TOKEN_MARGIN_MS = 60_000;

/** Where Google offers this access, as its own list of countries puts it. */
export const ELIGIBLE_COUNTRIES = "the European Union, Switzerland and the United Kingdom";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** One approval on Google's screen, and the tokens that stand for it. */
export interface Consent {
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
  /** When Google refused the consent for good, ISO 8601. Only a new sign-in replaces it. */
  endedAt?: string;
  /**
   * Set while it is not known whether the consent is for a single export:
   * Google would not say when it was given. Connecting again asks once more.
   */
  unchecked?: boolean;
}

/**
 * What one connected Google account keeps on disk.
 *
 * Google refuses a request that repeats anything already shared, so data added
 * later is approved, and answered for, by a consent of its own.
 */
export interface StoredGrant {
  consents: Consent[];
  /** When the account was first connected, ISO 8601. */
  connectedAt: string;
}

/** Everything the account shares, across its consents. */
export function sharedResources(consents: readonly Consent[]): Resource[] {
  return RESOURCES.filter((resource) =>
    consents.some((consent) => consent.resources.includes(resource)),
  );
}

/** What only a consent Google has ended covered, so nothing keeps it up to date. */
export function endedResources(consents: readonly Consent[]): Resource[] {
  const live = sharedResources(consents.filter((consent) => !consent.endedAt));
  return sharedResources(consents).filter((resource) => !live.includes(resource));
}

/** A connected account as a sync sees it: the consents still in force, and what ended ones covered. */
export interface LiveGrant extends StoredGrant {
  ended: Resource[];
}

/** How long before a consent ends the owner is asked to extend it. */
const CONSENT_NOTICE_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether the first consent to end does so soon enough to act on. */
export function endsSoon(consents: readonly Consent[], now: Date): boolean {
  const end = earliestEnd(consents);
  return end !== undefined && Date.parse(end) - now.getTime() <= CONSENT_NOTICE_MS;
}

/** When the first of the account's consents ends, if Google said. */
export function earliestEnd(consents: readonly Consent[]): string | undefined {
  return consents
    .map((consent) => consent.consentExpiresAt)
    .filter((end) => end !== undefined)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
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
  return {
    clientId: fields.client_id,
    clientSecret: fields.client_secret,
  };
}

/**
 * The Cloud project number an OAuth client belongs to: the digits its client
 * id starts with. Google's page for renewing a consent is addressed by it.
 */
export function projectNumberOf(clientId: string): string | null {
  return /^(\d+)-/u.exec(clientId)?.[1] ?? null;
}

/** Where the owner extends or removes this access, without signing in here again. */
export function renewalUrl(clientId: string): string {
  const project = projectNumberOf(clientId);
  const connections = "https://myaccount.google.com/connections";
  return project ? `${connections}/link?project_number=${project}` : connections;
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

/** A consent's fields as one token response reports them, merged over what was stored. */
export function applyTokenResponse(
  previous: Pick<Consent, "refreshToken" | "resources" | "consentExpiresAt" | "unchecked">,
  response: TokenResponse,
  now: Date,
): Consent {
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
    ...(previous.unchecked ? { unchecked: true } : {}),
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

/** Google does not accept the client ID and secret this install presents. */
export class ClientRefusedError extends SyncError {
  constructor() {
    super(
      "auth",
      "Google refused the OAuth client this install presents. Check the client ID and " +
        "client secret against your Google Cloud project.",
    );
  }
}

/** Google no longer honours a consent, and will not again. */
class ConsentEndedError extends SyncError {
  constructor(message: string) {
    super("auth", message);
  }
}

interface RefreshOptions {
  configDir: string;
  fetch: FetchLike;
  now: () => Date;
  tokenEndpoint?: string;
}

/**
 * Exchange a consent's refresh token, whatever its access token's age. An
 * `auth` failure means Google no longer honours the consent for this client.
 */
export async function refreshConsent(
  consent: Consent,
  options: RefreshOptions,
  signal?: AbortSignal,
): Promise<Consent> {
  const creds = await loadClientCredentials(options.configDir);
  let result: { status: number; body: TokenResponse };
  try {
    result = await postTokenForm(
      options.fetch,
      options.tokenEndpoint ?? TOKEN_ENDPOINT,
      {
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: consent.refreshToken,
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
    throw new ConsentEndedError(
      "Google no longer accepts this connection: the access you granted has ended or was " +
        "removed. Connect the account again and choose 180 days.",
    );
  }
  if (body.error === "invalid_client") throw new ClientRefusedError();
  if (body.error === "unauthorized_client") {
    // The consent may be fine: entering the client it was made with brings it back.
    throw new SyncError(
      "auth",
      "This connection was made with another OAuth client than the one this install now " +
        "presents. Connect the account again.",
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
  return applyTokenResponse(consent, body, options.now());
}

export interface AccessTokenSourceOptions extends RefreshOptions {
  accountId: string;
}

/**
 * Hands out a usable access token for one account's data, refreshing it when
 * the stored one has run out and writing back whatever the refresh changed: the
 * new access token, a rotated refresh token, and the consent's end date, which
 * moves when the owner renews at Google.
 */
export class AccessTokenSource {
  constructor(private readonly options: AccessTokenSourceOptions) {}

  private async stored(): Promise<StoredGrant> {
    const grant = await readGrant(this.options.configDir, this.options.accountId);
    if (!grant?.consents.length) {
      throw new SyncError("auth", "This Google account is not connected. Connect it again.");
    }
    return grant;
  }

  /** What is connected and still in force, or a sync failure that sends the owner to reconnect. */
  async grant(): Promise<LiveGrant> {
    const grant = await this.stored();
    const consents = grant.consents.filter((consent) => !consent.endedAt);
    if (consents.length === 0) {
      throw new SyncError(
        "auth",
        "The access you granted at Google has ended. Connect the account again and choose 180 days.",
      );
    }
    return { ...grant, consents, ended: endedResources(grant.consents) };
  }

  /**
   * The grant, with any consent whose end date has passed asked after first.
   * The owner can have extended it at Google since the date was last read, and
   * only a refresh says so. One that did end is set aside, and the others go
   * on. Any other refusal is left to the exports that need the consent.
   */
  async current(signal?: AbortSignal): Promise<LiveGrant> {
    const { consents } = await this.grant();
    const now = this.options.now().getTime();
    const passed = (consent: Consent): boolean =>
      consent.consentExpiresAt !== undefined && Date.parse(consent.consentExpiresAt) <= now;
    for (const consent of consents.filter(passed)) {
      try {
        const next = await this.refresh(consent, signal);
        if (!passed(next)) continue;
        // Google still honours it and names no later end, so the old date is wrong.
        delete next.consentExpiresAt;
        await this.replace(next, next);
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
    return this.grant();
  }

  /** Refresh a consent and keep what Google answered, that it has ended included. */
  private async refresh(consent: Consent, signal?: AbortSignal): Promise<Consent> {
    try {
      const next = await refreshConsent(consent, this.options, signal);
      await this.replace(consent, next);
      return next;
    } catch (err) {
      if (err instanceof ConsentEndedError) {
        await this.replace(consent, { ...consent, endedAt: this.options.now().toISOString() });
      }
      throw err;
    }
  }

  private async replace(consent: Consent, next: Consent): Promise<void> {
    // Read again: a sign-in may have added a consent while Google answered.
    const latest = await this.stored();
    await writeGrant(this.options.configDir, this.options.accountId, {
      ...latest,
      consents: latest.consents.map((each) =>
        each.refreshToken === consent.refreshToken ? next : each,
      ),
    });
  }

  /** A token of the consent that covers `resource`. */
  async accessToken(resource: Resource, signal?: AbortSignal): Promise<string> {
    const { consents } = await this.grant();
    const consent = consents.find((each) => each.resources.includes(resource));
    if (!consent) {
      throw new SyncError(
        "auth",
        `${resourceLabel(resource)} is not shared with Omnesis. Connect the account again to add it.`,
      );
    }
    if (
      consent.accessToken &&
      consent.accessTokenExpiresAt !== undefined &&
      consent.accessTokenExpiresAt - ACCESS_TOKEN_MARGIN_MS > this.options.now().getTime()
    ) {
      return consent.accessToken;
    }
    return (await this.refresh(consent, signal)).accessToken as string;
  }
}
