// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CODEX_KEYRING_SERVICE,
  codexEncryptedSignIn,
  codexKeyringAccount,
  codexKeyringEntry,
  codexPaths,
  createSecretStore,
  type SecretCommandRunner,
} from "@omnesis/core";
import { managedRuntimeEnv } from "../testing/managed-runtime.js";
import { clearCodexAuthentication } from "./codex-auth-removal.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function library() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "omnesis-codex-signout-"));
  roots.push(root);
  const configDir = join(root, "library");
  const current = codexPaths(configDir, "desktop-0123456789abcdef");
  const earlier = codexPaths(configDir, "desktop-fedcba9876543210");
  const member = join(current.poolHomeBase, "0");
  for (const path of [current.home, earlier.home, member]) mkdirSync(path, { recursive: true });
  return { configDir, current, earlier, member };
}

function signOut(
  paths: ReturnType<typeof library>,
  runKeychainCommand?: SecretCommandRunner,
): Promise<void> {
  return clearCodexAuthentication({
    env: {
      ...managedRuntimeEnv(),
      ...(process.platform === "win32"
        ? { OMNESIS_SECRET_STORE: "windows-credential-manager" }
        : {}),
    },
    home: paths.current.home,
    legacyHome: codexPaths(paths.configDir).home,
    poolHome: paths.current.poolHomeBase,
    // Node with an empty script stands in for the Codex CLI: it exits cleanly whatever the
    // logout arguments, on every platform the test runs on.
    cliArgsPrefix: ["-e", ""],
    timeoutMs: 5_000,
    command: async () => ({ source: "override", command: process.execPath }),
    assertActive: () => {},
    assertCleanup: () => {},
    holdCleanup: () => {},
    runKeychainCommand,
  });
}

describe.skipIf(process.platform === "win32")("ChatGPT sign-out on the Mac app", () => {
  test("deletes the Keychain sign-in of every Codex home the library owns", async () => {
    const paths = library();
    const run = vi.fn<SecretCommandRunner>(async (_cmd, args) => ({
      code: args[0] === "find-generic-password" ? 44 : 0,
      stdout: "",
      stderr: "",
    }));
    await signOut(paths, run);
    const deleted = run.mock.calls
      .filter(([, args]) => args[0] === "delete-generic-password")
      .map(([, args]) => args[2]);
    expect(deleted).toEqual(
      expect.arrayContaining([
        codexKeyringAccount(paths.earlier.home),
        codexKeyringAccount(paths.member),
      ]),
    );
    const checked = run.mock.calls
      .filter(([, args]) => args[0] === "find-generic-password")
      .map(([, args]) => args[2]);
    expect(checked).toEqual(
      expect.arrayContaining([
        codexKeyringAccount(paths.current.home),
        codexKeyringAccount(codexPaths(paths.configDir).home),
      ]),
    );
    for (const [, args] of run.mock.calls)
      if (args[0] !== "-h") {
        expect(args).toContain(CODEX_KEYRING_SERVICE);
        expect(args).not.toContain("-w");
      }
  });

  test("fails when an earlier sign-in cannot be confirmed removed", async () => {
    const paths = library();
    const stuck = codexKeyringAccount(paths.member);
    const run = vi.fn<SecretCommandRunner>(async (_cmd, args) => ({
      code: args[0] === "find-generic-password" && args[2] !== stuck ? 44 : 0,
      stdout: "",
      stderr: "",
    }));
    await expect(signOut(paths, run)).rejects.toThrow(/Keychain/);
  });
});

test.runIf(process.platform === "win32")(
  "ChatGPT sign-out on Windows deletes every home's key and encrypted sign-in",
  async () => {
    const paths = library();
    const homes = [paths.current.home, codexPaths(paths.configDir).home, paths.earlier.home];
    const { service } = codexKeyringEntry(paths.current.home);
    const store = createSecretStore({
      backend: "windows-credential-manager",
      service,
      layout: "keyring-crate",
    });
    try {
      for (const home of homes) {
        mkdirSync(dirname(codexEncryptedSignIn(home)), { recursive: true });
        writeFileSync(codexEncryptedSignIn(home), "invented encrypted sign-in");
        await store.write(codexKeyringEntry(home).account, "invented key");
      }
      await signOut(paths);
      for (const home of homes) {
        expect(await store.read(codexKeyringEntry(home).account)).toBeNull();
        expect(existsSync(codexEncryptedSignIn(home))).toBe(false);
      }
    } finally {
      for (const home of homes) await store.delete(codexKeyringEntry(home).account);
    }
  },
  120_000,
);
