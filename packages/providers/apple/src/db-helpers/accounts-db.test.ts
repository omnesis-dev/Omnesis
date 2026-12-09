// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { setAppleFixtureReadable } from "../testing/apple-read-denial.test.fixture.js";
import { writeAccountsDatabase } from "../testing/accounts-db-fixture.js";
import {
  choosePrimaryAppleAccount,
  locateAccountsDatabase,
  readAppleAccounts,
  type AppleAccountRecord,
} from "./accounts-db.js";

const OWNER_UUID = "0A1B2C3D-0000-4000-8000-00000000AAAA";
const OTHER_UUID = "0A1B2C3D-0000-4000-8000-00000000BBBB";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-accounts-db-"));
});
afterEach(() => {
  setAppleFixtureReadable(dir, true);
  rmSync(dir, { recursive: true, force: true });
});

function record(overrides: Partial<AppleAccountRecord>): AppleAccountRecord {
  return {
    accountId: "owner@example.com",
    uuid: OWNER_UUID,
    active: true,
    authenticated: true,
    topLevel: true,
    ...overrides,
  };
}

describe("locateAccountsDatabase", () => {
  test("picks the highest-numbered Accounts database", () => {
    writeFileSync(join(dir, "Accounts3.sqlite"), "");
    writeFileSync(join(dir, "Accounts4.sqlite"), "");
    writeFileSync(join(dir, "Accounts4.sqlite-wal"), "");
    writeFileSync(join(dir, "Accounts10.sqlite"), "");
    expect(locateAccountsDatabase(dir)).toEqual({
      kind: "found",
      path: join(dir, "Accounts10.sqlite"),
    });
  });

  test("a directory without one, or no directory, is absent", () => {
    writeFileSync(join(dir, "notes.txt"), "");
    expect(locateAccountsDatabase(dir)).toEqual({ kind: "absent" });
    expect(locateAccountsDatabase(join(dir, "missing"))).toEqual({ kind: "absent" });
  });

  test("a directory macOS will not list is a denial", () => {
    setAppleFixtureReadable(dir, false);
    expect(locateAccountsDatabase(dir).kind).toBe("denied");
  });

  test("a listing failure other than absence or denial is unreadable", () => {
    const path = join(dir, "not-a-directory");
    writeFileSync(path, "");
    expect(locateAccountsDatabase(path).kind).toBe("unreadable");
    expect(readAppleAccounts({ dir: path }).kind).toBe("unreadable");
  });
});

describe("readAppleAccounts", () => {
  test("reads the one Apple account row", () => {
    writeAccountsDatabase(join(dir, "Accounts4.sqlite"), [
      { username: "owner@example.com", identifier: OWNER_UUID.toLowerCase() },
    ]);
    const read = readAppleAccounts({ dir });
    expect(read).toEqual({
      kind: "ok",
      path: join(dir, "Accounts4.sqlite"),
      accounts: [record({})],
    });
  });

  test("reads child rows as not top-level and ignores other account types", () => {
    writeAccountsDatabase(join(dir, "Accounts4.sqlite"), [
      { username: "owner@example.com", identifier: OWNER_UUID },
      {
        username: "owner@example.com",
        identifier: OTHER_UUID,
        type: "com.apple.account.CloudKit",
        parent: OWNER_UUID,
      },
      {
        username: "owner@example.com",
        identifier: "0A1B2C3D-0000-4000-8000-00000000CCCC",
        parent: OWNER_UUID,
      },
      { username: "someone@example.org", identifier: "X", type: "com.apple.account.IMAP" },
    ]);
    const read = readAppleAccounts({ dir });
    expect(read.kind === "ok" && read.accounts.map((a) => a.topLevel)).toEqual([true, false]);
  });

  test("no Apple account row reads as an empty list", () => {
    writeAccountsDatabase(join(dir, "Accounts4.sqlite"), [
      { username: "someone@example.org", identifier: "X", type: "com.apple.account.IMAP" },
    ]);
    expect(readAppleAccounts({ dir })).toMatchObject({ kind: "ok", accounts: [] });
  });

  test.each(["ZACCOUNT", "ZACCOUNTTYPE"] as const)(
    "a database without %s is unreadable, not an exception",
    (withoutTable) => {
      writeAccountsDatabase(join(dir, "Accounts4.sqlite"), [], { withoutTable });
      expect(readAppleAccounts({ dir }).kind).toBe("unreadable");
    },
  );

  test("a file that is not a database is unreadable", () => {
    writeFileSync(join(dir, "Accounts4.sqlite"), "not a sqlite database at all");
    expect(readAppleAccounts({ dir }).kind).toBe("unreadable");
  });

  test("a missing file or directory is absent", () => {
    expect(readAppleAccounts({ dir })).toEqual({ kind: "absent" });
    expect(readAppleAccounts({ path: join(dir, "Accounts4.sqlite") })).toEqual({ kind: "absent" });
    expect(readAppleAccounts({ dir: join(dir, "missing") })).toEqual({ kind: "absent" });
  });

  test("a database macOS refuses is a denial", () => {
    const path = join(dir, "Accounts4.sqlite");
    writeAccountsDatabase(path, [{ username: "owner@example.com", identifier: OWNER_UUID }]);
    setAppleFixtureReadable(dir, false);
    expect(readAppleAccounts({ dir }).kind).toBe("denied");
    expect(readAppleAccounts({ path }).kind).toBe("denied");
  });
});

describe("choosePrimaryAppleAccount", () => {
  test("none when there are no accounts", () => {
    expect(choosePrimaryAppleAccount([])).toBeUndefined();
  });

  test("ignores inactive rows, child rows, and rows without a username", () => {
    expect(
      choosePrimaryAppleAccount([
        record({ active: false }),
        record({ topLevel: false, uuid: OTHER_UUID }),
        record({ accountId: "" }),
      ]),
    ).toBeUndefined();
  });

  test("does not guess between distinct active accounts, even if only one is authenticated", () => {
    const unauthenticated = record({ accountId: "able@example.com", authenticated: false });
    const later = record({ accountId: "zed@example.com", uuid: OTHER_UUID });
    const earlier = record({ accountId: "owner@example.com" });
    expect(choosePrimaryAppleAccount([unauthenticated, later, earlier])).toBeUndefined();
    expect(choosePrimaryAppleAccount([earlier, later, unauthenticated])).toBeUndefined();
    expect(choosePrimaryAppleAccount([unauthenticated, earlier])).toBeUndefined();
    expect(choosePrimaryAppleAccount([earlier, unauthenticated])).toBeUndefined();
  });

  test("accepts one active unauthenticated account", () => {
    const only = record({ authenticated: false });
    expect(choosePrimaryAppleAccount([record({ active: false }), only])).toBe(only);
  });

  test("duplicate rows naming the same account do not introduce an ambiguous identity", () => {
    const first = record({});
    const duplicate = record({ uuid: OTHER_UUID, authenticated: false });
    expect(choosePrimaryAppleAccount([first, duplicate])).toBe(first);
    expect(choosePrimaryAppleAccount([duplicate, first])).toBe(duplicate);
  });
});
