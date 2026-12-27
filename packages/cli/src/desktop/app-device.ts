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
  "request" | "readToken" | "saveToken" | "publish" | "name"
> & {
  /** The device name the collector registers under before anyone names it. */
  defaultCollectorName(): string;
};

/** Where one adoption pass left the app's device. */
export interface DesktopAppDeviceOutcome {
  /** The app's own device, once the credential it holds is that device's. */
  deviceId?: string;
  /**
   * Whether nothing is left to do: the first-start credential is forgotten and this Mac's
   * collector is named. False while the collector has not paired yet, and when the gateway
   * refused to forget the first-start credential; a later pass finishes the work.
   */
  settled: boolean;
}

/** The app's own device is named after the Mac it runs on, apart from that Mac's collector. */
export function desktopAppDeviceName(computerName: string): string {
  return `Omnesis on ${computerName}`;
}

/**
 * Gives the app on a home library a device of its own and retires the gateway's first-start
 * credential, as that credential is meant to be: the gateway creates one admin device named
 * `bootstrap` so a first real device can be added, then expects it to be removed.
 *
 * The app holds that credential in `<configDir>/token` after setup. A pass registers
 * "Omnesis on <Computer Name>" with the same scopes and saves its token in place of the bootstrap
 * one. The whole pass runs under the install lease (`publish`), and the new token is written only while the
 * file still holds the credential the pass started from, so two coordinators (a relaunched app,
 * a recovery-copy cleanup) can never leave the file holding a device the other one forgot.
 *
 * The bootstrap device is forgotten only once this Mac's collector has paired: the collector
 * pairs itself with that same credential and keeps retrying for a while, so forgetting it earlier
 * would refuse the collector. The same pass names the collector after the Mac's Computer Name
 * while it still carries its automatic hostname-derived name, so a name the person chose is never
 * overwritten.
 *
 * Every step is safe to repeat: a crash before the new token is saved leaves the bootstrap
 * credential working and the next pass replaces the half-made device; a crash after it leaves a
 * bootstrap device the next pass forgets.
 */
export async function adoptDesktopAppDevice(
  profile: DesktopProfile,
  collectorDeviceId: string | undefined,
  signal: AbortSignal,
  deps: DesktopAppDeviceDependencies,
): Promise<DesktopAppDeviceOutcome> {
  return deps.publish(profile, signal, () => adoptLocked(profile, collectorDeviceId, signal, deps));
}

async function adoptLocked(
  profile: DesktopProfile,
  collectorDeviceId: string | undefined,
  signal: AbortSignal,
  deps: DesktopAppDeviceDependencies,
): Promise<DesktopAppDeviceOutcome> {
  const request = (
    path: string,
    options: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown } = {},
  ) => deps.request(profile, path, { ...options, signal });
  const tokenPath = join(profile.configDir, "token");
  const computerName = deps.name();
  const held = (await deps.readToken(tokenPath, desktopSecretOptions(profile)))?.trim();
  let me = whoAmISchema.parse(await request("/whoami"));
  if (me.deviceName === BOOTSTRAP_NAME && held) {
    const name = desktopAppDeviceName(computerName);
    const scopes = APP_SCOPES.filter((scope) => me.scopes.includes(scope));
    const created = createdSchema.parse(await createDevice(request, name, scopes));
    signal.throwIfAborted();
    const current = (await deps.readToken(tokenPath, desktopSecretOptions(profile)))?.trim();
    if (current === held) {
      await deps.saveToken(tokenPath, created.token, desktopSecretOptions(profile));
      log.info(
        `Gave the app its own device ${created.device.id} in place of the first-start credential`,
      );
    } else {
      // Something else replaced the credential meanwhile; the device made here is nobody's.
      await request(`/admin/devices/${encodeURIComponent(created.device.id)}?forget=true`, {
        method: "DELETE",
      });
    }
    me = whoAmISchema.parse(await request("/whoami"));
  }
  if (me.deviceName === BOOTSTRAP_NAME) return { settled: false };
  const deviceId = me.deviceId ?? undefined;
  if (!collectorDeviceId) return { deviceId, settled: false };

  const devices = devicesSchema.parse(await request("/admin/devices")).items;
  let settled = true;
  for (const device of devices) {
    if (
      device.name !== BOOTSTRAP_NAME ||
      device.kind !== BOOTSTRAP_KIND ||
      device.id === me.deviceId
    )
      continue;
    try {
      await request(`/admin/devices/${encodeURIComponent(device.id)}?forget=true`, {
        method: "DELETE",
      });
      log.info(`Retired the first-start credential ${device.id}`);
    } catch (error) {
      // The app's own credential works either way; a later pass tries again.
      if (!(error instanceof DesktopGatewayRefusal)) throw error;
      log.warn(`The first-start credential stays for now: the gateway answered ${error.status}`);
      settled = false;
    }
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
      log.info(`Named this computer's collector ${collector.id} after the computer`);
    } catch (error) {
      // Another device may already carry the name; the collector keeps working under its own.
      if (!(error instanceof DesktopGatewayRefusal && error.status === 409)) throw error;
      log.warn(`This computer's name is taken by another device; the collector keeps its own name`);
    }
  }
  return { deviceId, settled };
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
