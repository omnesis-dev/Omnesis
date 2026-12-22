// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, COLLECTOR_PAIRING_STATE_FILE } from "@omnesis/core";
import { readDesktopInstall, type DesktopInstall } from "./bootstrap.js";
import { desktopPairPath } from "./coordinator-input.js";
import { desktopJournalPath } from "./profile.js";
import { withDesktopPublication } from "./publication.js";
import { desktopRootIdentity } from "./retirement.js";
import { acquireDesktopRuntimeLeases } from "./runtime-leases.js";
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
 * The caller stops the background service first and starts it again to read the new choice; the
 * change waits for a service that is still leaving, and is refused while one keeps running.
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
    const expectedRoot = await desktopRootIdentity(profile);
    if (!expectedRoot) throw new Error("The library folder of this computer is missing");
    const leases = await acquireDesktopRuntimeLeases(profile, {
      signal,
      expectedRoot,
      runtimeWaitMs: 5_000,
    });
    try {
      signal.throwIfAborted();
      if (!collect)
        for (const path of desktopCollectorIdentityFiles(profile)) await rm(path, { force: true });
      const { collect: _previous, ...rest } = journal;
      const next: DesktopInstall = collect ? rest : { ...rest, collect: false };
      signal.throwIfAborted();
      await atomicWriteFile(desktopJournalPath(profile), JSON.stringify(next), { mode: 0o600 });
      return next;
    } finally {
      leases.release();
    }
  });
}
