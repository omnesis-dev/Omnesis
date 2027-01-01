// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { ownedProcessCleanupReceipt, readSecretTextFile } from "@omnesis/core";
import { readPairedDeviceFile } from "@omnesis/cloud-relay";
import { desktopEnvironment, type DesktopProfile } from "./environment.js";
import { publishDesktopHint } from "./publication.js";
import { closeNearbyProvider, desktopTransportNearbyProvider } from "./nearby-lookup.js";
import { desktopSecretBackend, desktopText } from "./platform/index.js";
import type { DesktopSessionTransport } from "./coordinator-runtime.js";
import type { DesktopPairing } from "./enrollment.js";

export type DesktopRemoteProtection = "encrypted" | "unprotected" | "unavailable";
const protectionSchema = z.object({
  storageProtection: z.object({
    version: z.literal(1),
    atRest: z.enum(["encrypted", "unprotected", "unavailable"]),
  }),
});
/** The library gave no answer at all, which says nothing about how it is stored. */
class SilentLibrary extends Error {
  constructor(cause?: unknown) {
    super("The protected home library did not answer", { cause });
  }
}
/** What the paired transport answers in the library's place when it cannot reach it. */
export const UNREACHED = new Set([502, 503, 504]);

/** The authenticated request stays on the independently approved, TLS-pinned paired transport. */
export async function readDesktopRemoteProtection(
  transport: DesktopSessionTransport,
  pairing: DesktopPairing,
  signal: AbortSignal,
  fetcher?: typeof fetch,
): Promise<DesktopRemoteProtection> {
  const protection = await askProtection(transport, pairing, signal, fetcher);
  return protection === "silent" ? "unavailable" : protection;
}

/** `silent` when the library could not be asked, as opposed to an answer that proves nothing. */
export async function askProtection(
  transport: DesktopSessionTransport,
  pairing: DesktopPairing,
  signal: AbortSignal,
  fetcher?: typeof fetch,
): Promise<DesktopRemoteProtection | "silent"> {
  signal.throwIfAborted();
  const base = pairedBase(transport);
  try {
    // Whether the library is encrypted at rest is told only to a caller with a token.
    const result = protectionSchema.safeParse(
      await requestPaired(base, pairing, "/whoami", signal, fetcher),
    );
    return result.success ? result.data.storageProtection.atRest : "unavailable";
  } catch (error) {
    const silent = error instanceof SilentLibrary;
    const reason = silent ? (error.cause ?? error) : error;
    if (signal.aborted || ownedProcessCleanupReceipt(reason) !== undefined) throw reason;
    return silent ? "silent" : "unavailable";
  }
}

function pairedBase(transport: DesktopSessionTransport): URL {
  const base = new URL(transport.url);
  if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" || base.username || base.password)
    throw new Error("Invalid protected paired transport");
  return base;
}
async function requestPaired(
  base: URL,
  pairing: DesktopPairing,
  path: "/health" | "/whoami",
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetcher(new URL(path, base), {
    redirect: "error",
    headers: { authorization: `Bearer ${pairing.token}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  }).catch((cause: unknown) => {
    throw new SilentLibrary(cause);
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (UNREACHED.has(response.status)) throw new SilentLibrary();
    throw new Error("The protected home library is unavailable");
  }
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read().catch((cause: unknown) => {
        throw new SilentLibrary(cause);
      });
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 65_536) throw new Error("The home protection response is too large");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  signal.throwIfAborted();
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Update compatibility is observed over the same authenticated pinned collector transport: `/health`
 * with the protection that `/whoami` tells this collector.
 */
export async function probeDesktopRemoteHealth(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<unknown> {
  const connection = await openCollectorProtection(profile, signal);
  if (!connection)
    throw new Error(desktopText("Connect this Mac to its protected home library before updating"));
  try {
    const base = pairedBase(connection.transport);
    const live = await requestPaired(base, connection.pairing, "/health", signal);
    const identity = await requestPaired(base, connection.pairing, "/whoami", signal);
    return {
      ...(live as object),
      storageProtection: (identity as { storageProtection?: unknown }).storageProtection,
    };
  } finally {
    await connection.transport.close();
  }
}

/** Collector admission uses its own least-authority credential, not the interactive grant. */
export async function probeDesktopRemoteProtection(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<DesktopRemoteProtection> {
  const connection = await openCollectorProtection(profile, signal);
  if (!connection) return "unavailable";
  try {
    return await readDesktopRemoteProtection(connection.transport, connection.pairing, signal);
  } finally {
    await connection.transport.close();
  }
}

/**
 * Resolves once the library is no longer known to be encrypted. An answer that says anything else
 * counts at once. Silence is asked about again first: a request lost on the way must not stop the
 * collector, which can send nothing either while its library is silent.
 */
export async function untilProtectionLost(
  ask: () => Promise<DesktopRemoteProtection | "silent">,
  pause: (ms: number) => Promise<unknown>,
): Promise<void> {
  for (let silences = 0; silences < 3;) {
    await pause(silences === 0 ? 5_000 : 1_000);
    const protection = await ask();
    if (protection === "silent") silences++;
    else if (protection === "encrypted") silences = 0;
    else return;
  }
}

/** A lost proof stops collection; reconnect admission must obtain fresh evidence before another child starts. */
export async function watchDesktopRemoteProtection(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<void> {
  const connection = await openCollectorProtection(profile, signal);
  if (!connection) return;
  try {
    await untilProtectionLost(
      () => askProtection(connection.transport, connection.pairing, signal),
      (ms) => delay(ms, undefined, { signal }),
    );
  } finally {
    await connection.transport.close();
  }
}

async function openCollectorProtection(profile: DesktopProfile, signal: AbortSignal) {
  signal.throwIfAborted();
  const options = {
    configDir: profile.configDir,
    service: profile.secretService,
    backend: desktopSecretBackend,
  };
  const pairing = await readPairedDeviceFile(
    join(profile.configDir, "cloud-relay", "collector-device.json"),
    options,
  );
  const token = await readSecretTextFile(join(profile.configDir, "collector-token"), options);
  if (pairing.kind !== "collector" || token?.trim() !== pairing.token) return undefined;
  const nearby = desktopTransportNearbyProvider(profile);
  const { runRelayCommand, saveDirectCandidates } = await import("@omnesis/cloud-relay/runtime");
  const transport = await runRelayCommand(
    "client",
    {
      ...desktopEnvironment(profile),
      OMNESIS_CLOUD_RELAY_DEVICE_FILE: join(
        profile.configDir,
        "cloud-relay",
        "collector-device.json",
      ),
      OMNESIS_CLOUD_RELAY_DEVICE_KIND: "collector",
      OMNESIS_CLOUD_RELAY_CLIENT_PORT: "0",
      OMNESIS_CLOUD_RELAY_CLIENT_UNREF: "1",
    },
    {
      // Collection starts again only after this connection reaches the library, so it has to find
      // one that changed its address while no other route works.
      nearbyHints: {
        snapshot: (wanted) => nearby.snapshot(wanted),
        close: () => closeNearbyProvider(nearby),
      },
      persistDirectCandidates: (...args) =>
        publishDesktopHint(profile, () => saveDirectCandidates(...args)),
    },
  );
  if (!transport?.gatewayUrl) {
    await transport?.close();
    return undefined;
  }
  return { transport, pairing };
}
