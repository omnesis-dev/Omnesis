// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import {
  atomicWriteFile,
  createLogger,
  MANAGED_INSTALLATION_FILE,
  managedInstallationSchema,
  type ManagedInstallation,
} from "@omnesis/core";
import type { DesktopProfile } from "./environment.js";

const log = createLogger("cli:desktop:managed-installation");

/**
 * The app's stable manager id. Clients that know it name the app in their own language; the app
 * also uses it to tell its own declaration from another program's.
 */
export const DESKTOP_MANAGER_ID = "omnesis-desktop";

/** How the gateway, the CLI and clients that do not know `DESKTOP_MANAGER_ID` name the app. */
export const DESKTOP_MANAGER = "the Omnesis app on this Mac";

/** The devices the app runs a home library through, once it knows them. */
export interface DesktopManagedDevices {
  /** The app's own device, which holds the credential the app signs in with. */
  appDeviceId: string;
  /** This Mac's collector. */
  collectorDeviceId: string;
}

/**
 * What a home library's app depends on, for the gateway to protect:
 *
 *   - the app's own device and this Mac's collector stay paired: revoking either, or deleting
 *     the token it holds, leaves the app signed out of its own library;
 *   - the Omnesis account link and the relay route stay up: the app and every joined Mac reach
 *     the library through them, and the app's setup starts from the account;
 *   - the runtime: the app ships the gateway inside its bundle and updates, starts, stops and
 *     removes it, so the CLI's in-place update, service and uninstall commands would leave the
 *     bundle and the running code disagreeing.
 *
 * The gateway's port, bind address, data paths and keyring backend come from the environment
 * the app launches it with (`desktopEnvironment`), not from a setting a client can change.
 */
export function desktopManagedInstallation(devices?: DesktopManagedDevices): ManagedInstallation {
  return {
    version: 1,
    managerId: DESKTOP_MANAGER_ID,
    by: DESKTOP_MANAGER,
    owns: [
      ...(devices
        ? [
            { kind: "device" as const, id: devices.appDeviceId },
            { kind: "device" as const, id: devices.collectorDeviceId },
          ]
        : []),
      { kind: "account-link" },
      { kind: "runtime" },
    ],
  };
}

async function readDeclared(profile: DesktopProfile): Promise<ManagedInstallation | undefined> {
  try {
    const text = await readFile(join(profile.configDir, MANAGED_INSTALLATION_FILE), "utf8");
    const parsed = managedInstallationSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function write(profile: DesktopProfile, declaration: ManagedInstallation): Promise<void> {
  await atomicWriteFile(
    join(profile.configDir, MANAGED_INSTALLATION_FILE),
    JSON.stringify(declaration, null, 2) + "\n",
    { mode: 0o600 },
  );
}

/** A lock older than this was left by a process that died while holding it. */
const LOCK_STALE_MS = 10_000;
const LOCK_RETRY_MS = 20;

/**
 * Run `update` while no other process changes the declaration. The gateway's start
 * (`ensureDesktopManagedInstallation`, in the background daemon) and the app's status pass
 * (`declareDesktopManagedDevices`, in the coordinator) both read the file and write it back; the
 * lock keeps one from writing over what the other has just written.
 */
async function withDeclarationLock<T>(
  profile: DesktopProfile,
  update: () => Promise<T>,
): Promise<T> {
  const lock = join(profile.configDir, `${MANAGED_INSTALLATION_FILE}.lock`);
  const deadline = Date.now() + 2 * LOCK_STALE_MS;
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const held = await stat(lock).catch(() => undefined);
      if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
        log.warn(`Removing a stale lock on the managed-installation declaration`);
        await rm(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline)
        throw new Error("The managed-installation declaration stayed locked", { cause: error });
      await delay(LOCK_RETRY_MS);
    }
  }
  try {
    return await update();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

/**
 * Before the gateway starts: a declaration that is already the app's is kept, with the devices it
 * names, and a missing or unusable one is replaced by what the app owns before its devices are
 * known.
 */
export async function ensureDesktopManagedInstallation(profile: DesktopProfile): Promise<void> {
  await withDeclarationLock(profile, async () => {
    if ((await readDeclared(profile))?.managerId === DESKTOP_MANAGER_ID) return;
    await write(profile, desktopManagedInstallation());
  });
}

/**
 * What a Mac that joined another library's account owns: only the runtime. Its collector runs from
 * the app's bundle like a home library's gateway, so it must see the same managed-runtime rules;
 * the account link and the library's devices belong to the library it joined.
 */
export function desktopJoinedManagedInstallation(): ManagedInstallation {
  return {
    version: 1,
    managerId: DESKTOP_MANAGER_ID,
    by: DESKTOP_MANAGER,
    owns: [{ kind: "runtime" }],
  };
}

/** Before a joined Mac's collector starts: declares that the app owns its runtime. */
export async function ensureDesktopJoinedManagedInstallation(
  profile: DesktopProfile,
): Promise<void> {
  const next = desktopJoinedManagedInstallation();
  await withDeclarationLock(profile, async () => {
    const declared = await readDeclared(profile);
    if (declared && JSON.stringify(declared) === JSON.stringify(next)) return;
    await write(profile, next);
  });
}

/**
 * Once the app knows its own device and this Mac's collector: names them, so the gateway keeps
 * both paired. Writes only when something changed; the gateway picks the file up without a
 * restart.
 */
export async function declareDesktopManagedDevices(
  profile: DesktopProfile,
  devices: DesktopManagedDevices,
): Promise<void> {
  const next = desktopManagedInstallation(devices);
  // Status polling must leave the library directory untouched during backup review.
  // Creating even a temporary lock changes its ctime and invalidates the confirmation.
  const unchanged = async () =>
    JSON.stringify(await readDeclared(profile)) === JSON.stringify(next);
  if (await unchanged()) return;
  const written = await withDeclarationLock(profile, async () => {
    if (await unchanged()) return false;
    await write(profile, next);
    return true;
  });
  if (!written) return;
  log.info(
    `This Mac's library now keeps the app's device ${devices.appDeviceId} and collector ${devices.collectorDeviceId} paired`,
  );
}
