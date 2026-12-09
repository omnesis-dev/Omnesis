// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { randomUUID } from "node:crypto";
import { ProviderId, SourceId } from "@omnesis/types";
import { sourceParamsFingerprint } from "@omnesis/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  InventoryParamsChangedError,
  inventoryWasReconciled,
  pruneMembershipInventories,
} from "../../data/repositories/MembershipInventoryRepository.js";
import { TaskExecutionError } from "../../scheduler/types.js";
import { createDatabase, upsertDocuments, deleteDocumentsByIds } from "../../db.js";
import { directWriteGate } from "../../write-gate.js";
import {
  preparePendingSourcePage,
  acknowledgePendingSourcePage,
} from "../../data/repositories/PendingSourcePageRepository.js";
import {
  beginSyncAttempt,
  getSyncState,
  bumpWipeEpoch,
} from "../../data/repositories/SyncStateRepository.js";
import { upsertWithCursor } from "../../data/repositories/DocumentRepository.js";
import {
  computeSnapshotAbsencePlan,
  applySnapshotAbsencePlan,
  listDueAbsences,
  sweepDueAbsences,
} from "../../data/repositories/AbsenceRepository.js";
import { MembershipInventoryService } from "./MembershipInventoryService.js";
import type { DocumentServiceDeps } from "./DocumentService.js";
import type { MembershipInventoryPage } from "@omnesis/source-sdk";

