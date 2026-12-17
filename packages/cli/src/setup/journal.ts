// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomicWriteFile, liveGatewayHolder, readPackageVersion } from "@omnesis/core";
import { headlessRole, planServices } from "./plan.js";

const record = z
  .object({
    format: z.literal(1),
    role: headlessRole,
    method: z.string().min(1),
    launcher: z.string().min(1),
    phase: z.enum(["started", "configured", "released"]),
    releasedVersion: z.string().optional(),
  })
  .strict();

export const SETUP_RECORD = "headless-setup.json";

/** Corrupt evidence must never look like a fresh machine. No secret is recorded here. */
export async function readSetupJournal(configDir: string) {
  try {
    const raw = await readFile(join(configDir, SETUP_RECORD), "utf8");
    return record.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(
      "Cannot verify the existing setup record. Repair the installation before continuing.",
      { cause: error },
    );
  }
}

// Only a complete, successful service removal can authorize a later handoff.
// A missing unit (or a manually stopped process) alone proves no such intent.
export async function releaseSetup(configDir: string, removed: readonly string[]) {
  const previous = await readSetupJournal(configDir);
  if (previous?.phase !== "configured" || liveGatewayHolder(configDir)) return;
  const { services } = planServices({ kind: "native", role: previous.role });
  if (!services.every((name) => removed.includes(name))) return;
  const releasedVersion = readPackageVersion(import.meta.url);
  await atomicWriteFile(
    join(configDir, SETUP_RECORD),
    JSON.stringify({ ...previous, phase: "released", releasedVersion }) + "\n",
    { mode: 0o600 },
  );
}
