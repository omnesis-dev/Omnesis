// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createDatabase } from "../db.js";
import { desktopRestoreReviewedTables, desktopRestoreTablePolicy } from "./authority-policy.js";

test("every real current gateway table has an explicitly reviewed restore policy", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-restore-policy-"));
  const db = createDatabase(join(dir, "current.db"), { encryptionKey: randomBytes(32) });
  try {
    const tables = db
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map(({ name }) => name);
    expect(tables.length).toBeGreaterThan(200);
    expect(desktopRestoreReviewedTables()).toEqual(tables);
    for (const name of tables) expect(() => desktopRestoreTablePolicy(name)).not.toThrow();
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("every kept row finds its parent row in the same library", () => {
  const origin = (table: string): "destination" | "backup" | "both" | "neither" => {
    switch (desktopRestoreTablePolicy(table)) {
      case "keep-target":
        return "destination";
      case "import-data":
      case "pause-data":
      case "pause-sources":
      case "review-memberships":
        return "backup";
      case "reconcile-devices":
        return "both";
      case "reconcile-retirements":
      case "discard-work":
      case "rebuild-derived":
        return "neither";
    }
  };
  const dir = mkdtempSync(join(tmpdir(), "omnesis-restore-parents-"));
  const db = createDatabase(join(dir, "current.db"), { encryptionKey: randomBytes(32) });
  try {
    const orphans = desktopRestoreReviewedTables().flatMap((child) =>
      (db.pragma(`foreign_key_list("${child}")`) as Array<{ table: string }>)
        .filter(({ table: parent }) => {
          const [from, to] = [origin(child), origin(parent)];
          return from !== "neither" && to !== "both" && from !== to;
        })
        .map(({ table: parent }) => `${child} -> ${parent}`),
    );
    // The restore deletes evidence whose document the backup does not hold.
    expect(orphans).toEqual(["subscription_firing_evidence -> documents"]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("an unknown table, virtual table or injected name fails closed", () => {
  for (const name of [
    "future_device_credentials",
    "attacker_virtual_table",
    "documents; DROP TABLE tokens",
    "sqlite_master",
    "__proto__",
  ]) {
    expect(() => desktopRestoreTablePolicy(name)).toThrow("without a reviewed restore policy");
  }
});
test("authentication, account trust, consent and access authority always come from the target", () => {
  for (const name of [
    "tokens",
    "sessions",
    "pairing_redemption_receipts",
    "revoked_device_keys",
    "access_principals",
    "access_grants",
    "access_grant_capabilities",
    "principal_credentials",
    "oauth_clients",
    "oauth_access_tokens",
    "oauth_refresh_tokens",
    "oauth_execution_bindings",
    "privacy_policy_state",
    "privacy_policy_versions",
    "privacy_policy_families",
    "answer_approvals",
    "answer_tasks",
    "answer_task_scope",
    "answer_task_scope_documents",
    "answer_workflow_grants",
    "subscription_grants",
    "lab_features",
  ]) {
    expect(desktopRestoreTablePolicy(name)).toBe("keep-target");
  }
});
test("no copied pending work can deliver private content or delete restored records", () => {
  for (const name of [
    "device_pairings",
    "answer_completion_deliveries",
    "subscription_deliveries",
    "subscription_firing_answer_authorities",
    "notification_deliveries",
    "oauth_authorization_requests",
    "storage_cleanup_jobs",
    "storage_trim_jobs",
    "storage_trim_job_cascades",
    "storage_source_incarnations",
    "storage_retention_bindings",
    "source_stream_cleanups",
    "source_mode_transitions",
    "snapshot_absence_cascade_outbox",
    "knowledge_work",
    "knowledge_cascade_jobs",
    "knowledge_owner_changes",
    "knowledge_owner_retire_guard",
    "knowledge_owner_withdraw_guard",
    "knowledge_owner_write_guard",
    "knowledge_cue_pending",
    "knowledge_root_changes",
    "knowledge_routing_hints",
    "note_agent_handoffs",
    "membership_inventory_stages",
    "watch_compile_estimates",
  ]) {
    expect(desktopRestoreTablePolicy(name)).toBe("discard-work");
  }
  expect(desktopRestoreTablePolicy("note_share_items")).toBe("pause-data");
  expect(desktopRestoreTablePolicy("note_agent_runs")).toBe("pause-data");
  expect(desktopRestoreTablePolicy("knowledge_candidates")).toBe("pause-data");
});
test("source identities and personal history have separate review and data policies", () => {
  expect(desktopRestoreTablePolicy("devices")).toBe("reconcile-devices");
  expect(desktopRestoreTablePolicy("sources")).toBe("pause-sources");
  expect(desktopRestoreTablePolicy("source_devices")).toBe("review-memberships");
  for (const name of [
    "documents",
    "people",
    "note_entries",
    "note_shares",
    "note_share_removed",
    "knowledge_nodes",
    "knowledge_revisions",
    "doc_annotations",
    "temporal_annotations",
    "sync_state",
  ])
    expect(desktopRestoreTablePolicy(name)).toBe("import-data");
  expect(desktopRestoreTablePolicy("near_dup_signatures")).toBe("rebuild-derived");
  for (const name of [
    "conversation_evidence_projections",
    "knowledge_cue_owners",
    "knowledge_cues",
    "knowledge_temporal_document_epochs",
    "knowledge_temporal_epoch_reset",
  ])
    expect(desktopRestoreTablePolicy(name)).toBe("rebuild-derived");
});