const databases: ReturnType<typeof createDatabase>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  vi.restoreAllMocks();
});
function fixture() {
  const db = createDatabase(":memory:");
  databases.push(db);
  db.exec(
    "INSERT INTO devices(id,name,kind,paired_at) VALUES('collector','Fictional collector','collector',1); INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at) VALUES('fixture:inventory','fixture','inventory','collector','exclusive',1,1)",
  );
  const sourceId = "fixture:inventory",
    providerId = "fixture",
    deviceId = "collector";
  const gate = directWriteGate(db);
  const epoch = beginSyncAttempt(db, sourceId);
  const policy = { minObservations: 3, minAgeMs: 300, maxMarksPerSnapshot: 500 };
  const imports = { config: { sources: { default: { maxAge: "1d" } } } };
  const io = vi.fn(async (...args: Parameters<typeof computeSnapshotAbsencePlan>) =>
    computeSnapshotAbsencePlan(...args),
  );
  const deps = {
    db,
    writeGate: gate,
    ioGate: {
      snapshotAbsencePlan: (...args: any[]) =>
        io(db, ...(args as [string, string, string[], typeof policy, any])),
    },
  } as unknown as DocumentServiceDeps;
  const service = new MembershipInventoryService(
    deps,
    () => policy,
    () => imports,
  );
  const commit = async (page: MembershipInventoryPage) => {
    const pendingPageId = randomUUID();
    preparePendingSourcePage(db, {
      id: pendingPageId,
      sourceId,
      cursorRow: "",
      deviceId,
      writeEpoch: epoch,
      payload: {
        result: { inventoryPage: page, cursor: { checkpoint: page.sequence }, hasMore: !page.seal },
      },
    });
    const result = upsertWithCursor(db, {
      providerId,
      sourceId,
      cursor: { checkpoint: page.sequence },
      hasMore: !page.seal,
      wipeEpoch: epoch,
      pendingPageId,
      inventoryPage: page,
      inventoryScope: service.scope(
        sourceId,
        deviceId,
        epoch,
        providerId,
        undefined,
        page.paramsFingerprint,
      ),
    });
    return { pendingPageId, result };
  };
  return { db, gate, service, sourceId, providerId, deviceId, epoch, policy, imports, io, commit };
}
test("final additions/removals commit before indexed reader reconciliation; seal replay after30days cannot recount", async () => {
  const f = fixture();
  upsertDocuments(
    f.db,
    ["missing", "last-page", "removed-from-stage"].map(
      (id) =>
        ({
          providerId: f.providerId,
          sourceId: f.sourceId,
          externalId: id,
          title: id,
          content: "fictional",
          contentHash: id,
          metadata: { documentType: "file" },
          sourceCreatedAt: "2020-01-01T00:00:00Z",
          sourceUpdatedAt: "2020-01-01T00:00:00Z",
        }) as any,
    ),
  );
  const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  const page = {
    id: randomUUID(),
    generation: context.generation,
    sequence: 0,
    additions: ["removed-from-stage"],
    removals: [],
  };
  const initial = await f.commit(page);
  expect(f.io).not.toHaveBeenCalled();
  expect(
    acknowledgePendingSourcePage(f.db, {
      sourceId: f.sourceId,
      cursorRow: "",
      deviceId: f.deviceId,
      writeEpoch: f.epoch,
      id: initial.pendingPageId,
    }),
  ).toBe(true);
  const seal = {
    ...page,
    generation: initial.result.membershipInventory!.generation,
    sequence: 1,
    additions: ["last-page"],
    removals: ["removed-from-stage"],
    seal: true as const,
  };
  const last = await f.commit(seal);
  expect(getSyncState(f.db, f.sourceId)?.cursor).toContain('"checkpoint":1');
  expect(
    acknowledgePendingSourcePage(f.db, {
      sourceId: f.sourceId,
      cursorRow: "",
      deviceId: f.deviceId,
      writeEpoch: f.epoch,
      id: last.pendingPageId,
    }),
  ).toBe(false);
  const input = { id: page.id, pendingPageId: last.pendingPageId, writeEpoch: f.epoch };
  const applied = await f.service.reconcile(f.sourceId, f.deviceId, input, () => {});
  expect("absence" in applied ? applied.absence : undefined).toMatchObject({
    marked: 2,
    stored: 3,
    snapshot: 1,
  });
  expect(
    f.db.prepare("SELECT external_id FROM document_absences ORDER BY external_id").pluck().all(),
  ).toEqual(["missing", "removed-from-stage"]);
  expect(inventoryWasReconciled(f.db, page.id)).toBe(true);
  f.db.exec("DELETE FROM document_absence_observations");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 86400000);
  const replay = await f.service.reconcile(f.sourceId, f.deviceId, input, () => {});
  expect(replay.completed).toBe(true);
  expect(f.io).toHaveBeenCalledTimes(1);
  expect(f.db.prepare("SELECT observations FROM document_absences").pluck().all()).toEqual([1, 1]);
  expect(
    acknowledgePendingSourcePage(f.db, {
      sourceId: f.sourceId,
      cursorRow: "",
      deviceId: f.deviceId,
      writeEpoch: f.epoch,
      id: last.pendingPageId,
    }),
  ).toBe(true);
  for (let i = 0; i < 3; i++) pruneMembershipInventories(f.db);
  expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
  expect((await f.service.context(f.sourceId, f.deviceId, f.epoch)).current).toEqual({
    id: page.id,
    nextSequence: 2,
    sealed: true,
  });
});
test("a parent-only inventory retains an existing attachment while an absent parent and child converge", async () => {
  const f = fixture();
  const documents = ["present", "missing"]
    .flatMap((parent) => [
      { externalId: parent, metadata: { documentType: "email" } },
      {
        externalId: `${parent}/att/scan`,
        metadata: { documentType: "attachment", extra: { parentExternalId: parent } },
      },
    ])
    .map((doc) => ({
      providerId: f.providerId,
      sourceId: f.sourceId,
      ...doc,
      title: "Fictional scan",
      content: "Complete OCR retained from an earlier run",
      contentHash: doc.externalId,
      sourceCreatedAt: "2020-01-01T00:00:00Z",
      sourceUpdatedAt: "2020-01-01T00:00:00Z",
    }));
  documents.push({
    providerId: f.providerId,
    sourceId: f.sourceId,
    externalId: "cross-scope/att/scan",
    title: "Fictional scan",
    content: "Earlier OCR",
    contentHash: "cross-scope",
    metadata: { documentType: "attachment", extra: { parentExternalId: "outside" } },
    sourceCreatedAt: "2020-01-01T00:00:00Z",
    sourceUpdatedAt: "2020-01-01T00:00:00Z",
  });
  upsertDocuments(f.db, documents as any);
  upsertDocuments(f.db, [{ ...documents[0], providerId: "other", externalId: "outside" }] as any);
  let clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  for (let observation = 0; observation < 3; observation += 1) {
    clock += 200;
    const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
    const page = {
      id: randomUUID(),
      generation: context.generation,
      sequence: 0,
      additions: ["present", "outside"],
      removals: [],
      seal: true as const,
    };
    const committed = await f.commit(page);
    await f.service.reconcile(
      f.sourceId,
      f.deviceId,
      { id: page.id, pendingPageId: committed.pendingPageId, writeEpoch: f.epoch },
      () => {},
    );
    expect(
      acknowledgePendingSourcePage(f.db, {
        sourceId: f.sourceId,
        cursorRow: "",
        deviceId: f.deviceId,
        writeEpoch: f.epoch,
        id: committed.pendingPageId,
      }),
    ).toBe(true);
  }
  const absences = f.db
    .prepare("SELECT external_id FROM document_absences ORDER BY external_id")
    .pluck()
    .all();
  expect(absences).toEqual(["cross-scope/att/scan", "missing", "missing/att/scan"]);
  const due = listDueAbsences(f.db, { dueBefore: clock - 300, minObservations: 3, limit: 100 });
  expect(due).toHaveLength(3);
  sweepDueAbsences(
    f.db,
    due.map((row) => row.documentId),
    {
      minObservations: 3,
      dueBefore: clock - 300,
      now: clock,
      deleteDocumentsByIds,
    },
  );
  expect(
    f.db
      .prepare("SELECT external_id FROM documents WHERE provider_id=? ORDER BY external_id")
      .pluck()
      .all(f.providerId),
  ).toEqual(["present", "present/att/scan"]);
  expect(
    f.db
      .prepare(
        "SELECT content FROM documents WHERE provider_id=? AND source_id=? AND stream_id='' AND external_id=?",
      )
      .pluck()
      .get(f.providerId, f.sourceId, "present/att/scan"),
  ).toBe("Complete OCR retained from an earlier run");
});

