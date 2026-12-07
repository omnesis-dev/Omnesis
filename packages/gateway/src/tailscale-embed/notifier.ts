// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { DEFAULT_LOCALE, type SupportedLocale } from "@omnesis/core/i18n";
import { gt } from "../i18n/index.js";
import type { DeviceId, DeviceRecord } from "@omnesis/types";
import type { NotificationPublisher } from "../push/broadcast.js";
import type { JoinRequestView } from "./join-requests.js";

const log = createLogger("gateway:tailscale").child("push");

/** A name a joining machine chose for itself, kept to one short line. */
function bannerName(name: string, locale: SupportedLocale): string {
  const line = name.replace(/[\p{C}\s]+/gu, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || gt(locale, "push.deviceFallback");
}

/**
 * Tells the owner's phones about collectors joining through Tailscale. Only
 * administrators' phones that said they can show these are told, and the
 * joining device never notifies itself.
 */
export class TailscaleJoinNotifier {
  constructor(
    private readonly publisher: NotificationPublisher,
    private readonly devices: () => DeviceRecord[],
    private readonly administrators: () => readonly DeviceId[],
    private readonly locale: () => SupportedLocale = () => DEFAULT_LOCALE,
  ) {}

  private targets(except?: DeviceId): DeviceId[] {
    const administrators = new Set(this.administrators());
    return this.devices()
      .filter(
        (device) =>
          device.id !== except &&
          device.revokedAt === null &&
          device.capabilities.tailscaleJoinNotifications === true &&
          administrators.has(device.id) &&
          (device.kind === "ios" || device.kind === "android"),
      )
      .map((device) => device.id);
  }

  async waiting(request: JoinRequestView): Promise<void> {
    try {
      const targets = this.targets();
      if (targets.length === 0) return;
      const locale = this.locale();
      const where =
        request.machine && request.machine !== request.name
          ? gt(locale, "push.tailscale.waitingWhere", {
              machine: bannerName(request.machine, locale),
            })
          : "";
      await this.publisher.publish(
        {
          kind: "tailscale-join",
          title: gt(locale, "push.tailscale.waitingTitle"),
          body: gt(locale, "push.tailscale.waitingBody", {
            name: bannerName(request.name, locale),
            where,
          }),
          data: {},
          // One banner for whatever is waiting; the list behind the tap is current.
          collapseId: "tailscale-join",
        },
        targets,
        {
          expiresAt: Date.parse(request.expiresAt),
          idempotencyKey: `tailscale-join:${request.id}`,
        },
      );
    } catch {
      log.warn(
        "Join request notification could not be queued; the request is listed in the portal",
      );
    }
  }

  async joined(device: { id: DeviceId; name: string }): Promise<void> {
    try {
      const targets = this.targets(device.id);
      if (targets.length === 0) return;
      const locale = this.locale();
      await this.publisher.publish(
        {
          kind: "tailscale-joined",
          title: gt(locale, "push.tailscale.joinedTitle"),
          body: gt(locale, "push.tailscale.joinedBody", {
            name: bannerName(device.name, locale),
          }),
          data: { deviceId: device.id },
          collapseId: `tailscale-joined:${device.id}`,
        },
        targets,
        { expiresAt: Date.now() + 24 * 60 * 60 * 1000 },
      );
    } catch {
      log.warn("Join notification could not be queued; the device is listed under Devices");
    }
  }
}
