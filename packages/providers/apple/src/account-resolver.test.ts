// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  AppleAccountResolver,
  appleAccountsRecordedOnHost,
  parseMobileMeAccountsJson,
  resolveHostAppleAccount,
  resolveHostAppleAccountWithStep,
} from "./account-resolver.js";
import { writeAccountsDatabase } from "./testing/accounts-db-fixture.js";
import type { AppleAccountsRead } from "./db-helpers/accounts-db.js";

const POPULATED_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Accounts</key>
  <array>
    <dict>
      <key>AccountID</key>
      <string>owner@example.com</string>
      <key>AccountUUID</key>
      <string>0a1b2c3d-0000-4000-8000-00000000aaaa</string>
    </dict>
  </array>
</dict>
</plist>
`;

/** What macOS 27 leaves at ~/Library/Preferences/MobileMeAccounts.plist. */
const EMPTY_DICT_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict/>
</plist>
`;

const OWNER_UUID = "0A1B2C3D-0000-4000-8000-00000000AAAA";

/** No accounts database: what a test resolver reads unless it says otherwise. */
const NO_DATABASE: AppleAccountsRead = { kind: "absent" };
const DENIED: AppleAccountsRead = { kind: "denied", message: "Operation not permitted" };

function databaseWith(...accountIds: string[]): AppleAccountsRead {
  return {
    kind: "ok",
    path: "/fixture/Accounts4.sqlite",
    accounts: accountIds.map((accountId, index) => ({
      accountId,
      uuid: `0A1B2C3D-0000-4000-8000-00000000000${index}`,
      active: true,
      authenticated: true,
      topLevel: true,
    })),
  };
}

/**
 * A resolver whose plist and accounts-database answers are fixed, for the
 * discovery decision alone.
 */
