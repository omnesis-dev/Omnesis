// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Discovery for the apple provider, through its real definition, on a
 * Mac whose MobileMeAccounts plist is populated, an empty dictionary (macOS
 * 27), or missing. The plist readers and the store check are stubbed so this
 * runs the same on any platform and never reads the machine's own accounts.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { IMESSAGE_DB_PATH, NOTES_DB_PATH } from "./paths.js";

type PlistState = "populated" | "empty-dict" | "missing";

const host = vi.hoisted(() => ({
  plist: "missing" as PlistState,
  presentStores: new Set<string>(),
}));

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

  test.each<PlistState>(["empty-dict", "missing"])(
    "a %s plist keeps the account this host already syncs",
    async (plist) => {
      host.plist = plist;
      recordAccount("owner@example.com");
      expect(await appleProvider.discover?.({ configDir })).toEqual(["owner@example.com"]);
      // The notes child narrows discovery to its own store; it must agree.
      expect(await notesDiscover()).toEqual(["owner@example.com"]);
    },
  );

  test("a new Mac with an empty plist and no Apple history discovers local", async () => {
    host.plist = "empty-dict";
    expect(await appleProvider.discover?.({ configDir })).toEqual(["local"]);
  });
});
