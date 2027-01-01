// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { platform, type networkInterfaces } from "node:os";
import {
  createLogger,
  interfaceIdentities,
  resolveWorkerEntry,
  tailscaleCliCandidates,
  tailscaleIdentitiesFromStatus,
  tailscaleIsRunningStatus,
  type NetworkIdentity,
} from "@omnesis/core";
import { AddonSafeWorker } from "@omnesis/core/addon-safe-worker";
import { hasUnconfirmedProcessCleanup } from "../process-launcher/index.js";
import { runHostTailscale } from "./host-tailscale.js";

const log = createLogger("gateway:network-discovery");
interface Snapshot {
  interfaces: ReturnType<typeof networkInterfaces>;
  hostname: string;
  interfaceError?: string;
}
let pending: Promise<NetworkIdentity[]> | undefined;

/** Concurrent address requests share a discovery; subsequent requests see current interfaces. */
export function discoverGatewayNetworkIdentities(): Promise<NetworkIdentity[]> {
  if (pending) return pending;
  const result = discover();
  pending = result;
  void result
    .finally(() => {
      pending = undefined;
    })
    .catch(() => undefined);
  return result;
}

async function snapshot(): Promise<Snapshot> {
  const entry = resolveWorkerEntry(
    "../workers/network-interface-worker.ts",
    import.meta.url,
    "../workers/register-tsx.mjs",
  );
  const worker = new AddonSafeWorker(entry.url, { execArgv: entry.execArgv });
  try {
    return await new Promise<Snapshot>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("network interface discovery timed out")),
        5_000,
      );
      const cleanup = () => clearTimeout(timer);
      worker.once("message", (value: Snapshot) => {
        if (value.interfaceError)
          log.warn(`Network interface discovery failed: ${value.interfaceError}`);
        cleanup();
        resolve(value);
      });
      worker.once("error", (error) => {
        cleanup();
        reject(error);
      });
      worker.once("exit", (code) => {
        cleanup();
        reject(new Error(`network interface worker exited (${code})`));
      });
    });
  } finally {
    await worker.terminate();
  }
}

async function discover(): Promise<NetworkIdentity[]> {
  let host: Snapshot;
  try {
    host = await snapshot();
  } catch (error) {
    log.warn(
      `Network interface discovery failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    host = { interfaces: {}, hostname: "" };
  }
  const { lan, tailscaleIps } = interfaceIdentities(host.interfaces);
  const out: NetworkIdentity[] = [...lan];
  const name = host.hostname;
  if (name && (!name.includes(".") || name.endsWith(".local"))) {
    out.push({
      address: name.endsWith(".local") ? name : `${name}.local`,
      label: "mDNS (.local)",
      kind: "mdns",
      offLan: false,
    });
  }
  if (platform() === "darwin" || platform() === "linux") {
    for (const candidate of tailscaleCliCandidates()) {
      try {
        const status = await runHostTailscale(candidate, ["status", "--json"], 2_000);
        if (!tailscaleIsRunningStatus(status)) continue;
        const identities = tailscaleIdentitiesFromStatus(status);
        if (identities.length > 0) return [...out, ...identities];
      } catch (error) {
        if (hasUnconfirmedProcessCleanup(error)) throw error;
        /* An absent or signed-out CLI leaves local discovery usable. */
      }
    }
    if (platform() === "darwin") out.push(...tailscaleIps);
  }
  return out;
}
