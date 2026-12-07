// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import type { OmnesisConfig } from "@omnesis/config";
import type { ConfigStore } from "../config-store.js";
import type { WriteGate } from "../write-gate.js";

const log = createLogger("gateway:people");

/**
 * Apply who the owner is as soon as `config.self` changes — the CLI's
 * `omnesis self set`, a config edit — instead of at the next start, which
 * reconciles it again anyway. Returns the unsubscribe function.
 */
export function applySelfConfigLive(
  store: Pick<ConfigStore, "onChange">,
  writeGate: Pick<WriteGate, "bootstrapSelfFromConfig">,
): () => void {
  return store.onChange((before: OmnesisConfig, after: OmnesisConfig) => {
    if (JSON.stringify(before.self) === JSON.stringify(after.self)) return;
    void writeGate.bootstrapSelfFromConfig(after.self).catch((err: unknown) => {
      log.warn(`Applying who you are failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
}
