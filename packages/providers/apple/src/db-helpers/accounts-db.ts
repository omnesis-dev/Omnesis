// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Read-only access to the macOS accounts database, `~/Library/Accounts/
 * Accounts<N>.sqlite`, for the one thing the Apple provider needs from it: the
 * Apple Account the logged-in user is signed in with.
 *
 * When MobileMeAccounts.plist names no account, the accounts database can
 * identify the signed-in account. The directory sits behind Full
 * Disk Access, like the other Apple stores this provider reads, so a collector
 * without that grant is refused and the caller falls back.
 *
 * Nothing here throws. The database is Apple-internal and its schema is not a
 * contract: a missing table or column, a lock, or a refusal is reported as a
 * result the caller can fall back on, never as an exception that would end
 * discovery.
 */

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { toErrorMessage } from "@omnesis/core";
import { isPermissionError, openAppleDb } from "./internal.js";

/** `~/Library/Accounts`, the directory macOS keeps the accounts database in. */
export const ACCOUNTS_DIR = join(process.env.HOME ?? "~", "Library", "Accounts");

/** The account type macOS gives the Apple Account (formerly the Apple ID). */
const APPLE_ACCOUNT_TYPE = "com.apple.account.AppleAccount";

const ACCOUNTS_DB_NAME = /^Accounts(\d+)\.sqlite$/;

/** One Apple Account row of the accounts database. */
export interface AppleAccountRecord {
  /** The account's username: the Apple Account's email address. */
  accountId: string;
  /** The account's identifier, upper-cased (a UUID string). */
  uuid: string;
  active: boolean;
  authenticated: boolean;
  /**
   * Whether the row is a top-level account. Services of the Apple Account
   * (CloudKit, Find My Friends, …) are rows of their own with the same
   * username and a parent account; they are not separate sign-ins.
   */
  topLevel: boolean;
}

/**
 * What reading the accounts database came to.
 *
 * - `ok`         — the database was read; `accounts` may be empty (no Apple
 *                  Account signed in).
 * - `absent`     — no accounts database on this host.
 * - `denied`     — macOS refused the read: the collector lacks Full Disk Access.
 * - `unreadable` — anything else: locked, corrupt, or a schema this reader
 *                  does not know.
 */
export type AppleAccountsRead =
  | { kind: "ok"; path: string; accounts: AppleAccountRecord[] }
  | { kind: "absent" }
  | { kind: "denied"; message: string }
  | { kind: "unreadable"; message: string };

/**
 * The accounts database in `dir`: the `Accounts<N>.sqlite` with the highest
 * N, which is the one the running macOS migrated to. A missing directory or
 * database is `absent`; a refused listing is `denied`, and any other listing
 * failure is `unreadable`.
 */
export function locateAccountsDatabase(
  dir: string = ACCOUNTS_DIR,
):
  | { kind: "found"; path: string }
  | { kind: "absent" }
  | { kind: "denied"; message: string }
  | { kind: "unreadable"; message: string } {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (isPermissionError(err)) return { kind: "denied", message: toErrorMessage(err) };
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "unreadable", message: toErrorMessage(err) };
  }
  let best: { n: number; name: string } | null = null;
  for (const name of names) {
    const match = ACCOUNTS_DB_NAME.exec(name);
    if (!match?.[1]) continue;
    const n = Number.parseInt(match[1], 10);
    if (!best || n > best.n) best = { n, name };
  }
  return best ? { kind: "found", path: join(dir, best.name) } : { kind: "absent" };
}

interface AccountRow {
  username: unknown;
  identifier: unknown;
  active: unknown;
  authenticated: unknown;
  parent: unknown;
}

/**
 * Read the Apple Account rows of the accounts database, opened read-only.
 *
 * @param opts.path  the database file itself, bypassing the directory scan.
 * @param opts.dir   the directory to scan for `Accounts<N>.sqlite`.
 */
export function readAppleAccounts(opts?: { path?: string; dir?: string }): AppleAccountsRead {
  let path = opts?.path;
  if (!path) {
    const located = locateAccountsDatabase(opts?.dir);
    if (located.kind !== "found") return located;
    path = located.path;
  }

  const opened = openAppleDb(path);
  if (opened.kind === "denied") {
    // SQLite reports a file that is not there the same way as one it may not
    // read; only the second is something to grant.
    return isMissingFile(path) ? { kind: "absent" } : { kind: "denied", message: opened.message };
  }
  if (opened.kind === "busy") return { kind: "unreadable", message: opened.message };
  if (opened.kind === "error") {
    return { kind: "unreadable", message: toErrorMessage(opened.error) };
  }

  const db = opened.db;
  try {
    const rows = db
      .prepare(
        `SELECT a.ZUSERNAME AS username, a.ZIDENTIFIER AS identifier,
                a.ZACTIVE AS active, a.ZAUTHENTICATED AS authenticated,
                a.ZPARENTACCOUNT AS parent
           FROM ZACCOUNT a JOIN ZACCOUNTTYPE t ON a.ZACCOUNTTYPE = t.Z_PK
          WHERE t.ZIDENTIFIER = ?`,
      )
      .all(APPLE_ACCOUNT_TYPE) as AccountRow[];
    const accounts: AppleAccountRecord[] = [];
    for (const row of rows) {
      const accountId = typeof row.username === "string" ? row.username.trim() : "";
      const uuid = typeof row.identifier === "string" ? row.identifier.toUpperCase() : "";
      accounts.push({
        accountId,
        uuid,
        active: Number(row.active) === 1,
        authenticated: Number(row.authenticated) === 1,
        topLevel: row.parent === null || row.parent === undefined,
      });
    }
    return { kind: "ok", path, accounts };
  } catch (err) {
    // A table or column this reader expects is gone: a future macOS changed
    // the schema. Say so rather than guess at the new one.
    return { kind: "unreadable", message: toErrorMessage(err) };
  } finally {
    db.close();
  }
}

/**
 * Whether a refused open was really a file that is not there. A file that
 * exists, or a directory macOS will not list, is a refusal.
 */
function isMissingFile(path: string): boolean {
  if (existsSync(path)) return false;
  try {
    readdirSync(dirname(path));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * The Apple Account the user is signed in with: a top-level, active row with a
 * username. Several rows naming the same account are harmless, but distinct
 * eligible accounts are ambiguous: authentication status and row ordering do
 * not establish which account owns the local stores.
 */
export function choosePrimaryAppleAccount(
  accounts: readonly AppleAccountRecord[],
): AppleAccountRecord | undefined {
  let selected: AppleAccountRecord | undefined;
  for (const account of accounts) {
    if (!account.topLevel || !account.active || !account.accountId) continue;
    if (selected && selected.accountId !== account.accountId) return undefined;
    selected ??= account;
  }
  return selected;
}