test("a wiped stage fences an old plan and never becomes empty proof", async () => {
  const f = fixture();
  const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  const page = {
    id: randomUUID(),
    generation: context.generation,
    sequence: 0,
    additions: [],
    removals: [],
    seal: true as const,
  };
  const last = await f.commit(page);
  const stage = { id: page.id, generation: last.result.membershipInventory!.generation };
  const plan = computeSnapshotAbsencePlan(f.db, f.providerId, f.sourceId, [], f.policy, {
    inventory: stage,
    observationId: page.id,
    membershipCoverage: "all-history",
  });
  bumpWipeEpoch(f.db, f.sourceId);
  expect(applySnapshotAbsencePlan(f.db, plan, f.epoch)).toEqual({ marked: 0, cleared: 0 });
  expect(() =>
    computeSnapshotAbsencePlan(f.db, f.providerId, f.sourceId, [], f.policy, { inventory: stage }),
  ).toThrow(/missing or superseded/);
  expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(0);
});

test("stale generation rejects its prepared page before checkpoint mutation", async () => {
  const f = fixture();
  const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  f.db.prepare("UPDATE sources SET config=? WHERE id=?").run('{"changed":true}', f.sourceId);
  const page = {
    id: randomUUID(),
    generation: context.generation,
    sequence: 0,
    additions: ["still-live"],
    removals: [],
  };
  const result = await f.commit(page);
  expect(result.result).toMatchObject({ rejected: true, inventoryRejected: true });
  expect(result.result.membershipInventory!.generation).not.toBe(context.generation);
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
  expect(f.db.prepare("SELECT cursor_committed FROM pending_source_pages").pluck().get()).toBe(0);
  expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
});
test("cursor failure rolls back append and its scope rotation together", async () => {
  const f = fixture();
  const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  f.db.exec(
    "CREATE TRIGGER fail_inventory_cursor BEFORE INSERT ON sync_state BEGIN SELECT RAISE(ABORT,'fictional cursor failure'); END",
  );
  await expect(
    f.commit({
      id: randomUUID(),
      generation: context.generation,
      sequence: 0,
      additions: ["member"],
      removals: [],
      seal: true,
    }),
  ).rejects.toThrow("fictional cursor failure");
  expect(await f.service.context(f.sourceId, f.deviceId, f.epoch)).toEqual(context);
  expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
  expect(f.db.prepare("SELECT cursor_committed FROM pending_source_pages").pluck().get()).toBe(0);
});

