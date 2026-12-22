// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dirname, join } from "node:path";
import { readWindowsDirectoryFlags, type WindowsDirectoryFlags } from "@omnesis/core";
import type { LocalFileEntry } from "./types.js";

interface ScannedTree {
  files: LocalFileEntry[];
  placeholders: string[];
  directories: string[];
}

export type DirectoryFlagsReader = (
  folders: readonly string[],
) => Promise<ReadonlyMap<string, WindowsDirectoryFlags | null>>;

/**
 * Leave out of a scan what Windows hides, and what is only in the cloud.
 *
 * A dot in front of a name is how other systems hide an entry; Windows keeps
 * that as an attribute Node does not report, so the folders the walk went
 * into are listed once more for it. A hidden file, and everything under a
 * hidden folder, is left out like a dotfile is.
 *
 * A file whose bytes a service such as OneDrive has yet to download is there,
 * and reading it would download it: it is reported as present and never
 * opened, as an evicted iCloud file is. So is a file in a folder that could
 * not be listed this time, because nothing says whether reading it is free.
 *
 * `roots` are the owner's choice, so a hidden one is still read.
 */
export async function applyWindowsEntryFlags<T extends ScannedTree>(
  scan: T,
  roots: readonly string[],
  read: DirectoryFlagsReader = readWindowsDirectoryFlags,
): Promise<T> {
  if (scan.directories.length === 0) return scan;
  const flags = await read(scan.directories);
  const chosen = new Set(roots);
  const hidden = new Set<string>();
  const onlineOnly = new Set<string>();
  for (const [folder, names] of flags) {
    for (const name of names?.hidden ?? []) {
      const path = join(folder, name);
      if (!chosen.has(path)) hidden.add(path);
    }
    for (const name of names?.onlineOnly ?? []) onlineOnly.add(join(folder, name));
  }
  const isHidden = (path: string): boolean => {
    for (let current = path; !chosen.has(current); current = dirname(current)) {
      if (hidden.has(current)) return true;
      if (dirname(current) === current) break;
    }
    return false;
  };
  const files: LocalFileEntry[] = [];
  const unopened: string[] = [];
  for (const file of scan.files) {
    const path = file.absolutePath;
    if (isHidden(path)) continue;
    if (onlineOnly.has(path) || !flags.get(dirname(path))) unopened.push(path);
    else files.push(file);
  }
  return {
    ...scan,
    files,
    placeholders: [...scan.placeholders.filter((path) => !isHidden(path)), ...unopened],
    directories: scan.directories.filter((path) => !isHidden(path)),
  };
}
