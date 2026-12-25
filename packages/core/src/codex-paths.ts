// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a Codex runtime keeps its state inside the Omnesis config directory.
 *
 * An on-disk contract rather than install machinery, and shared for the same
 * reason the service-unit paths are: the gateway creates these directories and
 * the doctor's security collector reads them back to classify what it finds
 * there. A Codex runtime makes symlinks the collector has to recognise —
 * without a single definition, renaming a directory on the writing side leaves
 * the collector reporting every one of them as unsafe, with nothing to say so.
 *
 * Headless pools retain per-member homes. Managed desktop workers share one
 * generation-scoped credential home while keeping separate workspaces and
 * diagnostic state directories; a new installation generation gets a new scope.
 */

import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";

export const CODEX_KEYRING_SERVICE = "Codex Auth";

/**
 * Whether Codex keeps a sign-in as an encrypted file in its home, with only the file's key in the
 * system secret store. A ChatGPT sign-in is longer than the 2,560 bytes one entry of Windows
 * Credential Manager holds, so Windows always does; elsewhere the entry holds the sign-in itself.
 */
export function codexEncryptsSignIn(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

/** Pinned Codex direct Keychain namespace, derived only from its owned home. */
export function codexKeyringAccount(codexHome: string): string {
  if (!isAbsolute(codexHome))
    throw new Error("The owned Codex home must be absolute and canonical");
  const canonical = resolve(codexHome);
  for (let ancestor = canonical; ; ancestor = dirname(ancestor)) {
    try {
      const info = lstatSync(ancestor);
      if (
        info.isSymbolicLink() ||
        !info.isDirectory() ||
        (ancestor === canonical && process.getuid && info.uid !== process.getuid())
      )
        throw new Error("The owned Codex home contains an unsafe directory alias or owner");
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
        throw error;
    }
    if (dirname(ancestor) === ancestor) break;
  }
  try {
    if (realpathSync(canonical) !== canonical)
      throw new Error("The owned Codex home must remain canonical");
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  return `cli|${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`;
}

/** A path with the case its existing part has on disk; an erased home still names its entry. */
function caseOnDisk(path: string): string {
  const removed: string[] = [];
  for (let existing = path; ; existing = dirname(existing)) {
    try {
      return join(realpathSync.native(existing), ...removed);
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
        throw error;
      if (dirname(existing) === existing) return path;
      removed.unshift(basename(existing));
    }
  }
}

/** What Codex keeps in the system secret store for the sign-in of one owned home. */
export interface CodexKeyringEntry {
  readonly service: string;
  readonly account: string;
}

/**
 * The secret store entry of one owned home's sign-in: the sign-in itself, or on Windows the key of
 * the encrypted file {@link codexEncryptedSignIn} names. Codex derives that key's name from the
 * home's canonical Windows path, which starts with `\\?\` and has the case the disk has.
 */
export function codexKeyringEntry(
  codexHome: string,
  platform: NodeJS.Platform = process.platform,
): CodexKeyringEntry {
  const account = codexKeyringAccount(codexHome);
  if (!codexEncryptsSignIn(platform)) return { service: CODEX_KEYRING_SERVICE, account };
  const canonical = `\\\\?\\${caseOnDisk(resolve(codexHome))}`;
  const digest = createHash("sha256").update(canonical).digest("hex");
  return { service: "codex", account: `secrets|${digest.slice(0, 16)}` };
}

/** The encrypted sign-in file of a home, on a system where {@link codexEncryptsSignIn} holds. */
export function codexEncryptedSignIn(codexHome: string): string {
  return join(codexHome, "secrets", "codex_auth.age");
}

/** The single runtime's home, and the shared login every pooled member tracks. */
export const CODEX_HOME_DIR = "codex-home";
/** The base a pooled runtime's member homes sit under, one directory per index. */
export const CODEX_POOL_HOME_DIR = "codex-home-pool";
/** The single runtime's workspace, and the base for a pool's per-member ones. */
export const CODEX_WORKSPACE_DIR = "codex-workspace";
export const CODEX_POOL_WORKSPACE_DIR = "codex-workspace-pool";
export const CODEX_RUNTIME_STORE_DIR = "codex-runtimes";

/** Every Codex path, resolved against one config directory. */
export function codexPaths(
  configDir: string,
  managedInstance?: string,
): {
  readonly home: string;
  readonly sharedAuth: string;
  readonly poolHomeBase: string;
  readonly workspace: string;
  readonly poolWorkspaceBase: string;
  readonly runtimeStore: string;
  readonly runtimeVersions: string;
  readonly runtimeStaging: string;
  readonly runtimeCurrent: string;
  readonly runtimeUpdateLock: string;
} {
  if (managedInstance !== undefined && !/^desktop-[a-f0-9]{16}$/u.test(managedInstance))
    throw new Error("The managed Codex installation identity is invalid");
  const owned = (directory: string): string =>
    managedInstance === undefined
      ? join(configDir, directory)
      : join(configDir, directory, managedInstance);
  const home = owned(CODEX_HOME_DIR);
  return {
    home,
    sharedAuth: join(home, "auth.json"),
    poolHomeBase: owned(CODEX_POOL_HOME_DIR),
    workspace: owned(CODEX_WORKSPACE_DIR),
    poolWorkspaceBase: owned(CODEX_POOL_WORKSPACE_DIR),
    runtimeStore: join(configDir, CODEX_RUNTIME_STORE_DIR),
    runtimeVersions: join(configDir, CODEX_RUNTIME_STORE_DIR, "versions"),
    runtimeStaging: join(configDir, CODEX_RUNTIME_STORE_DIR, "staging"),
    runtimeCurrent: join(configDir, CODEX_RUNTIME_STORE_DIR, "current.json"),
    runtimeUpdateLock: join(configDir, CODEX_RUNTIME_STORE_DIR, "update.lock"),
  };
}

const OWNED_HOME_LIMIT = 512;

function childDirectories(parent: string): string[] {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const children: string[] = [];
  for (const name of names.sort()) {
    const path = join(parent, name);
    // lstat: an alias is never followed out of the config directory.
    if (lstatSync(path).isDirectory()) children.push(path);
  }
  return children;
}

/**
 * Every Codex home an Omnesis config directory owns, whichever installation
 * generation or pool made it: the root home, each generation's home directly
 * under it, and every directory of the pool tree up to a pool member's home
 * (`codex-home-pool/<generation>/<pool>/<n>`). Each can hold a Keychain sign-in
 * under {@link codexKeyringAccount}; nothing outside the config directory is
 * listed, so a Codex login the app did not create is never selected.
 */
export function ownedCodexHomes(configDir: string): string[] {
  const homeBase = join(configDir, CODEX_HOME_DIR);
  const homes = [
    homeBase,
    ...childDirectories(homeBase).filter((path) => /^desktop-[a-f0-9]{16}$/u.test(basename(path))),
  ];
  let level = [join(configDir, CODEX_POOL_HOME_DIR)];
  for (let depth = 0; depth < 3 && level.length; depth += 1) {
    level = level.flatMap(childDirectories);
    homes.push(...level);
    if (homes.length > OWNED_HOME_LIMIT)
      throw new Error("The owned Codex homes exceed their bounded inspection limit");
  }
  return homes;
}
