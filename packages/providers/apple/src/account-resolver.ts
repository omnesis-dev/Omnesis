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
 *      the plist's primary account, else the one account this host has
 *      already run Apple sources for, else `local`. macOS 27 leaves the
 *      plist an empty dictionary while iCloud is signed in, so the plist
 *      alone can no longer be trusted to name an account that is there.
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
import type { Db } from "./db-helpers/internal.js";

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

export class AppleAccountResolver {
  private readonly plistPath: string;
  /**
   * What `defaults read` is pointed at: the preference domain for the real
   * plist, so a value cfprefsd holds but has not flushed is still seen, and
   * the file itself for any other path.
   */
  private readonly defaultsDomain: string;

  constructor(opts?: { plistPath?: string }) {
    this.plistPath = opts?.plistPath ?? MOBILE_ME_PLIST;
    this.defaultsDomain = opts?.plistPath ?? "MobileMeAccounts";
  }

  /**
   * Parse all iCloud accounts from MobileMeAccounts.
   * Returns a map of AccountUUID → AccountID (email).
   */
  resolveAllICloudAccounts(): Map<string, string> {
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
      return fromDefaults;
    }

    log.info(
      "Could not resolve iCloud accounts from MobileMeAccounts — macOS 27 " +
        "leaves it empty even while iCloud is signed in. Discovery uses the " +
        "Apple account this host already syncs, if any; otherwise new Apple " +
        "items are tagged with accountId=local.",
    );
    return new Map();
  }

  /**
   * Resolve the iCloud email address from macOS system preferences.
   * Returns the first (primary) account email.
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

/**
 * The account Apple discovery reports for this host.
 *
 * The MobileMeAccounts plist decides when it names an account. When it names
 * none — macOS 27 writes it as an empty dictionary even while iCloud is signed
 * in — the account this host already runs Apple sources for is still the right
 * one: every Apple source reads the logged-in user's local stores, and those
 * did not change when the plist went empty. Only a single recorded account is
 * used. Several mean the user changed iCloud accounts on this Mac at some
 * point, and without the plist nothing local says which one the stores belong
 * to now, so discovery falls back to `local` rather than guess.
 *
 * The record is per host (it lives under this collector's config root), so an
 * account that was only ever synced on another device is never adopted here.
 */
export function resolveHostAppleAccount(resolver: AppleAccountResolver, configDir: string): string {
  const fromPlist = resolver.resolveICloudEmail();
  if (fromPlist) return String(fromPlist);

  const recorded = appleAccountsRecordedOnHost(configDir);
  if (recorded.length === 1 && recorded[0]) {
    log.info(
      `MobileMeAccounts names no iCloud account; using ${recorded[0]}, the Apple account this host already syncs`,
    );
    return recorded[0];
  }
  if (recorded.length > 1) {
    log.warn(
      `MobileMeAccounts names no iCloud account and this host has synced ${recorded.length} Apple accounts (${recorded.join(", ")}); discovering ${LOCAL_APPLE_ACCOUNT} instead of guessing which one owns the local stores`,
    );
  }
  return LOCAL_APPLE_ACCOUNT;
}
