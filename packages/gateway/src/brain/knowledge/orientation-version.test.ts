// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import {
  ownerDataVersion,
  ownerDispatchStamp,
  ownerOrientationVersion,
} from "../../agent/returning-store.js";
import {
  createFreshTestDatabase,
  createFreshTestMemoryDatabase,
} from "../../testing/fresh-database.js";
import { reloadReaderStatistics } from "../../data/planner-statistics.js";
import { installOrientationRevision } from "./orientation-version.js";

const doc = `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,
 source_created_at,source_updated_at,ingested_at,updated_at)
 VALUES ('art','fixture','fixture:lab','a','Gallery','Print lab','v1',1,1,1,1)`;

it("observes committed proof changes from either connection but ignores unrelated writer traffic", () => {
  const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  const db = createFreshTestDatabase(path);
  const writer = new Database(path);
  try {
    const version = ownerOrientationVersion(db);
    const all = ownerDataVersion(db);
    const send = ownerDispatchStamp(db);
    const start = version();
    writer.exec(doc);
    const ready = version();
    expect(ready).toBeGreaterThan(start);
    const original = send();
    expect(original).toBeDefined();
    const initial = all();
    for (const conn of [db, writer]) {
      conn.exec(
        "UPDATE documents SET links_extracted_at=1,people_resolved_at=1,vocabulary_revision=vocabulary_revision+1",
      );
      expect(all()).toBeGreaterThan(initial);
      expect(version()).toBe(ready);
      expect(send()).toEqual(original);
    }
    writer.exec("BEGIN; UPDATE documents SET metadata='{}'");
    expect(version()).toBe(ready);
    writer.exec("ROLLBACK");
    expect(version()).toBe(ready);
    writer.exec("UPDATE documents SET metadata='{\"visible\":false}'");
    expect(version()).toBeGreaterThan(ready);
    expect(send()).not.toEqual(original);
    const changed = version();
    db.exec("UPDATE documents SET metadata='{}'");
    expect(version()).toBeGreaterThan(changed);
    expect(send()).not.toEqual(original);
    const stable = version();
    reloadReaderStatistics(writer);
    const next = version();
    expect(next).toBeGreaterThan(stable);
    writer.exec("UPDATE documents SET links_extracted_at=2");
    expect(version()).toBe(next);
  } finally {
    writer.close();
    db.close();
    rmSync(path, { force: true });
  }
});

it("counts changes that leave the source journal alone and keeps installation idempotent", () => {
  const db = createFreshTestMemoryDatabase();
  try {
    db.exec(doc);
    const version = ownerOrientationVersion(db);
    const before = version();
    installOrientationRevision(db);
    expect(version()).toBe(before);
    for (const sql of [
      "UPDATE documents SET rowid=12",
      "INSERT INTO knowledge_checkpoints VALUES('knowledge:route:palette','{}',1,1)",
      "UPDATE knowledge_checkpoints SET value_json='[]'",
      "DELETE FROM knowledge_checkpoints",
      "INSERT INTO people(id,canonical_name,source,first_seen,last_seen,created_at,updated_at) VALUES('a','A','manual',1,1,1,1),('b','B','manual',1,1,1,1)",
      "UPDATE people SET merged_into='b' WHERE id='a'",
      "UPDATE lab_features SET enabled=1-enabled WHERE id='tasks'",
      "DELETE FROM documents",
    ]) {
      const old = version();
      db.exec(sql);
      expect(version(), sql).toBeGreaterThan(old);
    }
  } finally {
    db.close();
  }
});

it.each(["row", "trigger"] as const)(
  "falls back to every write if the %s is missing, even after startup",
  (part) => {
    const db = createFreshTestMemoryDatabase();
    try {
      const existing = ownerOrientationVersion(db);
      const prior = existing();
      db.exec(
        part === "row"
          ? "DELETE FROM knowledge_reconciliation_revisions WHERE collection='owner_orientation'"
          : "DROP TRIGGER knowledge_orientation_documents_update",
      );
      expect(existing()).not.toBe(prior);
      const fresh = ownerOrientationVersion(db);
      const stamp = ownerDispatchStamp(db);
      const before = [existing(), fresh(), stamp()];
      db.exec("CREATE TEMP TABLE bookkeeping(v); INSERT INTO bookkeeping VALUES(1)");
      expect(existing()).not.toBe(before[0]);
      expect(fresh()).not.toBe(before[1]);
      expect(stamp()).not.toBe(before[2]);
    } finally {
      db.close();
    }
  },
);
