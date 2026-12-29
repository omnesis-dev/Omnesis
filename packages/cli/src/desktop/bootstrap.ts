// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { lstat, readFile, realpath, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { omnesisConfigSchema } from "@omnesis/config";
import {
  SecretStoreUnavailableError,
  atomicWriteFile,
  ensureInstallRootKey,
  inspectInstallRootKey,
  markSecretFileEncryptionRequired,
  markStorageEncryptionRequired,
  secretFileEncryptionRequired,
  storageEncryptionRequired,
} from "@omnesis/core";
import { SETUP_RECORD } from "../setup/journal.js";
import { planServices, withSetupLease } from "../setup/plan.js";
import { currentDesktopLibrary, DesktopLibraryFolderError } from "./generation.js";
import { readDesktopDeclaration } from "./managed-installation.js";
import { desktopJournalPath, recommendDesktopResources, type DesktopProfile } from "./profile.js";
import {
  assertDesktopProcessAuthority,
  certifyFreshDesktopProcessAuthority,
} from "./process-authority.js";
import { assertDesktopMutationAllowed } from "./update-admission.js";
import { ownerOnlyMode } from "./platform/private-path.js";
import { assertDesktopPrivateRoot, createPrivateRoot } from "./platform/private-root.js";
import { desktopPlatform, desktopSecretBackend, desktopText } from "./platform/index.js";

/** Free space the desktop keeps on its volume before it pauses ingestion and indexing. */
export const DESKTOP_MIN_FREE_DISK_MB = 5120;

const installSchema = z
  .object({
    version: z.literal(1),
    owner: z.literal("omnesis-desktop"),
    mode: z.enum(["home", "joined"]),
    instance: z.string(),
    secretService: z.string(),
    embedder: z.string().nullable(),
    memoryLimitMb: z.number().int().min(256),
    phase: z.enum(["claimed", "protected", "configured"]),
    processAuthorityVersion: z.literal(3).optional(),
    /** A joined Mac that only uses the library and collects nothing; absent means it collects. */
    collect: z.literal(false).optional(),
  })
  .strict();

export type DesktopInstall = z.infer<typeof installSchema>;

/** Whether this Mac runs a collector: a home library always does, a joined Mac unless it opted out. */
export function desktopInstallCollects(install: Pick<DesktopInstall, "mode" | "collect">): boolean {
  return planServices({ kind: "desktop", mode: install.mode, collect: install.collect }).collector;
}

const protections = {
  ensureInstallRootKey,
  inspectInstallRootKey,
  markSecretFileEncryptionRequired,
  markStorageEncryptionRequired,
};

/** See #1313 — managed state and encryption precede the desktop's first daemon launch. */
export async function prepareDesktopInstall(
  profile: DesktopProfile,
  options: {
    mode: "home" | "joined";
    totalMemoryBytes: number;
    signal: AbortSignal;
    /** A new joined install only: false records that this Mac collects nothing. */
    collect?: boolean;
  },
  dependencies: typeof protections = protections,
): Promise<DesktopInstall> {
  return withDesktopInstallLease(profile, options.signal, () =>
    prepareLockedInstall(profile, options, dependencies),
  );
}

async function ensureInstallDirectory(profile: DesktopProfile, path: string): Promise<void> {
  if (!profile.localSupportDir && basename(dirname(profile.configDir)) !== "Omnesis Library") {
    await createPrivateRoot(path, { recursive: true });
  } else {
    if (
      profile.localSupportDir &&
      currentDesktopLibrary(profile.localSupportDir) !== profile.configDir
    )
      throw new Error("The selected library location changed");
    // Never recreate missing mount ancestors on the boot volume.
    await createPrivateRoot(path);
  }
  await assertOwnedDirectory(path);
}

export async function withDesktopInstallLease<T>(
  profile: DesktopProfile,
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  return withSetupLease(
    profile.configDir,
    (path) => ensureInstallDirectory(profile, path),
    work,
    signal,
  );
}

