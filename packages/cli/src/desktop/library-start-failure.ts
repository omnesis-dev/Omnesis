// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { startFailure, type StartFailure } from "@omnesis/core";
import { desktopDaemonStartFailure } from "./daemon-control.js";
import type { DesktopProfile } from "./environment.js";

/**
 * Why the library on this computer does not start. The background service reports what stopped the
 * gateway. A folder nobody may write to stops that service itself, so it is looked at from here.
 */
export async function desktopLibraryStartFailure(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<StartFailure | undefined> {
  for (const folder of [profile.configDir, join(profile.configDir, "runtime-owner")]) {
    try {
      await access(folder, constants.W_OK | constants.X_OK);
    } catch (error) {
      const reason = startFailure(error);
      if (reason) return reason;
    }
  }
  return desktopDaemonStartFailure(profile, signal);
}
