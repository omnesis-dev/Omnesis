// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { omnesisConfigSchema, type OmnesisConfig } from "@omnesis/config";
import { readDesktopRestoreFile } from "./restore-files.js";
import { DesktopRestoreFailure } from "./restore-errors.js";
import type { DesktopProfile } from "./environment.js";

/** The library's settings, or nothing when their file is damaged. */
export function readableDesktopConfig(body: Uint8Array): OmnesisConfig | undefined {
  try {
    return omnesisConfigSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)),
    );
  } catch {
    return undefined;
  }
}

/**
 * A managed snapshot must not duplicate legacy inline model credentials as plaintext. A restore
 * goes on with a damaged file, which it replaces, unless a credential may be written in it.
 */
export async function assertDesktopConfigSecretsProtected(
  profile: DesktopProfile,
  signal: AbortSignal,
  { damagedAllowed = false }: { damagedAllowed?: boolean } = {},
): Promise<void> {
  signal.throwIfAborted();
  const body = await readDesktopRestoreFile(join(profile.configDir, "omnesis.json"), 1024 * 1024);
  try {
    const config = readableDesktopConfig(body);
    if (!config && !damagedAllowed) throw new Error("The library's settings file is damaged");
    if (
      config
        ? Object.values(config.inference?.backends ?? {}).some(
            (backend) => backend.apiKey !== undefined,
          )
        : body.includes("apiKey")
    )
      throw new DesktopRestoreFailure("RESTORE_TARGET_SECRETS_UNPROTECTED");
  } finally {
    body.fill(0);
  }
  signal.throwIfAborted();
}
