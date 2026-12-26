// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * The stored grant, and the two token sources the client is given: one that
 * lives on disk, and one held in memory while a sign-in is still deciding
 * which account it belongs to.
 *
 * Beeper issues no refresh token, so there is nothing to renew. The user picks
 * how long an approval lasts on Beeper Desktop's approval page. A grant ends
 * in one of two ways, and both are recorded here so the account's state can be
 * read without a request: the server named an expiry at sign-in and it passed,
 * or Beeper answered 401 to the token (the user removed Omnesis from Beeper's
 * approved connections, signed out of Beeper, or set Beeper Server up again).
 */

import {
  createLogger,
  hasProviderAccountCredentials,
  readProviderAccountCredentials,
  writeProviderAccountCredentials,
} from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { REAUTH_REMEDIATION } from "./client.js";
import type { ConnectionState } from "@omnesis/source-sdk";
import type { BeeperCredential, TokenSource } from "./client.js";
import type { TokenSet } from "./oauth.js";

const log = createLogger("provider:beeper");

export const BEEPER_FILE_KEY = "beeper";

/** Which Beeper an account signed in to, and so how: an approval in the app, or a pasted token. */
export type BeeperKind = "desktop" | "server";

/** What one account keeps on disk. Every value is a string for the shared secret-file helpers. */
export interface StoredGrant {
  /** Where this account's Beeper answers, as it was at sign-in. */
  base_url: string;
  access_token: string;
  /** Which Beeper issued the token; absent means Desktop. */
  beeper_kind?: string;
  client_id?: string;
  expires_at?: string;
  scope?: string;
  /** What the source is called: "LinkedIn via Beeper". */
  label?: string;
  /** Beeper's own id for the account (one connected network) this source reads. */
  beeper_account?: string;
  /** The network as Beeper names it: "Instagram". */
  network?: string;
  /** Beeper's bridge type for the network, steadier than its name: "instagramgo". */
  bridge_type?: string;
  /** Set when Beeper answered 401 to the token: the operator must sign in again. */
  rejected_at?: string;
}

export function grantFromTokens(
  tokens: TokenSet,
  base: {
    base_url: string;
    beeper_kind?: BeeperKind;
    client_id?: string;
    label?: string;
    beeper_account?: string;
    network?: string;
    bridge_type?: string;
  },
): StoredGrant {
  return {
    base_url: base.base_url,
    access_token: tokens.accessToken,
    ...(base.beeper_kind ? { beeper_kind: base.beeper_kind } : {}),
    ...(base.client_id ? { client_id: base.client_id } : {}),
    ...(tokens.expiresAt !== undefined
      ? { expires_at: new Date(tokens.expiresAt).toISOString() }
      : {}),
    ...(tokens.scope ? { scope: tokens.scope } : {}),
    ...(base.label ? { label: base.label } : {}),
    ...(base.beeper_account ? { beeper_account: base.beeper_account } : {}),
    ...(base.network ? { network: base.network } : {}),
    ...(base.bridge_type ? { bridge_type: base.bridge_type } : {}),
  };
}

function toFields(grant: StoredGrant): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(grant)) {
    if (typeof value === "string") fields[key] = value;
  }
  return fields;
}

function fromFields(fields: Record<string, string> | null): StoredGrant | null {
  if (!fields?.base_url || !fields.access_token) return null;
  return fields as unknown as StoredGrant;
}

export async function readGrant(
  accountId: string,
  configDir?: string,
): Promise<StoredGrant | null> {
  return fromFields(await readProviderAccountCredentials(BEEPER_FILE_KEY, accountId, configDir));
}

export async function writeGrant(
  accountId: string,
  grant: StoredGrant,
  configDir?: string,
): Promise<void> {
  await writeProviderAccountCredentials(BEEPER_FILE_KEY, accountId, toFields(grant), configDir);
}

/**
 * The account's credential state, from the stored grant alone. Beeper being
 * closed never changes it; only a refused token or a passed expiry does.
 */
export async function grantState(
  accountId: string,
  configDir?: string,
  now: () => number = Date.now,
): Promise<ConnectionState> {
  if (!hasProviderAccountCredentials(BEEPER_FILE_KEY, accountId, configDir)) {
    return { status: "never-connected" };
  }
  const grant = await readGrant(accountId, configDir);
  if (!grant) throw new Error("Unreadable Beeper credential");
  if (grant.rejected_at) {
    return { status: "revoked", at: grant.rejected_at, detail: "Beeper refused the token" };
  }
  if (grant.expires_at && Date.parse(grant.expires_at) <= now()) {
    return { status: "expired", at: grant.expires_at };
  }
  return { status: "connected" };
}

function reauthError(message: string): SyncError {
  return new SyncError("auth", message, { scope: "connection", remediation: REAUTH_REMEDIATION });
}

/**
 * The grant on disk. Read afresh on every request, so a sign-in completed in
 * the auth subprocess is picked up without a restart.
 */
export class StoredTokens implements TokenSource {
  constructor(
    private readonly accountId: string,
    private readonly configDir: string | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  async credential(): Promise<BeeperCredential> {
    const grant = await readGrant(this.accountId, this.configDir);
    if (!grant) throw reauthError("No Beeper sign-in is stored for this account.");
    if (grant.rejected_at) throw reauthError("Beeper refused this account's token.");
    if (grant.expires_at && Date.parse(grant.expires_at) <= this.now()) {
      throw reauthError("Beeper's token for this account has expired.");
    }
    return { token: grant.access_token, baseUrl: grant.base_url };
  }

  async rejected(token: string): Promise<void> {
    const grant = await readGrant(this.accountId, this.configDir);
    // A newer sign-in may have replaced the token since the request was sent.
    if (!grant || grant.access_token !== token || grant.rejected_at) return;
    await writeGrant(
      this.accountId,
      { ...grant, rejected_at: new Date(this.now()).toISOString() },
      this.configDir,
    );
    log.warn(`Beeper refused the stored token for ${this.accountId}; a new sign-in is needed`);
  }
}

/** A token held in memory during sign-in, before the account it belongs to is known. */
export class MemoryTokens implements TokenSource {
  constructor(public readonly tokens: TokenSet) {}

  credential(): Promise<BeeperCredential> {
    return Promise.resolve({ token: this.tokens.accessToken });
  }

  rejected(): Promise<void> {
    return Promise.resolve();
  }
}
