// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Standing migration-idempotency fixture.
 *
 * A deterministic near-head sentinel database is opened twice through the
 * production DB path. The first boot must record the current migration tail
 * while preserving representative seeded activity; the second boot must be a
 * complete no-op. Per-migration tests cover historical table shapes.
 */

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getGrantCapabilities } from "../access/store-rules.js";
import { createDatabase } from "../db.js";
import { KEYED_MIGRATIONS, LATEST_SCHEMA_VERSION, LEGACY_SCHEMA_HEAD } from "./migrations.js";
import {
  buildSeedDatabase,
  SEEDED_SCHEMA_VERSION,
  SEED_DONE_LOOP_ID,
  SEED_GRANT_ID,
  SEED_OPEN_LOOP_ID,
} from "./migration-idempotency-seed.js";
import type { Db } from "./types.js";

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-mig-idem-"));
  dbPath = join(dir, `omnesis-test-${randomUUID()}.db`);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function materialiseSeed(): void {
  const seed = new Database(dbPath) as unknown as Db;
  try {
    buildSeedDatabase(seed);
  } finally {
    seed.close();
  }
}

function userVersion(db: Db): number {
  return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function indexNames(db: Db): Set<string> {
  return new Set(
    db
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name IS NOT NULL",
      )
      .all()
      .map((row) => row.name),
  );
}

