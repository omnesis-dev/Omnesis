// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Model } from "../../runtime/model.js";
import type { App } from "../../app/app.js";
import type { DeviceRow } from "../../library/library.js";
import type { Icon, SymbolName } from "../../protocol/shapes.js";

const kinds: { readonly [kind: string]: { title: string; symbol: SymbolName; mark?: string } } = {
  ios: { title: "iPhone", symbol: "phone", mark: "apple-logo.svg" },
  android: { title: "Android phone", symbol: "phone", mark: "android-logo.svg" },
  collector: { title: "Computer", symbol: "laptop" },
  browser: { title: "Browser extension", symbol: "puzzle", mark: "chrome-logo.svg" },
  portal: { title: "Web browser", symbol: "browser" },
  cli: { title: "Command line", symbol: "terminal" },
  integration: { title: "App integration", symbol: "connection" },
  agent: { title: "Assistant", symbol: "assistants" },
};

export const kindTitle = (kind: string): string => kinds[kind]?.title ?? "Device";
export const isPhone = (kind: string): boolean => kind === "ios" || kind === "android";

/** What a computer's own name says about its shape. */
const DESKTOP = /\b(?:imac|mac (?:mini|studio|pro)|desktop|tower|workstation|server)\b/iu;
const LAPTOP = /\b(?:macbook|laptop|notebook|thinkpad)\b/iu;

const markId = (kind: string): string => `device-mark-${kind}`;
const MAX_MARK_BYTES = 64 * 1024;

/** How each kind of device is drawn: with its platform's own mark once the library sent it. */
export class DeviceIcons extends Model {
  readonly #app: App;

  constructor(app: App) {
    super();
    this.#app = app;
    for (const [kind, { mark }] of Object.entries(kinds)) if (mark) void this.#load(kind, mark);
  }

  icon(kind: string): Icon {
    const { symbol, mark } = kinds[kind] ?? { symbol: "devices" as const };
    const id = markId(kind);
    if (!mark || !this.#app.runtime.hasAsset(id)) return { symbol };
    // Apple's mark is black, so it takes the colour of the text around it.
    return { symbol, asset: id, ...(kind === "ios" ? { template: true } : {}) };
  }

  /** One device of the list. A computer is drawn as its name says, this one as the system does. */
  device({ id, kind, name }: DeviceRow): Icon {
    if (kind !== "collector" && id !== thisDevice(this.#app)) return this.icon(kind);
    const { portable } = this.#app.readiness;
    const known = id === thisDevice(this.#app) ? portable : undefined;
    const desktop = known === undefined ? DESKTOP.test(name) && !LAPTOP.test(name) : !known;
    return { symbol: desktop ? "computer" : "laptop" };
  }

  async #load(kind: string, mark: string): Promise<void> {
    const { runtime, library } = this.#app;
    if (runtime.hasAsset(markId(kind))) return;
    try {
      const { mime, data } = await library.api.file(`/portal/img/${mark}`, {
        maxBytes: MAX_MARK_BYTES,
      });
      if (this.disposed || mime !== "image/svg+xml") return;
      runtime.asset(mime, data, markId(kind));
      this.changed();
    } catch {
      // The symbol says the same.
    }
  }
}

/** Needs a new connection to go on, unlike a device its owner removed. */
export const needsReconnecting = (device: DeviceRow): boolean => device.needsPairing === true;
export const isRemoved = (device: DeviceRow): boolean =>
  device.revokedAt != null && !needsReconnecting(device);

/** The library no longer accepts what this computer collects: it was removed, or has to pair again. */
export function collectorRefused(app: App): boolean {
  const { library, state } = app.session;
  const id = library?.api.connection.collectorDeviceId;
  // Where the library lives, its own collector connects again by itself.
  if (!library?.devices || id === undefined || state?.mode === "home") return false;
  const device = library.devices.find((row) => row.id === id);
  return device !== undefined && (needsReconnecting(device) || isRemoved(device));
}

/** This computer in the list of devices: what collects here, or what only uses the library. */
export const thisDevice = (app: App): string | undefined => {
  const { collectorDeviceId, deviceId } = app.library.api.connection;
  return collectorDeviceId ?? deviceId;
};

/**
 * The devices their owner connected, the one that needs something first. The credential this
 * application itself uses is left out where this computer has a row of its own.
 */
export function listedDevices(app: App, devices: readonly DeviceRow[]): DeviceRow[] {
  const { deviceId } = app.library.api.connection;
  const here = thisDevice(app);
  return devices
    .filter(
      (device) =>
        !isRemoved(device) &&
        !(device.kind === "cli" && device.name === "bootstrap") &&
        !(device.id === deviceId && deviceId !== here),
    )
    .toSorted(
      (a, b) =>
        Number(needsReconnecting(b)) - Number(needsReconnecting(a)) ||
        Number(b.online === true) - Number(a.online === true) ||
        a.name.localeCompare(b.name),
    );
}
