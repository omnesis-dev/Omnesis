// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLabFlag } from "../lab/store.js";
import { startFilterCopyGeneration } from "../indexer/filter-copy.js";
import {
  reconcileSourceFilterIndexing,
  sourceFilterIndexingActive,
  sourceFilterIndexingState,
} from "./filter-indexing.js";
import { settleFilterValues, writeDocumentFilterValues } from "./filter-values.js";
import {
  insertDocument,
  LEDGER_PROFILE,
  openFilterFixture,
  publishProfile,
  type FilterFixture,
} from "./filter-test-utils.js";
import { installLegacyScopeFloor, removeUnusedLegacyScopeFloor } from "./scope-storage-floor.js";
import type { Db } from "../data/types.js";

const SOURCE = "ledger:north";
let fixture: FilterFixture;
let db: Db;

const count = (table: string): number =>
  db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;

function addRecord(id: string): void {
  insertDocument(db, {
    id,
    sourceId: SOURCE,
    version: 3,
    metadata: { labelIds: ["inbox"] },
  });
}

function saveFilterRow(): void {
  installLegacyScopeFloor(db);
  db.prepare(
    `INSERT INTO access_scope_capabilities
       (owner_kind, owner_id, capability, source_mode, source_ids, filter_revision, policies)
     VALUES ('level', 'level-1', 'answer', 'all', '[]', 1, '[]')`,
  ).run();
  db.prepare(
    `INSERT INTO access_scope_policy_sources (owner_kind, owner_id, capability, source_id)
     VALUES ('level', 'level-1', 'answer', ?)`,
  ).run(SOURCE);
}

const accessTableTriggers = (): string[] =>
  db
    .prepare<[], { name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'trigger'
         AND tbl_name IN ('access_levels', 'access_grants',
                          'access_level_capabilities', 'access_grant_capabilities')
       ORDER BY name`,
    )
    .all()
    .map((row) => row.name)
    .filter((name) => name.startsWith("scope_") || name.startsWith("access_scope_"));

beforeEach(() => {
  fixture = openFilterFixture({ filterIndexing: false });
  db = fixture.db;
  publishProfile(db, "ledger", 3, LEDGER_PROFILE);
});

afterEach(() => {
  fixture.close();
  vi.unstubAllEnvs();
});

describe("source filter indexing", () => {
  it("is off on a fresh database: records written queue nothing and get no rows", () => {
    expect(sourceFilterIndexingActive(db)).toBe(false);
    addRecord("doc-1");
    writeDocumentFilterValues(db, [
      {
        id: "doc-1",
        providerId: SOURCE,
        sourceId: SOURCE,
        externalId: "doc-1",
        streamId: "",
        sourceVersion: 3,
        metadata: JSON.stringify({ labelIds: ["inbox"] }),
      },
    ]);
    expect(count("document_filter_value_queue")).toBe(0);
    expect(count("document_filter_records")).toBe(0);
  });

  it("stays off with experimental mode alone, and off with the opt-in alone", () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    expect(reconcileSourceFilterIndexing(db).active).toBe(false);
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    setLabFlag(db, "sourceFilters", true);
    expect(reconcileSourceFilterIndexing(db).active).toBe(false);
  });

  it("turning it on cuts every record written while it was off", () => {
    addRecord("doc-1");
    addRecord("doc-2");
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "sourceFilters", true);
    expect(reconcileSourceFilterIndexing(db)).toEqual({ active: true, generation: 1 });
    settleFilterValues(db);
    expect(count("document_filter_records")).toBe(2);
    addRecord("doc-3");
    expect(count("document_filter_value_queue")).toBe(1);
  });

  it("a saved filter keeps it on after the opt-in is turned off; each restart starts a new generation", () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "sourceFilters", true);
    reconcileSourceFilterIndexing(db);
    saveFilterRow();
    setLabFlag(db, "sourceFilters", false);
    expect(reconcileSourceFilterIndexing(db)).toEqual({ active: true, generation: 1 });

    db.prepare("DELETE FROM access_scope_policy_sources").run();
    expect(reconcileSourceFilterIndexing(db)).toEqual({ active: false, generation: 1 });
    setLabFlag(db, "sourceFilters", true);
    expect(reconcileSourceFilterIndexing(db)).toEqual({ active: true, generation: 2 });
    expect(sourceFilterIndexingState(db).generation).toBe(2);
  });
});

describe("an account removed while indexing was off", () => {
  it("has its filter rows collected once indexing is on again", () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "sourceFilters", true);
    reconcileSourceFilterIndexing(db);
    addRecord("doc-1");
    settleFilterValues(db);
    expect(count("document_filter_slots")).toBeGreaterThan(0);

    setLabFlag(db, "sourceFilters", false);
    reconcileSourceFilterIndexing(db);
    db.prepare("DELETE FROM documents WHERE source_id = ?").run(SOURCE);
    setLabFlag(db, "sourceFilters", true);
    reconcileSourceFilterIndexing(db);
    settleFilterValues(db);

    expect(count("document_filter_slots")).toBe(0);
    expect(count("document_filter_value_sources")).toBe(0);
  });
});

describe("the index copy's generation", () => {
  it("starts every source over when the corpus's generation moves, and only then", () => {
    const sources = () =>
      fixture.indexDb
        .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM index_filter_sources")
        .get()!.n;
    const record = () =>
      fixture.indexDb
        .prepare(
          `INSERT OR REPLACE INTO index_filter_sources (source_id, declaration) VALUES (?, 'd')`,
        )
        .run(SOURCE);
    startFilterCopyGeneration(fixture.indexDb, 1);
    record();
    startFilterCopyGeneration(fixture.indexDb, 1);
    expect(sources()).toBe(1);
    startFilterCopyGeneration(fixture.indexDb, 2);
    expect(sources()).toBe(0);
  });
});

describe("the triggers on the access tables", () => {
  it("are absent until the first saved filter, then installed once", () => {
    expect(accessTableTriggers()).toEqual([]);
    saveFilterRow();
    const installed = accessTableTriggers();
    expect(installed).toContain("scope_legacy_level_insert");
    expect(installed).toContain("access_scope_level_delete");
    installLegacyScopeFloor(db);
    expect(accessTableTriggers()).toEqual(installed);
  });

  it("are removed from a database that holds no saved filter, and kept where one is saved", () => {
    installLegacyScopeFloor(db);
    removeUnusedLegacyScopeFloor(db);
    expect(accessTableTriggers()).toEqual([]);
    saveFilterRow();
    removeUnusedLegacyScopeFloor(db);
    expect(accessTableTriggers()).toContain("scope_legacy_level_insert");
  });
});
