// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { expect, test } from "vitest";
import { createDatabase } from "../db.js";
import { runMigrations, runDowngradeCompatCheck } from "./migrations.js";
import { setSyncState } from "./repositories/SyncStateRepository.js";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";

test("membership authority upgrades an existing keyed store idempotently without cursor resets", () => {
  const db = createDatabase(":memory:");
  try {
    const step = KEYED_MIGRATIONS.find((x) => x.key === "2026-12-03-snapshot-membership-coverage")!;
    db.exec(
      "DROP TRIGGER document_absences_revoke_coverage; DROP TRIGGER replica_claims_revoke_coverage",
    );
    db.exec("DROP TABLE replica_snapshot_observations");
    for (const table of ["document_absences", "replica_deletion_claims"])
      db.exec(`ALTER TABLE ${table} DROP COLUMN membership_coverage`);
    for (const table of ["document_absences", "replica_deletion_claims"])
      db.exec(`ALTER TABLE ${table} DROP COLUMN membership_coverage_nonce`);
    db.prepare("DELETE FROM applied_migrations WHERE key=?").run(step.key);
    setSyncState(db, "invented:drive", { page: 7 });
    const cursors = db.prepare("SELECT * FROM sync_state").all();
    expect(cursors).toHaveLength(1);
    expect(() => runMigrations(db)).not.toThrow();
    expect(() => step.up(db)).not.toThrow();
    for (const table of ["document_absences", "replica_deletion_claims"])
      expect(
        db
          .prepare(
            `SELECT name FROM pragma_table_info('${table}') WHERE name='membership_coverage'`,
          )
          .all(),
      ).toHaveLength(1);
    expect(() =>
      runDowngradeCompatCheck(db, { keyed: KEYED_MIGRATIONS.filter((x) => x !== step) }),
    ).not.toThrow();
    expect(db.prepare("SELECT * FROM sync_state").all()).toEqual(cursors);
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_replica_snapshot_observations_source_device'",
        )
        .all(),
    ).toHaveLength(1);
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('document_absences_revoke_coverage','replica_claims_revoke_coverage')",
        )
        .all(),
    ).toHaveLength(2);
  } finally {
    db.close();
  }
});
