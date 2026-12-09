// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Discovery for the apple provider, through its real definition, on a
 * Mac whose MobileMeAccounts plist is populated, an empty dictionary (macOS
 * 27), or missing, and whose accounts database is readable or refused. The
 * plist readers, the accounts database and the store check are stubbed so this
 * runs the same on any platform and never reads the machine's own accounts.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { IMESSAGE_DB_PATH, NOTES_DB_PATH } from "./paths.js";

type PlistState = "populated" | "empty-dict" | "missing";

type DatabaseState = "owner" | "denied" | "absent" | "signed-out" | "ambiguous";

const host = vi.hoisted(() => ({
  plist: "missing" as PlistState,
  database: "absent" as DatabaseState,
  presentStores: new Set<string>(),
}));

vi.mock("./db-helpers/accounts-db.js", async (original) => {
  const actual = await original<typeof import("./db-helpers/accounts-db.js")>();
  return {
    ...actual,
    readAppleAccounts: (): import("./db-helpers/accounts-db.js").AppleAccountsRead => {
      if (host.database === "denied") return { kind: "denied", message: "Operation not permitted" };
      if (host.database === "absent") return { kind: "absent" };
      if (host.database === "signed-out") {
        return { kind: "ok", path: "/fixture/Accounts4.sqlite", accounts: [] };
      }
      return {
        kind: "ok",
        path: "/fixture/Accounts4.sqlite",
        accounts: [
          {
            accountId: "owner@example.com",
            uuid: "0A1B2C3D-0000-4000-8000-00000000AAAA",
            active: true,
            authenticated: true,
            topLevel: true,
          },
          ...(host.database === "ambiguous"
            ? [
                {
                  accountId: "other@example.org",
                  uuid: "0A1B2C3D-0000-4000-8000-00000000BBBB",
                  active: true,
                  authenticated: false,
                  topLevel: true,
                },
              ]
            : []),
        ],
      };
    },
  };
});

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    execSync: vi.fn((command: string) => {
      if (command.startsWith("plutil ")) {
        if (host.plist === "missing") throw new Error("plutil: file does not exist");
        if (host.plist === "empty-dict") return "{}";
        return JSON.stringify({
          Accounts: [{ AccountID: "owner@example.com", AccountUUID: "abc-123" }],
        });
      }
      if (command.startsWith("defaults ")) {
        // `defaults read <domain> Accounts` fails when the key is absent.
        throw new Error("The domain/default pair does not exist");
      }
      throw new Error(`unexpected command in test: ${command}`);
    }),
  };
});

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: (path: string) => host.presentStores.has(String(path)) || actual.existsSync(path),
  };
});

const { default: appleProvider } = await import("./index.js");

const realPlatform = process.platform;
let configDir: string;

beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  configDir = mkdtempSync(join(tmpdir(), "omnesis-apple-discovery-"));
  host.presentStores = new Set([IMESSAGE_DB_PATH, NOTES_DB_PATH]);
  host.plist = "missing";
  host.database = "absent";
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: realPlatform });
  rmSync(configDir, { recursive: true, force: true });
});

/** What the collector leaves behind once it has run a source for an account. */
function recordAccount(account: string): void {
  mkdirSync(join(configDir, "apple", account), { recursive: true });
}

function notesDiscover() {
  const notes = appleProvider.sources.find((source) => source.id === "apple-notes");
  if (!notes?.discover) throw new Error("apple-notes has no discover");
  return notes.discover({ configDir });
}

describe("Apple discovery", () => {
  test("a populated plist names the iCloud account", async () => {
    host.plist = "populated";
    expect(await appleProvider.discover?.({ configDir })).toEqual(["owner@example.com"]);
  });

  test("an empty plist takes the Apple account the accounts database names", async () => {
    host.plist = "empty-dict";
    host.database = "owner";
    recordAccount("former@example.com");
    expect(await appleProvider.discover?.({ configDir })).toEqual(["owner@example.com"]);
    expect(await notesDiscover()).toEqual(["owner@example.com"]);
  });

  test.each<PlistState>(["empty-dict", "missing"])(
    "a %s plist and a refused accounts database never adopt recorded named history",
    async (plist) => {
      host.plist = plist;
      host.database = "denied";
      recordAccount("owner@example.com");
      expect(await appleProvider.discover?.({ configDir })).toEqual(["local"]);
      // The notes child narrows discovery to its own store; it must agree.
      expect(await notesDiscover()).toEqual(["local"]);
    },
  );

  test.each<DatabaseState>(["signed-out", "absent", "ambiguous"])(
    "a %s accounts database never adopts recorded named history",
    async (database) => {
      host.database = database;
      recordAccount("former@example.com");
      expect(await appleProvider.discover?.({ configDir })).toEqual(["local"]);
      expect(await notesDiscover()).toEqual(["local"]);
    },
  );

  test.each<PlistState>(["populated", "empty-dict"])(
    "an existing local source stays discoverable when a %s plist resolves to an email",
    async (plist) => {
      host.plist = plist;
      host.database = "owner";
      recordAccount("local");
      expect(await appleProvider.discover?.({ configDir })).toEqual(["owner@example.com", "local"]);
      expect(await notesDiscover()).toEqual(["owner@example.com", "local"]);
    },
  );

  test("a local state directory in another collector does not enable local on this host", async () => {
    host.database = "owner";
    mkdirSync(join(configDir, "other-collector", "apple", "local"), { recursive: true });
    expect(await appleProvider.discover?.({ configDir })).toEqual(["owner@example.com"]);
  });

  test("a named source recovers its original identity when the account becomes readable", async () => {
    recordAccount("owner@example.com");
    host.database = "denied";
    expect(await appleProvider.discover?.({ configDir })).toEqual(["local"]);
    host.database = "owner";
    expect(await appleProvider.discover?.({ configDir })).toEqual(["owner@example.com"]);
  });

  test("a new Mac with an empty plist and no Apple history discovers local", async () => {
    host.plist = "empty-dict";
    expect(await appleProvider.discover?.({ configDir })).toEqual(["local"]);
  });
});
