// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Tells the owner that a source has gone silent, and asks about a device that
 * has been silent for so long it may no longer be in use.
 *
 * One device going away stops every source it reads, so its sources are told
 * together. Each outage is told once: the stamp is compared with the date the
 * source reaches, so it is spent as soon as the source gets going again.
 */

import { createHash } from "node:crypto";
import { createLogger } from "@omnesis/core";
import { DEFAULT_LOCALE, type SupportedLocale } from "@omnesis/core/i18n";
import { gt } from "../../i18n/index.js";
import {
  isQuiet,
  type SourceFrontierService,
  type StoppedPart,
} from "../../source-frontiers/service.js";
import type { SourceFrontierMark } from "../../data/repositories/SourceFrontierRepository.js";
import type { NotificationMessage } from "@omnesis/core/push";
import type { NotificationPublisher } from "../broadcast.js";
import type { WriteGate } from "../../write-gate.js";

const log = createLogger("gateway:push:source-stopped");

export interface SourceStoppedNotifierOptions {
  frontiers: Pick<SourceFrontierService, "sources" | "stopped" | "watchesWaitingOn">;
  writeGate: Pick<WriteGate, "markSourceFrontier">;
  publisher: Pick<NotificationPublisher, "publish">;
  sourceName: (sourceId: string, sourceType: string) => string;
  /** Something else already tells the owner about this source on this device. */
  toldElsewhere: (part: StoppedPart) => boolean;
  now?: () => number;
  locale?: () => SupportedLocale;
}

const listed = (names: readonly string[], locale: SupportedLocale): string =>
  new Intl.ListFormat(locale, { type: "conjunction" }).format([...new Set(names)].slice(0, 6));

export class SourceStoppedNotifier {
  private readonly now: () => number;

  constructor(private readonly options: SourceStoppedNotifierOptions) {
    this.now = options.now ?? Date.now;
  }

  async scan(): Promise<{ notified: number }> {
    await this.startMissing();
    return { notified: (await this.tellStopped()) + (await this.askQuiet()) };
  }

  /** Time a device that announced reports and never sent one from the first time it is missed. */
  private async startMissing(): Promise<void> {
    for (const { source, currency } of this.options.frontiers.sources()) {
      for (const { deviceId, standard, frontier } of currency.contributors) {
        if (standard !== "clock" && !frontier)
          await this.mark(source.id, deviceId, "stopped-told", null);
      }
    }
  }

  private async tellStopped(): Promise<number> {
    const untold = this.options.frontiers.stopped().filter((part) => {
      const told = part.contributor.frontier?.stoppedToldAt ?? null;
      return (told === null || told <= (part.since ?? 0)) && !this.options.toldElsewhere(part);
    });
    const byDevice = new Map<string, StoppedPart[]>();
    for (const part of untold) {
      const id = part.contributor.deviceId;
      byDevice.set(id, [...(byDevice.get(id) ?? []), part]);
    }
    const locale = this.options.locale?.() ?? DEFAULT_LOCALE;
    let notified = 0;
    for (const [deviceId, parts] of byDevice) {
      const first = parts[0]!;
      const names = parts.map(({ source }) => this.options.sourceName(source.id, source.type));
      const watches = parts.flatMap((part) => part.watches.map((watch) => watch.name));
      const values = {
        deviceName: first.contributor.deviceName,
        sources: listed(names, locale),
        watches: listed(watches, locale),
      };
      const sent = await this.tell(deviceId, first, "stopped", {
        title: gt(locale, "push.sourceStopped.title"),
        body: gt(
          locale,
          watches.length > 0 ? "push.sourceStopped.holdingBody" : "push.sourceStopped.body",
          values,
        ),
        sourceName: values.sources,
      });
      if (!sent) continue;
      for (const { source } of parts)
        await this.mark(source.id, deviceId, "stopped-told", this.now());
      notified += 1;
    }
    return notified;
  }

  private async askQuiet(): Promise<number> {
    const now = this.now();
    const byDevice = new Map<string, StoppedPart[]>();
    for (const entry of this.options.frontiers.sources()) {
      for (const contributor of entry.currency.contributors) {
        if (!isQuiet(entry, contributor, now) || contributor.frontier?.quietAskedAt != null)
          continue;
        const part = {
          source: entry.source,
          contributor,
          since: contributor.frontier?.checkedThrough ?? null,
          watches: this.options.frontiers.watchesWaitingOn(entry.source.id),
        };
        byDevice.set(contributor.deviceId, [...(byDevice.get(contributor.deviceId) ?? []), part]);
      }
    }
    const locale = this.options.locale?.() ?? DEFAULT_LOCALE;
    let notified = 0;
    for (const [deviceId, parts] of byDevice) {
      const first = parts[0]!;
      const watches = parts.flatMap((part) => part.watches.map((watch) => watch.name));
      const values = {
        deviceName: first.contributor.deviceName,
        watches: listed(watches, locale),
      };
      const sent = await this.tell(deviceId, first, "quiet", {
        title: gt(locale, "push.quietDevice.title", values),
        body: gt(
          locale,
          watches.length > 0 ? "push.quietDevice.holdingBody" : "push.quietDevice.body",
          values,
        ),
        sourceName: this.options.sourceName(first.source.id, first.source.type),
      });
      if (!sent) continue;
      for (const { source } of parts) await this.mark(source.id, deviceId, "quiet-asked", now);
      notified += 1;
    }
    return notified;
  }

  private mark(sourceId: string, deviceId: string, mark: SourceFrontierMark, at: number | null) {
    return this.options.writeGate.markSourceFrontier(sourceId, deviceId, mark, at);
  }

  private async tell(
    deviceId: string,
    part: StoppedPart,
    reason: "stopped" | "quiet",
    text: { title: string; body: string; sourceName: string },
  ): Promise<boolean> {
    const message: NotificationMessage = {
      // Every released app opens the source and names the device for this kind.
      kind: "source-permission",
      title: text.title.slice(0, 256),
      body: text.body.slice(0, 4096),
      data: {
        sourceId: part.source.id,
        affectedDeviceId: deviceId,
        sourceName: text.sourceName.slice(0, 256),
        affectedDeviceName: part.contributor.deviceName.slice(0, 256),
      },
      collapseId: `source-${reason}:${createHash("sha256").update(deviceId).digest("hex").slice(0, 20)}`,
    };
    try {
      await this.options.publisher.publish(message);
      return true;
    } catch (error) {
      log.warn(
        `could not say that ${part.source.id} is ${reason}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
}
