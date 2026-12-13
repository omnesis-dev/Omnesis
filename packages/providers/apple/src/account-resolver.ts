// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Resolves host Apple identity from MobileMeAccounts or the read-only system
 * accounts database, and maps Reminders store UUIDs to their account IDs.
 * State directories are never evidence of which account owns the stores.
 */

import { execSync } from "node:child_process";
import { createLogger } from "@omnesis/core";
import {
  AccountId,
  SourceId,
  parseSourceId,
  SyncError,
  type SyncRemediation,
} from "@omnesis/types";
import { fullDiskAccessDenial, type Db } from "./db-helpers/internal.js";
import {
  choosePrimaryAppleAccount,
  readAppleAccounts,
  type AppleAccountsRead,
} from "./db-helpers/accounts-db.js";

const log = createLogger("provider:apple:accounts");

/** Path to the MobileMeAccounts preference plist. */
const MOBILE_ME_PLIST = `${process.env.HOME ?? "~"}/Library/Preferences/MobileMeAccounts.plist`;

/**
 * The AccountUUID → AccountID map in a MobileMeAccounts plist already
 * converted to JSON. A plist with no `Accounts` array — including the empty
 * dictionary some macOS installations contain — yields an empty map.
 */
export function parseMobileMeAccountsJson(json: string): Map<string, string> {
  const result = new Map<string, string>();
  const parsed = JSON.parse(json) as { Accounts?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.Accounts)) return result;
  for (const entry of parsed.Accounts) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const id = typeof e.AccountID === "string" ? e.AccountID : undefined;
    const uuid = typeof e.AccountUUID === "string" ? e.AccountUUID : undefined;
    if (id && uuid) result.set(uuid.toUpperCase(), id);
  }
  return result;
}

/**
 * Parse MobileMeAccounts via `plutil -convert json`, the structured path.
 * Returns an empty Map on any failure so the caller can fall back to the
 * regex parser.
 */
function parseMobileMeAccountsViaPlutil(plistPath: string): Map<string, string> {
  try {
    const json = execSync(`plutil -convert json -o - "${plistPath}" 2>/dev/null`, {
      encoding: "utf-8",
      timeout: 5000,
    });
    return parseMobileMeAccountsJson(json);
  } catch {
    // plutil missing, plist absent, JSON malformed — fall back.
    return new Map();
  }
}

/**
 * Legacy `defaults read` regex parser. Kept as a defence-in-depth fallback
 * so a future plutil hiccup doesn't completely break account attribution.
 */
function parseMobileMeAccountsViaDefaults(domain: string): Map<string, string> {
  const result = new Map<string, string>();
  try {
    const output = execSync(`defaults read "${domain}" Accounts 2>/dev/null`, {
      encoding: "utf-8",
      timeout: 5000,
    });
    const accountBlocks = output.split(/\{/).slice(1);
    for (const block of accountBlocks) {
      const idMatch = block.match(/AccountID\s*=\s*"([^"]+)"/);
      const uuidMatch = block.match(/AccountUUID\s*=\s*"([^"]+)"/);
      if (idMatch?.[1] && uuidMatch?.[1]) {
        result.set(uuidMatch[1].toUpperCase(), idMatch[1]);
      }
    }
  } catch {
    // defaults missing or threw — caller logs the user-facing fallback.
  }
  return result;
}

/**
 * The accounts-database answer as AccountUUID → email, the primary Apple
 * Account first, then any other top-level active one. Empty unless the
 * database was read.
 */
function accountsDatabaseMap(read: AppleAccountsRead): Map<string, string> {
  const result = new Map<string, string>();
  if (read.kind !== "ok") return result;
  const primary = choosePrimaryAppleAccount(read.accounts);
  const ordered = primary ? [primary, ...read.accounts] : read.accounts;
  for (const account of ordered) {
    if (!account.topLevel || !account.active || !account.accountId || !account.uuid) continue;
    if (!result.has(account.uuid)) result.set(account.uuid, account.accountId);
  }
  return result;
}

