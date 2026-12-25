// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  assertNoManagedCodexAuthFile,
  buildCodexEnv,
  managedCodexArgs,
  managedCodexAuth,
  removeManagedCodexPoolAuth,
  type CodexRuntimeCommandInfo,
} from "@omnesis/agent";
import {
  codexEncryptedSignIn,
  codexEncryptsSignIn,
  codexKeyringAccount,
  codexKeyringEntry,
  confirmOsSecretEntriesAbsent,
  createLogger,
  createSecretStore,
  managedSecretStoreBackend,
  ownedCodexHomes,
  type SecretCommandRunner,
  execWindowsJob,
  nodeCommandInvocation,
} from "@omnesis/core";

const execute = promisify(execFile);
const log = createLogger("gateway:models:codex:auth");

/** Runs under the lifecycle owner's admission/drain boundary. */
export async function clearCodexAuthentication(options: {
  env: NodeJS.ProcessEnv;
  home: string;
  legacyHome?: string;
  poolHome?: string;
  cliArgsPrefix: readonly string[];
  timeoutMs: number;
  command(): Promise<CodexRuntimeCommandInfo>;
  assertActive(): void;
  assertCleanup(): void;
  holdCleanup(error: unknown): void;
  /** The Keychain command runner; tests substitute it. */
  runKeychainCommand?: SecretCommandRunner;
}): Promise<void> {
  const managed = managedCodexAuth(options.env);
  const store = managed ? codexSecretStore(options) : undefined;
  const homes = managed
    ? [...new Set([options.home, ...(options.legacyHome ? [options.legacyHome] : [])])]
    : [options.home];
  if (managed) {
    for (const home of homes) codexKeyringAccount(home);
    if (options.poolHome) codexKeyringAccount(options.poolHome);
  }
  try {
    const command = await options.command();
    for (const home of homes) {
      options.assertActive();
      const invocation = nodeCommandInvocation(
        command.command,
        managedCodexArgs(options.env, [...options.cliArgsPrefix, "logout"], home),
      );
      await (process.platform === "win32" ? execWindowsJob : execute)(
        invocation.command,
        invocation.args,
        { env: buildCodexEnv(options.env, home), timeout: options.timeoutMs, windowsHide: true },
      );
    }
  } catch (error) {
    if (error && typeof error === "object" && "cleanupFailure" in error) {
      options.holdCleanup(error);
      throw error;
    }
    options.assertActive();
    if (managed) throw error;
    log.warn(`Codex logout command failed; removing the owned local auth file`);
  }
  options.assertCleanup();
  // Codex's own logout empties the encrypted sign-in but keeps its key.
  if (store && codexEncryptsSignIn()) await removeSignIns(homes, store);
  if (
    store &&
    !(await confirmOsSecretEntriesAbsent(
      homes.map((home) => codexKeyringEntry(home).account),
      store,
    ))
  )
    throw new Error(
      store.backend === "macos-keychain"
        ? "This app’s ChatGPT sign-in remains in Keychain. Unlock Keychain and retry sign-out."
        : "This app’s ChatGPT sign-in remains in the system secret store. Unlock it and retry sign-out.",
    );
  options.assertCleanup();
  if (store && options.legacyHome) await removeOtherOwnedSignIns(options.legacyHome, store, homes);
  for (const home of homes) await rm(join(home, "auth.json"), { force: true });
  if (managed) {
    if (options.poolHome) await removeManagedCodexPoolAuth(options.poolHome);
    await assertNoManagedCodexAuthFile(options.env, homes);
  }
}

/** Where Codex itself keeps this app's sign-ins. */
function codexSecretStore(options: {
  env: NodeJS.ProcessEnv;
  home: string;
  runKeychainCommand?: SecretCommandRunner;
}) {
  return {
    backend: managedSecretStoreBackend(options.env),
    service: codexKeyringEntry(options.home).service,
    layout: "keyring-crate" as const,
    ...(options.runKeychainCommand ? { runCommand: options.runKeychainCommand } : {}),
  };
}

/**
 * Earlier generations and pool members keep their own Keychain sign-in under
 * their own home's account. Those homes never run a logout, so their items are
 * deleted directly; each deletion is confirmed before sign-out succeeds.
 */
async function removeOtherOwnedSignIns(
  legacyHome: string,
  options: ReturnType<typeof codexSecretStore>,
  loggedOut: readonly string[],
): Promise<void> {
  const others = ownedCodexHomes(dirname(legacyHome)).filter((home) => !loggedOut.includes(home));
  if (others.length) await removeSignIns(others, options);
}

/** Delete each home's sign-in where Codex keeps it, without reading it. */
async function removeSignIns(
  homes: readonly string[],
  options: ReturnType<typeof codexSecretStore>,
): Promise<void> {
  const store = createSecretStore(options);
  for (const home of homes) {
    await store.delete(codexKeyringEntry(home).account);
    if (codexEncryptsSignIn()) await rm(codexEncryptedSignIn(home), { force: true });
  }
}