test.each(["source-delete", "source-config", "cursor-delete", "cursor-reset", "member-delete"])(
  "older writer lifecycle operation %s revokes staged authority",
  async (operation) => {
    const f = fixture();
    const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
    const page = {
      id: randomUUID(),
      generation: context.generation,
      sequence: 0,
      additions: ["retained"],
      removals: [],
      seal: true as const,
    };
    const committed = await f.commit(page);
    const generation = committed.result.membershipInventory!.generation;
    if (operation === "source-delete")
      f.db.prepare("DELETE FROM sources WHERE id=?").run(f.sourceId);
    if (operation === "source-config")
      f.db.prepare("UPDATE sources SET config='{\"changed\":true}' WHERE id=?").run(f.sourceId);
    if (operation === "cursor-delete")
      f.db.prepare("DELETE FROM sync_state WHERE source_id=?").run(f.sourceId);
    if (operation === "cursor-reset")
      f.db.prepare("UPDATE sync_state SET last_synced_at=NULL WHERE source_id=?").run(f.sourceId);
    if (operation === "member-delete") {
      f.db
        .prepare("INSERT OR IGNORE INTO source_devices(source_id,device_id,added_at) VALUES(?,?,1)")
        .run(f.sourceId, f.deviceId);
      f.db
        .prepare("DELETE FROM source_devices WHERE source_id=? AND device_id=?")
        .run(f.sourceId, f.deviceId);
    }
    expect(
      f.db
        .prepare("SELECT active FROM membership_inventory_stages WHERE id=?")
        .pluck()
        .get(page.id),
    ).toBe(0);
    expect(
      f.db
        .prepare("SELECT generation FROM membership_inventory_scopes WHERE source_id=?")
        .pluck()
        .get(f.sourceId),
    ).not.toBe(generation);
    expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(1);
    pruneMembershipInventories(f.db);
    expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
  },
);

test("staged and flat recent omissions share a clock while old omissions retain certification", async () => {
  const f = fixture();
  upsertDocuments(
    f.db,
    ["old", "recent"].map(
      (id) =>
        ({
          providerId: f.providerId,
          sourceId: f.sourceId,
          externalId: id,
          title: id,
          content: "fictional",
          contentHash: id,
          metadata: { documentType: "file" },
          sourceCreatedAt: id === "old" ? "2020-01-01T00:00:00Z" : new Date().toISOString(),
          sourceUpdatedAt: new Date().toISOString(),
        }) as any,
    ),
  );
  const ctx = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  const page = {
    id: randomUUID(),
    generation: ctx.generation,
    sequence: 0,
    additions: [],
    removals: [],
    seal: true as const,
  };
  const committed = await f.commit(page);
  await f.service.reconcile(
    f.sourceId,
    f.deviceId,
    { id: page.id, pendingPageId: committed.pendingPageId, writeEpoch: f.epoch },
    () => {},
  );
  expect(
    f.db
      .prepare("SELECT external_id,membership_coverage FROM document_absences ORDER BY external_id")
      .all(),
  ).toEqual([
    { external_id: "old", membership_coverage: "all-history" },
    { external_id: "recent", membership_coverage: null },
  ]);
  const plan = computeSnapshotAbsencePlan(f.db, f.providerId, f.sourceId, [], f.policy, {
    now: Date.now() + 1000,
    importPolicy: f.imports,
  });
  applySnapshotAbsencePlan(f.db, plan, f.epoch);
  expect(
    f.db
      .prepare("SELECT external_id,observations FROM document_absences ORDER BY external_id")
      .all(),
  ).toEqual([
    { external_id: "old", observations: 1 },
    { external_id: "recent", observations: 2 },
  ]);
});