/** Where the resolver reads the macOS accounts database; see `readAppleAccounts`. */
export interface AccountsDatabaseLocation {
  /** The database file itself. */
  path?: string;
  /** The directory to scan for `Accounts<N>.sqlite`; defaults to `~/Library/Accounts`. */
  dir?: string;
}

/**
 * Whether the accounts-database denial has been logged. Full Disk Access is
 * granted per executable, so the refusal holds for the life of the process;
 * discovery runs every cycle, and one line says everything there is to say.
 */
let accountsDenialLogged = false;

function announceAccountsDenial(message: string): void {
  if (accountsDenialLogged) return;
  accountsDenialLogged = true;
  log.info(
    `Cannot read the macOS accounts database (${message}). Named Apple sources cannot ` +
      `verify their account while MobileMeAccounts names none. ${fullDiskAccessDenial().hint}`,
  );
}

export class AppleAccountResolver {
  private readonly plistPath: string;
  /**
   * What `defaults read` is pointed at: the preference domain for the real
   * plist, so a value cfprefsd holds but has not flushed is still seen, and
   * the file itself for any other path.
   */
  private readonly defaultsDomain: string;
  private readonly accountsDatabase: AccountsDatabaseLocation | undefined;

  constructor(opts?: { plistPath?: string; accountsDatabase?: AccountsDatabaseLocation }) {
    this.plistPath = opts?.plistPath ?? MOBILE_ME_PLIST;
    this.defaultsDomain = opts?.plistPath ?? "MobileMeAccounts";
    this.accountsDatabase = opts?.accountsDatabase;
  }

  /**
   * The iCloud accounts MobileMeAccounts names, as AccountUUID → AccountID
   * (email). Some macOS installations leave the plist an empty dictionary.
   */
  resolveMobileMeAccounts(): Map<string, string> {
    const fromPlutil = parseMobileMeAccountsViaPlutil(this.plistPath);
    if (fromPlutil.size > 0) {
      log.debug(`Resolved ${fromPlutil.size} iCloud accounts via plutil`);
      return fromPlutil;
    }

    const fromDefaults = parseMobileMeAccountsViaDefaults(this.defaultsDomain);
    if (fromDefaults.size > 0) {
      log.debug(`Resolved ${fromDefaults.size} iCloud accounts via defaults fallback`);
    }
    return fromDefaults;
  }

  /**
   * Read the Apple Account rows of the macOS accounts database. Never throws;
   * a refusal (no Full Disk Access) is logged once per process.
   */
  readAccountsDatabase(): AppleAccountsRead {
    const result = readAppleAccounts(this.accountsDatabase);
    if (result.kind === "denied") announceAccountsDenial(result.message);
    else if (result.kind === "unreadable") {
      log.debug(`Could not read the macOS accounts database: ${result.message}`);
    }
    return result;
  }

  /**
   * Parse all iCloud accounts, as a map of AccountUUID → AccountID (email),
   * the primary account first: from MobileMeAccounts when it names any, else
   * from the macOS accounts database (top-level, active Apple Accounts).
   */
  resolveAllICloudAccounts(): Map<string, string> {
    const fromPlist = this.resolveMobileMeAccounts();
    if (fromPlist.size > 0) return fromPlist;

    const fromDatabase = accountsDatabaseMap(this.readAccountsDatabase());
    if (fromDatabase.size > 0) {
      log.debug(`Resolved ${fromDatabase.size} iCloud accounts via the macOS accounts database`);
      return fromDatabase;
    }

    log.debug(
      "Neither MobileMeAccounts nor the macOS accounts database resolved an iCloud account",
    );
    return new Map();
  }

  /**
   * Resolve the iCloud email address only when the current host account is
   * unambiguous, from the plist or the accounts database.
   */
  resolveICloudEmail(): AccountId | undefined {
    const result = resolveHostAppleAccountWithStep(this);
    return result.kind === "found" ? AccountId(result.account) : undefined;
  }

