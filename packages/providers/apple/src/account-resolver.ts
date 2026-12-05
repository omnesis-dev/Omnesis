// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `AppleAccountResolver` — single responsibility: iCloud account →
 * AccountId map. Owns:
 *
 *   1. The MobileMeAccounts plist parser (plutil-first, defaults
 *      fallback). The plist is an Apple-internal binary plist; the
 *      preferred path is `plutil -convert json -o - <plist>` which
 *      gives us a structured object we can `JSON.parse`. If
 *      `plutil` is missing or the file shape changes in a future
 *      macOS, fall back to the legacy `defaults read` regex parser.
 *      A loud info log fires when both fail so users have a
 *      breadcrumb when documents end up tagged `apple:local`.
 *
 *   2. The Reminders ZACCOUNTID hex parser. Reminders stores their
 *      owning iCloud account UUID as a 16-byte BLOB on the
 *      `ZREMCDACCOUNTLISTDATA` table; converting that BLOB to the
 *      canonical UUID string is what lets us match a reminder store
 *      to one of the MobileMeAccounts UUIDs and surface the right
 *      `accountEmail` to the source.
 *
 *   3. The host's Apple account for discovery (`resolveHostAppleAccount`):
 *      the plist's primary account, else the Apple Account the macOS
 *      accounts database names, else the one account this host has already
 *      run Apple sources for, else `local`. macOS 27 leaves the plist an
 *      empty dictionary while iCloud is signed in and keeps the account only
 *      in the accounts database, which needs Full Disk Access to read.
 *
 * Pulled out of the original 653-line `AppleProvider` class.
 * Kept dependency-free so a test that needs to stub
 * the iCloud-account map can construct one without touching the
 * provider façade.
 */

import { execSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "@omnesis/core";
import { AccountId } from "@omnesis/types";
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
 * dictionary macOS 27 writes — yields an empty map.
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
    `Cannot read the macOS accounts database (${message}). On macOS 27 it is the only ` +
      "local record of the signed-in Apple Account, so without it Apple sources fall back " +
      `to the account this collector already syncs, or to local. ${fullDiskAccessDenial().hint}`,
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
   * (email). Empty on macOS 27, which leaves the plist an empty dictionary.
   */
  resolveMobileMeAccounts(): Map<string, string> {
    const fromPlutil = parseMobileMeAccountsViaPlutil(this.plistPath);
    if (fromPlutil.size > 0) {
      log.debug("Resolved iCloud accounts via plutil", {
        count: fromPlutil.size,
        emails: Array.from(fromPlutil.values()),
      });
      return fromPlutil;
    }

    const fromDefaults = parseMobileMeAccountsViaDefaults(this.defaultsDomain);
    if (fromDefaults.size > 0) {
      log.debug("Resolved iCloud accounts via defaults fallback", {
        count: fromDefaults.size,
        emails: Array.from(fromDefaults.values()),
      });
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
      log.debug("Could not read the macOS accounts database", { reason: result.message });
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
      log.debug("Resolved iCloud accounts via the macOS accounts database", {
        count: fromDatabase.size,
      });
      return fromDatabase;
    }

    log.info(
      "Could not resolve the iCloud account from MobileMeAccounts or the macOS accounts " +
        "database. Discovery uses the Apple account this host already syncs, if any; " +
        "otherwise new Apple items are tagged with accountId=local.",
    );
    return new Map();
  }

  /**
   * Resolve the iCloud email address of the signed-in account: the plist's
   * first account, else the accounts database's primary Apple Account.
   */
  resolveICloudEmail(): AccountId | undefined {
    const accounts = this.resolveAllICloudAccounts();
    if (accounts.size === 0) return undefined;
    const email = accounts.values().next().value;
    if (email) {
      log.info(`Resolved iCloud account: ${email}`);
      return AccountId(email);
    }
    return undefined;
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

/**
 * The provider directory the collector keeps under its config root. The host
 * gives each account it instantiates a source for a state directory at
 * `<configDir>/<provider>/<account>`, so the entries here are the Apple
 * accounts this host has already run sources for.
 */
const APPLE_STATE_DIR = "apple";

/** The account id Apple sources use when no iCloud account is known. */
export const LOCAL_APPLE_ACCOUNT = "local";

/**
 * The Apple accounts this host has already run sources for, read from the
 * account state directories under `<configDir>/apple/`. `local` is left out:
 * it is the fallback, not an account. Empty when the directory is absent.
 */
export function appleAccountsRecordedOnHost(configDir: string): string[] {
  try {
    return readdirSync(join(configDir, APPLE_STATE_DIR), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== LOCAL_APPLE_ACCOUNT,
      )
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Which step of the order in `resolveHostAppleAccount` produced the account. */
export type HostAppleAccountStep = "mobileme" | "accounts-database" | "recorded" | "local";

/**
 * The account Apple discovery reports for this host, and which step found it.
 *
 * 1. MobileMeAccounts, when it names an account: unchanged for the macOS
 *    releases that still write it.
 * 2. The macOS accounts database (`~/Library/Accounts`), where macOS 27 keeps
 *    the signed-in Apple Account: the top-level, active Apple Account row.
 * 3. When the database gives no answer — most often because the collector
 *    lacks Full Disk Access, which that directory sits behind — the one Apple
 *    account this host has already run sources for. Every Apple source reads
 *    the logged-in user's local stores, which do not change with where macOS
 *    records the account. Only a single recorded account is used: several
 *    mean the user changed accounts on this Mac at some point, and nothing
 *    local then says which one the stores belong to now. The record is per
 *    host (under this collector's config root), so an account only ever
 *    synced on another device is never adopted here.
 * 4. Otherwise `local`.
 */
export function resolveHostAppleAccountWithStep(
  resolver: AppleAccountResolver,
  configDir: string,
): { account: string; step: HostAppleAccountStep } {
  const fromPlist = resolver.resolveMobileMeAccounts().values().next().value;
  if (fromPlist) return { account: fromPlist, step: "mobileme" };

  const database = resolver.readAccountsDatabase();
  if (database.kind === "ok") {
    const primary = choosePrimaryAppleAccount(database.accounts);
    if (primary) return { account: primary.accountId, step: "accounts-database" };
    log.debug("The macOS accounts database names no signed-in Apple Account");
  }

  const recorded = appleAccountsRecordedOnHost(configDir);
  if (recorded.length === 1 && recorded[0]) {
    log.info(
      `Neither MobileMeAccounts nor the macOS accounts database named an Apple Account; using ${recorded[0]}, the Apple account this host already syncs`,
    );
    return { account: recorded[0], step: "recorded" };
  }
  if (recorded.length > 1) {
    log.warn(
      `Neither MobileMeAccounts nor the macOS accounts database named an Apple Account and this host has synced ${recorded.length} Apple accounts (${recorded.join(", ")}); discovering ${LOCAL_APPLE_ACCOUNT} instead of guessing which one owns the local stores`,
    );
  }
  return { account: LOCAL_APPLE_ACCOUNT, step: "local" };
}

/** The account Apple discovery reports for this host; see `resolveHostAppleAccountWithStep`. */
export function resolveHostAppleAccount(resolver: AppleAccountResolver, configDir: string): string {
  return resolveHostAppleAccountWithStep(resolver, configDir).account;
}
