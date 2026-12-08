// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  DEFAULT_CONFIG_DIR,
  OMNESIS_SECRET_SERVICE,
  parseSecretStoreBackend,
  readInstallRootKey,
  resolveSecretStoreService,
  type SecretFileOptions,
} from "@omnesis/core";
import { directCandidateSchema } from "./direct-path.js";
import { readPrivateJson, savePrivateJson } from "./google-credentials.js";
import { withPairedDeviceFileLock } from "./paired-device-lock.js";
import type { CloudDevicePairing } from "./device-pairing.js";

export const pairedDeviceSchema = z
  .object({
    homeName: z
      .string()
      .min(1)
      .max(80)
      .refine((value) => !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value))
      .optional(),
    gatewayUrl: z.string().min(1).max(2048),
    gatewayFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    gatewayCertificate: z.string().min(1).max(16_384),
    tlsSpkiFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    directCandidates: z.array(directCandidateSchema).max(8).optional(),
    token: z.string().regex(/^[A-Za-z0-9._~-]{1,4096}$/),
    deviceId: z.string().uuid(),
    kind: z.enum(["cli", "collector"]),
    scopes: z.array(z.string().min(1).max(128)).max(128),
  })
  .strict();

/**
 * The secret options a CLI or collector writes and reads its pairing with, resolved from the
 * supplied environment the same way for both: the configuration directory is the one the client
 * uses, `OMNESIS_CONFIG_DIR` or the default. A scoped secret service names its directory
 * explicitly, so it is never applied to another install's default one.
 */
export function pairedDeviceSecretOptions(env: NodeJS.ProcessEnv): SecretFileOptions {
  if (!env.OMNESIS_CONFIG_DIR && env.OMNESIS_SECRET_SERVICE)
    throw new Error("A scoped pairing requires its configuration directory");
  return {
    configDir: env.OMNESIS_CONFIG_DIR || DEFAULT_CONFIG_DIR,
    backend: parseSecretStoreBackend(env.OMNESIS_SECRET_STORE),
    service: resolveSecretStoreService(env.OMNESIS_SECRET_SERVICE ?? OMNESIS_SECRET_SERVICE),
  };
}

/** Certificate/leaf-binding verification still belongs to the transport before credentials are sent. */
export async function readPairedDeviceFile(
  path: string,
  options?: SecretFileOptions,
): Promise<CloudDevicePairing> {
  return pairedDeviceSchema.parse(await readPrivateJson(path, options));
}

/** A managed app credential must never be published with the legacy plaintext fallback. */
export async function savePairedDeviceFile(
  path: string,
  value: CloudDevicePairing,
  options: SecretFileOptions,
): Promise<void> {
  const parsed = pairedDeviceSchema.parse(value);
  await withPairedDeviceFileLock(path, async () => {
    if (!(await readInstallRootKey(options)))
      throw new Error("The pairing credential requires an unlocked installation key");
    await savePrivateJson(path, parsed, options);
  });
}