test("a positive arrival after reader planning permanently consumes the superseded staged observation", async () => {
  const f = fixture();
  const doc = {
    providerId: f.providerId,
    sourceId: f.sourceId,
    externalId: "returns",
    title: "Fictional item",
    content: "fictional",
    contentHash: "first",
    metadata: { documentType: "file" },
    sourceCreatedAt: "2020-01-01T00:00:00Z",
    sourceUpdatedAt: "2020-01-01T00:00:00Z",
  } as any;
  upsertDocuments(f.db, [doc]);
  const ctx = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  const page = {
    id: randomUUID(),
    generation: ctx.generation,
    sequence: 0,
    additions: [],
    removals: [],
    seal: true as const,
  };
  const committed = await f.commit(page);
  const plan = computeSnapshotAbsencePlan(f.db, f.providerId, f.sourceId, [], f.policy, {
    inventory: { id: page.id, generation: committed.result.membershipInventory!.generation },
    observationId: page.id,
    membershipCoverage: "all-history",
    importPolicy: f.imports,
  });
  expect(plan.mark).toHaveLength(1);
  upsertDocuments(f.db, [
    { ...doc, contentHash: "new-positive", content: "returned fictional content" },
  ]);
  expect(applySnapshotAbsencePlan(f.db, plan, f.epoch)).toEqual({ marked: 0, cleared: 0 });
  expect(inventoryWasReconciled(f.db, page.id)).toBe(true);
  const replay = await f.service.reconcile(
    f.sourceId,
    f.deviceId,
    { id: page.id, pendingPageId: committed.pendingPageId, writeEpoch: f.epoch },
    () => {},
  );
  expect(replay.completed).toBe(true);
  expect(f.io).not.toHaveBeenCalled();
  expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(0);
});

test("captured factory parameters must match current shared/member settings at probe and final append", async () => {
  const f = fixture();
  const captured = sourceParamsFingerprint({ folder: "fictional-a", includeArchived: true }, "1d");
  f.db
    .prepare("UPDATE sources SET config=? WHERE id=?")
    .run(JSON.stringify({ params: { folder: "fictional-a", includeArchived: false } }), f.sourceId);
  f.db
    .prepare(
      "INSERT INTO source_devices(source_id,device_id,config_override,added_at) VALUES(?,?,?,1)",
    )
    .run(f.sourceId, f.deviceId, JSON.stringify({ params: { includeArchived: true } }));
  const context = await f.service.context(
    f.sourceId,
    f.deviceId,
    f.epoch,
    undefined,
    undefined,
    captured,
  );
  expect(context.supported).toBe(true);
  const page = {
    id: randomUUID(),
    generation: context.generation,
    paramsFingerprint: captured,
    sequence: 0,
    additions: [],
    removals: [],
    seal: true as const,
  };
  f.db
    .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
    .run(
      JSON.stringify({ params: { folder: "fictional-b", includeArchived: true } }),
      f.sourceId,
      f.deviceId,
    );
  await expect(
    f.service.context(f.sourceId, f.deviceId, f.epoch, undefined, undefined, captured),
  ).rejects.toThrow(/parameters changed/);
  // Even a newly negotiated generation cannot relabel the stale factory's page.
  const fresh = await f.service.context(
    f.sourceId,
    f.deviceId,
    f.epoch,
    undefined,
    undefined,
    sourceParamsFingerprint({ folder: "fictional-b", includeArchived: true }, "1d"),
  );
  const committed = await f.commit({ ...page, generation: fresh.generation });
  expect(committed.result).toMatchObject({ rejected: true, parametersRejected: true });
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
  expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
});