describe("migration-idempotency standing fixture", () => {
  test("the seed remains several versions behind head", () => {
    expect(SEEDED_SCHEMA_VERSION).toBeLessThan(LEGACY_SCHEMA_HEAD);
    expect(LEGACY_SCHEMA_HEAD - SEEDED_SCHEMA_VERSION).toBeGreaterThanOrEqual(3);
  });

  test("first boot upgrades seeded data and installs the current migration tail", () => {
    materialiseSeed();

    const db = createDatabase(dbPath) as unknown as Db;
    try {
      expect(userVersion(db)).toBe(LATEST_SCHEMA_VERSION);
      expect(getGrantCapabilities(db, SEED_GRANT_ID)).toMatchObject([
        { capability: "direct", sourceMode: "all", sourceIds: [] },
      ]);
      expect(getGrantCapabilities(db, SEED_GRANT_ID)[0]?.scopePolicies ?? []).toEqual([]);
      expect(db.prepare("SELECT 1 FROM access_levels").get()).toBeDefined();
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name='access_scope_capabilities'").get(),
      ).toBeDefined();

      const recorded = new Set(
        db
          .prepare<[], { version: number }>("SELECT version FROM schema_migrations")
          .all()
          .map((row) => row.version),
      );
      // The seed's own baseline row, then every migration past it and nothing
      // else — derived rather than listed, so the assertion is about the tail
      // being complete rather than about which version happens to be head.
      const tail = new Set<number>();
      for (let v = SEEDED_SCHEMA_VERSION; v <= LEGACY_SCHEMA_HEAD; v += 1) tail.add(v);
      expect(recorded).toEqual(tail);
      // Then every keyed migration, each recorded once by key.
      expect(
        db
          .prepare<[], { key: string }>("SELECT key FROM applied_migrations ORDER BY key")
          .all()
          .map((row) => row.key),
      ).toEqual(KEYED_MIGRATIONS.map((m) => m.key).sort());

      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_info('temporal_annotations')",
          )
          .all()
          .map((row) => row.name),
      ).not.toContain("thread_conversation_id");

      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('open_loops')")
          .all()
          .map((row) => row.name),
      ).toEqual(
        expect.arrayContaining([
          "origin",
          "accepted",
          "scheduled_for",
          "proposed_change_json",
          "completion_note",
          "resolved_at",
        ]),
      );
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('briefs', 'brief_citations', 'brief_related_loops', 'brief_claims')",
          )
          .all(),
      ).toEqual([]);

      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('devices')")
          .all()
          .map((row) => row.name),
      ).toEqual(
        expect.arrayContaining([
          "push_transport",
          "relay_url",
          "relay_credential",
          "relay_consent_app_id",
          "relay_consented_at",
        ]),
      );
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notifications', 'notification_deliveries') ORDER BY name",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(["notification_deliveries", "notifications"]);

      const loops = db
        .prepare<[], { id: string; state: string; origin: string; accepted: number }>(
          "SELECT id, state, origin, accepted FROM open_loops ORDER BY id",
        )
        .all();
      expect(loops).toEqual([
        { id: SEED_DONE_LOOP_ID, state: "done", origin: "brain", accepted: 0 },
        { id: SEED_OPEN_LOOP_ID, state: "open", origin: "brain", accepted: 0 },
      ]);

      const indexes = indexNames(db);
      expect(indexes).toContain("idx_cognition_runs_retention");
      expect(indexes).toContain("idx_merge_candidates_history");
      expect(indexes).toContain("idx_open_loops_suggested");
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'answer_completion_deliveries'",
          )
          .get()?.name,
      ).toBe("answer_completion_deliveries");
      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('answer_tasks')")
          .all()
          .map((row) => row.name),
      ).toEqual(
        expect.arrayContaining(["completion_device_id", "completion_native_conversation_id"]),
      );
      expect(indexes).toContain("idx_open_loops_active_importance_page");
      expect(indexes).toContain("idx_cognition_runs_status_kind_scheduled_page");
      expect(indexes).toContain("idx_answer_approvals_page");
      expect(indexes).toContain("idx_subscription_approvals_page");
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_info('subscription_approvals')",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(expect.arrayContaining(["privacy_review_json", "disclosure_categories_json"]));
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_info('subscription_grants')",
          )
          .all()
          .map((row) => row.name),
      ).toContain("disclosure_categories_json");

      const removedDocumentColumns = db
        .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('removed_documents')")
        .all()
        .map((row) => row.name);
      expect(removedDocumentColumns).toContain("original_document_id");

      const cognitionRunColumns = db
        .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('cognition_runs')")
        .all()
        .map((row) => row.name);
      expect(cognitionRunColumns).toContain("failure_code");

      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'source_watermarks'",
          )
          .all(),
      ).toHaveLength(1);

      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_info('temporal_annotation_evidence')",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(["annotation_id", "position", "document_id", "quote", "broken_at"]);

      expect(
        db
          .prepare<[], { scope: string }>("SELECT scope FROM mutable_list_revisions ORDER BY scope")
          .all()
          .map((row) => row.scope),
      ).toEqual(["cognition-coverage", "cognition-runs", "link-declarations", "product-loops"]);
    } finally {
      db.close();
    }
  });

  test("second boot is a no-op with no row or migration-history churn", () => {
    materialiseSeed();

    const first = createDatabase(dbPath) as unknown as Db;
    let firstLoops: Array<Record<string, unknown>>;
    let firstMigrationCount: number;
    let firstApplied: unknown[];
    let firstCapabilities: ReturnType<typeof getGrantCapabilities>;
    try {
      firstCapabilities = getGrantCapabilities(first, SEED_GRANT_ID);
      firstLoops = first
        .prepare<[], Record<string, unknown>>(
          "SELECT id, state, origin, accepted, created_at, last_update FROM open_loops ORDER BY id",
        )
        .all();
      firstMigrationCount = first
        .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM schema_migrations")
        .get()!.count;
      firstApplied = first.prepare("SELECT * FROM applied_migrations ORDER BY key").all();
    } finally {
      first.close();
    }

    const second = createDatabase(dbPath) as unknown as Db;
    try {
      expect(userVersion(second)).toBe(LATEST_SCHEMA_VERSION);
      expect(getGrantCapabilities(second, SEED_GRANT_ID)).toEqual(firstCapabilities);
      expect(
        second
          .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM schema_migrations")
          .get()!.count,
      ).toBe(firstMigrationCount);
      expect(second.prepare("SELECT * FROM applied_migrations ORDER BY key").all()).toEqual(
        firstApplied,
      );
      expect(
        second
          .prepare<[], Record<string, unknown>>(
            "SELECT id, state, origin, accepted, created_at, last_update FROM open_loops ORDER BY id",
          )
          .all(),
      ).toEqual(firstLoops);
    } finally {
      second.close();
    }
  });

  test("the seed materialises a readable on-disk near-head database", () => {
    materialiseSeed();
    expect(statSync(dbPath).size).toBeGreaterThan(0);

    const raw = new Database(dbPath, { readonly: true }) as unknown as Db;
    try {
      expect(userVersion(raw)).toBe(SEEDED_SCHEMA_VERSION);
      expect(
        raw
          .prepare("SELECT source_mode,source_ids FROM access_grant_capabilities WHERE grant_id=?")
          .get(SEED_GRANT_ID),
      ).toEqual({ source_mode: "all", source_ids: "[]" });
      expect(
        raw
          .prepare(
            "SELECT name FROM sqlite_master WHERE name IN ('access_levels','access_scope_capabilities','answer_task_scope')",
          )
          .all(),
      ).toEqual([]);
      expect(
        raw.prepare("SELECT name FROM pragma_table_info('oauth_refresh_tokens')").all(),
      ).toEqual(
        expect.arrayContaining([{ name: "replacement_ciphertext" }, { name: "retry_until" }]),
      );
      const columns = raw
        .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('open_loops')")
        .all()
        .map((row) => row.name);
      expect(columns).toContain("decay_check_count");
      expect(columns).not.toContain("origin");
    } finally {
      raw.close();
    }
  });
});
