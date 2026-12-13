// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { sourceParamsFingerprint } from "@omnesis/core";
import Database from "better-sqlite3";
import { afterEach, expect, test } from "vitest";
import { createDatabase } from "../../db.js";
import { computeSnapshotAbsencePlan, applySnapshotAbsencePlan } from "./AbsenceRepository.js";
import {
  createMembershipInventoryTables,
  membershipInventoryContext,
  appendMembershipInventory,
  inventoryIsSealed,
  invalidateMembershipInventory,
  pruneMembershipInventories,
  type InventoryScope,
} from "./MembershipInventoryRepository.js";
import type { MembershipInventoryPage } from "@omnesis/source-sdk";

const dbs: Database.Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
function fixture(mode = "exclusive") {
  const db = new Database(":memory:");
  dbs.push(db);
  createMembershipInventoryTables(db);
  db.exec(`CREATE TABLE sources(id TEXT PRIMARY KEY,config TEXT,multi_device_mode TEXT,device_id TEXT);
 CREATE TABLE source_devices(source_id TEXT,device_id TEXT,config_override TEXT);
 CREATE TABLE source_wipe_epoch(source_id TEXT,device_id TEXT,epoch INTEGER);
 CREATE TABLE pending_source_pages(source_id TEXT,payload_json TEXT);`);
  db.prepare("INSERT INTO sources VALUES('inventory',NULL,?,'device')").run(mode);
  db.exec("INSERT INTO source_wipe_epoch VALUES('inventory','',1)");
  const scope: InventoryScope = {
    sourceId: "inventory",
    providerId: "fixture",
    deviceId: "device",
    writeEpoch: 1,
    policy: "30d",
  };
  const context = membershipInventoryContext(db, scope);
  const page: MembershipInventoryPage = {
    id: randomUUID(),
    generation: context.generation,
    sequence: 0,
    additions: ["ancient", "current"],
    removals: [],
  };
  const append = (value: MembershipInventoryPage) =>
    db.transaction(() => appendMembershipInventory(db, scope, value))();
  return { db, scope, page, append };
}
test.each(["replicated", "partitioned"])(
  "unsupported %s sources never open empty stages",
  (mode) => {
    const { db, scope } = fixture();
    db.prepare("UPDATE sources SET multi_device_mode=?").run(mode);
    expect(() => membershipInventoryContext(db, scope)).toThrow(/exclusive or handoff/);
    expect(db.prepare("SELECT * FROM membership_inventory_stages").all()).toEqual([]);
  },
);
test("bounded pages advance CAS across healthy attempts; duplicate bodies are immutable", () => {
  const { db, scope, page, append } = fixture();
  const first = append(page)!;
  expect(first.generation).not.toBe(page.generation);
  expect(append(page)).toEqual(first);
  expect(() => append({ ...page, additions: ["substituted"] })).toThrow(/changed during replay/);
  db.exec("UPDATE source_wipe_epoch SET epoch=2");
  scope.writeEpoch = 2;
  expect(membershipInventoryContext(db, scope)).toEqual(first);
  expect(append({ ...page, sequence: 1 })).toBeNull();
  const seal = {
    ...page,
    generation: first.generation,
    sequence: 1,
    additions: ["last-page"],
    removals: ["ancient"],
    seal: true as const,
  };
  const final = append(seal)!;
  expect(final.current).toEqual({ id: page.id, nextSequence: 2, sealed: true });
  expect(append(seal)).toEqual(final);
  expect(inventoryIsSealed(db, scope.sourceId, page.id, final.generation)).toBe(true);
  expect(
    db
      .prepare("SELECT external_id FROM membership_inventory_items ORDER BY external_id")
      .pluck()
      .all(),
  ).toEqual(["current", "last-page"]);
  expect(append({ ...seal, sequence: 2 })).toBeNull();
});
test("retirement and changed scope rotate even without a stage, preventing generation ABA", () => {
  const { db, scope, page, append } = fixture();
  append(page);
  invalidateMembershipInventory(db, scope.sourceId);
  const retired = membershipInventoryContext(db, scope);
  expect(retired.current).toBeUndefined();
  expect(append(page)).toBeNull();
  pruneMembershipInventories(db);
  pruneMembershipInventories(db);
  expect(append(page)).toBeNull();
  expect(append({ ...page, generation: retired.generation })).toBeNull();
  expect(
    db
      .prepare(
        "SELECT source_id,device_id,provider_id,generation,active,cleanup_ready FROM membership_inventory_stages WHERE id=?",
      )
      .get(page.id),
  ).toEqual({
    source_id: "",
    device_id: "",
    provider_id: "",
    generation: "",
    active: 0,
    cleanup_ready: 0,
  });
  db.exec("UPDATE sources SET config='{}'");
  const changed = membershipInventoryContext(db, scope);
  expect(changed.generation).not.toBe(retired.generation);
  expect(changed.current).toBeUndefined();
});
test("unacknowledged journal pins sealed membership across a thirty-day offline gap", () => {
  const { db, scope, page, append } = fixture();
  const final = append({ ...page, seal: true })!;
  db.prepare("INSERT INTO pending_source_pages VALUES(?,?)").run(
    scope.sourceId,
    JSON.stringify({ result: { inventoryPage: { ...page, seal: true } } }),
  );
  const later = Date.now() + 30 * 86400000;
  expect(membershipInventoryContext(db, scope, later)).toEqual(final);
  db.exec("DELETE FROM pending_source_pages");
  expect(membershipInventoryContext(db, scope, later)).toEqual(final);
});
test("append and stage rotation roll back with the surrounding cursor transaction", () => {
  const { db, scope, page } = fixture();
  const before = membershipInventoryContext(db, scope);
  expect(() =>
    db.transaction(() => {
      appendMembershipInventory(db, scope, page);
      throw new Error("cursor failed");
    })(),
  ).toThrow("cursor failed");
  expect(membershipInventoryContext(db, scope)).toEqual(before);
  expect(db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
});
test("large inventory cursor stays constant and retirement reclaims only indexed tranches", () => {
  const { db, scope, page, append } = fixture();
  let generation = page.generation;
  for (let sequence = 0; sequence < 100; sequence++) {
    const result = append({
      ...page,
      generation,
      sequence,
      additions: Array.from({ length: 500 }, (_, i) => `item-${sequence * 500 + i}`),
      seal: sequence === 99 ? true : undefined,
    })!;
    generation = result.generation;
    expect(JSON.stringify(result).length).toBeLessThan(220);
  }
  expect(db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(50000);
  invalidateMembershipInventory(db, scope.sourceId);
  expect(membershipInventoryContext(db, scope).current).toBeUndefined();
  expect(pruneMembershipInventories(db)).toBeLessThanOrEqual(1000);
  expect(db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(49500);
  const plan = db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT rowid FROM membership_inventory_items WHERE stage_id=? LIMIT 500",
    )
    .all(page.id) as { detail: string }[];
  expect(plan.some((row) => row.detail.includes("SEARCH") && row.detail.includes("stage_id"))).toBe(
    true,
  );
});

test("100k raw members use bounded pages and indexed omission planning without retaining a corpus ID array", () => {
  const db = createDatabase(":memory:");
  dbs.push(db);
  db.exec(
    "INSERT INTO devices(id,name,kind,paired_at) VALUES('fixture','Fixture','collector',1); INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at) VALUES('fixture:inventory','fixture','inventory','fixture','exclusive',1,1); INSERT INTO source_wipe_epoch VALUES('fixture:inventory','',1)",
  );
  const scope = {
    sourceId: "fixture:inventory",
    providerId: "fixture",
    deviceId: "fixture",
    writeEpoch: 1,
    policy: "30d",
  };
  const id = randomUUID();
  let generation = membershipInventoryContext(db, scope).generation;
  const insert = db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at) VALUES(?, 'fixture', 'fixture:inventory',?,'Fixture','body',?,'2020-01-01T00:00:00Z','2020-01-01T00:00:00Z','2020-01-01T00:00:00Z','2020-01-01T00:00:00Z')`,
  );
  db.transaction(() => {
    for (let i = 0; i < 100000; i++) insert.run(`doc-${i}`, `item-${i}`, `hash-${i}`);
  })();
  const latencies: number[] = [];
  let contextBytes = 0;
  for (let sequence = 0; sequence < 200; sequence++) {
    const page = {
      id,
      generation,
      sequence,
      additions: Array.from({ length: 500 }, (_, j) => `item-${sequence * 500 + j}`),
      removals: sequence === 199 ? ["item-99999"] : [],
      ...(sequence === 199 ? { seal: true as const } : {}),
    };
    const start = performance.now();
    const result = db.transaction(() => appendMembershipInventory(db, scope, page))()!;
    latencies.push(performance.now() - start);
    generation = result.generation;
    contextBytes = Math.max(contextBytes, JSON.stringify(result).length);
  }
  const before = process.memoryUsage().heapUsed;
  const start = performance.now();
  const plan = computeSnapshotAbsencePlan(
    db,
    "fixture",
    scope.sourceId,
    [],
    { minObservations: 3, minAgeMs: 300, maxMarksPerSnapshot: 10000 },
    {
      inventory: { id, generation },
      observationId: id,
      membershipCoverage: "all-history",
      importPolicy: { config: { sources: { default: { maxAge: "1d" } } } },
    },
  );
  const readerMs = performance.now() - start;
  const heapDelta = process.memoryUsage().heapUsed - before;
  expect(plan.mark.map((mark) => mark.externalId)).toEqual(["item-99999"]);
  expect(plan).toMatchObject({
    storedCount: 100000,
    snapshotCount: 99999,
    missingCount: 0,
    absentCount: 1,
  });
  const writeStart = performance.now();
  const applied = applySnapshotAbsencePlan(db, plan, 1);
  const writerMs = performance.now() - writeStart;
  expect(applied).toEqual({ marked: 1, cleared: 0 });
  expect(contextBytes).toBeLessThan(250);
  const retireStart = performance.now();
  invalidateMembershipInventory(db, scope.sourceId);
  const retireMs = performance.now() - retireStart;
  expect(db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(99999);
  const pruneStart = performance.now();
  const pruned = pruneMembershipInventories(db);
  const pruneMs = performance.now() - pruneStart;
  expect(pruned).toBeLessThanOrEqual(1000);
  expect(db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(99499);
  const queryPlan = db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT d.id,m.external_id,a.document_id,(SELECT json_extract(t.metadata, '$.documentType') FROM documents t INDEXED BY idx_documents_id_document_type WHERE t.id=d.id) AS document_type FROM documents d INDEXED BY idx_documents_provider_source_stream LEFT JOIN membership_inventory_items m ON m.stage_id=? AND m.external_id=d.external_id LEFT JOIN document_absences a ON a.document_id=d.id AND a.generation=0 WHERE d.provider_id=? AND d.source_id=? AND d.stream_id=? ORDER BY d.id`,
    )
    .all(id, "fixture", scope.sourceId, "") as { detail: string }[];
  expect(
    queryPlan.every((row) => !row.detail.includes("SCAN") && !row.detail.includes("TEMP B-TREE")),
  ).toBe(true);
  latencies.sort((a, b) => a - b);
  process.stdout.write(
    JSON.stringify({
      inventoryCost: {
        items: 100000,
        contextBytes,
        appendP95Ms: latencies[189],
        appendMaxMs: latencies.at(-1),
        readerMs,
        readerHeapDeltaBytes: heapDelta,
        writerMs,
        retireMs,
        pruneMs,
        pruned,
        queryPlan,
      },
    }) + "\n",
  );
}, 30000);

