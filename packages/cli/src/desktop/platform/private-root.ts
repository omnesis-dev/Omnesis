// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import {
  inspectWindowsPrivatePathSync,
  prepareWindowsPrivateStorageDirectorySync,
} from "@omnesis/platform";

const verified = new Set<string>();

/** Creates a folder only its owner can open, whose contents inherit the same protection. */
export async function createPrivateRoot(
  path: string,
  options: { recursive?: boolean } = {},
): Promise<void> {
  if (process.platform === "win32") {
    // Checking takes a helper process, and an open folder's protection outlives this one.
    if (verified.has(path) && existsSync(path)) return;
    prepareWindowsPrivateStorageDirectorySync(path);
    verified.add(path);
    return;
  }
  try {
    await mkdir(path, { recursive: options.recursive ?? false, mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
}

/**
 * Refuses a Windows folder other accounts can open. Everything a profile keeps lies beneath such a
 * folder, so once per process is enough; elsewhere each path's own mode answers this.
 */
export function assertDesktopPrivateRoot(path: string): void {
  if (process.platform !== "win32" || verified.has(path)) return;
  if (!inspectWindowsPrivatePathSync(path, "directory").private)
    throw new Error("The desktop data folder must be private and owned by you");
  verified.add(path);
}
