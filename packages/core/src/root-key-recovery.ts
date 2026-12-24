// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createSecretStore,
  defaultSecretCommandRunner,
  inspectInstallRootKey,
  isInstallRootKey,
  isOsSecretStoreBackend,
  OMNESIS_INSTALL_ROOT_KEY,
  readInstallRootKey,
  type CreateSecretStoreOptions,
  type OsSecretStoreBackend,
} from "./secret-store.js";

const STORES: Record<
  OsSecretStoreBackend,
  { platform: NodeJS.Platform; locked: string; refused: string; name: string }
> = {
  "macos-keychain": {
    platform: "darwin",
    locked: "Unlock the macOS Keychain",
    refused: "Keychain refused recovery. Unlock your Mac",
    name: "Keychain",
  },
  "secret-service": {
    platform: "linux",
    locked: "Unlock your login keyring",
    refused: "Your login keyring refused recovery. Unlock it",
    name: "your login keyring",
  },
  "windows-credential-manager": {
    platform: "win32",
    locked: "Sign in to Windows with your password or PIN",
    refused: "Windows Credential Manager refused recovery. Sign in to Windows again",
    name: "Windows Credential Manager",
  },
};

/**
 * Restore an already recovered key into an explicitly selected operating-system namespace, never
 * replacing an entry. The Keychain and the Windows vault insert in one step. Secret Service has no
 * such operation, so there the check just before the write relies on the caller's install lease.
 */
export async function restoreInstallRootKeyIfAbsent(
  value: string,
  options: CreateSecretStoreOptions & { service: string; configDir: string },
): Promise<void> {
  if (!isInstallRootKey(value)) throw new Error("The recovered root key has an invalid format.");
  const backend = options.backend;
  if (
    !isOsSecretStoreBackend(backend) ||
    (options.platform ?? process.platform) !== STORES[backend].platform ||
    typeof options.service !== "string" ||
    typeof options.configDir !== "string" ||
    options.configDir.length === 0 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{1,255}$/u.test(options.service)
  )
    throw new Error("Recovery requires an explicit operating-system secret namespace.");
  const text = STORES[backend];
  const state = await inspectInstallRootKey(options);
  if (!state.store.available || !state.store.secure || state.store.backend !== backend)
    throw new Error(`${text.locked} before restoring recovery protection.`);
  if (state.present)
    throw new Error("A root key already exists. Recovery will not replace an existing key.");
  try {
    if (backend === "macos-keychain") await insertIntoKeychain(value, options);
    else {
      const store = createSecretStore(options);
      await (store.create ?? store.write).call(store, OMNESIS_INSTALL_ROOT_KEY, value);
    }
  } catch (error) {
    throw new Error(`${text.refused} and retry; an existing key will never be replaced.`, {
      cause: error,
    });
  }
  if ((await readInstallRootKey(options)) !== value)
    throw new Error(
      `The recovered key could not be confirmed in ${text.name}. Keep your recovery files.`,
    );
}

async function insertIntoKeychain(
  value: string,
  options: CreateSecretStoreOptions & { service: string },
): Promise<void> {
  // /usr/bin/security preserves the existing reader ACL. Do not add -U: even
  // malformed or concurrently inserted entries must remain untouched.
  const result = await (options.runCommand ?? defaultSecretCommandRunner)("/usr/bin/security", [
    "add-generic-password",
    "-a",
    OMNESIS_INSTALL_ROOT_KEY,
    "-s",
    options.service,
    "-l",
    `Omnesis ${OMNESIS_INSTALL_ROOT_KEY}`,
    "-w",
    value,
  ]);
  if (result.code !== 0) throw new Error("The Keychain did not accept a new entry");
}
