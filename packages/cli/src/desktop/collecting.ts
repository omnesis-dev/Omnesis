// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, COLLECTOR_PAIRING_STATE_FILE } from "@omnesis/core";
import { readDesktopInstall, type DesktopInstall } from "./bootstrap.js";
import { desktopPairPath } from "./coordinator-input.js";
import { desktopJournalPath } from "./profile.js";
import { withDesktopPublication } from "./publication.js";
import { desktopText } from "./platform/index.js";
import type { DesktopProfile } from "./environment.js";

/**
 * This Mac's collector identity: its saved pairing, its credential, its device key and the
 * collector's own record of the pairing. A Mac that stops collecting discards all of them, so
 * collecting again later joins as a new device instead of reviving one the library forgot.
 */
export function desktopCollectorIdentityFiles(profile: DesktopProfile): string[] {
  return [
    desktopPairPath(profile, "collector"),
    join(profile.configDir, "collector-token"),
    join(profile.configDir, "cloud-relay", "collector.key"),
    join(profile.configDir, COLLECTOR_PAIRING_STATE_FILE),
  ];
}

/**
 * Records whether a configured joined Mac collects. Turning collecting off also discards this
 * Mac's collector identity; the library's record of the device is the app's to settle first.
 * The caller restarts the background service so it reads the new choice.
 */
export async function setDesktopCollecting(
  profile: DesktopProfile,
  collect: boolean,
  signal: AbortSignal,
): Promise<DesktopInstall> {
  return withDesktopPublication(profile, signal, async () => {
    const journal = await readDesktopInstall(profile);
    if (!journal || journal.mode !== "joined")
      throw new Error(
        desktopText("Only a Mac connected to a library elsewhere can change whether it collects"),
      );
    if (!collect)
      for (const path of desktopCollectorIdentityFiles(profile)) await rm(path, { force: true });
    const { collect: _previous, ...rest } = journal;
    const next: DesktopInstall = collect ? rest : { ...rest, collect: false };
    signal.throwIfAborted();
    await atomicWriteFile(desktopJournalPath(profile), JSON.stringify(next), { mode: 0o600 });
    return next;
  });
}