test.each([false, true])(
  "checkpoint receipts detect a seventeen-token cycle without rejecting a finite listing (cycle=%s)",
  (loop) => {
    const { db, scope, page, append } = fixture();
    const checkpoint = (index: number) =>
      sourceParamsFingerprint({ phase: "raw-listing", token: `fictional-${index}`, pass: 0 });
    const first = { ...page, checkpoint: checkpoint(0) };
    let current = append(first)!;
    // The immutable retry path precedes checkpoint uniqueness, including seq0's generation rotation.
    expect(append(first)).toEqual(current);
    for (let sequence = 1; sequence < 17; sequence++) {
      current = append({
        ...page,
        generation: current.generation,
        sequence,
        checkpoint: checkpoint(sequence),
      })!;
      expect(current.current?.nextSequence).toBe(sequence + 1);
    }
    const result = append({
      ...page,
      generation: current.generation,
      sequence: 17,
      checkpoint: checkpoint(loop ? 0 : 17),
      seal: true,
    });
    if (loop) {
      expect(result).toBeNull();
      expect(membershipInventoryContext(db, scope).current).toBeUndefined();
      expect(inventoryIsSealed(db, scope.sourceId, page.id, current.generation)).toBe(false);
    } else expect(result?.current).toEqual({ id: page.id, nextSequence: 18, sealed: true });
  },
);
