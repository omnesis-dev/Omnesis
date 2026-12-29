// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DesktopLibraryFolderError } from "./generation.js";
import type { DesktopProfile } from "./environment.js";

// Runs before the environment is chosen: import only what environment.ts itself does.

const FOLDER_CHECK_MS = 5_000;

/**
 * The background process that starts at login can come before the library's disk, so a library
 * that is away is waited for. Another library, or none, in its place has its own start: undefined.
 */
export async function awaitDesktopLibrary(
  refusal: unknown,
  find: () => DesktopProfile,
  sleep: (ms: number) => Promise<unknown> = delay,
): Promise<DesktopProfile | undefined> {
  if (!isAway(refusal)) throw refusal;
  for (;;) {
    await sleep(FOLDER_CHECK_MS);
    try {
      const profile = find();
      return profile.configDir.startsWith(refusal.folder + sep) ? profile : undefined;
    } catch (error) {
      if (!isAway(error)) throw error;
      if (error.folder !== refusal.folder) return undefined;
    }
  }
}

function isAway(error: unknown): error is DesktopLibraryFolderError {
  return error instanceof DesktopLibraryFolderError && error.reason === "away";
}
