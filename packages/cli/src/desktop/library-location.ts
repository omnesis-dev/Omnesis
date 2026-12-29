// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, statfsSync } from "node:fs";
import {
  access,
  constants,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  rmdir,
  statfs,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  describeWindowsVolume,
  prepareWindowsPrivateStorageDirectorySync,
  secureWindowsPrivatePathSync,
} from "@omnesis/platform";
import { unregisterDesktopBackgroundService } from "./background-service.js";
import { desktopObstacle } from "./failure-reason.js";
import {
  DesktopLibraryFolderError,
  desktopProfileForGeneration,
  selectedDesktopDirectory,
} from "./generation.js";
import { desktopPlatform } from "./platform/index.js";
import type { LibraryLocation } from "@omnesis/desktop-ui";

const WRAPPER = "Omnesis Library";
const OCCUPIED = "That folder already has an Omnesis library. Choose another one.";

/** Network and other shared or permissionless file systems, by the type number Linux reports. */
const unsuitableLinuxFileSystems = new Set([
  0x6969, // NFS
  0x517b, // SMB
  0xff534d42, // CIFS
  0xfe534d42, // SMB2
  0x65735546, // FUSE, which carries most network mounts and offers no locking guarantee
  0x4d44, // FAT
  0x2011bab0, // exFAT
]);

const refused = (reason: string) => new Error(reason);

const anchorDirectory = (): string => desktopPlatform.supportDirectory(homedir(), process.env);

/** Where the library is, or would be with `proposed` as the folder that holds it. */
export async function desktopLibraryLocation(proposed?: string): Promise<LibraryLocation> {
  const anchor = anchorDirectory();
  const directory = selectedDesktopDirectory(anchor);
  const fixed = existsSync(anchor);
  const elsewhere = directory !== anchor ? dirname(dirname(directory)) : proposed;
  const path = elsewhere ?? dirname(anchor);
  return { path, isDefault: elsewhere === undefined, fixed, ...freeSpace(path) };
}

function freeSpace(path: string): { freeBytes?: number } {
  let folder = path;
  while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder);
  try {
    const { bavail, bsize } = statfsSync(folder);
    return { freeBytes: bavail * bsize };
  } catch {
    return {};
  }
}

async function onUnsuitableDrive(folder: string): Promise<boolean> {
  if (process.platform === "linux")
    return unsuitableLinuxFileSystems.has((await statfs(folder)).type >>> 0);
  if (process.platform !== "win32") return false;
  if (folder.startsWith("\\\\")) return true;
  // A drive letter may be a network drive or one whose files anyone can read.
  const { remote, accessLists } = await describeWindowsVolume(folder);
  return remote || !accessLists;
}

/** The mode did this elsewhere; on Windows a new folder takes on its drive's access list. */
async function restrictToOwner(path: string): Promise<void> {
  if (process.platform === "win32") secureWindowsPrivatePathSync(path, "directory");
}

/** The folder itself, for one that can hold a library. Throws, in words for the owner, when not. */
export async function resolveDesktopLibraryParent(chosen: string): Promise<string> {
  // A folder reached through a link counts as the one it leads to, which is what gets recorded.
  const folder = isAbsolute(chosen) ? await realpath(chosen).catch(() => undefined) : undefined;
  if (folder === undefined || !(await lstat(folder)).isDirectory()) {
    throw refused("Choose a folder on a disk connected to this computer.");
  }
  await access(folder, constants.W_OK | constants.X_OK).catch(() => {
    throw refused("Choose a folder you can write to.");
  });
  if (await onUnsuitableDrive(folder)) {
    throw refused(
      "Choose a folder on a local disk. Network, FAT and exFAT drives can’t keep a library safe.",
    );
  }
  if (existsSync(join(folder, WRAPPER))) {
    throw refused(OCCUPIED);
  }
  await tryNewFolder(folder);
  return folder;
}

/** Windows says that a folder can be written to whatever its access list forbids, so this tries it. */
async function tryNewFolder(parent: string): Promise<void> {
  try {
    await rmdir(await mkdtemp(join(parent, ".omnesis-")));
  } catch (error) {
    const full = desktopObstacle(error) === "full";
    throw refused(
      full ? "That disk is full. Choose another folder." : "Choose a folder you can write to.",
    );
  }
  if (process.platform !== "win32") return;
  const probe = join(parent, `.omnesis-${randomUUID()}`);
  try {
    prepareWindowsPrivateStorageDirectorySync(probe);
  } catch {
    throw refused(
      "Other people who use this computer could replace that folder. Choose a disk itself, or a folder that only you can use.",
    );
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
}

/** Makes the folder of a new library, which only its owner may open. Fails when there is one already. */
async function makeWrapper(path: string): Promise<void> {
  // An existing folder of this name is another library's, and is left as it is.
  if (process.platform !== "win32") return void (await mkdir(path, { mode: 0o700 }));
  if (existsSync(path)) throw refused(OCCUPIED);
  prepareWindowsPrivateStorageDirectorySync(path);
}

/**
 * Records that the library lives in the `chosen` folder. The complete record appears in one rename, so a setup
 * started at the same time in the default place either comes first or finds the choice made.
 */
export async function selectDesktopLibraryLocation(chosen: string): Promise<void> {
  const parent = await resolveDesktopLibraryParent(chosen);
  const anchor = anchorDirectory();
  if (existsSync(anchor)) throw refused("Setup has already started on this computer.");
  const id = randomUUID();
  const wrapper = join(parent, WRAPPER);
  const staging = join(dirname(anchor), `.library-${id}`);
  const record = JSON.stringify({ version: 1, path: wrapper, id });
  await mkdir(dirname(anchor), { recursive: true });
  await makeWrapper(wrapper);
  try {
    await mkdir(staging, { mode: 0o700 });
    await restrictToOwner(staging);
    await writeDurably(join(wrapper, "identity.json"), record);
    await writeDurably(join(staging, "library-location.json"), record);
    await rename(staging, anchor);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    await rm(wrapper, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Lets go of a library whose disk is gone, so that Omnesis can be set up again here. The record of
 * where it was is kept beside the new one: a disk that turns up again is as it was left.
 */
export async function leaveMissingDesktopLibrary(
  unregister = unregisterDesktopBackgroundService,
): Promise<void> {
  const anchor = anchorDirectory();
  const wrapper = missingLibrary(anchor);
  if (wrapper === undefined)
    throw refused("Omnesis can reach your library again, so nothing was changed.");
  await unregister(desktopProfileForGeneration(join(wrapper, "Data")));
  await rename(anchor, `${anchor}.missing-${randomUUID()}`);
}

function missingLibrary(anchor: string): string | undefined {
  try {
    selectedDesktopDirectory(anchor);
    return undefined;
  } catch (error) {
    if (!(error instanceof DesktopLibraryFolderError)) throw error;
    return error.reason === "away" && !existsSync(error.folder) ? error.folder : undefined;
  }
}

async function writeDurably(path: string, content: string): Promise<void> {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
}