test("a queued status lookup revalidates captured parameters inside the writer", async () => {
  const f = fixture();
  const write = f.gate.membershipInventoryContext.bind(f.gate);
  vi.spyOn(f.gate, "membershipInventoryContext").mockImplementationOnce(async (scope) => {
    f.db
      .prepare("UPDATE sources SET config=? WHERE id=?")
      .run(JSON.stringify({ params: { folder: "changed-during-queue" } }), f.sourceId);
    return write(scope);
  });
  await expect(
    f.service.context(
      f.sourceId,
      f.deviceId,
      f.epoch,
      undefined,
      undefined,
      sourceParamsFingerprint({}, "1d"),
    ),
  ).rejects.toThrow(/parameters changed/);
  expect(f.db.prepare("SELECT count(*) FROM membership_inventory_scopes").pluck().get()).toBe(0);
});

test("writer transport retains a stale factory probe as a typed conflict", async () => {
  const f = fixture();
  const error = new Error(
    "Source parameters changed; reload the collector source before staging membership",
  );
  error.name = InventoryParamsChangedError.name;
  vi.spyOn(f.gate, "membershipInventoryContext").mockRejectedValueOnce(
    new TaskExecutionError("db.membershipInventoryContext", error),
  );
  await expect(
    f.service.context(
      f.sourceId,
      f.deviceId,
      f.epoch,
      undefined,
      undefined,
      sourceParamsFingerprint({}, "1d"),
    ),
  ).rejects.toMatchObject({ status: 409 });
});

test("a committed seal invalidated by configuration safely completes without deletion authority", async () => {
  const f = fixture();
  const ctx = await f.service.context(f.sourceId, f.deviceId, f.epoch);
  const page = {
    id: randomUUID(),
    generation: ctx.generation,
    sequence: 0,
    additions: ["retained"],
    removals: [],
    seal: true as const,
  };
  const committed = await f.commit(page);
  f.db
    .prepare("UPDATE sources SET config=? WHERE id=?")
    .run(JSON.stringify({ params: { folder: "different-fictional-folder" } }), f.sourceId);
  const result = await f.service.reconcile(
    f.sourceId,
    f.deviceId,
    { id: page.id, pendingPageId: committed.pendingPageId, writeEpoch: f.epoch },
    () => {},
  );
  expect(result.completed).toBe(true);
  expect("absence" in result).toBe(false);
  expect(result.membershipInventory.current).toBeUndefined();
  expect(f.io).not.toHaveBeenCalled();
  expect(
    acknowledgePendingSourcePage(f.db, {
      sourceId: f.sourceId,
      cursorRow: "",
      deviceId: f.deviceId,
      writeEpoch: f.epoch,
      id: committed.pendingPageId,
    }),
  ).toBe(true);
});

