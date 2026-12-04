// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/** An owner prompt becomes publishable only after its initial privacy decision settles. */
export function addWatchApprovalNotificationReadiness(db: Db): void {
  const columns = db
    .prepare<[], { name: string }>("PRAGMA table_info(subscription_approvals)")
    .all();
  if (
    columns.length > 0 &&
    !columns.some((column) => column.name === "owner_notification_ready_at")
  ) {
    db.exec("ALTER TABLE subscription_approvals ADD COLUMN owner_notification_ready_at INTEGER");
  }
}
