// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { labFeatureEnabled } from "../lab/store.js";
import { pendingWatchApprovalSql, watchApprovalIsActionable } from "./watch-approval-delivery.js";
import type { DeviceId, DeviceRecord } from "@omnesis/types";
import type { NotificationPublisher } from "./broadcast.js";
import type { Db } from "../data/types.js";

const log = createLogger("gateway:subscriptions:push");

/** Pending watch decisions use the same durable content-free wake and claim path as Answers. */
export class WatchApprovalNotifier {
  private draining: Promise<void> | null = null;
  private requested = false;

  constructor(
    private readonly deps: {
      db: Db;
      tasks?: () => ReadonlyMap<string, string>;
      publisher: NotificationPublisher;
      devices(): DeviceRecord[];
      administrators(): readonly DeviceId[];
      now?(): number;
    },
  ) {}

  drain(): Promise<void> {
    // A second approval can settle while the first publication awaits the
    // writer. Re-read after that batch so it need not wait for a sweep.
    this.requested = true;
    this.draining ??= this.drainRequested();
    return this.draining;
  }

  private async drainRequested(): Promise<void> {
    try {
      while (this.requested) {
        this.requested = false;
        await this.run();
      }
    } finally {
      this.draining = null;
    }
  }

  private async run(): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    if (!labFeatureEnabled(this.deps.db, "watches")) return;
    const administrators = new Set(this.deps.administrators());
    const targets = this.deps
      .devices()
      .filter(
        (device) =>
          device.revokedAt === null &&
          administrators.has(device.id) &&
          device.capabilities.watchApprovalNotifications === true &&
          (device.kind === "ios" || device.kind === "android"),
      )
      .map((device) => device.id);
    if (targets.length === 0) return;
    // A service can approve a subscription without confirming its task.
    // The task has its own identity and opens the watch, never a decided request.
    for (const [watchId, hookId] of this.deps.tasks?.() ?? []) {
      const key = `watch-task:${hookId}`;
      if (
        this.deps.db.prepare("SELECT 1 FROM notifications WHERE collapse_id = ? LIMIT 1").get(key)
      )
        continue;
      try {
        await this.deps.publisher.publish(
          {
            kind: "watch",
            title: "Watch delivery needs your approval",
            body: "Open Omnesis to confirm or remove a Claude task.",
            data: { watchId },
            collapseId: key,
          },
          targets,
          { idempotencyKey: key },
        );
      } catch {
        log.warn("Could not queue a watch delivery decision");
      }
    }
    // A retained publication outlives its approval (both have a seven-day maximum),
    // so this skips confirmed and unconfirmed deliveries alike, including after restart.
    const pending = this.deps.db
      .prepare<[number], { id: string; expires_at: number }>(
        `SELECT a.id, a.expires_at FROM (SELECT ? AS now) clock
        CROSS JOIN subscription_approvals a JOIN subscriptions s ON s.id = a.subscription_id
        WHERE ${pendingWatchApprovalSql("a", "s", "clock.now")}
          AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.collapse_id = 'watch-approval:' || a.id)
        ORDER BY a.created_at, a.id LIMIT 50`,
      )
      .all(now);
    for (const approval of pending) {
      if (!watchApprovalIsActionable(this.deps.db, approval.id, this.deps.now?.() ?? Date.now()))
        continue;
      try {
        await this.deps.publisher.publish(
          {
            kind: "privacy-approval",
            title: "Watch approval needed",
            body: "Open Omnesis to review a watch.",
            data: { approvalId: approval.id, approvalKind: "watch" },
            collapseId: `watch-approval:${approval.id}`,
          },
          targets,
          { expiresAt: approval.expires_at, idempotencyKey: `watch-approval:${approval.id}` },
        );
      } catch {
        log.warn("Could not queue a watch approval notification; the decision remains in Watches");
      }
    }
  }
}