test("fresh staged observations and bounded sweeps drain omissions beyond the per-snapshot mark budget", async () => {
  const f = fixture();
  f.policy.maxMarksPerSnapshot = 2;
  let clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  upsertDocuments(
    f.db,
    Array.from({ length: 5 }, (_, index) => ({
      providerId: ProviderId(f.providerId),
      sourceId: SourceId(f.sourceId),
      externalId: `backlog-${index}`,
      title: "Fictional retained document",
      content: "Fictional retained document",
      contentHash: `backlog-${index}`,
      metadata: { documentType: "file" },
      sourceCreatedAt: "2020-01-01T00:00:00Z",
      sourceUpdatedAt: "2020-01-01T00:00:00Z",
    })),
  );
  let deleted = 0;
  for (let observation = 0; observation < 12 && deleted < 5; observation++) {
    clock += 200;
    const context = await f.service.context(f.sourceId, f.deviceId, f.epoch);
    const page = {
      id: randomUUID(),
      generation: context.generation,
      sequence: 0,
      additions: [],
      removals: [],
      seal: true as const,
    };
    const committed = await f.commit(page);
    const result = await f.service.reconcile(
      f.sourceId,
      f.deviceId,
      { id: page.id, pendingPageId: committed.pendingPageId, writeEpoch: f.epoch },
      () => {},
    );
    expect("absence" in result ? result.absence?.marked : 0).toBeLessThanOrEqual(2);
    expect(
      acknowledgePendingSourcePage(f.db, {
        sourceId: f.sourceId,
        cursorRow: "",
        deviceId: f.deviceId,
        writeEpoch: f.epoch,
        id: committed.pendingPageId,
      }),
    ).toBe(true);
    const due = listDueAbsences(f.db, {
      dueBefore: clock - 300,
      minObservations: 3,
      limit: 1,
      importPolicy: f.imports,
    });
    for (const row of due)
      expect(
        f.db
          .prepare("SELECT observations FROM document_absences WHERE document_id=?")
          .pluck()
          .get(row.documentId),
      ).toBeGreaterThanOrEqual(3);
    deleted += sweepDueAbsences(
      f.db,
      due.map((row) => row.documentId),
      { minObservations: 3, dueBefore: clock - 300, now: clock, deleteDocumentsByIds },
    ).deletedDocumentIds.length;
  }
  expect(deleted).toBe(5);
  expect(
    f.db.prepare("SELECT count(*) FROM documents WHERE source_id=?").pluck().get(f.sourceId),
  ).toBe(0);
});

test("an old unlimited constructor cannot negotiate or append under a newly limited import policy", async () => {
  const f = fixture();
  await expect(
    f.service.context(
      f.sourceId,
      f.deviceId,
      f.epoch,
      undefined,
      undefined,
      sourceParamsFingerprint({}),
    ),
  ).rejects.toMatchObject({ status: 409 });
  const hash = sourceParamsFingerprint({}, "1d");
  const ctx = await f.service.context(f.sourceId, f.deviceId, f.epoch, undefined, undefined, hash);
  f.imports.config.sources.default.maxAge = "2d";
  await expect(
    f.service.context(f.sourceId, f.deviceId, f.epoch, undefined, undefined, hash),
  ).rejects.toMatchObject({ status: 409 });
  const committed = await f.commit({
    id: randomUUID(),
    generation: ctx.generation,
    sequence: 0,
    additions: [],
    removals: [],
    seal: true,
    paramsFingerprint: hash,
  });
  expect(committed.result).toMatchObject({ rejected: true, parametersRejected: true });
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
});

test("an age change during stage append rolls back its sequence, membership and source cursor", async () => {
  const f = fixture();
  const hash = sourceParamsFingerprint({}, "1d");
  const ctx = await f.service.context(f.sourceId, f.deviceId, f.epoch, undefined, undefined, hash);
  f.db.function("change_inventory_age", () => {
    f.imports.config.sources.default.maxAge = "2d";
    return 0;
  });
  f.db.exec(
    "CREATE TRIGGER change_inventory_age AFTER INSERT ON membership_inventory_items BEGIN SELECT change_inventory_age(); END",
  );
  const result = await f.commit({
    id: randomUUID(),
    generation: ctx.generation,
    paramsFingerprint: hash,
    sequence: 0,
    additions: ["held"],
    removals: [],
    seal: true,
  });
  expect(result.result).toMatchObject({ rejected: true, parametersRejected: true });
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
  expect(f.db.prepare("SELECT count(*) FROM membership_inventory_items").pluck().get()).toBe(0);
  expect(
    f.db
      .prepare("SELECT generation FROM membership_inventory_scopes WHERE source_id=?")
      .pluck()
      .get(f.sourceId),
  ).toBe(ctx.generation);
  const fresh = await f.service.context(
    f.sourceId,
    f.deviceId,
    f.epoch,
    undefined,
    undefined,
    sourceParamsFingerprint({}, "2d"),
  );
  expect(fresh.current).toBeUndefined();
  expect(fresh.generation).not.toBe(ctx.generation);
});
