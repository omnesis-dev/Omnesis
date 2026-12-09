// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DEFAULT_SYNC_CONCURRENCY, DEFAULT_SYNC_TIMEOUT_MS } from "./tunables.js";
import type { OmnesisConfig } from "@omnesis/config";
import type { SyncEngine } from "./sync-engine.js";

/** The same collector settings apply at boot and on each accepted config revision. */
export function applyCollectorSyncSettings(
  engine: Pick<SyncEngine, "setSyncTimeoutMs" | "setSyncConcurrency">,
  settings: OmnesisConfig["collector"],
): void {
  engine.setSyncTimeoutMs(
    settings?.syncTimeoutSeconds === undefined
      ? DEFAULT_SYNC_TIMEOUT_MS
      : settings.syncTimeoutSeconds * 1000,
  );
  engine.setSyncConcurrency(settings?.maxConcurrentSyncs ?? DEFAULT_SYNC_CONCURRENCY);
}
