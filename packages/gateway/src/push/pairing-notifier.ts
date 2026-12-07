// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { DEFAULT_LOCALE, type SupportedLocale } from "@omnesis/core/i18n";
import { gt, type GatewayI18nKey } from "../i18n/index.js";
import type { DeviceEnrollmentSignIn, DeviceId, DeviceKind, DeviceRecord } from "@omnesis/types";
import type { NotificationPublisher } from "./broadcast.js";

const log = createLogger("gateway:pairing:push");

/** The name a joining device chose for itself, kept to one short line. */
function bannerName(name: string): string | null {
  const line = name.replace(/\p{C}+/gu, " ").trim();
  if (!line) return null;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * What the banner calls a device: the name it chose, else what kind of device it is. Both come
 * from the device, so they only describe it; the code on the approval screen is the check.
 */
function deviceLabel(
  name: string | undefined,
  kind: string | undefined,
  locale: SupportedLocale,
): string {
  const named = bannerName(name ?? "");
  if (named) return named;
  if (kind && Object.hasOwn(KIND_LABEL_KEYS, kind)) {
    return gt(locale, KIND_LABEL_KEYS[kind]!);
  }
  return gt(locale, "push.deviceFallback");
}

// What to call a device that sent no printable name of its own.
const KIND_LABEL_KEYS: Record<string, GatewayI18nKey> = {
  ios: "push.kind.ios",
  android: "push.kind.android",
  collector: "push.kind.collector",
  cli: "push.kind.cli",
  portal: "push.kind.portal",
};

/** Only already authorized administrators may be prompted to review device enrollment. */
export class PairingNotifier {
  constructor(
    private readonly publisher: NotificationPublisher,
    private readonly devices: () => DeviceRecord[],
    private readonly administrators: () => readonly DeviceId[],
    private readonly locale: () => SupportedLocale = () => DEFAULT_LOCALE,
  ) {}

  /**
   * Tell the owner a device joined with nobody approving it, so a join they did
   * not make is seen while it can still be undone. Goes to every administrator's
   * phone but the new device itself. Carries nothing a lock screen should not.
   */
  async notifyJoined(joined: {
    deviceId: DeviceId;
    name: string;
    kind: DeviceKind;
    signIn: DeviceEnrollmentSignIn | null;
  }): Promise<void> {
    try {
      const administrators = new Set(this.administrators());
      const targets = this.devices()
        .filter(
          (device) =>
            device.id !== joined.deviceId &&
            device.revokedAt === null &&
            // The builds that route pairing requests route this kind too; an
            // older app would only claim a notification it cannot open.
            device.capabilities.pairingNotifications === true &&
            administrators.has(device.id) &&
            (device.kind === "ios" || device.kind === "android"),
        )
        .map((device) => device.id);
      if (targets.length === 0) return;
      await this.publisher.publish(
        {
          kind: "device-joined",
          title: gt(this.locale(), "push.pairing.joinedTitle"),
          body: gt(this.locale(), "push.pairing.joinedBody", {
            device: deviceLabel(joined.name, joined.kind, this.locale()),
          }),
          // Opens that device, where it can be removed.
          data: { deviceId: joined.deviceId },
          collapseId: `device-joined:${joined.deviceId}`,
        },
        targets,
        // No idempotency key: a reinstall on the same row is a new join worth
        // telling the owner about, and the collapse id replaces the older banner.
        // A day-old notice of a join is no longer news.
        { expiresAt: Date.now() + 24 * 60 * 60 * 1000 },
      );
    } catch {
      log.warn("Join notification could not be queued; the device is listed under Devices");
    }
  }

  /**
   * Asks the owner's phones about a device waiting for approval. `name` and `kind` are what the
   * device says about itself; the banner only describes it, and opening it (`requestId`) shows
   * the request with the code to compare. There is no approve action on the notification.
   */
  async notify(request: {
    requestId: string;
    expiresAt: number;
    name?: string;
    kind?: string;
  }): Promise<void> {
    if (request.expiresAt <= Date.now()) return;
    try {
      const administrators = new Set(this.administrators());
      const targets = this.devices()
        .filter(
          (device) =>
            device.revokedAt === null &&
            device.capabilities.pairingNotifications === true &&
            administrators.has(device.id) &&
            (device.kind === "ios" || device.kind === "android"),
        )
        .map((device) => device.id);
      if (targets.length === 0) return;
      await this.publisher.publish(
        {
          kind: "device-pairing",
          title: gt(this.locale(), "push.pairing.requestTitle"),
          body: gt(this.locale(), "push.pairing.requestBody", {
            device: deviceLabel(request.name, request.kind, this.locale()),
          }),
          data: { requestId: request.requestId },
          collapseId: `device-pairing:${request.requestId}`,
        },
        targets,
        { expiresAt: request.expiresAt, idempotencyKey: `device-pairing:${request.requestId}` },
      );
    } catch {
      log.warn(
        "Pairing notification could not be queued; the request remains available on trusted devices",
      );
    }
  }
}