  /**
   * Extract the account UUID from a Reminders store's ZACCOUNTID blob.
   * The blob is a 16-byte UUID; we format it as a standard UUID string.
   */
  getStoreAccountUuid(db: Db): string | null {
    try {
      const row = db
        .prepare("SELECT hex(ZACCOUNTID) as uuid FROM ZREMCDACCOUNTLISTDATA LIMIT 1")
        .get() as { uuid: string } | null;

      if (!row?.uuid || row.uuid.length !== 32) return null;

      const h = row.uuid.toUpperCase();
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
    } catch {
      return null;
    }
  }
}

/** The account id Apple sources use when no iCloud account is known. */
export const LOCAL_APPLE_ACCOUNT = "local";

export type HostAppleAccountStep = "mobileme" | "accounts-database";

/** A verified identity, a successful signed-out read, or an indeterminate read. */
export type HostAppleAccountResolution =
  | { kind: "found"; account: string; step: HostAppleAccountStep }
  | { kind: "none" }
  | { kind: "unknown"; reason: string; remediation?: SyncRemediation };

/** Resolve current identity without using historical account state as authority. */
export function resolveHostAppleAccountWithStep(
  resolver: AppleAccountResolver,
  _configDir?: string,
): HostAppleAccountResolution {
  const plistAccounts = [...new Set(resolver.resolveMobileMeAccounts().values())];
  if (plistAccounts.length === 1) {
    return { kind: "found", account: plistAccounts[0]!, step: "mobileme" };
  }
  if (plistAccounts.length > 1) {
    return { kind: "unknown", reason: "MobileMeAccounts names several Apple accounts" };
  }

  const database = resolver.readAccountsDatabase();
  if (database.kind !== "ok") {
    return {
      kind: "unknown",
      ...(database.kind === "denied" ? { remediation: fullDiskAccessDenial().remediation } : {}),
      reason:
        database.kind === "denied"
          ? `Cannot read the macOS accounts database. ${fullDiskAccessDenial().hint.replace(/\.$/, "")}`
          : database.kind === "absent"
            ? "The macOS accounts database is absent"
            : "The macOS accounts database could not be read or has an unsupported schema",
    };
  }
  const primary = choosePrimaryAppleAccount(database.accounts);
  if (primary) return { kind: "found", account: primary.accountId, step: "accounts-database" };
  if (
    database.accounts.some((account) => account.topLevel && account.active && account.accountId)
  ) {
    return {
      kind: "unknown",
      reason: "The macOS accounts database names several active Apple accounts",
    };
  }
  return { kind: "none" };
}

/** Unnamed local stores remain available without inventing an account identity. */
export function resolveHostAppleAccount(
  resolver: AppleAccountResolver,
  configDir?: string,
): string {
  const result = resolveHostAppleAccountWithStep(resolver, configDir);
  return result.kind === "found" ? result.account : LOCAL_APPLE_ACCOUNT;
}

/**
 * A named source must establish its account on each page, including analytics.
 * Rechecking after an asynchronous read discards a page if identity changed
 * during that read, before the host can persist documents, snapshots or cursors.
 * Local sources intentionally follow the macOS user's stores without an email.
 */
export async function withVerifiedAppleAccount<T>(
  sourceId: string,
  read: () => Promise<T>,
  resolver = new AppleAccountResolver(),
): Promise<T> {
  const { accountId } = parseSourceId(SourceId(sourceId));
  if (accountId === LOCAL_APPLE_ACCOUNT) return read();
  const verify = (): void => {
    const result = resolveHostAppleAccountWithStep(resolver);
    if (result.kind === "found" && result.account === accountId) return;
    const reason =
      result.kind === "unknown"
        ? result.reason
        : result.kind === "none"
          ? "No active Apple Account is signed in on this Mac"
          : "A different Apple Account is signed in on this Mac";
    const message = `Apple sync paused: ${reason}. Restore access to the configured Apple Account and retry; indexed data and the sync position are retained.`;
    if (result.kind === "unknown" && result.remediation) {
      throw new SyncError("permission", message, {
        scope: "connection",
        remediation: result.remediation,
      });
    }
    throw new Error(message);
  };
  verify();
  const result = await read();
  verify();
  return result;
}
