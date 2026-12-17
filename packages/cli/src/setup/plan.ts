// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { acquireGatewayLock } from "@omnesis/core";
import { z } from "zod";

export const headlessRole = z.enum(["gateway", "collector", "both"]);
export type HeadlessRole = z.infer<typeof headlessRole>;

type SetupIntent =
  | { kind: "native"; role: HeadlessRole }
  | { kind: "desktop"; mode: "home" | "joined"; collect?: boolean | undefined }
  | { kind: "docker"; gateway: boolean; collector: boolean };

/** Roles describe what can run. Service registration and OS permissions stay with the host. */
export function planServices(intent: SetupIntent) {
  const gateway =
    intent.kind === "native"
      ? intent.role !== "collector"
      : intent.kind === "desktop"
        ? intent.mode === "home"
        : intent.gateway;
  const collector =
    intent.kind === "native"
      ? intent.role !== "gateway"
      : intent.kind === "desktop"
        ? gateway || intent.collect !== false
        : intent.collector;
  const services: ("gateway" | "collector")[] = [];
  if (gateway) services.push("gateway");
  if (collector) services.push("collector");
  return { gateway, collector, services, needsPairing: collector && !gateway };
}

/** Keep the lease outside the profile so it cannot be mistaken for existing user data. */
export async function withSetupLease<T>(
  configDir: string,
  ensureDirectory: (path: string) => Promise<void>,
  work: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const lockDir = configDir + ".bootstrap";
  await ensureDirectory(lockDir);
  const lease = await acquireGatewayLock(lockDir, signal ? { signal } : { waitMs: 0 });
  try {
    return await work();
  } finally {
    lease.release();
  }
}
