// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { SCOPE_ADMIN, type DeviceId } from "@omnesis/types";
import { connectionWatchAuthoritySql } from "../subscriptions/connection-owner.js";
import { hostWatchAgentOfColumns, watchKeeperLive } from "../subscriptions/host-watch-agent.js";
import { labFeatureEnabled } from "../lab/store.js";
import type { Db } from "../data/types.js";

/** Indexed current-request predicate, shared by the producer, wake queue and claims. */
export function pendingWatchApprovalSql(
  approval: string,
  subscription: string,
  now: string,
): string {
  return `${approval}.status = 'pending' AND ${approval}.owner_notification_ready_at IS NOT NULL AND ${approval}.expires_at > ${now}
    AND ${subscription}.status = 'pending_approval' AND ${subscription}.current_revision = ${approval}.revision
    AND (${subscription}.expires_at IS NULL OR ${subscription}.expires_at > ${now})
    AND (${subscription}.access_grant_id IS NULL OR ${connectionWatchAuthoritySql(`${subscription}.access_grant_id`).replace("?", now)})
    AND (${subscription}.integration_device_id IS NULL OR EXISTS (SELECT 1 FROM devices wd WHERE wd.id = ${subscription}.integration_device_id AND wd.revoked_at IS NULL))`;
}

export function watchApprovalIsActionable(db: Db, approvalId: string, now: number): boolean {
  if (!labFeatureEnabled(db, "watches")) return false;
  const row = db
    .prepare<
      [number, string],
      {
        access_grant_id: string | null;
        host_issuer: string | null;
        host_person: string | null;
        host_agent: string | null;
      }
    >(
      `SELECT s.access_grant_id, s.host_issuer, s.host_person, s.host_agent FROM (SELECT ? AS now) clock
      JOIN subscription_approvals a ON a.id = ? JOIN subscriptions s ON s.id = a.subscription_id
      WHERE ${pendingWatchApprovalSql("a", "s", "clock.now")}`,
    )
    .get(now, approvalId);
  return (
    row !== undefined &&
    (row.access_grant_id === null ||
      watchKeeperLive(db, row.access_grant_id, hostWatchAgentOfColumns(row), now))
  );
}

export function watchApprovalRecipientSql(device: string, now: string): string {
  return `EXISTS (SELECT 1 FROM devices recipient WHERE recipient.id = ${device} AND recipient.revoked_at IS NULL
    AND recipient.kind IN ('ios', 'android')
    AND CASE WHEN json_valid(recipient.capabilities) THEN json_type(recipient.capabilities, '$.watchApprovalNotifications') = 'true' ELSE 0 END
    AND EXISTS (SELECT 1 FROM tokens t WHERE t.device_id = recipient.id AND (t.expires_at IS NULL OR t.expires_at >= ${now})
      AND EXISTS (SELECT 1 FROM json_each(t.scopes) WHERE value = '${SCOPE_ADMIN}')))`;
}

export function watchApprovalRecipientAllowed(db: Db, deviceId: DeviceId, now: number): boolean {
  return (
    db
      .prepare<[string, number], { allowed: number }>(
        `SELECT 1 AS allowed FROM (SELECT ? AS device, ? AS now) clock WHERE ${watchApprovalRecipientSql("clock.device", "clock.now")}`,
      )
      .get(deviceId, now)?.allowed === 1
  );
}

/** Both the current device registration and this individual claim must support the route. */
export function suppressUnsupportedWatchApprovalReminders(
  db: Db,
  deviceId: DeviceId,
  now: number,
  supported: boolean,
): void {
  const waiting = db
    .prepare<[string], { present: number }>(
      `SELECT 1 AS present FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
    WHERE d.device_id=? AND n.kind='privacy-approval' AND CASE WHEN json_valid(n.route_data) THEN json_extract(n.route_data, '$.approvalKind')='watch' ELSE 0 END
      AND d.state IN ('pending','leased') LIMIT 1`,
    )
    .get(deviceId);
  if (!waiting) return;
  if (supported && watchApprovalRecipientAllowed(db, deviceId, now)) return;
  db.prepare(
    `UPDATE notification_deliveries SET state='superseded', leased_until=NULL,
    wake_state='terminal', wake_lease_token=NULL, wake_leased_until=NULL, wake_next_attempt_at=NULL
    WHERE device_id=? AND notification_id IN (SELECT id FROM notifications WHERE kind='privacy-approval'
      AND CASE WHEN json_valid(route_data) THEN json_extract(route_data, '$.approvalKind') = 'watch' ELSE 0 END)
      AND (state='pending' OR (state='leased' AND leased_until<=?))`,
  ).run(deviceId, now);
}

/** Short writer-only settlement marker; a concurrent resolution makes this a no-op. */
export function markWatchApprovalNotificationReady(
  db: Db,
  input: { subscriptionId: string; revision: number; now: number },
): void {
  db.prepare(
    "UPDATE subscription_approvals SET owner_notification_ready_at = ? WHERE subscription_id = ? AND revision = ? AND status = 'pending' AND owner_notification_ready_at IS NULL",
  ).run(input.now, input.subscriptionId, input.revision);
}
