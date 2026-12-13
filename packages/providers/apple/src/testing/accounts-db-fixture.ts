// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A minimal macOS accounts database (`~/Library/Accounts/Accounts<N>.sqlite`)
 * for tests: the three tables the Apple account lookup touches, with only the
 * columns it reads. Invented data only.
 */

import Database from "better-sqlite3";

export const APPLE_ACCOUNT_TYPE = "com.apple.account.AppleAccount";

export interface FixtureAccount {
  username: string | null;
  identifier: string;
  /** Account type identifier; defaults to the Apple account type. */
  type?: string;
  active?: number | null;
  authenticated?: number | null;
  /** The parent account's identifier, for a service row such as CloudKit. */
  parent?: string;
}

/**
 * Write an accounts database at `path` holding `accounts`. `withoutTable`
 * leaves one table out, as a future macOS that changed the schema might.
 */
export function writeAccountsDatabase(
  path: string,
  accounts: readonly FixtureAccount[],
  opts?: { withoutTable?: "ZACCOUNT" | "ZACCOUNTTYPE" },
): void {
  const db = new Database(path);
  try {
    if (opts?.withoutTable !== "ZACCOUNTTYPE") {
      db.exec("CREATE TABLE ZACCOUNTTYPE (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER VARCHAR)");
    }
    if (opts?.withoutTable !== "ZACCOUNT") {
      db.exec(`CREATE TABLE ZACCOUNT (
        Z_PK INTEGER PRIMARY KEY, ZACCOUNTTYPE INTEGER, ZPARENTACCOUNT INTEGER,
        ZACTIVE INTEGER, ZAUTHENTICATED INTEGER, ZIDENTIFIER VARCHAR, ZUSERNAME VARCHAR)`);
    }
    db.exec(
      "CREATE TABLE ZACCOUNTPROPERTY (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZKEY VARCHAR, ZVALUE BLOB)",
    );
    if (opts?.withoutTable) return;

    const types = new Map<string, number>();
    const typeId = (identifier: string): number => {
      let pk = types.get(identifier);
      if (pk === undefined) {
        pk = types.size + 1;
        db.prepare("INSERT INTO ZACCOUNTTYPE (Z_PK, ZIDENTIFIER) VALUES (?, ?)").run(
          pk,
          identifier,
        );
        types.set(identifier, pk);
      }
      return pk;
    };

    const pks = new Map<string, number>();
    accounts.forEach((account, index) => pks.set(account.identifier, index + 1));
    const insert = db.prepare(
      `INSERT INTO ZACCOUNT (Z_PK, ZACCOUNTTYPE, ZPARENTACCOUNT, ZACTIVE, ZAUTHENTICATED, ZIDENTIFIER, ZUSERNAME)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const account of accounts) {
      insert.run(
        pks.get(account.identifier),
        typeId(account.type ?? APPLE_ACCOUNT_TYPE),
        account.parent ? (pks.get(account.parent) ?? null) : null,
        account.active === undefined ? 1 : account.active,
        account.authenticated === undefined ? 1 : account.authenticated,
        account.identifier,
        account.username,
      );
    }
  } finally {
    db.close();
  }
}
