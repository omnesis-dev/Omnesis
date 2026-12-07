// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { z } from "zod";
import { createLogger } from "@omnesis/core";
import { desktopSecretOptions } from "./coordinator-input.js";
import { DesktopGatewayRefusal } from "./gateway-access.js";
import type { CoordinatorDependencies } from "./coordinator-runtime.js";
import type { DesktopProfile } from "./environment.js";

const log = createLogger("cli:desktop:app-device");

/** The name and kind the gateway gives its first-start admin credential. */
const BOOTSTRAP_NAME = "bootstrap";
const BOOTSTRAP_KIND = "cli";
/** What the app's own device may do: the bootstrap credential's scopes, nothing more. */
const APP_SCOPES = ["admin", "read", "write:*"] as const;

const whoAmISchema = z.object({
  deviceId: z.string().nullable(),
  deviceName: z.string().nullable(),
  scopes: z.array(z.string()),
});
const devicesSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.string(),
      revokedAt: z.unknown().optional(),
    }),
  ),
});
const createdSchema = z.object({ device: z.object({ id: z.string() }), token: z.string().min(1) });

export type DesktopAppDeviceDependencies = Pick<
  CoordinatorDependencies,
  "request" | "saveToken" | "publish" | "name"
> & {
  /** The device name the collector registers under before anyone names it. */
  defaultCollectorName(): string;
};

/** The app's own device on a home library is named after the Mac it runs on. */
export function desktopAppDeviceName(computerName: string): string {
  return `Omnesis on ${computerName}`;
}

/**
 * Gives the app on a home library a device of its own and retires the gateway's first-start
 * credential, as that credential is meant to be: the gateway creates one admin device named
 * `bootstrap` so a first real device can be added, then expects it to be removed.
 *
 * The app holds that credential in `<configDir>/token` after setup. The first call here registers
 * "Omnesis on <Computer Name>" with the same scopes, saves its token in place of the bootstrap
 * one, then forgets the bootstrap device. Every step is safe to repeat: a crash before the new
 * token is saved leaves the bootstrap credential working and the next call replaces the half-made
 * device; a crash after it leaves a bootstrap device the next call forgets.
 *
 * It also names this Mac's collector after the Mac's Computer Name while the collector still
 * carries its automatic hostname-derived name, so a name the person chose is never overwritten.
 *
 * Returns the app's device id.
 */
export async function adoptDesktopAppDevice(
  profile: DesktopProfile,
  collectorDeviceId: string | undefined,
  signal: AbortSignal,
  deps: DesktopAppDeviceDependencies,
): Promise<string | undefined> {
  const request = (
    path: string,
    options: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown } = {},
  ) => deps.request(profile, path, { ...options, signal });
  const computerName = deps.name();
  let me = whoAmISchema.parse(await request("/whoami"));
  const bootstrapId = me.deviceName === BOOTSTRAP_NAME ? me.deviceId : null;
  if (bootstrapId) {
    const name = desktopAppDeviceName(computerName);
    const scopes = APP_SCOPES.filter((scope) => me.scopes.includes(scope));
    const created = createdSchema.parse(await createDevice(request, name, scopes));
    await deps.publish(profile, signal, async () => {
      signal.throwIfAborted();
      await deps.saveToken(
        join(profile.configDir, "token"),
        created.token,
        desktopSecretOptions(profile),
      );
    });
    log.info(
      `Gave the app its own device ${created.device.id} in place of the first-start credential`,
    );
    me = whoAmISchema.parse(await request("/whoami"));
  }
  if (me.deviceName === BOOTSTRAP_NAME) return undefined;
  const devices = devicesSchema.parse(await request("/admin/devices")).items;
  for (const device of devices) {
    if (
      device.name !== BOOTSTRAP_NAME ||
      device.kind !== BOOTSTRAP_KIND ||
      device.id === me.deviceId
    )
      continue;
    await request(`/admin/devices/${encodeURIComponent(device.id)}?forget=true`, {
      method: "DELETE",
    });
    log.info(`Retired the first-start credential ${device.id}`);
  }
  const collector = devices.find((device) => device.id === collectorDeviceId);
  if (
    collector &&
    collector.name === deps.defaultCollectorName() &&
    collector.name !== computerName
  ) {
    try {
      await request(`/admin/devices/${encodeURIComponent(collector.id)}`, {
        method: "PATCH",
        body: { name: computerName },
      });
      log.info(`Named this Mac's collector ${collector.id} after the Mac`);
    } catch (error) {
      // Another device may already carry the name; the collector keeps working under its own.
      if (!(error instanceof DesktopGatewayRefusal && error.status === 409)) throw error;
      log.warn(`This Mac's name is taken by another device; the collector keeps its own name`);
    }
  }
  return me.deviceId ?? undefined;
}

/**
 * Registers the app's device. A device of that name left behind by an earlier attempt that never
 * saved its token is forgotten first, then the registration runs once more.
 */
async function createDevice(
  request: (
    path: string,
    options?: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown },
  ) => Promise<unknown>,
  name: string,
  scopes: readonly string[],
): Promise<unknown> {
  const body = { name, kind: BOOTSTRAP_KIND, scopes };
  try {
    return await request("/admin/devices", { method: "POST", body });
  } catch (error) {
    if (!(error instanceof DesktopGatewayRefusal && error.status === 409)) throw error;
    const devices = devicesSchema.parse(await request("/admin/devices")).items;
    const stale = devices.find((device) => device.name === name && device.kind === BOOTSTRAP_KIND);
    if (!stale) throw error;
    await request(`/admin/devices/${encodeURIComponent(stale.id)}?forget=true`, {
      method: "DELETE",
    });
    return request("/admin/devices", { method: "POST", body });
  }
}
