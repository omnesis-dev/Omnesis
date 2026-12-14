// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { stat } from "node:fs/promises";
import { importPKCS8 } from "jose";
import { z } from "zod";
import { readPrivateJson } from "./google-credentials.js";
import { appleIdentityProvider, officialAppleClients } from "./identity.js";

const identifier = z.string().regex(/^[A-Z0-9]{10}$/);
const signingSchema = z
  .object({
    teamId: identifier,
    keyId: identifier,
    privateKey: z.string().max(8192),
  })
  .strict();

/** Fail at startup if the configured relay cannot sign an Apple code exchange. */
export async function appleConfiguration(
  path: string | undefined,
  origin: string | undefined,
  mock: boolean,
) {
  if (path === undefined) return undefined;
  if (mock || !origin?.startsWith("https://"))
    throw new Error("Apple sign-in requires a public HTTPS origin and real identity verification");
  if (process.platform !== "win32" && ((await stat(path)).mode & 0o077) !== 0)
    throw new Error("OMNESIS_CLOUD_RELAY_APPLE_SECRET_FILE must be private (mode 600)");
  try {
    const signing = signingSchema.parse(await readPrivateJson(path));
    await importPKCS8(signing.privateKey, "ES256");
    return {
      signing,
      clientId: officialAppleClients.web,
      web: appleIdentityProvider(officialAppleClients.web),
      native: appleIdentityProvider(officialAppleClients.ios),
    };
  } catch {
    throw new Error("Invalid Apple sign-in credential file");
  }
}
