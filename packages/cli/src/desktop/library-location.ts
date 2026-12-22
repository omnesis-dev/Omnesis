// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, statfsSync } from "node:fs";
import {
  access,
  constants,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  statfs,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { LibraryLocation } from "@omnesis/desktop-ui";
import { selectedDesktopDirectory } from "./generation.js";
import { desktopPlatform } from "./platform/index.js";

const WRAPPER = "Omnesis Library";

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

/** Throws, in words for the owner, when a folder cannot hold a library. */
export async function validateDesktopLibraryParent(folder: string): Promise<void> {
  const info = isAbsolute(folder) ? await lstat(folder).catch(() => undefined) : undefined;
  if (!info?.isDirectory() || (await realpath(folder)) !== folder) {
    throw refused("Choose a folder on a disk connected to this computer.");
  }
  await access(folder, constants.W_OK | constants.X_OK).catch(() => {
    throw refused("Choose a folder you can write to.");
  });
  const network =
    process.platform === "win32"
      ? folder.startsWith("\\\\")
      : process.platform === "linux" &&
        unsuitableLinuxFileSystems.has((await statfs(folder)).type >>> 0);
  if (network) {
    throw refused(
      "Choose a folder on a local disk. Network, FAT and exFAT drives can’t keep a library safe.",
    );
  }
  if (existsSync(join(folder, WRAPPER))) {
    throw refused("That folder already has an Omnesis library. Choose another one.");
  }
}

/**
 * Records that the library lives in `parent`. The complete record appears in one rename, so a setup
 * started at the same time in the default place either comes first or finds the choice made.
 */
export async function selectDesktopLibraryLocation(parent: string): Promise<void> {
  await validateDesktopLibraryParent(parent);
  const anchor = anchorDirectory();
  if (existsSync(anchor)) throw refused("Setup has already started on this computer.");
  const id = randomUUID();
  const wrapper = join(parent, WRAPPER);
  const staging = join(dirname(anchor), `.library-${id}`);
  const record = JSON.stringify({ version: 1, path: wrapper, id });
  await mkdir(dirname(anchor), { recursive: true });
  await mkdir(wrapper, { mode: 0o700 });
  try {
    await mkdir(staging, { mode: 0o700 });
    await writeDurably(join(wrapper, "identity.json"), record);
    await writeDurably(join(staging, "library-location.json"), record);
    await rename(staging, anchor);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    await rm(wrapper, { recursive: true, force: true });
    throw error;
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