async function prepareLockedInstall(
  profile: DesktopProfile,
  options: Parameters<typeof prepareDesktopInstall>[1],
  dependencies: typeof protections,
): Promise<DesktopInstall> {
  const { signal } = options;
  signal.throwIfAborted();
  await assertDesktopMutationAllowed(profile);
  await ensureInstallDirectory(profile, profile.configDir);
  const journalPath = desktopJournalPath(profile);
  const resources = recommendDesktopResources(options.totalMemoryBytes);
  let journal = await readDesktopInstall(profile);
  if (!journal) {
    // Claiming an arbitrary existing installation would let later uninstall or
    // config writes modify data the application never created.
    if ((await readdir(profile.configDir)).length !== 0) {
      throw new Error("This folder contains another installation; it cannot be managed by the app");
    }
    journal = {
      version: 1,
      owner: "omnesis-desktop",
      mode: options.mode,
      instance: profile.instance,
      secretService: profile.secretService,
      embedder: options.mode === "home" ? resources.embedder.id : null,
      memoryLimitMb: resources.memoryLimitMb,
      phase: "claimed",
      processAuthorityVersion: 3,
      ...(options.mode === "joined" && options.collect === false
        ? { collect: false as const }
        : {}),
    };
    await atomicWriteFile(journalPath, JSON.stringify(journal), { mode: 0o600 });
  }
  if (journal.phase === "claimed" && journal.processAuthorityVersion === 3)
    await certifyFreshDesktopProcessAuthority(profile, journal);
  await assertDesktopProcessAuthority(profile);
  if (journal.mode !== options.mode) {
    throw new Error(
      desktopText(
        "This Mac already has a different role; changing the library's home is unavailable",
      ),
    );
  }

  // Revalidate the key even on a completed retry: a locked or missing Keychain
  // is a recovery state, never permission to boot a plaintext replacement.
  signal.throwIfAborted();
  const keyOptions = {
    backend: desktopSecretBackend,
    service: profile.secretService,
    configDir: profile.configDir,
  };
  const key =
    journal.phase === "claimed" &&
    !secretFileEncryptionRequired(profile.configDir) &&
    !storageEncryptionRequired(profile.configDir)
      ? await dependencies.ensureInstallRootKey(keyOptions)
      : await dependencies.inspectInstallRootKey(keyOptions);
  if (!key.store.available && desktopPlatform.secretRecovery)
    throw new SecretStoreUnavailableError(key.store);
  if (!key.valid || !key.store.secure || key.store.backend !== desktopSecretBackend) {
    throw new Error(desktopText("Unlock the macOS Keychain to protect your Omnesis library"));
  }
  signal.throwIfAborted();
  await dependencies.markSecretFileEncryptionRequired(profile.configDir, keyOptions);
  await dependencies.markStorageEncryptionRequired(profile.configDir, keyOptions);
  signal.throwIfAborted();
  if (journal.phase === "claimed") {
    journal = { ...journal, phase: "protected" };
    await atomicWriteFile(journalPath, JSON.stringify(journal), { mode: 0o600 });
  }

  if (journal.phase === "protected") {
    const config = omnesisConfigSchema.parse({
      gateway: {
        memoryLimitMb: journal.memoryLimitMb,
        localMcp: { enabled: false },
        // A personal Mac runs close to full as a matter of course. The
        // percentage limit suited to a server would stop a laptop with tens
        // of gigabytes free, so the desktop pauses only on a fixed reserve.
        minFreeDiskMb: DESKTOP_MIN_FREE_DISK_MB,
        storage: { maxDiskUsedPercent: 99 },
      },
      inference: {
        allowRemoteInference: true,
        ...(journal.embedder ? { assignments: { embedder: journal.embedder } } : {}),
      },
    });
    // The install lease excludes another preparer. Preserve later settings
    // if power was lost between publishing config and recording completion.
    try {
      await assertPrivateFile(join(profile.configDir, "omnesis.json"));
      omnesisConfigSchema.parse(
        JSON.parse(await readFile(join(profile.configDir, "omnesis.json"), "utf8")),
      );
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
      await atomicWriteFile(
        join(profile.configDir, "omnesis.json"),
        JSON.stringify(config, null, 2),
        { mode: 0o600 },
      );
    }
    journal = { ...journal, phase: "configured" };
    await atomicWriteFile(journalPath, JSON.stringify(journal), { mode: 0o600 });
  }
  return journal;
}

export async function readDesktopInstall(profile: DesktopProfile): Promise<DesktopInstall | null> {
  const path = desktopJournalPath(profile);
  try {
    await assertOwnedDirectory(profile.configDir);
    // A released package journal still describes headless keys and services.
    // Validate on every read, including retries of an already configured app.
    if (
      await lstat(join(profile.configDir, SETUP_RECORD)).catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return null;
        throw error;
      })
    )
      throw new Error(
        "This folder belongs to a command-line setup. Sign in to its library from a separate Desktop profile.",
      );
    await assertPrivateFile(path);
    const contents = await readFile(path, "utf8");
    if (contents.length > 16_384) throw new Error("Invalid desktop installation record");
    const journal = installSchema.parse(JSON.parse(contents));
    if (journal.instance !== profile.instance || journal.secretService !== profile.secretService) {
      throw new Error("The desktop installation identity does not match this folder");
    }
    await readDesktopDeclaration(profile);
    return journal;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

async function assertOwnedDirectory(path: string): Promise<void> {
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    (await realpath(path)) !== resolve(path) ||
    !ownerOnlyMode(stat) ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new DesktopLibraryFolderError(
      "shared",
      path,
      "The desktop data folder must be private, owned by you and not a symbolic link",
    );
  }
  assertDesktopPrivateRoot(path);
}

async function assertPrivateFile(path: string): Promise<void> {
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    !ownerOnlyMode(stat) ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new Error("The desktop installation record is not a private regular file");
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
