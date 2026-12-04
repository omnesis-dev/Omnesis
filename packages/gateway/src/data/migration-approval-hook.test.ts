// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { addApprovalHookAttribution } from "./migration-approval-hook.js";

it("adds service attribution idempotently while preserving historical approval decisions", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE subscription_approvals (
      id TEXT PRIMARY KEY,
      resolved_by TEXT CHECK (resolved_by IS NULL OR resolved_by IN ('policy', 'device', 'operator'))
    );
    INSERT INTO subscription_approvals VALUES ('approval-history', 'device')`);
    addApprovalHookAttribution(db);
    addApprovalHookAttribution(db);
    expect(db.prepare("SELECT * FROM subscription_approvals").get()).toEqual({
      id: "approval-history",
      resolved_by: "device",
      resolved_by_hook: 0,
    });
    db.prepare("INSERT INTO subscription_approvals (id, resolved_by_hook) VALUES (?, 1)").run(
      "approval-hook",
    );
    expect(
      db
        .prepare("SELECT resolved_by, resolved_by_hook FROM subscription_approvals WHERE id = ?")
        .get("approval-hook"),
    ).toEqual({ resolved_by: null, resolved_by_hook: 1 });
  } finally {
    db.close();
  }
});