class FixedResolver extends AppleAccountResolver {
  constructor(
    private readonly email: string | undefined,
    private readonly database: AppleAccountsRead = NO_DATABASE,
  ) {
    super({ plistPath: "/nonexistent/MobileMeAccounts.plist" });
  }
  override resolveMobileMeAccounts(): Map<string, string> {
    return this.email ? new Map([[OWNER_UUID, this.email]]) : new Map();
  }
  override readAccountsDatabase(): AppleAccountsRead {
    return this.database;
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-apple-accounts-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function recordAccounts(configDir: string, ...accounts: string[]): void {
  for (const account of accounts) mkdirSync(join(configDir, "apple", account), { recursive: true });
}

describe("parseMobileMeAccountsJson", () => {
  test("maps each account's UUID, upper-cased, to its email", () => {
    const json = JSON.stringify({
      Accounts: [{ AccountID: "owner@example.com", AccountUUID: "abc-123" }],
    });
    expect(parseMobileMeAccountsJson(json)).toEqual(new Map([["ABC-123", "owner@example.com"]]));
  });

  test("an empty dictionary, as macOS 27 writes it, names no account", () => {
    expect(parseMobileMeAccountsJson("{}").size).toBe(0);
  });

  test("entries missing an id or a UUID are skipped", () => {
    const json = JSON.stringify({
      Accounts: [{ AccountID: "owner@example.com" }, { AccountUUID: "abc-123" }, null],
    });
    expect(parseMobileMeAccountsJson(json).size).toBe(0);
  });
});

describe("AppleAccountResolver on a plist file", () => {
  test("a missing plist names no account", () => {
    const resolver = new AppleAccountResolver({
      plistPath: join(dir, "absent.plist"),
      accountsDatabase: { dir: join(dir, "Accounts") },
    });
    expect(resolver.resolveAllICloudAccounts().size).toBe(0);
    expect(resolver.resolveICloudEmail()).toBeUndefined();
  });

  test("an empty-dictionary plist names no account", () => {
    const plistPath = join(dir, "MobileMeAccounts.plist");
    writeFileSync(plistPath, EMPTY_DICT_PLIST);
    const resolver = new AppleAccountResolver({
      plistPath,
      accountsDatabase: { dir: join(dir, "Accounts") },
    });
    expect(resolver.resolveAllICloudAccounts().size).toBe(0);
    expect(resolver.resolveICloudEmail()).toBeUndefined();
  });

  test("an empty-dictionary plist falls back to the accounts database for the UUID map", () => {
    const plistPath = join(dir, "MobileMeAccounts.plist");
    writeFileSync(plistPath, EMPTY_DICT_PLIST);
    const accountsDir = join(dir, "Accounts");
    mkdirSync(accountsDir);
    writeAccountsDatabase(join(accountsDir, "Accounts4.sqlite"), [
      { username: "owner@example.com", identifier: OWNER_UUID.toLowerCase() },
      {
        username: "owner@example.com",
        identifier: "0A1B2C3D-0000-4000-8000-00000000CCCC",
        type: "com.apple.account.CloudKit",
        parent: OWNER_UUID.toLowerCase(),
      },
      {
        username: "former@example.com",
        identifier: "0A1B2C3D-0000-4000-8000-00000000DDDD",
        active: 0,
      },
    ]);
    const resolver = new AppleAccountResolver({
      plistPath,
      accountsDatabase: { dir: accountsDir },
    });
    expect(resolver.resolveAllICloudAccounts()).toEqual(
      new Map([[OWNER_UUID, "owner@example.com"]]),
    );
    expect(resolver.resolveICloudEmail()).toBe("owner@example.com");
  });

  // plutil and defaults ship only with macOS.
  test.skipIf(process.platform !== "darwin")("a populated plist names its account", () => {
    const plistPath = join(dir, "MobileMeAccounts.plist");
    writeFileSync(plistPath, POPULATED_PLIST);
    const accountsDir = join(dir, "Accounts");
    mkdirSync(accountsDir);
    writeAccountsDatabase(join(accountsDir, "Accounts4.sqlite"), [
      { username: "other@example.com", identifier: "0A1B2C3D-0000-4000-8000-00000000EEEE" },
    ]);
    const resolver = new AppleAccountResolver({
      plistPath,
      accountsDatabase: { dir: accountsDir },
    });
    expect(resolver.resolveAllICloudAccounts()).toEqual(
      new Map([["0A1B2C3D-0000-4000-8000-00000000AAAA", "owner@example.com"]]),
    );
    expect(resolver.resolveICloudEmail()).toBe("owner@example.com");
  });
});

describe("appleAccountsRecordedOnHost", () => {
  test("no Apple state directory means no recorded account", () => {
    expect(appleAccountsRecordedOnHost(dir)).toEqual([]);
  });

  test("lists account directories, leaving out local, hidden entries and files", () => {
    recordAccounts(dir, "owner@example.com", "local", ".staging");
    writeFileSync(join(dir, "apple", "stray.txt"), "");
    expect(appleAccountsRecordedOnHost(dir)).toEqual(["owner@example.com"]);
  });
});

describe("resolveHostAppleAccount", () => {
  test("the plist's account wins over the database and a recorded one", () => {
    recordAccounts(dir, "former@example.com");
    expect(
      resolveHostAppleAccountWithStep(
        new FixedResolver("owner@example.com", databaseWith("other@example.com")),
        dir,
      ),
    ).toEqual({ account: "owner@example.com", step: "mobileme" });
  });

  test("an empty plist uses the accounts database's Apple account over a recorded one", () => {
    recordAccounts(dir, "former@example.com");
    expect(
      resolveHostAppleAccountWithStep(
        new FixedResolver(undefined, databaseWith("owner@example.com")),
        dir,
      ),
    ).toEqual({ account: "owner@example.com", step: "accounts-database" });
  });

  test("an empty plist and an unreadable database keep the one account this host already syncs", () => {
    recordAccounts(dir, "owner@example.com");
    expect(resolveHostAppleAccountWithStep(new FixedResolver(undefined, DENIED), dir)).toEqual({
      account: "owner@example.com",
      step: "recorded",
    });
    expect(resolveHostAppleAccount(new FixedResolver(undefined, NO_DATABASE), dir)).toBe(
      "owner@example.com",
    );
  });

  test("a database with no signed-in Apple account also falls back to the recorded one", () => {
    recordAccounts(dir, "owner@example.com");
    expect(
      resolveHostAppleAccountWithStep(new FixedResolver(undefined, databaseWith()), dir),
    ).toEqual({ account: "owner@example.com", step: "recorded" });
  });

  test("with nothing else to go on, a host that never synced an account falls back to local", () => {
    expect(resolveHostAppleAccountWithStep(new FixedResolver(undefined, DENIED), dir)).toEqual({
      account: "local",
      step: "local",
    });
  });

  test("an empty plist with only the local account recorded stays local", () => {
    recordAccounts(dir, "local");
    expect(resolveHostAppleAccount(new FixedResolver(undefined), dir)).toBe("local");
  });

  test("an empty plist with several recorded accounts does not guess", () => {
    recordAccounts(dir, "owner@example.com", "former@example.com");
    expect(resolveHostAppleAccount(new FixedResolver(undefined), dir)).toBe("local");
  });

  test("the whole order on real files: plist empty, database read", () => {
    const plistPath = join(dir, "MobileMeAccounts.plist");
    writeFileSync(plistPath, EMPTY_DICT_PLIST);
    const accountsDir = join(dir, "Accounts");
    mkdirSync(accountsDir);
    writeAccountsDatabase(join(accountsDir, "Accounts4.sqlite"), [
      { username: "owner@example.com", identifier: OWNER_UUID },
    ]);
    recordAccounts(dir, "former@example.com");
    const resolver = new AppleAccountResolver({
      plistPath,
      accountsDatabase: { dir: accountsDir },
    });
    expect(resolveHostAppleAccountWithStep(resolver, dir)).toEqual({
      account: "owner@example.com",
      step: "accounts-database",
    });
  });
});
